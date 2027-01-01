import 'reflect-metadata';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {isIP} from 'node:net';
import test from 'node:test';
import {Module} from '@nestjs/common';
import {NestFactory} from '@nestjs/core';
import {Prisma} from '@prisma/client';
import {AppModule} from '../app.module';
import {XpHeldRuntimeModule} from '../authorization/xp-held-runtime.module';
import {assertXpRuntimeRole,xpRuntimeRoleSql} from '../authorization/xp-runtime-role-preflight';
import {ProblemDetailsFilter} from '../common/problem-details.filter';
import {PrismaService} from '../prisma/prisma.service';
import {approvedPoPdfFilename} from '../procurement/purchase-order-pdf';
import {MaterialUomService} from '../master-data/material-uom.service';
import {receivingFixture} from './receiving-test-fixture';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {ProjectAccessService} from '../projects/project-access.service';
import {withXpBudgetConsumptionLocks} from '../procurement/xp-budget-consumption-lock';
import {discoverXpBudgetScope} from '../procurement/xp-budget-scope';
import {assertXpBudgetTerminalApprovals} from '../procurement/xp-budget-approval-proof';
import {proveXpRestrictedNativeIdentity} from '../procurement/xp-restricted-native-identity';

@Module({imports:[AppModule,XpHeldRuntimeModule]})
class DisposableXpApp {}

async function admitFixture(db:PrismaService){
 const identity=process.env.XP_TEST_IDENTITY;
 assert.equal(process.env.NODE_ENV,'test');
 assert.match(identity??'',/^[0-9a-f]{32}$/);
 const target=new URL(process.env.DATABASE_URL??'');
 assert.equal(target.hostname,'127.0.0.1');
 assert.equal(target.pathname,'/receiving_'+identity);
 // The native launcher must reach the actual loopback server. The Podman launcher
 // passes the exact inspected IP of its freshly created, labelled container.
 // Both modes require the same host-loopback URL, random database name,
 // independently written database marker and empty company table before any DDL.
 const serverAddress=process.env.XP_TEST_PODMAN_SERVER_ADDR??'127.0.0.1';
 assert.equal(isIP(serverAddress),4);
 assert.notEqual(serverAddress,'0.0.0.0');
 const [proof]=await db.$queryRaw<Array<{name:string;identity:string|null;serverMatches:boolean}>>`
  SELECT current_database() AS name,current_setting('xp_fixture.identity',true) AS identity,
   inet_server_addr()=CAST(${serverAddress} AS inet) AS "serverMatches"`;
 assert.deepEqual(proof,{name:'receiving_'+identity,identity,serverMatches:true});
 assert.equal(await db.company.count(),0,'The fixture requires a freshly migrated database');
 await db.$transaction(async tx=>{
  await tx.$executeRaw`ALTER TABLE public.purchase_orders DROP CONSTRAINT xp_po_header_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.purchase_order_lines DROP CONSTRAINT xp_allocation_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.receiving_deliveries DISABLE TRIGGER xp_root_legacy_child_hold`;
  await tx.$executeRaw`ALTER TABLE public.receiving_delivery_lines DISABLE TRIGGER xp_root_legacy_child_hold`;
  await tx.$executeRaw`ALTER TABLE public.document_links DISABLE TRIGGER xp_root_document_link_hold`;
  // Explicit row-only holds. Deferred proofs, immutability and TRUNCATE holds still run.
  await tx.$executeRaw`ALTER TABLE public.xp_delivery_roots DISABLE TRIGGER xp_root_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.xp_delivery_root_lines DISABLE TRIGGER xp_root_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.xp_root_document_owners DISABLE TRIGGER xp_root_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.xp_delivery_root_evidence DISABLE TRIGGER xp_root_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.xp_root_checks DISABLE TRIGGER xp_root_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.xp_child_verified_bindings DISABLE TRIGGER xp_root_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.xp_po_operations DISABLE TRIGGER xp_root_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.xp_gr_original_unit_pins DISABLE TRIGGER xp_root_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.xp_po_dispatch_events DISABLE TRIGGER xp_root_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.xp_po_dispatch_attachments DISABLE TRIGGER xp_root_stage_hold`;
  await tx.$executeRaw`ALTER TABLE public.document_links DISABLE TRIGGER xp_po_attachment_link_hold`;
 });
}

type Fixture=Awaited<ReturnType<typeof receivingFixture>>;

// Restricted disposable PG lock proof, not budget write authorization. Actual
// separate Prisma transactions, fresh live synthetic role and project scope.
async function probeXpBudgetLockContention(runtime:PrismaService,access:ProjectAccessService,f:Fixture,projectIds:readonly [string,string]){
 const auth=await f.sessions.resolve(f.buyerChecker.session.sessionToken);
 assert.ok(auth,'The synthetic buyer-checker session must resolve');
 assert.ok(auth.permissions.includes('budget.cost.full_view'));
 const [a,b]=projectIds;
 const run=(ids:readonly string[],read:()=>Promise<void>)=>withXpAuthorityRead(runtime,auth,async context=>{
  const {tx,auth:effective}=context;
  return withXpBudgetConsumptionLocks(context,ids,async(client,requested)=>{
   assert.equal(client,tx);
   const scope=await access.scopeWhere(effective,tx);
   const visible=await tx.project.findMany({where:{AND:[scope,{companyId:effective.companyId,isActive:true,id:{in:[...requested]}}]},select:{id:true}});
   return JSON.stringify(visible.map(p=>p.id).sort())===JSON.stringify(requested);
  },async(client,locked)=>{
   assert.equal(client,tx);await read();return {affectedProjectIds:locked,evidence:'synthetic lock probe'};
  });
 });
 let enter!:()=>void,release!:()=>void;
 const entered=new Promise<void>(resolve=>{enter=resolve;});
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const first=run([a],async()=>{enter();await gate;});
 try{
  await Promise.race([entered,first.then(()=>{throw Error('XP_BUDGET_LOCK_FIXTURE_NOT_HELD');})]);
  let read=false;
  await assert.rejects(run([a],async()=>{read=true;}),/XP_BUDGET_CONSUMPTION_RETRY/);
  assert.equal(read,false,'A conflicting transaction must not read consumption');
  const other=await run([b],async()=>{});
  assert.deepEqual(other.lockedProjectIds,[b]);assert.equal(other.runtimeAdmission,false);
 }finally{release();await first;}
 const fresh=await run([a,b],async()=>{});
 assert.deepEqual(fresh.lockedProjectIds,[a,b].sort());assert.equal(fresh.completeBudgetAvailability,false);
 await assert.rejects(run([a],async()=>{throw Error('XP_BUDGET_SYNTHETIC_ROLLBACK');}),/XP_BUDGET_SYNTHETIC_ROLLBACK/);
 const afterRollback=await run([a],async()=>{});
 assert.deepEqual(afterRollback.lockedProjectIds,[a]);
}

// The owner fixture and restricted reader must never share a database login.
 // This proves the read boundary and explicitly preserves the dormant write hold.
 // It is not the full admitted XP runtime or a Production grant contract.
async function probeRestrictedXpRead(db:PrismaService,f:Fixture,orderId:string){
 const ownerUrl=process.env.DATABASE_URL;
 const readerUrl=process.env.XP_TEST_READER_DATABASE_URL;
 assert.ok(ownerUrl&&readerUrl,'Use the isolated native launcher');
 const owner=new URL(ownerUrl),reader=new URL(readerUrl);
 assert.equal(reader.protocol,'postgresql:');
 assert.equal(reader.hostname,'127.0.0.1');
 assert.equal(reader.host,owner.host);
 assert.equal(reader.pathname,owner.pathname);
 assert.equal(reader.search,owner.search);
 assert.equal(reader.username,'xp_fixture_reader');
 assert.notEqual(reader.username,owner.username);
 assert.equal(reader.pathname,'/receiving_'+process.env.XP_TEST_IDENTITY);
 assert.equal(process.env.NODE_ENV,'test');
 const permission=await db.permission.findUniqueOrThrow({where:{permissionCode:'procurement.po.view'}});
 // Viewer is assigned only to Project A. It has the route permission, but not full family scope.
 await db.rolePermission.create({data:{roleId:f.viewer.role.id,permissionId:permission.id}});
 const before={
  origins:await db.xpReceivingCheckOrigin.count(),
  checks:await db.xpRootCheck.count(),
  orders:await db.purchaseOrder.count(),
 };
 process.env.DATABASE_URL=readerUrl;
 let app:Awaited<ReturnType<typeof NestFactory.create>>|undefined;
 try{
  app=await NestFactory.create(DisposableXpApp,{logger:false,abortOnError:false});
  const runtime=app.get(PrismaService);
  await runtime.$connect();
  const identity=await runtime.$queryRaw<Array<{login:string;effective:string;marker:string|null}>>`
   SELECT session_user AS login,current_user AS effective,current_setting('xp_fixture.identity',true) AS marker`;
  assert.deepEqual(identity,[{login:'xp_fixture_reader',effective:'xp_fixture_reader',marker:process.env.XP_TEST_IDENTITY}]);
  const [catalog]=await runtime.$queryRaw<Array<Record<string,boolean>>>(xpRuntimeRoleSql);
  assert.ok(catalog);
  for(const key of ['safeLogin','noTriggerBypass','noMembership','notOwner','noDdl','protectedTables','dormantRootReadHold','auditAppendOnly']){
   assert.equal(catalog[key],true,'Restricted fixture catalog: '+key);
  }
  // The disposable owner deliberately relaxed allocation holds; never mistake
  // this test-only app for a production-startup-admitted runtime.
  assert.equal(catalog.dormantAllocationHold,false);
  await assert.rejects(assertXpRuntimeRole(runtime),/XP runtime role preflight HOLD/);
  const denied=(error:unknown)=>error instanceof Prisma.PrismaClientKnownRequestError&&
   error.code==='P2010'&&String(error.meta?.code)==='42501';
  // The current application CHECK path invokes this internal primitive.
  // Prove that the restricted login cannot invoke it or alter protected proof.
  await assert.rejects(runtime.$executeRaw`SELECT public.xp_check_origin_record(
   NULL::uuid,NULL::uuid,NULL::uuid,NULL::uuid,NULL::uuid,
   NULL::text[],NULL::text[],NULL::uuid[])`,denied);
  await assert.rejects(runtime.$executeRaw`UPDATE public.xp_root_checks SET root_version=root_version WHERE false`,denied);
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new ProblemDetailsFilter());
  await app.listen(0,'127.0.0.1');
  const url=await app.getUrl()+'/api/v1/xp/procurement/orders/'+orderId;
  const get=(actor:Fixture['buyer'])=>fetch(url,{headers:{Cookie:'erp_session='+actor.session.sessionToken}});
  const granted=await get(f.buyer);
  assert.equal(granted.status,200);
  const payload=await granted.json() as {data:{id:string;lines:Array<{projectId:string}>}};
  assert.equal(payload.data.id,orderId);
  assert.deepEqual([...new Set(payload.data.lines.map(l=>l.projectId))].sort(),[f.project.id,f.unassigned.id].sort());
  const partial=await get(f.viewer);
  assert.equal(partial.status,403);
  const body=await partial.json() as {instance?:string;data?:unknown};
  // RFC problem details may echo the caller's requested path, not record data.
  assert.equal(body.instance,new URL(url).pathname);
  assert.equal(body.data,undefined);
  const {instance:_,...problem}=body;
  assert.ok(!JSON.stringify(problem).includes(orderId),'Denied response must not disclose record data');
  assert.equal((await fetch(url)).status,401);
  assert.deepEqual({
   origins:await db.xpReceivingCheckOrigin.count(),
   checks:await db.xpRootCheck.count(),
   orders:await db.purchaseOrder.count(),
  },before,'Restricted read/denial probes must not write proof or orders');
 }finally{
  try{if(app)await app.close();}finally{process.env.DATABASE_URL=ownerUrl;}
 }
}

