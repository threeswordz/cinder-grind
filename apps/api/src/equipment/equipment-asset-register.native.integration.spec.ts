import 'reflect-metadata';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {NestFactory} from '@nestjs/core';
import {AppModule} from '../app.module';
import {SessionService} from '../auth/session.service';
import {ProblemDetailsFilter} from '../common/problem-details.filter';
import {securityHeadersMiddleware} from '../common/security-headers';
import {PrismaService} from '../prisma/prisma.service';
import {EquipmentService} from './equipment.service';
import {EquipmentAssetRegisterService} from './equipment-asset-register.service';
import {ForbiddenException} from '@nestjs/common';
import {EquipmentCustodyService} from './equipment-custody.service';
import {ProjectAccessService} from '../projects/project-access.service';
import {saveCurrentSyntheticAssetDraftSeries,recoverCurrentSyntheticAssetDraftSeries} from '../accounting/acc06-fenced-draft';
import type {reconcileReviewedDraftCorrection} from '../accounting/reviewed-journal-draft-correction';
import {readSyntheticAssetPeriodSources} from '../accounting/acc06-canonical-read-adapter';

import {assertAssetFixtureEnvironment,assertAssetFixtureIdentity,type AssetFixtureIdentity} from './equipment-asset-register-native-admission';

assertAssetFixtureEnvironment(process.env);
async function assertFreshFixture(db:PrismaService){
 const rows=await db.$queryRaw<AssetFixtureIdentity[]>`
  SELECT current_database()::text AS database, current_setting('server_version_num') AS version,
   pg_has_role(session_user,c.relowner,'MEMBER') AS owner,
   (current_user=session_user) AS "sameRole",
   current_setting('session_replication_role') AS replication,
   EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid
    AND t.tgname='xp_authority_runtime_guard' AND NOT t.tgisinternal
    AND t.tgenabled IN ('O','A')
    AND t.tgfoid='public.xp_authority_runtime_guard()'::regprocedure) AS "guardEnabled",
   (SELECT count(*)::int FROM public.companies) AS companies,
   (SELECT count(*)::int FROM public.users) AS users
  FROM pg_class c WHERE c.oid='public.user_roles'::regclass`;
 assertAssetFixtureIdentity(rows);
}
test('JAI-ASSET native HTTP acquisition history, canonical CG identity, custody and live scope',async()=>{
 // Verify actual identity and zero business population before app startup.
 const probe=new PrismaService();
 try{await assertFreshFixture(probe);}finally{await probe.$disconnect();}
 const prior=process.env.STORAGE_ROOT,storage=await mkdtemp(join(tmpdir(),'jai-asset-'));
 process.env.STORAGE_ROOT=storage;
 const app=await NestFactory.create(AppModule,{logger:false});
 app.setGlobalPrefix('api/v1');app.use(securityHeadersMiddleware(false));app.useGlobalFilters(new ProblemDetailsFilter());
 try{
  await app.listen(0,'127.0.0.1');
  const db=app.get(PrismaService),sessions=app.get(SessionService);
  await assertFreshFixture(db);
  const grants=['equipment.equipment.view','equipment.equipment.manage','equipment.custody.view','equipment.custody.manage','projects.access_all'];
  const ids=new Map<string,string>();
  for(const code of grants){const p=await db.permission.findUniqueOrThrow({where:{permissionCode:code}});ids.set(code,p.id);}
  console.log('JAI_ASSET_CI_OWNER_DISPOSABLE_IDENTITY_PASS');
  const key=randomUUID().slice(0,8);
  const company=await db.company.create({data:{companyCode:'JA-'+key,companyName:'Disposable asset'}});
  const foreign=await db.company.create({data:{companyCode:'JAF-'+key,companyName:'Foreign asset'}});
  const customer=await db.customer.create({data:{companyId:company.id,customerCode:'C-'+key,customerName:'Customer'}});
  const fc=await db.customer.create({data:{companyId:foreign.id,customerCode:'C-'+key,customerName:'Foreign customer'}});
  const fields={contractValue:'1000',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2027-12-31')};
  async function project(code:string,c=company.id,customerId=customer.id){
   return db.project.create({data:{companyId:c,customerId,projectCode:code+'-'+key,projectName:code,...fields}});
  }
  const a=await project('A'),b=await project('B'),f=await project('F',foreign.id,fc.id);
  async function actor(label:string,roleCode:string,codes:string[],projects:string[],c=company.id){
   const employee=await db.employee.create({data:{companyId:c,employeeCode:label+'-'+key,employeeName:label}});
   const user=await db.user.create({data:{companyId:c,employeeId:employee.id,email:label+'-'+key+'@example.invalid',displayName:label,passwordHash:'no-login'}});
   const role=await db.role.upsert({where:{companyId_roleCode:{companyId:c,roleCode}},update:{},create:{companyId:c,roleCode,roleName:roleCode}});
   await db.rolePermission.createMany({data:codes.map(code=>({roleId:role.id,permissionId:ids.get(code)!})),skipDuplicates:true});
   await db.userRole.create({data:{companyId:c,userId:user.id,roleId:role.id}});
   await db.projectMember.createMany({data:projects.map(projectId=>({projectId,employeeId:employee.id,projectRole:roleCode}))});
   const session=await sessions.create(user),auth=await sessions.resolve(session.sessionToken);assert.ok(auth);
   return {employee,user,role,session,auth};
  }
  const jai=await actor('Jai','PROCUREMENT_OFFICER',grants.slice(0,3),[a.id]);
  const nancy=await actor('Nancy','FINANCE_MANAGER',['equipment.equipment.view'],[a.id]);
  const store=await actor('Store','STOREKEEPER',grants.slice(0,4),[a.id]);
  const other=await actor('Outside','PROCUREMENT_OFFICER',grants.slice(0,3),[b.id]);
  const foreignActor=await actor('Foreign','PROCUREMENT_OFFICER',grants,[f.id],foreign.id);
  const equipment=app.get(EquipmentService),custody=app.get(EquipmentCustodyService);
  const type=await equipment.createType({auth:jai.auth},{equipmentTypeCode:'T',equipmentTypeName:'Tools'});
  const tool=await equipment.createEquipment({auth:jai.auth},{equipmentTypeId:type.id,equipmentCode:'CG00001',equipmentName:'Tool',operationalStatus:'AVAILABLE'});
  const unassigned=await equipment.createEquipment({auth:jai.auth},{equipmentTypeId:type.id,equipmentCode:'CG00002',equipmentName:'Central tool',operationalStatus:'AVAILABLE'});
  const issued=new Date(Date.now()-4*86400000);issued.setUTCHours(0,0,0,0);
  const due=new Date(issued.getTime()+10*86400000);
  await equipment.assign({auth:jai.auth},tool.id,{projectId:a.id,assignedFrom:issued});
  const loan=await custody.checkout({auth:store.auth},{equipmentId:tool.id,projectId:a.id,borrowerEmployeeId:store.employee.id,
    siteLabel:'Block A',issuedOn:issued,dueOn:due,conditionOut:'Good'});
  const path=(id:string)=>(app.getUrl().then(x=>x+'/api/v1/equipment/register/'+id+'/asset'));
  async function req(who:typeof jai,method:'GET'|'POST',id:string,input?:unknown){
   const response=await fetch(await path(id),{method,headers:{Cookie:'erp_session='+who.session.sessionToken,
    ...(method==='POST'?{'Content-Type':'application/json','x-csrf-token':who.session.csrfToken}:{})},
    ...(method==='POST'?{body:JSON.stringify(input)}:{})});
   return {status:response.status,raw:await response.json() as any};
  }
  const initial={expectedVersionId:null,purchaseDate:'2026-01-01',acquisitionValueTHB:'1250.25',evidenceReference:'Synthetic supplier invoice reference',recordedBaseLocation:'Main store',reason:'Initial source record'};
  assert.equal((await req(jai,'GET',unassigned.id)).status,403);
  assert.equal((await req(other,'GET',tool.id)).status,403);
  assert.equal((await req(foreignActor,'GET',tool.id)).status,404);
  assert.equal((await req(store,'GET',tool.id)).status,403);
  assert.equal((await req(nancy,'POST',tool.id,initial)).status,403);
  assert.equal((await req(jai,'POST',tool.id,{...initial,acquisitionValueTHB:'-1'})).status,422);
  const stockBefore=await db.stockTransaction.count({where:{companyId:company.id}});
  const apBefore=await db.supplierInvoice.count({where:{companyId:company.id}});
  const first=await req(jai,'POST',tool.id,initial);
  assert.equal(first.status,201,JSON.stringify(first.raw));
  const id=first.raw.data.id;
  const read=await req(jai,'GET',tool.id);assert.equal(read.status,200,JSON.stringify(read.raw));
  assert.equal(read.raw.data.current.acquisitionValueTHB,'1250.25');
  assert.equal(read.raw.data.currentProject.id,a.id);
  assert.equal(read.raw.data.currentCustody.borrowerName,'Store');
  assert.equal(read.raw.data.currentCustody.siteLabel,'Block A');
  assert.equal((await req(jai,'POST',tool.id,initial)).status,409);
  const updated=await req(jai,'POST',tool.id,{...initial,expectedVersionId:id,purchaseDate:null,acquisitionValueTHB:null,reason:'Unverified source; explicitly unknown'});
  assert.equal(updated.status,201,JSON.stringify(updated.raw));
  const finance=await req(nancy,'GET',tool.id);assert.equal(finance.status,200,JSON.stringify(finance.raw));
  assert.equal(finance.raw.data.current.acquisitionValueTHB,null);
  assert.equal(finance.raw.data.current.purchaseDate,null);
  assert.equal(finance.raw.data.history[1].acquisitionValueTHB,'1250.25');
  assert.equal(finance.raw.data.canEdit,false);
  assert.equal(finance.raw.data.custodyVisible,false);
  assert.equal(finance.raw.data.currentCustody,null);
  await assert.rejects(db.$executeRawUnsafe('UPDATE equipment_asset_register_versions SET acquisition_value_thb=0 WHERE id=$1::uuid',id));
  await assert.rejects(db.$executeRawUnsafe('DELETE FROM equipment_asset_register_versions WHERE id=$1::uuid',id));
  await assert.rejects(db.equipment.update({where:{id:tool.id},data:{equipmentCode:'CG00099'}}));
  // Two real concurrent authenticated edits using the same predecessor.
  const edits=await Promise.all([
   req(jai,'POST',tool.id,{...initial,expectedVersionId:updated.raw.data.id,reason:'Concurrent edit A'}),
   req(jai,'POST',tool.id,{...initial,expectedVersionId:updated.raw.data.id,reason:'Concurrent edit B'})
  ]);
  assert.deepEqual(edits.map(e=>e.status).sort((a,b)=>a-b),[201,409],JSON.stringify(edits));
  const winner=edits.find(e=>e.status===201)!;
  const loser=edits.find(e=>e.status===409)!;
  assert.ok(['ASSET_REGISTER_STALE_VERSION','ASSET_REGISTER_CONCURRENT_CHANGE'].includes(loser.raw.code),JSON.stringify(loser.raw));
  const afterRace=await req(jai,'GET',tool.id);
  assert.equal(afterRace.status,200);
  assert.equal(afterRace.raw.data.current.id,winner.raw.data.id);
  assert.equal(afterRace.raw.data.current.version,3);
  assert.equal(afterRace.raw.data.current.previousVersionId,updated.raw.data.id);
  assert.equal(afterRace.raw.data.history.length,3);
  assert.equal((await req(jai,'POST',tool.id,{...initial,expectedVersionId:updated.raw.data.id})).status,409);
  const audit=await db.auditLog.findMany({where:{companyId:company.id,entityType:'EQUIPMENT_ASSET_REGISTER',entityId:tool.id}});
  assert.equal(audit.length,3);
  assert.ok(!JSON.stringify(audit).includes('1250.25'));
  assert.equal(await db.stockTransaction.count({where:{companyId:company.id}}),stockBefore);
  assert.equal(await db.supplierInvoice.count({where:{companyId:company.id}}),apBefore);
  // Distinct R14 custody service regression, using the admitted synthetic
  // offline-owner fixture and the previously issued Store authority.
  const custodyBefore=await custody.list(store.auth,a.id,tool.id);
  assert.equal(custodyBefore.length,1);
  assert.equal(custodyBefore[0]?.id,loan.id);
  assert.equal(custodyBefore[0]?.returnedOn,null);
  // R16: actual scoped custody history HTTP, including confidential borrower
  // and location fields, must not be returned to another Company/Project or
  // an actor without custody view. No parent Company or grant mutations.
  const historyUrl=(await app.getUrl())+'/api/v1/equipment/custody?projectId='+a.id;
  for(const suffix of ['', '&equipmentId='+tool.id]){
   const allowed=await fetch(historyUrl+suffix,{headers:{Cookie:'erp_session='+jai.session.sessionToken}});
   assert.equal(allowed.status,200);
   assert.equal(allowed.headers.get('cache-control'),'private, no-store');
   const history=await allowed.json() as {data:{id:string;borrowerName:string;siteLabel:string}[]};
   assert.equal(history.data.length,1);
   assert.equal(history.data[0]?.id,loan.id);
   assert.equal(history.data[0]?.borrowerName,'Store');
   assert.equal(history.data[0]?.siteLabel,'Block A');
   for(const [who,status] of [[nancy,403],[other,403],[foreignActor,404]] as const){
    const deniedResponse=await fetch(historyUrl+suffix,{headers:{Cookie:'erp_session='+who.session.sessionToken}});
    assert.equal(deniedResponse.status,status);
    assert.equal(deniedResponse.headers.get('cache-control'),'private, no-store');
    const body=await deniedResponse.text();
    assert.ok(!body.includes(loan.id)&&!body.includes(store.employee.id)&&!body.includes('Block A'));
    assert.equal((JSON.parse(body) as {data?:unknown}).data,undefined);
   }
  }
  console.log('EQUIPMENT_CUSTODY_COMPANY_SCOPED_HISTORY_CONFIDENTIALITY_PASS');
  const custodyAuditWhere={companyId:company.id,entityType:'EQUIPMENT_CUSTODY',entityId:loan.id};
  const custodyAuditBefore=await db.auditLog.findMany({where:custodyAuditWhere,orderBy:{id:'asc'}});
  const custodyAssignment={companyId:company.id,userId:store.user.id,roleId:store.role.id};
  const malformedCustody=await db.userRole.updateMany({where:custodyAssignment,data:{companyId:foreign.id}});
  assert.equal(malformedCustody.count,1);
  const custodyDenied=(error:unknown)=>error instanceof ForbiddenException &&
   (error.getResponse() as {code?:string}).code==='EQUIPMENT_CUSTODY_DENIED';
  try{
   await assert.rejects(custody.projects(store.auth),custodyDenied);
   await assert.rejects(custody.borrowers(store.auth,a.id,issued),custodyDenied);
   await assert.rejects(custody.list(store.auth,a.id,tool.id),custodyDenied);
   await assert.rejects(custody.checkout({auth:store.auth},{equipmentId:tool.id,projectId:a.id,
    borrowerEmployeeId:store.employee.id,siteLabel:'Denied synthetic retry',issuedOn:issued,dueOn:due,conditionOut:'Good'}),custodyDenied);
   await assert.rejects(custody.returnLoan({auth:store.auth},loan.id,{returnedOn:issued,conditionIn:'Good'}),custodyDenied);
   const custodyUrl=(await app.getUrl())+'/api/v1/equipment/custody';
   const deniedRead=await fetch(custodyUrl+'?projectId='+a.id,{headers:{Cookie:'erp_session='+store.session.sessionToken}});
   assert.equal(deniedRead.status,403);await deniedRead.arrayBuffer();
   const deniedReturn=await fetch(custodyUrl+'/'+loan.id+'/return',{method:'POST',
    headers:{Cookie:'erp_session='+store.session.sessionToken,'Content-Type':'application/json','x-csrf-token':store.session.csrfToken},
    body:JSON.stringify({returnedOn:issued.toISOString().slice(0,10),conditionIn:'Good'})});
   assert.equal(deniedReturn.status,403);await deniedReturn.arrayBuffer();
  }finally{
   const restoredCustody=await db.userRole.updateMany({where:{...custodyAssignment,companyId:foreign.id},data:{companyId:company.id}});
   assert.equal(restoredCustody.count,1);
  }
  assert.deepEqual(await custody.list(store.auth,a.id,tool.id),custodyBefore);
  assert.deepEqual(await db.auditLog.findMany({where:custodyAuditWhere,orderBy:{id:'asc'}}),custodyAuditBefore);
  console.log('EQUIPMENT_CUSTODY_ASSIGNMENT_COMPANY_DENIAL_NO_EFFECTS_PASS');
  // Deterministic scheduling seam: the real scope check succeeds first, then
  // genuine SessionService revocation commits before the service's lock and
  // final authority read. No fabricated session or simulated database role.
  const projectAccess=app.get(ProjectAccessService);
  async function assertLateRevocation(operation:(auth:typeof store.auth)=>Promise<unknown>){
   const session=await sessions.create(store.user);
   const auth=await sessions.resolve(session.sessionToken);assert.ok(auth);
   const original=projectAccess.assertAccess;
   let revoked=false;
   projectAccess.assertAccess=async (...args:Parameters<typeof original>)=>{
    await original.apply(projectAccess,args);
    if(!revoked&&args[0].sessionId===auth.sessionId){
     revoked=true;
     await sessions.revoke(auth);
    }
   };
   try{await assert.rejects(operation(auth),custodyDenied);}
   finally{projectAccess.assertAccess=original;}
   assert.equal(revoked,true);
   assert.equal(await sessions.resolve(session.sessionToken),null);
  }
  await assertLateRevocation(auth=>custody.returnLoan({auth},loan.id,{returnedOn:issued,conditionIn:'Good'}));
  assert.deepEqual(await custody.list(store.auth,a.id,tool.id),custodyBefore);
  assert.deepEqual(await db.auditLog.findMany({where:custodyAuditWhere,orderBy:{id:'asc'}}),custodyAuditBefore);
  await custody.returnLoan({auth:store.auth},loan.id,{returnedOn:issued,conditionIn:'Good'});
  const returnedCustody=await custody.list(store.auth,a.id,tool.id);
  assert.equal(returnedCustody.length,1);
  assert.ok(returnedCustody[0]?.returnedOn);
  const allCustodyAuditWhere={companyId:company.id,entityType:'EQUIPMENT_CUSTODY'};
  const returnedAudit=await db.auditLog.findMany({where:allCustodyAuditWhere,orderBy:{id:'asc'}});
  await assertLateRevocation(auth=>custody.checkout({auth},{equipmentId:tool.id,projectId:a.id,
   borrowerEmployeeId:store.employee.id,siteLabel:'Denied late revocation',issuedOn:issued,dueOn:due,conditionOut:'Good'}));
  assert.deepEqual(await custody.list(store.auth,a.id,tool.id),returnedCustody);
  assert.deepEqual(await db.auditLog.findMany({where:allCustodyAuditWhere,orderBy:{id:'asc'}}),returnedAudit);
  console.log('EQUIPMENT_CUSTODY_POST_LOCK_SESSION_REVOCATION_NO_EFFECTS_PASS');
  assert.equal((await req(jai,'GET',tool.id)).raw.data.currentCustody,null);
  // Exercise the local service recheck using the previously issued authority,
  // not merely the HTTP guard. This malformed assignment represents historical/
  // offline-owner data and is created ONLY in the guarded disposable database.
  const assetRegister=app.get(EquipmentAssetRegisterService);
  const staleEdit={...initial,expectedVersionId:winner.raw.data.id};
  const assignmentWhere={companyId:company.id,userId:jai.user.id,roleId:jai.role.id};
  const malformed=await db.userRole.updateMany({where:assignmentWhere,data:{companyId:foreign.id}});
  assert.equal(malformed.count,1);
  try{
   await assert.rejects(assetRegister.read(jai.auth,tool.id),ForbiddenException);
   await assert.rejects(assetRegister.set({auth:jai.auth},tool.id,staleEdit),ForbiddenException);
   assert.equal((await req(jai,'GET',tool.id)).status,403);
  }finally{
   const restored=await db.userRole.updateMany({where:{...assignmentWhere,companyId:foreign.id},data:{companyId:company.id}});
   assert.equal(restored.count,1);
  }
  const restored=await req(jai,'GET',tool.id);
  assert.equal(restored.status,200);
  assert.equal(restored.raw.data.current.id,winner.raw.data.id);
  assert.equal(restored.raw.data.history.length,3);
  assert.equal(await db.auditLog.count({where:{companyId:company.id,entityType:'EQUIPMENT_ASSET_REGISTER',entityId:tool.id}}),3);
  // Isolate session revocation from role and Project changes: use a second
  // previously authorized session while the original remains valid.
  const revokedSession=await sessions.create(jai.user);
  const revokedAuth=await sessions.resolve(revokedSession.sessionToken);assert.ok(revokedAuth);
  const revokedActor={...jai,session:revokedSession,auth:revokedAuth};
  assert.equal((await assetRegister.read(revokedAuth,tool.id)).canEdit,true);
  await sessions.revoke(revokedAuth);
  assert.equal(await sessions.resolve(revokedSession.sessionToken),null);
  await assert.rejects(assetRegister.read(revokedAuth,tool.id),ForbiddenException);
  await assert.rejects(assetRegister.set({auth:revokedAuth},tool.id,staleEdit),ForbiddenException);
  assert.equal((await req(revokedActor,'GET',tool.id)).status,401);
  assert.equal((await req(revokedActor,'POST',tool.id,staleEdit)).status,401);
  assert.equal((await req(jai,'GET',tool.id)).raw.data.current.id,winner.raw.data.id);
  assert.equal(await db.auditLog.count({where:{companyId:company.id,entityType:'EQUIPMENT_ASSET_REGISTER',entityId:tool.id}}),3);
  await db.rolePermission.delete({where:{roleId_permissionId:{roleId:jai.role.id,permissionId:ids.get('equipment.equipment.manage')!}}});
  await assert.rejects(assetRegister.set({auth:jai.auth},tool.id,staleEdit),ForbiddenException);
  const afterRevocation=await assetRegister.read(jai.auth,tool.id);
  assert.equal(afterRevocation.canEdit,false);
  assert.equal(afterRevocation.history.length,3);
  assert.equal(await db.auditLog.count({where:{companyId:company.id,entityType:'EQUIPMENT_ASSET_REGISTER',entityId:tool.id}}),3);
  assert.equal((await req(jai,'POST',tool.id,{...initial,expectedVersionId:winner.raw.data.id})).status,403);
  await db.projectMember.updateMany({where:{projectId:a.id,employeeId:jai.employee.id},data:{isActive:false}});
  assert.equal((await req(jai,'GET',tool.id)).status,403);
  await assert.rejects(assetRegister.read(jai.auth,tool.id),ForbiddenException);
  assert.equal(await db.auditLog.count({where:{companyId:company.id,entityType:'EQUIPMENT_ASSET_REGISTER',entityId:tool.id}}),3);
  console.log('JAI_ASSET_NATIVE_CG_CONCURRENT_VERSION_AUDIT_SCOPE_PASS');
  // Preserve prior role checks. Only the admitted isolated native journey
  // creates this all-Project Finance test actor.
  const globalFinance=await actor('GlobalFinance','FINANCE_MANAGER',['equipment.equipment.view','projects.access_all'],[]);
  const firstTimestamp=await db.$queryRaw<{exact:string}[]>`
   SELECT to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS exact
   FROM equipment_asset_register_versions WHERE id=${id}::uuid AND company_id=${company.id}::uuid`;
  assert.equal(firstTimestamp.length,1);
  const cutoff=firstTimestamp[0]!.exact;
  const previousEnv=process.env.NODE_ENV;
  try{
   process.env.NODE_ENV='test';
   const result=await readSyntheticAssetPeriodSources(db,projectAccess,globalFinance.auth,company.id,cutoff);
   assert.equal(result.census.length,2);
   assert.equal(result.snapshots.length,2);
   const observed=result.census.find(r=>r.equipmentId===tool.id)!;
   assert.equal(observed.currentVersionId,winner.raw.data.id);
   assert.equal(observed.cutoffVersionId,id);
   assert.equal(observed.cutoffAmount,'1250.25');
   assert.equal(observed.cutoffPurchaseDate,'2026-01-01');
   assert.equal(observed.versionCount,3);
   assert.equal(observed.cutoffTimestamp,cutoff);
   assert.equal(observed.currentTimestamp,result.snapshots.find(s=>s.equipmentId===tool.id)?.sourceTimestampPins.at(-1)?.createdAtExact);
   assert.equal(result.census.find(r=>r.equipmentId===unassigned.id)?.versionCount,0);
   assert.equal(result.census.find(r=>r.equipmentId===unassigned.id)?.cutoffVersionId,null);
   assert.equal(result.snapshots.find(s=>s.equipmentId===tool.id)?.sourceTimestampPins[0]?.createdAtExact,cutoff);
   const {reconcileSyntheticAssetPeriod, prepareSyntheticDepreciationPeriod, reconcileSyntheticDepreciationSeries,
    prepareSyntheticDepreciationSeriesReview, verifySyntheticDepreciationSeriesReview,
    prepareSyntheticDepreciationBatchReview, verifySyntheticDepreciationBatchReview,
    reconcileSyntheticDepreciationRegisterReview,reconcileCanonicalSyntheticDepreciationLedgerReview,
    reconcileCanonicalSyntheticDepreciationControls,prepareCanonicalSyntheticDepreciationJournalDraft}=require(join(__dirname,'../../../../deploy/uat/asset-period-reconciliation.mjs')) as {
    reconcileSyntheticAssetPeriod:(scope:unknown,census:unknown,snapshots:unknown)=>unknown;
    prepareSyntheticDepreciationPeriod:(scope:unknown,census:unknown,snapshots:unknown,basis:unknown,period:unknown,allocation:unknown)=>unknown;
    reconcileSyntheticDepreciationSeries:(scope:unknown,census:unknown,snapshots:unknown,basis:unknown,entries:unknown)=>{
     periods: {periodId: string; proposal: {sourceVersionId: string}}[];
     allocatedSatang: string;
     unallocatedSatang: string;
     postingAuthorized: boolean;
    };
    prepareSyntheticDepreciationSeriesReview:(evidence:unknown,basis:unknown,allocations:unknown)=>{reviewPin:string};
    verifySyntheticDepreciationSeriesReview:(evidence:unknown,basis:unknown,allocations:unknown,pin:string)=>unknown;
    prepareSyntheticDepreciationBatchReview:(evidence:unknown,decisions:unknown)=>{reviewPin:string};
    verifySyntheticDepreciationBatchReview:(evidence:unknown,decisions:unknown,pin:string)=>unknown;
    reconcileSyntheticDepreciationRegisterReview:(evidence:unknown,decisions:unknown,pin?:string)=>{reviewPin:string;allocatedSatang:string};
    reconcileCanonicalSyntheticDepreciationLedgerReview:(evidence:unknown,decisions:unknown,fixture:unknown,pin?:string)=>{reviewPin:string;debitSatang:string;creditSatang:string;postingAuthorized:boolean;journalPosted:boolean};
    reconcileCanonicalSyntheticDepreciationControls:(evidence:unknown,decisions:unknown,fixture:unknown,control:unknown,pin?:string)=>{reviewPin:string;accountControlCount:number;assetControlCount:number;postingAuthorized:boolean};
    prepareCanonicalSyntheticDepreciationJournalDraft:(evidence:unknown,decisions:unknown,fixture:unknown)=>{reviewPin:string;lines:unknown[];debitSatang:string;creditSatang:string;journalPosted:boolean};
   };
   assert.deepEqual(reconcileSyntheticAssetPeriod(result.scope,result.census,result.snapshots),{
    state:'SYNTHETIC_ASSET_PERIOD_OBSERVATION_ONLY',assetCount:2,noVersion:1,missingAmount:0,zeroAmount:0,positiveAmount:1,missingPurchaseDate:0,recordedAmountSatang:'125025',databaseCompletenessProven:false,recognitionAuthorized:false,depreciationCalculated:false,postingAuthorized:false,journalPosted:false});
   const tampered=structuredClone(result);tampered.census.find(r=>r.equipmentId===tool.id)!.versionCount++;
   assert.throws(()=>reconcileSyntheticAssetPeriod(tampered.scope,tampered.census,tampered.snapshots),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
   const period = await db.glPeriod.create({data:{companyId:company.id,startDate:new Date('2026-01-01'),endDate:new Date('2026-01-31')}});
   const periodEvidence = {id:period.id,companyId:period.companyId,startDate:'2026-01-01',endDate:'2026-01-31',closedAt:period.closedAt};
   const basis = {
    companyId:company.id,equipmentId:tool.id,sourceVersionId:id,sourceRecordedAt:cutoff,revisionId:'fixture-basis',
    approvalReference:'fixture-basis-approval',methodReference:'fixture-method',currencyCode:'THB',
    readyDate:'2026-01-01',usefulLifeMonths:12,costTHB:'120.00',residualTHB:'20.00',
   };
   const allocation = {basisRevisionId:basis.revisionId,periodId:period.id,approvalReference:'fixture-allocation-approval',currencyCode:'THB',amountTHB:'12.00'};
   const propose = (candidatePeriod: typeof periodEvidence) =>
    prepareSyntheticDepreciationPeriod(result.scope,result.census,result.snapshots,basis,candidatePeriod,allocation);
   const proposal = {
    state:'SYNTHETIC_DEPRECIATION_PERIOD_PROPOSAL_ONLY',
    sourceEventKey:JSON.stringify([company.id,tool.id,basis.revisionId,period.id]),
    sourceVersionId:id,sourceRecordedAt:cutoff,basisApprovalReference:basis.approvalReference,allocationApprovalReference:allocation.approvalReference,
    allocatedSatang:'1200',recognitionAuthorized:false,depreciationCalculated:false,postingAuthorized:false,journalPosted:false,
   };
   assert.deepEqual(propose(periodEvidence),proposal);
   assert.deepEqual(propose(periodEvidence),proposal);
   const nextPeriod = await db.glPeriod.create({
    data: {companyId:company.id,startDate:new Date('2026-02-01'),endDate:new Date('2026-02-28')},
   });
   const nextPeriodEvidence = {
    id:nextPeriod.id,
    companyId:nextPeriod.companyId,
    startDate:nextPeriod.startDate.toISOString().slice(0,10),
    endDate:nextPeriod.endDate.toISOString().slice(0,10),
    closedAt:nextPeriod.closedAt,
   };
   const nextAllocation = {...allocation,periodId:nextPeriod.id,amountTHB:'88.00'};
   const reconcile = (firstPeriod: typeof periodEvidence, followingAllocation = nextAllocation) =>
    reconcileSyntheticDepreciationSeries(result.scope,result.census,result.snapshots,basis,[
     {period:nextPeriodEvidence,allocation:followingAllocation},
     {period:firstPeriod,allocation},
    ]);
   const series = reconcile(periodEvidence);
   assert.deepEqual(series.periods.map(item=>item.periodId),[period.id,nextPeriod.id]);
   assert.ok(series.periods.every(item=>item.proposal.sourceVersionId===id));
   assert.equal(series.allocatedSatang,'10000');
   assert.equal(series.unallocatedSatang,'0');
   assert.equal(series.postingAuthorized,false);
   assert.throws(()=>reconcile(periodEvidence,{...nextAllocation,amountTHB:'88.01'}),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
   const selectedPeriods=[nextPeriod.id,period.id];
   const readReviewEvidence=(auth:typeof globalFinance.auth,periodIds=selectedPeriods)=>
    readSyntheticAssetPeriodSources(db,projectAccess,auth,company.id,cutoff,periodIds);
   await assert.rejects(readReviewEvidence(globalFinance.auth),/ACC_EXPANSION_READ_DENIED/);
   const ledgerPermission=await db.permission.upsert({
    where:{permissionCode:'accounting.synthetic.view'},
    update:{},
    create:{permissionCode:'accounting.synthetic.view',moduleCode:'accounting'},
   });
   await db.rolePermission.create({data:{roleId:globalFinance.role.id,permissionId:ledgerPermission.id}});
   const ledgerActor=await sessions.resolve(globalFinance.session.sessionToken);
   assert.ok(ledgerActor);
   const foreignPeriod=await db.glPeriod.create({
    data:{companyId:foreign.id,startDate:new Date('2026-01-01'),endDate:new Date('2026-01-31')},
   });
   await assert.rejects(readReviewEvidence(ledgerActor,[period.id,foreignPeriod.id]),/ACC06_SYNTHETIC_PERIOD_SOURCE_HOLD/);
   await assert.rejects(readReviewEvidence(ledgerActor,[period.id,period.id]),/ACC06_SYNTHETIC_PERIOD_SOURCE_HOLD/);
   const suppliedAllocations=[allocation,nextAllocation];
   const reviewed=prepareSyntheticDepreciationSeriesReview(await readReviewEvidence(ledgerActor),basis,suppliedAllocations);
   assert.deepEqual(verifySyntheticDepreciationSeriesReview(
    await readReviewEvidence(ledgerActor,[period.id,nextPeriod.id]),basis,suppliedAllocations,reviewed.reviewPin,
   ),{
    state:'SYNTHETIC_DEPRECIATION_SERIES_REVIEW_VERIFIED',reviewPin:reviewed.reviewPin,
    postingAuthorized:false,journalPosted:false,
   });
   const batchDecisions=[
    {kind:'PROPOSE',equipmentId:tool.id,sourceVersionId:id,sourceRecordedAt:cutoff,basis,allocation},
    {kind:'HOLD',equipmentId:unassigned.id,sourceVersionId:null,sourceRecordedAt:null,reviewReference:'no-cutoff-source-observed'},
   ];
   const batch=prepareSyntheticDepreciationBatchReview(await readReviewEvidence(ledgerActor,[period.id]),batchDecisions);
   assert.deepEqual(verifySyntheticDepreciationBatchReview(
    await readReviewEvidence(ledgerActor,[period.id]),batchDecisions.slice().reverse(),batch.reviewPin,
   ),{
    state:'SYNTHETIC_DEPRECIATION_BATCH_REVIEW_ONLY',assetCount:2,proposalCount:1,heldCount:1,
    allocatedSatang:'1200',reviewPin:batch.reviewPin,recognitionAuthorized:false,
    depreciationCalculated:false,postingAuthorized:false,journalPosted:false,
   });
   const registerDecisions=[
    {periodId:period.id,decisions:batchDecisions},
    {periodId:nextPeriod.id,decisions:batchDecisions.map(decision=>
     decision.kind==='PROPOSE'?{...decision,allocation:nextAllocation}:decision)},
   ];
   const register=reconcileSyntheticDepreciationRegisterReview(await readReviewEvidence(ledgerActor),registerDecisions);
   assert.equal(register.allocatedSatang,'10000');
   assert.deepEqual(reconcileSyntheticDepreciationRegisterReview(
    await readReviewEvidence(ledgerActor),registerDecisions.slice().reverse(),register.reviewPin,
   ),register);
   // Canonical, explicitly selected synthetic rule/account evidence must agree with
   // every independent ledger line. No operational depreciation or posting.
   const expense=await db.glAccount.create({data:{companyId:company.id,code:'SYN-ASSET-EXPENSE',name:'Synthetic depreciation expense',accountType:'EXPENSE'}});
   const accumulated=await db.glAccount.create({data:{companyId:company.id,code:'SYN-ASSET-ACCUMULATED',name:'Synthetic accumulated depreciation',accountType:'ASSET'}});
   const ledgerRule=await db.glRuleRevision.create({data:{
    companyId:company.id,ruleCode:'SYNTHETIC-ASSET-DEPRECIATION',version:1,sourceType:'SYNTHETIC_GENERAL',
    evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY',
    syntheticMapping:{debitAccountIds:[expense.id],creditAccountIds:[accumulated.id]},
   }});
   const readLedgerEvidence=(auth:typeof globalFinance.auth,ruleIds=[ledgerRule.id])=>
    readSyntheticAssetPeriodSources(db,projectAccess,auth,company.id,cutoff,selectedPeriods,ruleIds);
   const ledgerFixture={
    fixture:'DISPOSABLE_ASSET_LEDGER_REVIEW_ONLY',companyId:company.id,reviewReference:'fixture-ledger-review',
    mappings:[{equipmentId:tool.id,revisionId:ledgerRule.id,approvalReference:'fixture-mapping-approval',
     expenseAccountId:expense.id,accumulatedAccountId:accumulated.id}],
    lines:[allocation,nextAllocation].flatMap(item=>[
     {periodId:item.periodId,equipmentId:tool.id,side:'DEBIT',accountId:expense.id,amountTHB:item.amountTHB,
      basisRevisionId:basis.revisionId,allocationApprovalReference:item.approvalReference,mappingRevisionId:ledgerRule.id},
     {periodId:item.periodId,equipmentId:tool.id,side:'CREDIT',accountId:accumulated.id,amountTHB:item.amountTHB,
      basisRevisionId:basis.revisionId,allocationApprovalReference:item.approvalReference,mappingRevisionId:ledgerRule.id},
    ]),
   };
   const canonicalLedgerEvidence=await readLedgerEvidence(ledgerActor);
   const { lines: independentlyPreparedLines, ...draftInput }=ledgerFixture;
   const draft=prepareCanonicalSyntheticDepreciationJournalDraft(canonicalLedgerEvidence,registerDecisions,draftInput);
   assert.deepEqual(new Set(draft.lines.map(line=>JSON.stringify(line))),
    new Set(independentlyPreparedLines.map(line=>JSON.stringify(line))));
   assert.equal(draft.debitSatang,'10000');assert.equal(draft.creditSatang,'10000');
   assert.equal(draft.journalPosted,false);
   const ledger=reconcileCanonicalSyntheticDepreciationLedgerReview(
    canonicalLedgerEvidence,registerDecisions,ledgerFixture,draft.reviewPin);
   assert.equal(ledger.debitSatang,'10000');assert.equal(ledger.creditSatang,'10000');
   assert.equal(ledger.postingAuthorized,false);assert.equal(ledger.journalPosted,false);
   assert.deepEqual(reconcileCanonicalSyntheticDepreciationLedgerReview(
    await readLedgerEvidence(ledgerActor),registerDecisions.slice().reverse(),
    {...ledgerFixture,lines:ledgerFixture.lines.slice().reverse()},ledger.reviewPin),ledger);
   const control={
    fixture:'DISPOSABLE_DEPRECIATION_CONTROL_ONLY',companyId:company.id,
    accountRows:[
     {periodId:period.id,accountId:expense.id,lineCount:1,debitSatang:'1200',creditSatang:'0'},
     {periodId:period.id,accountId:accumulated.id,lineCount:1,debitSatang:'0',creditSatang:'1200'},
     {periodId:nextPeriod.id,accountId:expense.id,lineCount:1,debitSatang:'8800',creditSatang:'0'},
     {periodId:nextPeriod.id,accountId:accumulated.id,lineCount:1,debitSatang:'0',creditSatang:'8800'},
    ],
    assetRows:[{equipmentId:tool.id,basisRevisionId:basis.revisionId,basisSatang:'10000',allocatedSatang:'10000',remainingSatang:'0'}],
   };
   const controlled=reconcileCanonicalSyntheticDepreciationControls(canonicalLedgerEvidence,registerDecisions,ledgerFixture,control);
   assert.equal(controlled.accountControlCount,4); assert.equal(controlled.assetControlCount,1); assert.equal(controlled.postingAuthorized,false);
   assert.deepEqual(reconcileCanonicalSyntheticDepreciationControls(await readLedgerEvidence(ledgerActor),
    registerDecisions.slice().reverse(),{...ledgerFixture,lines:ledgerFixture.lines.slice().reverse()},
    {...control,accountRows:control.accountRows.slice().reverse()},controlled.reviewPin),controlled);
   assert.throws(()=>reconcileCanonicalSyntheticDepreciationControls(canonicalLedgerEvidence,registerDecisions,ledgerFixture,
    {...control,assetRows:[{...control.assetRows[0],remainingSatang:'1'}]}),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
   const changedLines=ledgerFixture.lines.map(line=>({...line,amountTHB:line.periodId===period.id?'13.00':'87.00'}));
   assert.throws(()=>reconcileCanonicalSyntheticDepreciationLedgerReview(
    canonicalLedgerEvidence,registerDecisions,{...ledgerFixture,lines:changedLines},ledger.reviewPin,
   ),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
   await assert.rejects(readLedgerEvidence(ledgerActor,[ledgerRule.id,ledgerRule.id]),/ACC06_SYNTHETIC_PERIOD_SOURCE_HOLD/);
   await assert.rejects(readLedgerEvidence(globalFinance.auth),/ACC_EXPANSION_READ_DENIED/);
   await db.glAccount.update({where:{id:expense.id},data:{isActive:false}});
   await assert.rejects(readLedgerEvidence(ledgerActor),/ACC06_SYNTHETIC_PERIOD_SOURCE_HOLD/);
   await db.glAccount.update({where:{id:expense.id},data:{isActive:true}});
   // Actual atomic persistence of both reviewed periods. A late invalid
   // revision must roll back every draft and SAVE receipt.
   const draftPermission=await db.permission.upsert({where:{permissionCode:'accounting.synthetic.draft'},update:{},
    create:{permissionCode:'accounting.synthetic.draft',moduleCode:'accounting'}});
   await db.rolePermission.create({data:{roleId:globalFinance.role.id,permissionId:draftPermission.id}});
   const draftActor=await sessions.resolve(globalFinance.session.sessionToken);
   assert.ok(draftActor);
   const targets=[period,nextPeriod].map(p=>({periodId:p.id,ruleId:ledgerRule.id,draftId:randomUUID(),expectedVersion:0,
    fixturePostingDate:p.startDate.toISOString().slice(0,10)})).sort((a,b)=>a.periodId.localeCompare(b.periodId));
   const save=(entries=targets,pin=draft.reviewPin)=>saveCurrentSyntheticAssetDraftSeries(db,projectAccess,draftActor,cutoff,entries,registerDecisions,draftInput,pin);
   const auditCount=()=>db.auditLog.count({where:{companyId:company.id,entityType:'GL_SYNTHETIC_DRAFT',action:'SAVE'}});
   const priorSaves=await auditCount();
   await assert.rejects(save(targets,'0'.repeat(64)),/ACC06_SYNTHETIC_ASSET_DRAFT_HOLD/);
   // A different, otherwise valid in-period date is not in the reviewed fixture.
   const shiftedDate=new Date(targets[0]!.fixturePostingDate+'T00:00:00.000Z');
   shiftedDate.setUTCDate(shiftedDate.getUTCDate()+1);
   await assert.rejects(save([{...targets[0]!,fixturePostingDate:shiftedDate.toISOString().slice(0,10)},targets[1]!]),/SYNTHETIC_REVIEWED_DRAFT_COMMAND_HOLD/);
   await assert.rejects(save([targets[0]!,{...targets[1]!,expectedVersion:4}]));
   assert.equal(await db.glJournalDraft.count({where:{companyId:company.id}}),0);
   assert.equal(await auditCount(),priorSaves);
   const saved=await save();assert.equal(saved.receipts.length,2);assert.equal(saved.journalPosted,false);
   assert.deepEqual(await save(targets.slice().reverse()),saved);
   const recover=(entries=targets,pin=saved.commandPin)=>recoverCurrentSyntheticAssetDraftSeries(db,projectAccess,draftActor,cutoff,entries,registerDecisions,draftInput,draft.reviewPin,pin);
   const recovered=await recover(targets.slice().reverse());assert.deepEqual(recovered.receipts,saved.receipts);
   assert.equal(recovered.debitSatang,'10000');assert.equal(recovered.creditSatang,'10000');assert.equal(recovered.writeCount,0);
   await assert.rejects(recover(targets,'0'.repeat(64)),/SYNTHETIC_REVIEWED_DRAFT_READBACK_HOLD/);
   await assert.rejects(recover([{...targets[0]!,draftId:randomUUID()},targets[1]!]));
   assert.equal(await auditCount(),priorSaves+2);
   assert.equal(await db.glJournalDraft.count({where:{companyId:company.id}}),2);
   assert.equal(await auditCount(),priorSaves+2);
   await assert.rejects(save([{...targets[0]!,draftId:randomUUID()},targets[1]!]));
   assert.equal(await auditCount(),priorSaves+2);
   // A new standalone reviewed period is individually valid but cannot
   // consume the same basis again outside the existing persisted series.
   const thirdPeriod=await db.glPeriod.create({data:{companyId:company.id,startDate:new Date('2026-03-01'),endDate:new Date('2026-03-31')}});
   const thirdDecisions=[{periodId:thirdPeriod.id,decisions:batchDecisions.map(d=>d.kind==='PROPOSE'?
    {...d,allocation:{...d.allocation,periodId:thirdPeriod.id,amountTHB:'1.00'}}:d)}];
   const thirdEvidence=await readSyntheticAssetPeriodSources(db,projectAccess,ledgerActor,company.id,cutoff,[thirdPeriod.id],[ledgerRule.id]);
   const thirdDraft=prepareCanonicalSyntheticDepreciationJournalDraft(thirdEvidence,thirdDecisions,draftInput);
   assert.equal(thirdDraft.debitSatang,'100');
   await assert.rejects(saveCurrentSyntheticAssetDraftSeries(db,projectAccess,draftActor,cutoff,
    [{periodId:thirdPeriod.id,ruleId:ledgerRule.id,draftId:randomUUID(),expectedVersion:0,fixturePostingDate:'2026-03-01'}],
    thirdDecisions,draftInput,thirdDraft.reviewPin),/ACC06_SYNTHETIC_ASSET_SERIES_CUSTODY_HOLD/);
   assert.equal(await auditCount(),priorSaves+2);
   // Reallocate the same intact basis across the same reviewed periods;
   // retain both old drafts, and require the precise prior batch evidence.
   const correctedDecisions=registerDecisions.map(entry=>({...entry,decisions:entry.decisions.map(decision=>
    decision.kind==='PROPOSE'?{...decision,allocation:{...decision.allocation,amountTHB:entry.periodId===period.id?'13.00':'87.00'}}:decision)}));
   const correctedDraft=prepareCanonicalSyntheticDepreciationJournalDraft(canonicalLedgerEvidence,correctedDecisions,draftInput);
   assert.equal(correctedDraft.debitSatang,'10000');assert.equal(correctedDraft.creditSatang,'10000');
   const replacementTargets=targets.map(t=>({...t,draftId:randomUUID(),expectedVersion:1,previous:{draftId:t.draftId,commandPin:saved.commandPin}}));
   const correct=(entries=replacementTargets)=>saveCurrentSyntheticAssetDraftSeries(db,projectAccess,draftActor,cutoff,entries,correctedDecisions,draftInput,correctedDraft.reviewPin);
   await assert.rejects(correct([replacementTargets[0]!,{...replacementTargets[1]!,previous:{...replacementTargets[1]!.previous,commandPin:'0'.repeat(64)}}]),/SYNTHETIC_REVIEWED_DRAFT_PREDECESSOR_HOLD/);
   assert.equal(await db.glJournalDraft.count({where:{companyId:company.id}}),2);
   assert.equal(await auditCount(),priorSaves+2);
   const corrected=await correct();assert.equal(corrected.receipts.length,2);assert.equal(corrected.journalPosted,false);
   assert.deepEqual(await correct(replacementTargets.slice().reverse()),corrected);
   await assert.rejects(recover(),/SYNTHETIC_REVIEWED_DRAFT_READBACK_HOLD/);
   const recoveredCorrection=await recoverCurrentSyntheticAssetDraftSeries(db,projectAccess,draftActor,cutoff,
    replacementTargets,correctedDecisions,draftInput,correctedDraft.reviewPin,corrected.commandPin);
   assert.equal(recoveredCorrection.debitSatang,'10000');assert.deepEqual(recoveredCorrection.receipts,corrected.receipts);
   assert.deepEqual(recoveredCorrection.correctionEvidence,corrected.correctionEvidence);
   assert.equal(await auditCount(),priorSaves+4);
   // Independent comparison from persisted predecessor and replacement lines,
   // not the supplied fixture totals or an operational GL reversal.
   const comparison=corrected.correctionEvidence;
   assert.ok(comparison);assert.equal(comparison.state,'UNPOSTED_DRAFT_COMPARISON_ONLY');
   assert.equal(comparison.previousDebitSatang,'10000');assert.equal(comparison.replacementDebitSatang,'10000');
   assert.equal(comparison.basisDeltaSatang,'0');assert.equal(comparison.postingAuthorized,false);
   assert.equal(comparison.journalPosted,false);assert.equal(comparison.corrections.length,2);
   for(const t of replacementTargets){
    const c:ReturnType<typeof reconcileReviewedDraftCorrection>|undefined=comparison.corrections.find(row=>row.periodId===t.periodId);
    assert.ok(c);const first=t.periodId===period.id;
    assert.equal(c.previousDraftId,t.previous.draftId);assert.equal(c.replacementDraftId,t.draftId);
    assert.equal(c.previousCommandPin,saved.commandPin);assert.equal(c.replacementCommandPin,corrected.commandPin);
    assert.equal(c.previousDebitSatang,first?'1200':'8800');assert.equal(c.replacementDebitSatang,first?'1300':'8700');
    assert.equal(c.basisDeltaSatang,first?'100':'-100');assert.equal(c.offsetDebitSatang,'100');assert.equal(c.offsetCreditSatang,'100');
    assert.equal(c.offsets.length,2);assert.ok(c.offsets.every(l=>l.amountSatang==='100'&&l.projectId===null));
    assert.match(c.correctionPin,/^[a-f0-9]{64}$/);
   }
   assert.equal(await db.glJournal.count({where:{companyId:company.id}}),0);
   console.log('ACC06_UNPOSTED_CORRECTION_NET_OFFSET_NATIVE_PASS');
   for(const t of replacementTargets){
    const old=await db.glJournalDraft.findUniqueOrThrow({where:{id:t.previous.draftId}});
    const next=await db.glJournalDraft.findUniqueOrThrow({where:{id:t.draftId}});
    assert.equal(old.version,1);assert.equal(next.version,2);assert.equal(old.sourceEventKey,next.sourceEventKey);
    const previousAmount=t.periodId===period.id?'12.00':'88.00',newAmount=t.periodId===period.id?'13.00':'87.00';
    assert.ok(JSON.stringify(old.lines).includes(previousAmount));assert.ok(JSON.stringify(next.lines).includes(newAmount));
   }
   await assert.rejects(save()); // stale old version is not current
   assert.equal(await auditCount(),priorSaves+4);
   const closed = await db.glPeriod.update({where:{id:period.id},data:{closedAt:new Date('2026-02-01')}});
   assert.throws(()=>propose({...periodEvidence,closedAt:closed.closedAt}),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
   assert.throws(()=>reconcile({...periodEvidence,closedAt:closed.closedAt}),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
   const afterClose=await readReviewEvidence(ledgerActor);
   const closedLedgerEvidence=await readLedgerEvidence(ledgerActor);
   assert.throws(()=>reconcileCanonicalSyntheticDepreciationLedgerReview(
    closedLedgerEvidence,registerDecisions,ledgerFixture,ledger.reviewPin,
   ),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
   assert.throws(()=>verifySyntheticDepreciationSeriesReview(
    afterClose,basis,suppliedAllocations,reviewed.reviewPin,
   ),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
   const closedBatchEvidence=await readReviewEvidence(ledgerActor,[period.id]);
   assert.throws(()=>verifySyntheticDepreciationBatchReview(
    closedBatchEvidence,batchDecisions,batch.reviewPin,
   ),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
   assert.throws(()=>reconcileSyntheticDepreciationRegisterReview(
    afterClose,registerDecisions,register.reviewPin,
   ),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
   await db.rolePermission.delete({where:{roleId_permissionId:{roleId:globalFinance.role.id,permissionId:ledgerPermission.id}}});
   await assert.rejects(readReviewEvidence(ledgerActor),/ACC_EXPANSION_READ_DENIED/);
   await assert.rejects(readLedgerEvidence(ledgerActor),/ACC_EXPANSION_READ_DENIED/);
   assert.equal(await db.glJournal.count({where:{companyId:company.id}}),0);
   assert.equal(await db.glJournalDraft.count({where:{companyId:company.id}}),4);
   await assert.rejects(correct());
   await assert.rejects(save());
   await assert.rejects(readSyntheticAssetPeriodSources(db,projectAccess,jai.auth,company.id,cutoff),/ACC_EXPANSION_READ_DENIED/);
   await assert.rejects(readSyntheticAssetPeriodSources(db,projectAccess,foreignActor.auth,company.id,cutoff),/ACC06_SYNTHETIC_PERIOD_SOURCE_HOLD/);
   process.env.NODE_ENV='production';
   await assert.rejects(readSyntheticAssetPeriodSources(db,projectAccess,globalFinance.auth,company.id,cutoff),/ACC06_SYNTHETIC_PERIOD_SOURCE_HOLD/);
  }finally{if(previousEnv===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previousEnv;}
  console.log('ACC06_SYNTHETIC_PERIOD_CANONICAL_SOURCE_PASS');
 }finally{
  await app.close();if(prior===undefined)delete process.env.STORAGE_ROOT;else process.env.STORAGE_ROOT=prior;
  await rm(storage,{recursive:true,force:true});
 }
});