async function awardFor(db:PrismaService,f:Fixture,projectId:string,qty:number,materialId=f.material.id){
 const {procurement,sourcing,buyer,buyerChecker,prWorkflow,company,supplier,uom,costCode}=f;
 const wbs=await db.wbsElement.create({data:{projectId,wbsCode:'XP-'+randomUUID().slice(0,8),wbsName:'Synthetic XP'}});
 const today=new Date(new Date().toISOString().slice(0,10)+'T00:00:00.000Z');
 const later=new Date(today.getTime()+14*86400000);
 const quantity=new Prisma.Decimal(qty);
 const request=await procurement.createRequest({auth:buyer.auth},projectId,'Synthetic XP demand');
 const line=await procurement.createLine({auth:buyer.auth},request.id,{lineType:'MATERIAL',materialId,quantity,
  uomId:uom.id,wbsId:wbs.id,costCodeId:costCode.id,requiredOnSite:later});
 await procurement.submitRequest({auth:buyer.auth},request.id,prWorkflow.workflowCode);
 const approver=await f.sessions.resolve(buyerChecker.session.sessionToken);assert.ok(approver);
 await procurement.approveRequest({auth:approver},request.id,'Synthetic demand approved');
 const rfq=await sourcing.createRfq({auth:buyer.auth},projectId,{closingDate:later,lines:[{purchaseRequestLineId:line.id,quantity}]});
 await sourcing.inviteSupplier({auth:buyer.auth},rfq.id,supplier.id);
 const quote=await sourcing.createQuotation({auth:buyer.auth},rfq.id,supplier.id,{quotationDate:today,supplierReference:'XP-Q'});
 const [source]=await db.rfqLine.findMany({where:{rfqId:rfq.id,rfq:{companyId:company.id}}});
 assert.ok(source);
 const quoted=await sourcing.upsertQuotationLine({auth:buyer.auth},quote.id,source.id,{quantity,unitPrice:new Prisma.Decimal(100)});
 return sourcing.selectAward({auth:buyer.auth},source.id,quoted.id,'Synthetic supplier selected');
}

async function runBrowser(input:unknown){
 const binary=process.env.XP_BROWSER_BIN;
 if(!binary)return;
 const script=resolve(__dirname,'../../../../deploy/uat/xp-disposable-browser.mjs');
 await new Promise<void>((ok,fail)=>{
  const child=spawn(process.execPath,[script,binary],{stdio:['pipe','inherit','inherit'],
   env:{PATH:process.env.PATH,HOME:process.env.HOME},timeout:90000});
  child.on('error',fail);
  child.stdin.on('error',fail);
  child.on('exit',(code,signal)=>code===0?ok():fail(new Error('XP browser failed ('+(signal??code)+')')));
  child.stdin.end(JSON.stringify(input));
 });
}

test('disposable XP HTTP covers draft, revision and physical receiving through stock reversal',async t=>{
 const ownerUrl=process.env.DATABASE_URL;
 assert.ok(ownerUrl,'Use the isolated native launcher');
 const runtimeUrl=process.env.XP_TEST_RUNTIME_DATABASE_URL;
 const db=new PrismaService({datasourceUrl:ownerUrl});
 let app:Awaited<ReturnType<typeof NestFactory.create>>|undefined;
 try{
  await db.$connect();
  const signedOnly=process.env.XP_TEST_SIGNED_CHECK_ONLY==='YES';
  const procurementOnly=process.env.XP_TEST_RESTRICTED_PROCUREMENT_ONLY==='YES';
  let nativeOwner:Awaited<ReturnType<typeof proveXpRestrictedNativeIdentity>>|undefined;
  const identity=process.env.XP_TEST_IDENTITY??'';
  const nativePort=Number(new URL(ownerUrl).port||5432);
  if(procurementOnly){
   assert.ok(runtimeUrl&&signedOnly&&process.env.XP_TEST_ISOLATED_CHECK_WORKER&&!process.env.XP_BROWSER_BIN&&!process.env.XP_TEST_PODMAN_SERVER_ADDR,'Use the disposable restricted procurement launcher');
   const owner=new URL(ownerUrl),restricted=new URL(runtimeUrl);
   assert.equal(owner.protocol,'postgresql:');assert.equal(owner.username,'postgres');assert.equal(owner.hostname,'127.0.0.1');
   assert.equal(restricted.protocol,owner.protocol);assert.equal(restricted.username,'xp_fixture_runtime');
   assert.equal(restricted.host,owner.host);assert.equal(restricted.pathname,owner.pathname);assert.equal(restricted.search,owner.search);
   nativeOwner=await proveXpRestrictedNativeIdentity(db,identity,nativePort,'postgres');
   const probe=new PrismaService({datasourceUrl:runtimeUrl});
   try{await probe.$connect();await proveXpRestrictedNativeIdentity(probe,identity,nativePort,'xp_fixture_runtime',nativeOwner);}
   finally{await probe.$disconnect();}
  }
  await admitFixture(db);
  const f=await receivingFixture(db,true);
  const {company,project,unassigned:second,buyer,buyerChecker,store,jai,pm}=f;
  await db.role.update({where:{id:jai.role.id},data:{roleCode:'PROCUREMENT_OFFICER'}});
  await db.role.update({where:{id:pm.role.id},data:{roleCode:'PROJECT_MANAGER'}});
  await db.role.update({where:{id:store.role.id},data:{roleCode:'STOREKEEPER'}});
  await db.projectMember.createMany({data:[buyer,buyerChecker,store,jai,pm,f.config].map(actor=>({
   projectId:second.id,employeeId:actor.employee.id,projectRole:'Synthetic XP',
  }))});
  const viewReceipt=await db.permission.findUniqueOrThrow({where:{permissionCode:'inventory.receipt.view'}});
  await db.rolePermission.create({data:{roleId:buyer.role.id,permissionId:viewReceipt.id}});
  const otherSite=await db.warehouse.create({data:{companyId:company.id,projectId:second.id,warehouseCode:'XP-B',warehouseName:'Site B',isSiteWarehouse:true}});
  const central=await db.warehouse.create({data:{companyId:company.id,warehouseCode:'XP-C',warehouseName:'Central'}});
  const a=await awardFor(db,f,project.id,18),b=await awardFor(db,f,second.id,2);
  await db.role.update({where:{id:buyerChecker.role.id},data:{roleCode:'MANAGEMENT'}});
  // Explicit synthetic-only privileges for the existing PUR07/PUR10 actors.
  for(const [actor,codes] of [[jai,['procurement.po.view','procurement.po.edit','procurement.po.create','documents.document.upload','documents.document.link']],
    [pm,['procurement.po.view']],[f.viewer,['inventory.receipt.view','documents.document.view']]] as const){
   const permissions=await db.permission.findMany({where:{permissionCode:{in:[...codes]}}});
   assert.equal(permissions.length,codes.length);
   await db.rolePermission.createMany({data:permissions.map(p=>({roleId:actor.role.id,permissionId:p.id})),skipDuplicates:true});
  }
  if(procurementOnly){
   const permission=await db.permission.findUniqueOrThrow({where:{permissionCode:'budget.cost.full_view'}});
   await db.rolePermission.createMany({data:[{roleId:buyerChecker.role.id,permissionId:permission.id}],skipDuplicates:true});
  }
  await db.systemSetting.create({data:{companyId:company.id,settingKey:'PUR10_NAMED_ACTORS_V1',
   settingValue:{jai:jai.user.id,khaimook:pm.user.id,ben:buyerChecker.user.id}}});
  if(runtimeUrl){
   assert.ok(ownerUrl&&signedOnly&&process.env.XP_TEST_ISOLATED_CHECK_WORKER);
   const runtime=new URL(runtimeUrl),owner=new URL(ownerUrl);
   assert.equal(runtime.username,'xp_fixture_runtime');
   assert.notEqual(runtime.username,owner.username);
   assert.equal(runtime.protocol,owner.protocol);
   assert.equal(runtime.host,owner.host);
   assert.equal(runtime.pathname,owner.pathname);
   assert.equal(runtime.search,owner.search);
   process.env.DATABASE_URL=runtimeUrl;
  }
  try{
   app=await NestFactory.create(DisposableXpApp,{logger:false,abortOnError:false});
   app.setGlobalPrefix('api/v1');
   app.useGlobalFilters(new ProblemDetailsFilter());
   await app.listen(0,'127.0.0.1');
  }finally{
   process.env.DATABASE_URL=ownerUrl;
  }
  if(runtimeUrl){
   const runtime=app.get(PrismaService);
   const [catalog]=await runtime.$queryRaw<Array<Record<string,boolean>>>(xpRuntimeRoleSql);
   for(const claim of ['safeLogin','noTriggerBypass','noMembership','notOwner','noDdl','auditAppendOnly','privateCheckHold']){
    assert.equal(catalog?.[claim],true,claim);
   }
   const [writer]=await runtime.$queryRaw<{restricted:boolean}[]>`
    SELECT session_user='xp_fixture_runtime'
     AND NOT has_function_privilege(session_user,'public.xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[])','EXECUTE')
     AND NOT has_any_column_privilege(session_user,'public.xp_root_checks','INSERT,UPDATE')
     AND NOT has_any_column_privilege(session_user,'public.xp_child_verified_bindings','INSERT,UPDATE') AS restricted`;
   assert.equal(writer?.restricted,true);
   await assert.rejects(assertXpRuntimeRole(runtime),/XP runtime role preflight HOLD/);
   if(procurementOnly){
    assert.ok(nativeOwner);
    await proveXpRestrictedNativeIdentity(runtime,identity,nativePort,'xp_fixture_runtime',nativeOwner);
    t.diagnostic('XP_RESTRICTED_NATIVE_IDENTITY_PASS (actual server and exact restricted connection; production remains held)');
    const grants=await runtime.$queryRaw<{name:string;appendOnly:boolean}[]>`
     SELECT name, has_table_privilege(session_user,'public.'||name,'SELECT')
      AND has_table_privilege(session_user,'public.'||name,'INSERT')
      AND NOT has_table_privilege(session_user,'public.'||name,'UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
      AND NOT has_any_column_privilege(session_user,'public.'||name,'UPDATE,REFERENCES')
      AND NOT has_table_privilege(session_user,'public.'||name,'INSERT WITH GRANT OPTION')
      AND NOT has_table_privilege(session_user,'public.'||name,'SELECT WITH GRANT OPTION') AS "appendOnly"
     FROM (VALUES ('xp_po_dispatch_events'),('xp_po_dispatch_attachments')) x(name) ORDER BY name`;
    assert.deepEqual(grants,[{name:'xp_po_dispatch_attachments',appendOnly:true},{name:'xp_po_dispatch_events',appendOnly:true}]);
    await probeXpBudgetLockContention(runtime,app.get(ProjectAccessService),f,[project.id,second.id]);
    t.diagnostic('XP_BUDGET_PROJECT_LOCK_NATIVE_PASS (contention, disjoint scope, commit and rollback release; no consumption authorization)');
   }
  }
  const base=await app.getUrl()+'/api/v1';
  type Actor=Fixture['store'];
  async function call<T>(actor:Actor,path:string,method='GET',body?:unknown,expected=method==='POST'?201:200):Promise<T>{
   const headers={Cookie:'erp_session='+actor.session.sessionToken,'x-csrf-token':actor.session.csrfToken,
    ...(body instanceof FormData||body===undefined?{}:{'Content-Type':'application/json'})};
   const res=await fetch(base+path,{method,headers,...(body===undefined?{}:{body:body instanceof FormData?body:JSON.stringify(body)})});
   const payload=await res.text();
   assert.equal(res.status,expected,method+' '+path+' '+payload);
   return JSON.parse(payload).data as T;
  }
  const purchase='/xp/procurement/orders',inventory='/xp/inventory';
  const key=()=>({requestKey:randomUUID()});
  type Saved={id:string};
  type Order={id:string;updatedAt:string;lines:Array<{id:string;projectId:string;projectCode:string;projectName:string;materialId:string;quantity:string;receivedQuantity:string|null;remainingReceiptQuantity:string|null}>};
  let {id}=await call<Saved>(buyer,purchase,'POST',{...key(),awardIds:[a.id],remarks:'Synthetic incomplete'});
  let path=purchase+'/'+id;
  let order=await call<Order>(buyer,path);
  assert.equal(order.lines.length,1);
  assert.equal(order.lines[0]!.projectCode,project.projectCode);
  assert.equal(order.lines[0]!.projectName,project.projectName);
  assert.equal(order.lines[0]!.remainingReceiptQuantity,null);
  await call(buyer,path+'/submit','POST',{...key(),expectedUpdatedAt:order.updatedAt,workflowCode:f.poWorkflow.workflowCode},403);
  const editCommand={...key(),expectedUpdatedAt:order.updatedAt,addAwardIds:[b.id],
   header:{discountAmount:'0',freightAmount:'0',additionalChargeAmount:'0',vatRatePercent:'7'}};
  const edited=await call<{id:string;updatedAt:string}>(buyer,path,'PATCH',editCommand);
  const operationRows=async(requestKey:string)=>db.xpPoOperation.findMany({where:{companyId:company.id,actorUserId:buyer.user.id,requestKey}});
  if(procurementOnly){
   const before=await operationRows(editCommand.requestKey);assert.equal(before.length,1);
   assert.deepEqual(before[0]!.affectedProjectIds,[project.id,second.id].sort());
   assert.equal(before[0]!.editedVersionAt?.toISOString(),edited.updatedAt);
   assert.deepEqual(await call(buyer,path,'PATCH',editCommand),edited);
   await call(buyer,path,'PATCH',{...editCommand,header:{...editCommand.header,remarks:'Changed replay'}},403);
   assert.deepEqual(await operationRows(editCommand.requestKey),before);
   // New line-only edit: retain existing row IDs/source/amounts. A stale
   // fresh request must not mutate the line set or publish a receipt.
   const current=await call<Order>(buyer,path);
   const priorLines=await db.purchaseOrderLine.findMany({where:{purchaseOrderId:id},orderBy:{lineNo:'asc'}});
   assert.equal(priorLines.length,2);
   const priorHeader=await db.purchaseOrder.findUniqueOrThrow({where:{id}});
    const lineId=priorLines[0]!.id;
   const lineEdit={...key(),expectedUpdatedAt:current.updatedAt,lines:[{lineId,remarks:'Synthetic line readback'}]};
   const lineEdited=await call<{id:string;updatedAt:string}>(buyer,path,'PATCH',lineEdit);
   assert.ok(lineEdited.updatedAt>current.updatedAt);
   const observedLines=await db.purchaseOrderLine.findMany({where:{purchaseOrderId:id},orderBy:{lineNo:'asc'}});
   assert.deepEqual(observedLines.map(({updatedAt:_updated,remarks,...row})=>({...row,remarks})),
    priorLines.map(({updatedAt:_updated,remarks,...row})=>({...row,remarks:row.id===lineId?'Synthetic line readback':remarks})));
   assert.equal((await operationRows(lineEdit.requestKey)).length,1);
   const stale={...key(),expectedUpdatedAt:current.updatedAt,lines:[{lineId,remarks:'Must not persist'}]};
   await call(buyer,path,'PATCH',stale,409);
   assert.deepEqual(await db.purchaseOrderLine.findMany({where:{purchaseOrderId:id},orderBy:{lineNo:'asc'}}),observedLines);
   assert.equal((await operationRows(stale.requestKey)).length,0);
   assert.equal((await call<Order>(buyer,path)).updatedAt,lineEdited.updatedAt);
   t.diagnostic('XP_DRAFT_LINE_READBACK_NATIVE_PASS');
    const lineOnlyHeader=await db.purchaseOrder.findUniqueOrThrow({where:{id}});
    assert.deepEqual(lineOnlyHeader,{...priorHeader,updatedAt:new Date(lineEdited.updatedAt)});
    const headerEdit={...key(),expectedUpdatedAt:lineEdited.updatedAt,header:{remarks:'Synthetic header readback',deliveryContact:null}};
    const headerEdited=await call<{id:string;updatedAt:string}>(buyer,path,'PATCH',headerEdit);
    assert.ok(headerEdited.updatedAt>lineEdited.updatedAt);
    const persistedHeader=await db.purchaseOrder.findUniqueOrThrow({where:{id}});
    assert.deepEqual(persistedHeader,{...lineOnlyHeader,...headerEdit.header,updatedAt:new Date(headerEdited.updatedAt)});
    assert.deepEqual(await db.purchaseOrderLine.findMany({where:{purchaseOrderId:id},orderBy:{lineNo:'asc'}}),observedLines);
    assert.equal((await operationRows(headerEdit.requestKey)).length,1);
    t.diagnostic('XP_DRAFT_HEADER_READBACK_NATIVE_PASS');
  }
  const approve=async(expectedQuantities=[2,18])=>{
   order=await call<Order>(buyer,path);
   assert.deepEqual(order.lines.map(line=>Number(line.quantity)).sort((x,y)=>x-y),expectedQuantities);
   const submitCommand={...key(),expectedUpdatedAt:order.updatedAt,workflowCode:f.poWorkflow.workflowCode};
   await call(buyer,path+'/submit','POST',submitCommand);
   if(procurementOnly){
    const submitted=await db.purchaseOrder.findUniqueOrThrow({where:{id},include:{approvalInstance:true}});
    assert.equal(submitted.companyId,company.id);assert.equal(submitted.submittedByUserId,buyer.user.id);
    assert.ok(submitted.submittedAt);assert.equal(submitted.approvalInstanceId,submitted.approvalInstance?.id);
    assert.equal(submitted.approvalInstance?.companyId,company.id);assert.equal(submitted.approvalInstance?.entityType,'PURCHASE_ORDER');
    assert.equal(submitted.approvalInstance?.entityId,id);assert.equal(submitted.approvalInstance?.approvalState,'SUBMITTED');
    assert.equal(submitted.approvalInstance?.completedAt,null);assert.equal((await operationRows(submitCommand.requestKey)).length,1);
    t.diagnostic('XP_FRESH_SUBMISSION_READBACK_NATIVE_PASS');
   }
   if(runtimeUrl)await call(buyer,path+'/decision','POST',{action:'APPROVE'},403);
   const decision=await call<{approvalState:string}>(buyerChecker,path+'/decision','POST',{action:'APPROVE'});
   assert.equal(decision.approvalState,'APPROVED');
   if(procurementOnly){
    const before=await operationRows(submitCommand.requestKey);assert.equal(before.length,1);
    assert.equal(before[0]!.purchaseOrderId,id);assert.equal(before[0]!.action,'SUBMIT');
    assert.equal((await call<Saved>(buyer,path+'/submit','POST',submitCommand)).id,id);
    await call(buyer,path+'/submit','POST',{...submitCommand,workflowCode:'Changed replay'},403);
    assert.deepEqual(await operationRows(submitCommand.requestKey),before);
   }
  };
  await approve();
  if(procurementOnly){
   const runtime=app.get(PrismaService),access=app.get(ProjectAccessService);
   const authority=await f.sessions.resolve(buyerChecker.session.sessionToken);assert.ok(authority);
   await withXpAuthorityRead(runtime,authority,async context=>{
    const {tx,auth}=context;
    const check=async(client:typeof tx,ids:readonly string[])=>{
     assert.equal(client,tx);
     const scope=await access.scopeWhere(auth,tx);
     const rows=await tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true,id:{in:[...ids]}}]},select:{id:true}});
     return JSON.stringify(rows.map(r=>r.id).sort())===JSON.stringify(ids);
    };
    const projects=await discoverXpBudgetScope(context,id,check);
    assert.deepEqual(projects,[project.id,second.id].sort());
    const po=await tx.purchaseOrder.findFirstOrThrow({where:{id,companyId:auth.companyId},select:{approvalInstanceId:true}});
    assert.ok(po.approvalInstanceId);
    const proof=await assertXpBudgetTerminalApprovals(tx,auth.companyId,[{entityType:'PURCHASE_ORDER',entityId:id,approvalInstanceId:po.approvalInstanceId}]);
    assert.deepEqual(proof.verifiedApprovalIds,[po.approvalInstanceId]);
    await assert.rejects(assertXpBudgetTerminalApprovals(tx,auth.companyId,[{entityType:'PURCHASE_ORDER',entityId:randomUUID(),approvalInstanceId:po.approvalInstanceId}]),/HOLD/);
   });
   t.diagnostic('XP_BUDGET_SCOPE_APPROVAL_NATIVE_PASS (restricted source scope and persisted terminal PO action; no budget authorization)');
  }
  const browserActor=async(actor:Actor,journey:Record<string,unknown>)=>{
   const effective=await f.sessions.resolve(actor.session.sessionToken);assert.ok(effective);
   await runBrowser({api:base,actor:{userId:effective.userId,companyId:effective.companyId,permissions:effective.permissions,roleCodes:effective.roleCodes},
    sessionToken:actor.session.sessionToken,csrfToken:actor.session.csrfToken,...journey});
  };
  if(!signedOnly||procurementOnly){
  const originalId=id,originalPath=path;
  const originalOrder=await db.purchaseOrder.findUniqueOrThrow({where:{id}});
  const dispatch={...key(),kind:'DISPATCH',channel:'EMAIL',recipient:'supplier@example.invalid',evidenceReference:'Synthetic external send'};
  const evidenceBytes='%PDF-1.7\nSynthetic dispatch evidence';
  const attachment=(reference=dispatch.evidenceReference)=>{
   const form=new FormData();
   form.append('metadata',JSON.stringify({...dispatch,evidenceReference:reference,documentTypeId:f.documentType.id}));
   form.append('file',new Blob([evidenceBytes],{type:'application/pdf'}),'sent-proof.pdf');
   return form;
  };
  await call(buyer,path+'/dispatch','POST',dispatch,403);
  const sent=await call<Saved>(jai,path+'/dispatch-with-evidence','POST',attachment());
  assert.equal((await call<Saved>(jai,path+'/dispatch-with-evidence','POST',attachment())).id,sent.id);
  await call(jai,path+'/dispatch-with-evidence','POST',attachment('Changed evidence reference'),403);
  const row=await db.xpPoDispatchEvent.findUniqueOrThrow({where:{id:sent.id}});
  assert.equal(row.purchaseOrderId,originalId);
  assert.equal(row.pdfFileName,approvedPoPdfFilename(originalOrder.poNumber,originalOrder.displayNumber,originalOrder.revisionNo));
  assert.deepEqual(row.projectIds,[project.id,second.id].sort());
  assert.equal(await db.xpPoDispatchAttachment.count({where:{eventId:sent.id}}),1);
  const file=await fetch(base+path+'/dispatch/'+sent.id+'/evidence',{headers:{Cookie:'erp_session='+jai.session.sessionToken}});
  assert.equal(file.status,200);assert.equal(await file.text(),evidenceBytes);
  assert.equal(await db.auditLog.count({where:{companyId:company.id,entityType:'DOCUMENT',action:'DOWNLOAD',
   entityId:(await db.xpPoDispatchAttachment.findUniqueOrThrow({where:{eventId:sent.id}})).documentId}}),1);
  await browserActor(jai,{journey:'pdf',orderId:originalId,pdfName:row.pdfFileName});
  await browserActor(jai,{journey:'evidence',orderId:originalId,eventId:sent.id,expectedEvidence:evidenceBytes});
  assert.equal(await db.auditLog.count({where:{companyId:company.id,entityType:'DOCUMENT',action:'DOWNLOAD',
   entityId:(await db.xpPoDispatchAttachment.findUniqueOrThrow({where:{eventId:sent.id}})).documentId}}),process.env.XP_BROWSER_BIN?2:1);
  const withoutDocumentPermission=await call<Array<{id:string;attachment:unknown}>>(buyer,path+'/dispatch');
  assert.equal(withoutDocumentPermission.find(e=>e.id===sent.id)?.attachment,null);
  order=await call<Order>(buyer,path);
  const revisionCommand={...key(),expectedUpdatedAt:order.updatedAt,reason:'Synthetic successor'};
  const predecessorHeader=procurementOnly?await db.purchaseOrder.findUniqueOrThrow({where:{id}}):null;
  ({id}=await call<Saved>(buyer,path+'/revise','POST',revisionCommand));
  if(predecessorHeader){
   const successor=await db.purchaseOrder.findUniqueOrThrow({where:{id}});
   assert.deepEqual(successor,{...predecessorHeader,id,revisionNo:predecessorHeader.revisionNo+1,
    previousRevisionId:predecessorHeader.id,revisionReason:revisionCommand.reason,createdByUserId:buyer.user.id,
    approvalInstanceId:null,submittedByUserId:null,submittedAt:null,cancelledByUserId:null,cancelledAt:null,cancellationReason:null,
    createdAt:successor.createdAt,updatedAt:successor.updatedAt});
   assert.equal((await operationRows(revisionCommand.requestKey)).length,1);
   t.diagnostic('XP_REVISION_HEADER_READBACK_NATIVE_PASS');
  }
  path=purchase+'/'+id;
  await approve();
  if(procurementOnly){
   const before=await operationRows(revisionCommand.requestKey);assert.equal(before.length,1);
   assert.equal(before[0]!.purchaseOrderId,id);assert.equal(before[0]!.action,'CREATE_REVISION');
   assert.equal((await call<Saved>(buyer,originalPath+'/revise','POST',revisionCommand)).id,id);
   await call(buyer,originalPath+'/revise','POST',{...revisionCommand,reason:'Changed replay'},403);
   assert.deepEqual(await operationRows(revisionCommand.requestKey),before);
   t.diagnostic('XP_LIFECYCLE_RECEIPT_NATIVE_PASS (edit, submitted approval and historical revision exact replay; no duplicate receipt)');
  }
  t.diagnostic('Draft minimum, second Project, approval and revision verified');
  if(!procurementOnly)await probeRestrictedXpRead(db,f,id);
  const ack={...key(),kind:'ACKNOWLEDGMENT',channel:'LINE',recipient:'Synthetic supplier',evidenceReference:'Actual synthetic acknowledgment',acknowledgesEventId:sent.id};
  await call(jai,path+'/dispatch','POST',ack,403);
  await call(jai,originalPath+'/dispatch','POST',{...dispatch,...key()},403);
  const acknowledged=await call<Saved>(jai,originalPath+'/dispatch','POST',ack);
  assert.equal((await call<Saved>(jai,originalPath+'/dispatch','POST',ack)).id,acknowledged.id);
  assert.equal((await db.xpPoDispatchEvent.findUniqueOrThrow({where:{id:acknowledged.id}})).acknowledgesEventId,sent.id);
  assert.equal(await db.xpPoDispatchEvent.count({where:{purchaseOrderId:originalId}}),2);
  assert.equal(await db.xpPoDispatchEvent.count({where:{purchaseOrderId:id}}),0);
  await call(f.viewer,originalPath+'/dispatch','GET',undefined,403);
  await call(f.viewer,originalPath+'/dispatch/'+sent.id+'/evidence','GET',undefined,403);
  t.diagnostic('Manual dispatch, protected bytes, exact replay, historical acknowledgement and revision/scope denials');
  if(!procurementOnly)t.diagnostic('Restricted reader: real SQL login, full-scope read, partial-scope denial, anonymous denial, internal proof write denied and production preflight held');
  if(procurementOnly){
   // No receiving replay: this undelivered approved successor exercises PUR10 under the same actual restricted login.
   const clean=await reviewCancellation(path);
   await call(jai,clean.route+'/finalize','POST',clean.final,403);
   const finalized=await call<Review>(buyerChecker,clean.route+'/finalize','POST',clean.final);
   assert.deepEqual([finalized.status,finalized.version,finalized.poCancelled,finalized.financePosted],['FINALIZED',4,true,false]);
   await call(buyerChecker,clean.route+'/finalize','POST',clean.final,409);
   const persisted=await db.purchaseOrder.findUniqueOrThrow({where:{id}});
   assert.ok(persisted.cancelledAt);assert.equal(persisted.cancelledByUserId,buyerChecker.user.id);
   assert.equal(await db.auditLog.count({where:{companyId:company.id,entityType:'PURCHASE_ORDER_CANCELLATION',entityId:id}}),4);
   assert.equal(await db.goodsReceipt.count({where:{purchaseOrder:{companyId:company.id,poNumber:originalOrder.poNumber}}}),0);
   assert.equal(await db.supplierInvoiceItem.count({where:{purchaseOrderLine:{purchaseOrder:{companyId:company.id,poNumber:originalOrder.poNumber}}}}),0);
   t.diagnostic('Restricted PUR07/PUR10 delta: append-only dispatch, historical acknowledgement, named review and undelivered cancellation; production still held');
   return;
  }
  }
  for(const projectId of [project.id,second.id]){
   await call(f.config,'/inventory/receiving/projects/'+projectId+'/enable','POST',{...key(),reason:'Disposable XP verification'});
  }

  // The owner fixture provisions only synthetic roles. The actual CHECK runs
  // in a separate process with a restricted connection and read-only storage.
  const runSigned=async(actor:Actor,childId:string,command:{requestKey:string;expectedRootVersion:number;reason:string},
    expected:'commit'|'deny',options:{wrongKey?:boolean;csrf?:string;company?:string}={})=>{
   const workerFixture=process.env.XP_TEST_ISOLATED_CHECK_WORKER;
   const env=workerFixture?{
    XP_CHECK_WORKER_ENABLED:'YES',XP_CHECK_SIGNER_UID:String(process.getuid!()),
    XP_CHECK_API_UID:process.getuid!()===65534?'65533':'65534',
    XP_CHECK_KEY_DIRECTORY:resolve(workerFixture,options.wrongKey?'worker-bad-key':'worker-key'),
    XP_CHECK_KEY_ID:process.env.XP_CHECK_KEY_ID!,XP_CHECK_TARGET_ID:process.env.XP_CHECK_TARGET_ID!,
    XP_CHECK_WRITER_ROLE:'xp_fixture_check_writer',XP_CHECK_DOCUMENTS_ROOT:process.env.STORAGE_ROOT!,
    XP_CHECK_STORAGE_DEPLOYMENT_ID:'xp-fixture',XP_CHECK_MAX_DOCUMENT_BYTES:String(25*1024*1024),
    CREDENTIALS_DIRECTORY:resolve(workerFixture,'worker-credentials'),
   }:{NODE_ENV:'test',XP_TEST_SIGNED_CHECK_ONLY:'YES',XP_TEST_IDENTITY:process.env.XP_TEST_IDENTITY!,
    XP_TEST_PODMAN_SERVER_ADDR:process.env.XP_TEST_PODMAN_SERVER_ADDR??'127.0.0.1',
    DATABASE_URL:process.env.XP_TEST_WRITER_DATABASE_URL!,STORAGE_ROOT:process.env.STORAGE_ROOT!,
    XP_CHECK_KEY_FILE:options.wrongKey?process.env.XP_CHECK_BAD_KEY_FILE!:process.env.XP_CHECK_KEY_FILE!,
    XP_CHECK_KEY_ID:process.env.XP_CHECK_KEY_ID!,XP_CHECK_TARGET_ID:process.env.XP_CHECK_TARGET_ID!};
   const script=resolve(__dirname,'../../../../deploy/security/',
    workerFixture?'xp-check-worker.mjs':'xp-signed-check-fixture-worker.mjs');
   const result=await new Promise<{code:number|null;output:string}>((ok,fail)=>{
    const worker=spawn(process.execPath,[script],{env,stdio:['pipe','pipe','ignore']});
    let output='';const timer=setTimeout(()=>worker.kill('SIGKILL'),30000);
    worker.stdout.on('data',chunk=>{output+=String(chunk);if(output.length>2048)worker.kill('SIGKILL');});
    worker.on('error',error=>{clearTimeout(timer);fail(error);});
    worker.stdin.on('error',()=>worker.kill('SIGKILL'));
    worker.on('close',code=>{clearTimeout(timer);ok({code,output:output.trim()});});
    worker.stdin.end(JSON.stringify({companyId:options.company??company.id,sessionToken:actor.session.sessionToken,
     csrfToken:options.csrf??actor.session.csrfToken,childId,command}));
   });
   const prefix=workerFixture?'XP_CHECK_WORKER':'XP_SIGNED_CHECK_WORKER';
   assert.deepEqual(result,expected==='commit'?{code:0,output:prefix+'_COMMITTED'}:
    {code:3,output:prefix+'_DENIED'});
  };
  type Child={id:string;version:number;projectId:string};
  type Root={id:string;version:number;status:string;children:Child[];evidence:Array<{id:string;purpose:string}>};
  const receiptHistory:string[]=[];
  let pendingReversals:string[]=[];
  const receive=async(warehouseId:string,parts:Array<[string,number,string?]>,returnFirst=false,conversion?:{materialId:string;stockUomId:string},deferPosting=false)=>{
   const submittedReceipts:string[]=[];
   const materials=[...new Set(parts.map(([, ,materialId])=>materialId??f.material.id))];
   const physicalLines=materials.map(materialId=>{
    const total=parts.filter(([, ,m])=>(m??f.material.id)===materialId).reduce((sum,[,qty])=>sum+qty,0).toString();
    return {materialId,uomId:f.uom.id,observedQuantity:total,goodQuantity:total};
   });
   const body={...key(),orderId:id,warehouseId,receivedAt:new Date(Date.now()-60000).toISOString(),
    receiverName:'Synthetic Store',reason:'Synthetic physical receipt',physicalLines,
    allocations:parts.map(([projectId,qty,materialId=f.material.id])=>({physicalLineNo:materials.indexOf(materialId)+1,purchaseOrderLineId:order.lines.find(line=>line.projectId===projectId&&line.materialId===materialId)!.id,
     observedQuantity:String(qty),goodQuantity:String(qty),condition:'NORMAL',note:'Synthetic bag count',qualityRequired:false}))};
   const rootId=(await call<Saved>(store,inventory+'/roots','POST',body)).id;
   const captureSnapshot=async()=>({
    root:await db.xpDeliveryRoot.findUniqueOrThrow({where:{id:rootId},include:{lines:{orderBy:{physicalLineNo:'asc'}},children:{orderBy:{projectId:'asc'},include:{lines:{orderBy:{lineNo:'asc'}}}}}}),
    auditCount:await db.auditLog.count({where:{companyId:company.id,entityType:'XP_DELIVERY_ROOT',entityId:rootId,action:'CAPTURE'}})
   });
   const captured=await captureSnapshot();
   assert.deepEqual([captured.root.companyId,captured.root.purchaseOrderId,captured.root.warehouseId,captured.root.createdByUserId,captured.root.status,captured.root.version],
    [company.id,id,warehouseId,store.user.id,'HELD',1]);
   assert.equal(captured.root.receivedAt.toISOString(),body.receivedAt);
   assert.equal(captured.root.poLinkDueAt.getTime()-captured.root.receivedAt.getTime(),48*60*60*1000);
   assert.equal(captured.root.captureRequestKey,body.requestKey);
   assert.deepEqual(captured.root.lines.map(l=>[l.materialId,l.uomId,l.observedQuantity.toFixed(4),l.goodQuantity.toFixed(4)]),
    physicalLines.map(l=>[l.materialId,l.uomId,new Prisma.Decimal(l.observedQuantity).toFixed(4),new Prisma.Decimal(l.goodQuantity).toFixed(4)]));
   const actualAllocations=captured.root.children.flatMap(c=>c.lines.map(l=>{
    assert.equal(c.companyId,company.id);assert.equal(c.xpRootId,rootId);assert.equal(c.purchaseOrderId,id);assert.equal(c.warehouseId,warehouseId);
    assert.equal(c.status,'HELD');assert.equal(c.version,1);
    assert.equal(c.projectId,order.lines.find(p=>p.id===l.purchaseOrderLineId)?.projectId);
    const physical=captured.root.lines.find(p=>p.id===l.xpRootLineId);assert.ok(physical);assert.equal(l.xpRootId,rootId);
    return [l.purchaseOrderLineId,physical.physicalLineNo,l.observedQuantity.toFixed(4),l.goodQuantity.toFixed(4),l.condition,l.note];
   })).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
   assert.deepEqual(actualAllocations,body.allocations.map(l=>[l.purchaseOrderLineId,l.physicalLineNo,new Prisma.Decimal(l.observedQuantity).toFixed(4),new Prisma.Decimal(l.goodQuantity).toFixed(4),l.condition,l.note]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
   assert.equal(captured.auditCount,1);
   assert.equal((await call<Saved>(store,inventory+'/roots','POST',body)).id,rootId);
   assert.deepEqual(await captureSnapshot(),captured);
   t.diagnostic('XP_ROOT_FRESH_CAPTURE_READBACK_NATIVE_PASS');
   const rootPath=inventory+'/roots/'+rootId;
   let root=await call<Root>(store,rootPath);
   assert.equal(root.status,'HELD');
   assert.equal(root.children.length,new Set(parts.map(([p])=>p)).size);
   if(returnFirst){
    const own=root.children.find(c=>c.projectId===project.id),foreign=root.children.find(c=>c.projectId===second.id);
    assert.ok(own&&foreign);
    const ownDto=await call<Record<string,unknown>>(f.viewer,inventory+'/children/'+own.id);
    assert.equal(ownDto.projectId,project.id);
    for(const secret of [rootId,id,foreign.id,second.id])assert.ok(!JSON.stringify(ownDto).includes(secret));
    await call(f.viewer,inventory+'/children/'+foreign.id,'GET',undefined,403);
    await call(f.viewer,inventory+'/projects/'+second.id+'/children','GET',undefined,403);
    await call(f.viewer,rootPath,'GET',undefined,403);
   }
   const missing={...key(),expectedRootVersion:root.version,reason:'Missing evidence must hold'};
   if(signedOnly)await runSigned(jai,root.children[0]!.id,missing,'deny');
   else await call(jai,inventory+'/children/'+root.children[0]!.id+'/check','POST',missing,403);
   for(const purpose of ['DELIVERY_NOTE','RECEIVER_SIGNATURE','CONDITION_PHOTO']){
    const form=new FormData();
    form.append('metadata',JSON.stringify({...key(),expectedVersion:root.version,documentTypeId:f.documentType.id,purpose,
     signatureConfirmed:purpose==='RECEIVER_SIGNATURE',reason:'Synthetic custody evidence'}));
    if(purpose==='CONDITION_PHOTO'){
     const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=','base64');
     form.append('file',new Blob([Uint8Array.from(png)],{type:'image/png'}),'photo.png');
    }else form.append('file',new Blob(['%PDF-1.7\nSynthetic custody evidence'],{type:'application/pdf'}),'proof.pdf');
    await call(store,rootPath+'/evidence','POST',form);
    root=await call<Root>(store,rootPath);
   }
   const evidenceResponse=await fetch(base+rootPath+'/evidence/'+root.evidence.find(e=>e.purpose==='DELIVERY_NOTE')!.id,{headers:{Cookie:'erp_session='+jai.session.sessionToken}});
   assert.equal(evidenceResponse.status,200);
   assert.match(await evidenceResponse.text(),/^%PDF-1.7/);
   const check=async()=>{
    const command={...key(),expectedRootVersion:root.version,reason:'Independent physical check'};
    if(signedOnly){
     const childId=root.children[0]!.id;
     const snapshot=async()=>({root:await db.xpDeliveryRoot.findUniqueOrThrow({where:{id:rootId},select:{version:true,status:true}}),
      children:await db.receivingDelivery.findMany({where:{xpRootId:rootId},orderBy:{id:'asc'},select:{id:true,version:true,status:true,checkedByUserId:true,checkedAt:true}}),
      checks:await db.xpRootCheck.count({where:{rootId}}),origins:await db.xpReceivingCheckOrigin.count(),
      bindings:await db.xpChildVerifiedBinding.count({where:{rootId}}),events:await db.receivingDeliveryEvent.count(),
      audits:await db.auditLog.count()});
     const before=await snapshot();
     await runSigned(jai,childId,command,'deny',{csrf:'A'.repeat(43)});
     await runSigned(store,childId,command,'deny');
     await runSigned(jai,childId,command,'deny',{wrongKey:true});
     if(process.env.XP_TEST_ISOLATED_CHECK_WORKER){
      await db.$executeRaw`GRANT UPDATE (display_name) ON public.users TO xp_fixture_check_writer`;
      try{await runSigned(jai,childId,command,'deny');}
      finally{await db.$executeRaw`REVOKE UPDATE (display_name) ON public.users FROM xp_fixture_check_writer`;}
     }
     // Departure cutoff: the right token and CSRF cannot sign once the confirmed end has passed, although the
     // stored session expiry was never shortened (the owner fixture writes no session row).
     const leaving=await db.hrDeparture.create({data:{id:randomUUID(),companyId:company.id,employeeId:jai.employee.id,
      endsAt:new Date(Date.now()-1000),reason:'Synthetic departure',makerUserId:pm.user.id}});
     await db.hrDeparture.update({where:{id:leaving.id},data:{accessAt:new Date(),accessByUserId:store.user.id,version:2}});
     assert.ok(await db.userSession.count({where:{userId:jai.user.id,revokedAt:null,expiresAt:{gt:new Date()}}}),'Raw late expiry remains');
     await runSigned(jai,childId,command,'deny');
     await db.hrDeparture.update({where:{id:leaving.id},data:{state:'CANCELLED',decidedByUserId:pm.user.id,decidedAt:new Date(),
      note:'Synthetic cancellation',version:3}});
     assert.deepEqual(await snapshot(),before,'Denied signature must roll back root, proof, events and audit');
     await runSigned(jai,childId,command,'commit');
     const committed=await snapshot();
     assert.equal(committed.checks,before.checks+1);assert.equal(committed.origins,before.origins+1);
     assert.equal(committed.bindings,before.bindings+root.children.length);
     await runSigned(jai,childId,command,'commit');
     await runSigned(jai,childId,{...command,reason:'Changed replay'},'deny');
     assert.deepEqual(await snapshot(),committed,'Exact replay must not duplicate proof or history');
    }else await call(jai,inventory+'/children/'+root.children[0]!.id+'/check','POST',command);
    root=await call<Root>(store,rootPath);
    assert.equal(root.status,'CHECKED');
    const stored=await db.xpRootCheck.findFirstOrThrow({where:{rootId,rootVersion:root.version}});
    const origin=await db.xpReceivingCheckOrigin.findUniqueOrThrow({where:{checkId:stored.id}});
    const effective=await f.sessions.resolve(jai.session.sessionToken);assert.ok(effective);
    assert.equal(origin.checkerUserId,jai.user.id);
    assert.equal(origin.originSessionId,jai.session.sessionId);
    assert.deepEqual(origin.roleCodes,[...effective.roleCodes].sort());
    assert.deepEqual(origin.permissionCodes,[...effective.permissions].sort());
    assert.deepEqual(origin.projectIds,[project.id,second.id].sort());
    // Even the disposable trusted owner must not attach an origin to a
    // fabricated ID or reissue a previously committed CHECK in a new tx.
    const before=await db.xpReceivingCheckOrigin.count();
    const rejectOrigin=async(checkId:string,roles:string[],permissions:string[],reason:string)=>{
     await assert.rejects(db.$transaction(async tx=>{
      await tx.$queryRaw`SELECT public.xp_authority_epoch_shared(${company.id}::uuid) AS epoch`;
      await tx.$executeRaw`SELECT public.xp_check_origin_record(
       ${company.id}::uuid,${jai.user.id}::uuid,${jai.session.sessionId}::uuid,
       ${checkId}::uuid,${id}::uuid,${roles}::text[],${permissions}::text[],
       ${[project.id,second.id].sort()}::uuid[])`;
     },{isolationLevel:Prisma.TransactionIsolationLevel.Serializable}),
     error=>error instanceof Prisma.PrismaClientKnownRequestError&&error.code==='P2010'&&
      String(error.meta?.code)==='42501'&&String(error.meta?.message).includes(reason));
    };
    if(returnFirst&&!signedOnly){
     await rejectOrigin(randomUUID(),effective.roleCodes,effective.permissions,'fresh proof required');
     await rejectOrigin(stored.id,effective.roleCodes,effective.permissions,'fresh proof required');
     await rejectOrigin(randomUUID(),[...effective.roleCodes,'FABRICATED_ROLE'],effective.permissions,'authority invalid');
     await rejectOrigin(randomUUID(),effective.roleCodes,[...effective.permissions,'fabricated.permission'],'authority invalid');
     await rejectOrigin(randomUUID(),effective.roleCodes,effective.permissions.filter(p=>p!=='inventory.receiving.check'),'authority invalid');
     assert.equal(await db.xpReceivingCheckOrigin.count(),before);
    }
   };
   await check();
   if(returnFirst){
    const returnCommand={...key(),expectedRootVersion:root.version,reason:'Reconfirm physical evidence'};
    const snapshot=async()=>({
     root:await db.xpDeliveryRoot.findUniqueOrThrow({where:{id:rootId}}),
     children:await db.receivingDelivery.findMany({where:{companyId:company.id,xpRootId:rootId},orderBy:{id:'asc'}}),
     events:await db.receivingDeliveryEvent.findMany({where:{companyId:company.id,deliveryId:{in:root.children.map(c=>c.id)},action:'RETURN'},orderBy:{id:'asc'}}),
     audits:await db.auditLog.findMany({where:{companyId:company.id,entityType:'XP_DELIVERY_ROOT',entityId:rootId,action:'RETURN'},orderBy:{id:'asc'}})
    });
    const beforeReturn=await snapshot();
    assert.deepEqual(await call(jai,rootPath+'/return','POST',returnCommand),{id:rootId});
    const afterReturn=await snapshot();
    assert.deepEqual(afterReturn.root,{...beforeReturn.root,status:'HELD',version:beforeReturn.root.version+1});
    assert.deepEqual(afterReturn.children.map(({updatedAt:_updated,...c})=>c),
     beforeReturn.children.map(({updatedAt:_updated,...c})=>({...c,status:'HELD',version:c.version+1,checkedByUserId:null,checkedAt:null,checkNote:null})));
    assert.equal(afterReturn.events.length,beforeReturn.events.length+beforeReturn.children.length);
    assert.equal(afterReturn.audits.length,beforeReturn.audits.length+1);
    for(const child of afterReturn.children){
     const event=afterReturn.events.find(e=>e.deliveryId===child.id&&e.version===child.version);
     assert.equal(event?.actorUserId,jai.user.id);assert.equal(event?.note,returnCommand.reason);
    }
    assert.deepEqual(await call(jai,rootPath+'/return','POST',returnCommand),{id:rootId});
    await call(jai,rootPath+'/return','POST',{...returnCommand,reason:'Changed replay'},403);
    await call(jai,rootPath+'/return','POST',{...returnCommand,...key()},403);
    assert.deepEqual(await snapshot(),afterReturn,'Exact replay and denied requests must not duplicate receiving transitions');
    t.diagnostic('XP_ROOT_RETURN_READBACK_NATIVE_PASS');
    root=await call<Root>(store,rootPath);
    assert.equal(root.status,'HELD');
    await check();
   }
   for(const child of root.children){
    const receipt=(await call<Saved>(store,inventory+'/receipts','POST',{...key(),childId:child.id,expectedChildVersion:child.version})).id;
    const receiptPath=inventory+'/receipts/'+receipt;
    const expectedParts=parts.filter(([p])=>p===child.projectId);
    const converted=!!conversion&&expectedParts.some(([, ,m])=>(m??f.material.id)===conversion.materialId);
    if(converted){
     await call(store,receiptPath+'/submit','POST',{workflowCode:f.receiptWorkflow.workflowCode},422);
     assert.equal((await db.goodsReceipt.findUniqueOrThrow({where:{id:receipt}})).submittedAt,null);
     assert.equal(await db.materialUomReceiptSourcePin.count({where:{receiptId:receipt}}),0);
     assert.equal(await db.xpGrOriginalUnitPin.count({where:{receiptId:receipt}}),0);
    }
    await call(store,receiptPath+'/submit','POST',{workflowCode:f.receiptWorkflow.workflowCode,...(converted?{conversionBusinessDate:'2026-11-19'}:{})});
    submittedReceipts.push(receipt);
    if(deferPosting)continue;
    if(runtimeUrl)await call(store,receiptPath+'/decision','POST',{action:'APPROVE',postKey:randomUUID()},403);
    const posted=await call<{approvalState:string}>(pm,receiptPath+'/decision','POST',{action:'APPROVE',postKey:randomUUID()});
    assert.equal(posted.approvalState,'APPROVED');
    receiptHistory.push(receipt);
    const row=await db.goodsReceipt.findUniqueOrThrow({where:{id:receipt},include:{items:true}});
    assert.equal(row.projectId,child.projectId);
    assert.equal(row.warehouseId,warehouseId);
    assert.equal(row.items.length,expectedParts.length);
    assert.ok(row.postedAt);
    const effects=await db.stockTransaction.findMany({where:{goodsReceiptId:receipt},include:{materialUomEffectPin:true}});
    assert.equal(effects.length,expectedParts.length);
    for(const [,qty,materialId=f.material.id] of expectedParts){
     const item=row.items.find(i=>i.materialId===materialId);assert.ok(item);
     assert.equal(item.quantity.toNumber(),qty);assert.equal(item.uomId,f.uom.id);
     const effect=effects.find(e=>e.goodsReceiptItemId===item.id);assert.ok(effect);
     const isConverted=converted&&materialId===conversion?.materialId;
     assert.deepEqual([effect.projectId,effect.warehouseId,effect.uomId,effect.quantity.toNumber()],
      [child.projectId,warehouseId,isConverted?conversion!.stockUomId:f.uom.id,isConverted?qty*20:qty]);
     const source=await db.materialUomReceiptSourcePin.findUnique({where:{receiptItemId:item.id}});
     const original=await db.xpGrOriginalUnitPin.findUnique({where:{receiptItemId:item.id}});
     if(isConverted){assert.ok(source);assert.equal(original,null);assert.ok(effect.materialUomEffectPin);
      assert.equal(source.sourceQuantity.toNumber(),qty);assert.equal(source.stockQuantity.toNumber(),qty*20);
      assert.equal(source.stockUomId,conversion!.stockUomId);assert.equal(source.sourceUomId,f.uom.id);
     }else{assert.ok(original);assert.equal(source,null);assert.equal(effect.materialUomEffectPin,null);
      assert.equal(original.sourceQuantity.toNumber(),qty);assert.equal(original.sourceUomId,f.uom.id);
     }
    }
    pendingReversals.push(receipt);
   }
   return submittedReceipts;
  };
  const reversePosted=async()=>{
   for(const receipt of pendingReversals){
    const path=inventory+'/receipts/'+receipt+'/reverse';
    const reversal={reversalKey:randomUUID(),reason:'Synthetic isolated stock reversal'};
    await call(store,path,'POST',reversal);
    await call(store,path,'POST',reversal);
    assert.ok((await db.goodsReceipt.findUniqueOrThrow({where:{id:receipt}})).reversedAt);
    const originals=await db.stockTransaction.findMany({where:{goodsReceiptId:receipt,reversalOfId:null},include:{materialUomEffectPin:true}});
    assert.ok(originals.length>0);
    for(const original of originals){
     const reversals=await db.stockTransaction.findMany({where:{reversalOfId:original.id},include:{materialUomEffectPin:true}});
     assert.deepEqual(reversals.map(effect=>[effect.uomId,effect.quantity.toFixed(4)]),[[original.uomId,original.quantity.negated().toFixed(4)]]);
     const pin=original.materialUomEffectPin,negative=reversals[0]!.materialUomEffectPin;
     if(pin){assert.ok(negative);assert.equal(negative.stockQuantity.toFixed(4),pin.stockQuantity.toFixed(4));assert.equal(negative.numerator.toString(),pin.numerator.toString());}
     else assert.equal(negative,null);
    }
   }
   pendingReversals=[];
  };
  type Allocation={quantity:string;receivedQuantity:string;remainingReceiptQuantity:string};
  const allocation=async(projectId:string)=>{
   const rows=await call<{items:Allocation[]}>(buyer,'/xp/procurement/projects/'+projectId+'/current-allocations');
   assert.equal(rows.items.length,1);
   return rows.items[0]!;
  };
  await receive(central.id,[[project.id,18],[second.id,2]],true);
  await reversePosted();
  t.diagnostic('Central capture, missing evidence denial, check, return, recheck, GR and reversal verified');
  if(signedOnly&&!runtimeUrl){
   assert.equal(receiptHistory.length,2);
   assert.equal(await db.xpRootCheck.count(),2);
   assert.equal(await db.xpReceivingCheckOrigin.count(),2);
   t.diagnostic('XP_SIGNED_CHECK_RESTRICTED_NATIVE_PASS');
   return;
  }
  await receive(f.warehouse.id,[[project.id,18]]);
  await receive(otherSite.id,[[second.id,2]]);
  await reversePosted();
  t.diagnostic('Direct split posted stock in the two designated site warehouses and reversed');
  await receive(f.warehouse.id,[[project.id,10]]);
  let partial=await allocation(project.id);
  assert.deepEqual([partial.quantity,partial.receivedQuantity,partial.remainingReceiptQuantity],['18.0000','10.0000','8.0000']);
  const buyerSession=await f.sessions.resolve(buyer.session.sessionToken);
  assert.ok(buyerSession);
  await runBrowser({api:base,actor:{userId:buyerSession.userId,companyId:buyerSession.companyId,
   permissions:buyerSession.permissions,roleCodes:buyerSession.roleCodes},
   sessionToken:buyer.session.sessionToken,projectCode:project.projectCode});
  order=await call<Order>(buyer,path);
  ({id}=await call<Saved>(buyer,path+'/revise','POST',{...key(),expectedUpdatedAt:order.updatedAt,reason:'Synthetic successor after partial delivery'}));
  path=purchase+'/'+id;
  await approve();
  partial=await allocation(project.id);
  assert.deepEqual([partial.receivedQuantity,partial.remainingReceiptQuantity],['10.0000','8.0000']);
  const full=await call<Order>(buyer,path);
  const own=full.lines.find(l=>l.projectId===project.id);assert.ok(own);
  assert.deepEqual([own.projectCode,own.receivedQuantity,own.remainingReceiptQuantity],[project.projectCode,'10.0000','8.0000']);
  const other=full.lines.find(l=>l.projectId===second.id);assert.ok(other);
  assert.deepEqual([other.projectCode,other.receivedQuantity,other.remainingReceiptQuantity],[second.projectCode,'0.0000','2.0000']);
  await receive(f.warehouse.id,[[project.id,8]]);
  partial=await allocation(project.id);
  assert.deepEqual([partial.receivedQuantity,partial.remainingReceiptQuantity],['18.0000','0.0000']);
  await reversePosted();
  assert.equal((await allocation(project.id)).remainingReceiptQuantity,'18.0000');
  t.diagnostic('Partial 10+8 deliveries reconciled against the same commitment and reversed');
  assert.equal(receiptHistory.length,6);
  if(runtimeUrl){
   assert.equal(await db.xpReceivingCheckOrigin.count(),await db.xpRootCheck.count());
   t.diagnostic('Restricted API login handled PO and receiving writes. CHECK used its separate restricted writer.');
   return;
  }

  // Two independent physical deliveries can both be held and checked.
  // Only final stock posting consumes PO capacity; the losing approval
  // must leave no approval action, audit or stock effect behind.
  const first=(await receive(f.warehouse.id,[[project.id,10]],false,undefined,true))[0]!;
  const secondReceipt=(await receive(f.warehouse.id,[[project.id,10]],false,undefined,true))[0]!;
  assert.notEqual(first,secondReceipt);
  const candidates=[first,secondReceipt].map(receipt=>({receipt,command:{action:'APPROVE',postKey:randomUUID()}}));
  const decideRaw=async(candidate:typeof candidates[number])=>{
   const response=await fetch(base+inventory+'/receipts/'+candidate.receipt+'/decision',{method:'POST',
    headers:{Cookie:'erp_session='+pm.session.sessionToken,'x-csrf-token':pm.session.csrfToken,'Content-Type':'application/json'},
    body:JSON.stringify(candidate.command)});
   return {status:response.status,payload:await response.json() as {code?:string;data?:{approvalState:string}}};
  };
  const results=await Promise.all(candidates.map(decideRaw));
  assert.equal(results.filter(r=>r.status===201).length,1,JSON.stringify(results));
  const winner=candidates[results.findIndex(r=>r.status===201)]!,loser=candidates[results.findIndex(r=>r.status!==201)]!;
  assert.equal(results.find(r=>r.status!==201)?.status,409);
  const refused=await decideRaw(loser);
  assert.equal(refused.status,409);assert.equal(refused.payload.code,'RECEIPT_OVER_PO_QUANTITY');
  const unposted=await db.goodsReceipt.findUniqueOrThrow({where:{id:loser.receipt},include:{approvalInstance:{include:{actions:true}}}});
  assert.equal(unposted.postedAt,null);
  assert.equal(unposted.approvalInstance?.approvalState,'SUBMITTED');
  assert.equal(unposted.approvalInstance?.actions.length,0);
  assert.equal(await db.stockTransaction.count({where:{goodsReceiptId:loser.receipt}}),0);
  assert.equal(await db.auditLog.count({where:{companyId:company.id,entityId:loser.receipt,action:'APPROVE_POST'}}),0);
  assert.equal((await allocation(project.id)).receivedQuantity,'10.0000');
  pendingReversals.push(winner.receipt);await reversePosted();
  assert.equal((await allocation(project.id)).remainingReceiptQuantity,'18.0000');
  const afterReverse=await decideRaw(loser);
  assert.equal(afterReverse.status,201);assert.equal(afterReverse.payload.data?.approvalState,'APPROVED');
  const replay=await decideRaw(loser);assert.equal(replay.status,201);
  assert.equal(await db.stockTransaction.count({where:{goodsReceiptId:loser.receipt,reversalOfId:null}}),1);
  pendingReversals.push(loser.receipt);await reversePosted();
  assert.equal((await allocation(project.id)).remainingReceiptQuantity,'18.0000');
  t.diagnostic('Concurrent same-award posting: one winner, cumulative overreceipt rollback, exact retry and reversal restores capacity');

  // DEC-050: one admitted XP receipt contains both converted and original-unit items.
  // Prepare a new synthetic award family; leave the previously proven order intact.
  const legacy=f.secondaryMaterial;assert.ok(legacy);
  const freshMaterial=await db.material.create({data:{companyId:company.id,materialCode:'XP-CONVERTED',materialName:'Synthetic convertible material',defaultUomId:f.uom.id}});
  const convertedAward=await awardFor(db,f,project.id,3,freshMaterial.id),legacyAward=await awardFor(db,f,project.id,2,legacy.id),
   otherAward=await awardFor(db,f,second.id,1,legacy.id);
  ({id}=await call<Saved>(buyer,purchase,'POST',{...key(),awardIds:[convertedAward.id,legacyAward.id,otherAward.id],remarks:'Synthetic mixed UOM'}));
  path=purchase+'/'+id;order=await call<Order>(buyer,path);
  await call(buyer,path,'PATCH',{...key(),expectedUpdatedAt:order.updatedAt,header:{discountAmount:'0',freightAmount:'0',additionalChargeAmount:'0',vatRatePercent:'7'}});
  await approve([1,2,3]);order=await call<Order>(buyer,path);
  const rights=await db.permission.findMany({where:{permissionCode:{in:['master.material.view','master.material.manage','master.material.conversion.manage']}}});
  assert.equal(rights.length,3);
  await db.rolePermission.createMany({data:rights.map(p=>({roleId:f.config.role.id,permissionId:p.id})),skipDuplicates:true});
  const maintainer=await f.sessions.resolve(f.config.session.sessionToken);assert.ok(maintainer);
  const defs=app.get(MaterialUomService);
  const stockUnit=await db.unitOfMeasure.create({data:{companyId:company.id,uomCode:'XP-STOCK',uomName:'Synthetic canonical pieces',decimalPlaces:0}});
  await defs.prepare({auth:maintainer},freshMaterial.id,{...key(),stockUomId:stockUnit.id,reason:'Synthetic stock basis'});
  await defs.revise({auth:maintainer},freshMaterial.id,{...key(),expectedVersion:1,sourceUomId:f.uom.id,effectiveFrom:'2026-01-01',numerator:'20',denominator:'1',reason:'Synthetic initial ratio'});
  await call(f.config,'/master-data/material-conversions/'+freshMaterial.id+'/activation','POST',{...key(),expectedVersion:2,reason:'Disposable-only stock conversion'});
  await receive(f.warehouse.id,[[project.id,3,freshMaterial.id],[project.id,2,legacy.id]],false,{materialId:freshMaterial.id,stockUomId:stockUnit.id});
  const mixedReceipt=pendingReversals[0]!;
  assert.equal(await db.materialUomReceiptSourcePin.count({where:{receiptId:mixedReceipt}}),1);
  assert.equal(await db.xpGrOriginalUnitPin.count({where:{receiptId:mixedReceipt}}),1);
  await defs.revise({auth:maintainer},freshMaterial.id,{...key(),expectedVersion:2,sourceUomId:f.uom.id,effectiveFrom:'2026-01-01',numerator:'24',denominator:'1',reason:'Synthetic subsequent ratio'});
  await reversePosted();
  assert.equal((await db.materialUomReceiptSourcePin.findFirstOrThrow({where:{receiptId:mixedReceipt}})).stockQuantity.toNumber(),60);
  assert.equal(receiptHistory.length,7);
  t.diagnostic('Mixed activated/original-unit receipt, explicit date denial, frozen pins, stock conversion and reversal after factor revision verified');

  type Review={status:string;version:number;expectedPreviousEventId:string;poCancelled:boolean;financePosted:boolean};
  async function reviewCancellation(orderPath:string){
   const route=orderPath+'/cancellation-case';
   const before=await call<{case:unknown;allowedActions:string[];canRequestFinalization:boolean}>(jai,route);assert.equal(before.case,null);
   assert.deepEqual(before.allowedActions,['PROPOSE']);assert.equal(before.canRequestFinalization,false);
   const propose={action:'PROPOSE',expectedVersion:0,expectedPreviousEventId:null,note:'Synthetic cancellation request'};
   const proposal=await call<Review>(jai,route+'/events','POST',propose);
   assert.deepEqual([proposal.status,proposal.version,proposal.poCancelled,proposal.financePosted],['PM_PENDING',1,false,false]);
   await call(jai,route+'/events','POST',propose,409);
   const forward={action:'PM_FORWARD',expectedVersion:proposal.version,expectedPreviousEventId:proposal.expectedPreviousEventId,note:'Synthetic PM review'};
   await call(jai,route+'/events','POST',forward,409);
   const pmRead=await call<{allowedActions:string[]}>(pm,route);
   assert.deepEqual(pmRead.allowedActions,['PM_FORWARD','PM_RETURN']);
   const makerRead=await call<{allowedActions:string[]}>(jai,route);assert.deepEqual(makerRead.allowedActions,[]);
   const forwarded=await call<Review>(pm,route+'/events','POST',forward);
   assert.equal(forwarded.status,'BEN_PENDING');
   assert.deepEqual((await call<{allowedActions:string[]}>(buyerChecker,route)).allowedActions,['BEN_APPROVE','BEN_REJECT']);
   const decision=await call<Review>(buyerChecker,route+'/events','POST',{action:'BEN_APPROVE',expectedVersion:forwarded.version,
    expectedPreviousEventId:forwarded.expectedPreviousEventId,note:'Synthetic Ben review'});
   assert.deepEqual([decision.status,decision.version,decision.poCancelled],['BEN_APPROVED',3,false]);
   assert.equal((await call<{canRequestFinalization:boolean}>(buyerChecker,route)).canRequestFinalization,true);
   assert.equal((await call<{canRequestFinalization:boolean}>(jai,route)).canRequestFinalization,false);
   assert.equal((await db.purchaseOrder.findUniqueOrThrow({where:{id:orderPath.split('/').at(-1)!}})).cancelledAt,null);
   return {route,final:{expectedVersion:decision.version,expectedPreviousEventId:decision.expectedPreviousEventId,
    supplierAgreementEvidence:'Synthetic supplier consent record',supplierAgreed:true,noDepositOrPenalty:true,noDeliveryOrInvoice:true}};
  }
  // A reversed receipt still constitutes delivery history and needs exception handling.
  const blocked=await reviewCancellation(path);
  await call(buyerChecker,blocked.route+'/finalize','POST',blocked.final,409);
  assert.equal((await db.purchaseOrder.findUniqueOrThrow({where:{id}})).cancelledAt,null);
  const cleanA=await awardFor(db,f,project.id,4),cleanB=await awardFor(db,f,second.id,1);
  ({id}=await call<Saved>(buyer,purchase,'POST',{...key(),awardIds:[cleanA.id,cleanB.id],remarks:'Synthetic undelivered cancellation'}));
  path=purchase+'/'+id;order=await call<Order>(buyer,path);
  await call(buyer,path,'PATCH',{...key(),expectedUpdatedAt:order.updatedAt,header:{discountAmount:'0',freightAmount:'0',additionalChargeAmount:'0',vatRatePercent:'7'}});
  await approve([1,4]);
  const clean=await reviewCancellation(path);
  await call(jai,clean.route+'/finalize','POST',clean.final,403);
  const finalized=await call<Review>(buyerChecker,clean.route+'/finalize','POST',clean.final);
  assert.deepEqual([finalized.status,finalized.version,finalized.poCancelled,finalized.financePosted],['FINALIZED',4,true,false]);
  await call(buyerChecker,clean.route+'/finalize','POST',clean.final,409);
  const persisted=await db.purchaseOrder.findUniqueOrThrow({where:{id}});
  assert.ok(persisted.cancelledAt);assert.equal(persisted.cancelledByUserId,buyerChecker.user.id);
  const readback=await call<{case:{status:string;version:number};allowedActions:string[];canRequestFinalization:boolean}>(buyerChecker,clean.route);
  assert.deepEqual(readback.allowedActions,[]);assert.equal(readback.canRequestFinalization,false);
  assert.deepEqual([readback.case.status,readback.case.version],['FINALIZED',4]);
  assert.equal(await db.auditLog.count({where:{companyId:company.id,entityType:'PURCHASE_ORDER_CANCELLATION',entityId:id}}),4);
  assert.equal(await db.goodsReceipt.count({where:{purchaseOrderId:id}}),0);
  assert.equal(await db.supplierInvoiceItem.count({where:{purchaseOrderLine:{purchaseOrderId:id}}}),0);
  await browserActor(buyerChecker,{journey:'cancellation',orderId:id,expectedStatus:'Cancelled'});
  // Return and rejection are terminal review outcomes, not implicit cancellation.
  for(const action of ['PM_RETURN','BEN_REJECT'] as const){
   const sourceA=await awardFor(db,f,project.id,2),sourceB=await awardFor(db,f,second.id,1);
   ({id}=await call<Saved>(buyer,purchase,'POST',{...key(),awardIds:[sourceA.id,sourceB.id],remarks:'Synthetic '+action}));
   path=purchase+'/'+id;order=await call<Order>(buyer,path);
   await call(buyer,path,'PATCH',{...key(),expectedUpdatedAt:order.updatedAt,header:{discountAmount:'0',freightAmount:'0',additionalChargeAmount:'0',vatRatePercent:'7'}});
   await approve([1,2]);
   const route=path+'/cancellation-case';
   let prior=await call<Review>(jai,route+'/events','POST',{action:'PROPOSE',expectedVersion:0,expectedPreviousEventId:null,note:'Synthetic proposal'});
   const reviewer=action==='PM_RETURN'?pm:buyerChecker;
   if(action==='BEN_REJECT')prior=await call<Review>(pm,route+'/events','POST',{action:'PM_FORWARD',expectedVersion:prior.version,expectedPreviousEventId:prior.expectedPreviousEventId,note:'Synthetic PM forward'});
   const expectedStatus=action==='PM_RETURN'?'RETURNED':'REJECTED';
   if(process.env.XP_BROWSER_BIN){
    await browserActor(reviewer,{journey:'cancellation',orderId:id,action,expectedStatus:action==='PM_RETURN'?'Returned':'Rejected'});
   }else{
    await call<Review>(reviewer,route+'/events','POST',{action,expectedVersion:prior.version,expectedPreviousEventId:prior.expectedPreviousEventId,note:'Synthetic terminal review'});
   }
   const read=await call<{case:{status:string;version:number};allowedActions:string[];canRequestFinalization:boolean}>(reviewer,route);
   assert.equal(read.case.status,expectedStatus);assert.equal(read.case.version,prior.version+1);
   assert.deepEqual(read.allowedActions,[]);assert.equal(read.canRequestFinalization,false);
   assert.equal((await db.purchaseOrder.findUniqueOrThrow({where:{id}})).cancelledAt,null);
   assert.equal(await db.auditLog.count({where:{companyId:company.id,entityType:'PURCHASE_ORDER_CANCELLATION',entityId:id}}),prior.version+1);
  }
  t.diagnostic('PUR10 independent actors, stale/self review denied, historical delivery block, clean final cancellation once and terminal return/rejection without Finance posting');
 }finally{
  try{await app?.close();}finally{await db.$disconnect();}
 }
});
