// SS02 / PUR13: authenticated request and canonical material creation journey, only in a fresh coordinator-owned fixture.
// No retained database, named-user grant, production runtime, or human acceptance.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const identity=process.env.ROLE_UAT_FIXTURE_IDENTITY??'';
assert.ok(process.env.NODE_ENV==='test'&&process.env.ROLE_UAT_NATIVE_CONFIRMED==='YES'&&/^[a-f0-9]{32}$/.test(identity),'ROLE_UAT_NATIVE_NOT_ADMITTED');
let url;
try{url=new URL(process.env.DATABASE_URL??'');}catch{throw Error('ROLE_UAT_FIXTURE_URL_INVALID');}
assert.ok(url.protocol==='postgresql:'&&url.hostname==='127.0.0.1'&&Number(url.port)>0&&url.pathname==='/role_uat_'+identity&&url.search==='?schema=public'&&!url.hash&&url.username&&url.password,'ROLE_UAT_FIXTURE_URL_INVALID');
assert.ok(!process.env.XP_MIGRATION_DATABASE_URL&&!process.env.DIRECT_URL,'ROLE_UAT_EXTRA_DATABASE_URL_DENIED');
const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
const {PrismaClient}=require('@prisma/client');
async function admit(db){
 const rows=await db.$queryRaw`SELECT current_database() AS name, current_setting('role_uat_fixture.identity',true) AS identity, current_setting('server_version_num') AS version, host(inet_server_addr()) AS host`;
 assert.ok(rows.length===1&&rows[0].name==='role_uat_'+identity&&rows[0].identity===identity&&rows[0].version==='170011'&&rows[0].host==='127.0.0.1','ROLE_UAT_FIXTURE_IDENTITY_MISMATCH');
 assert.equal(await db.company.count(),0,'ROLE_UAT_FIXTURE_NOT_EMPTY');
 assert.equal(await db.user.count(),0,'ROLE_UAT_FIXTURE_NOT_EMPTY');
}
const preflight=new PrismaClient();
try{await admit(preflight);}finally{await preflight.$disconnect();}
const temp=await mkdtemp(join(tmpdir(),'erp-role-r15-'));
let app;
try{
 process.env.STORAGE_ROOT=join(temp,'docs');
 process.env.DOCUMENT_UPLOAD_TEMP_ROOT=join(temp,'uploads');
 require('reflect-metadata');
 const {NestFactory}=require('@nestjs/core');
 const {AppModule}=require('./dist/app.module.js');
 const {PrismaService}=require('./dist/prisma/prisma.service.js');
 const {SessionService}=require('./dist/auth/session.service.js');
 const {ProblemDetailsFilter}=require('./dist/common/problem-details.filter.js');
 const {securityHeadersMiddleware}=require('./dist/common/security-headers.js');
 app=await NestFactory.create(AppModule,{logger:['error'],abortOnError:false});
 app.setGlobalPrefix('api/v1');app.use(securityHeadersMiddleware(false));app.useGlobalFilters(new ProblemDetailsFilter());
 await app.listen(0,'127.0.0.1');
 const db=app.get(PrismaService),sessions=app.get(SessionService);
 await admit(db);
 const base='http://127.0.0.1:'+app.getHttpServer().address().port+'/api/v1';
 const suffix=randomUUID().slice(0,8);
 const company=await db.company.create({data:{companyCode:'R15-'+suffix,companyName:'Disposable R15'}});
 const foreign=await db.company.create({data:{companyCode:'F15-'+suffix,companyName:'Disposable foreign'}});
 const customer=await db.customer.create({data:{companyId:company.id,customerCode:'C-'+suffix,customerName:'Synthetic customer'}});
 const project=await db.project.create({data:{companyId:company.id,customerId:customer.id,projectCode:'P-'+suffix,projectName:'Synthetic site',contractValue:'1000',plannedStartDate:new Date('2026-11-01T00:00:00Z'),plannedCompletionDate:new Date('2026-12-31T00:00:00Z')}});
 const uom=await db.unitOfMeasure.create({data:{companyId:company.id,uomCode:'EA',uomName:'Each',decimalPlaces:0}});
 const storeCodes=['inventory.material_request.view'],pmCodes=['inventory.stock.view'],creatorCodes=['master.material.manage','master.material.view'];
 const roles=new Map();
 async function actor(c,code,label,assigned,codes){
  const key=c.id+':'+code;
  if(!roles.has(key)){
   const role=await db.role.create({data:{companyId:c.id,roleCode:code,roleName:'Synthetic '+code}});
   for(const permissionCode of codes){const permission=await db.permission.upsert({where:{permissionCode},update:{},create:{permissionCode,moduleCode:permissionCode.startsWith('master.')?'MASTER':'INVENTORY'}});await db.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});}
   roles.set(key,role.id);
  }
  const employee=await db.employee.create({data:{companyId:c.id,employeeCode:label+'-'+suffix,employeeName:'Synthetic '+label}});
  const user=await db.user.create({data:{companyId:c.id,employeeId:employee.id,email:label+'-'+suffix+'@example.invalid',displayName:'Synthetic '+label,passwordHash:'not-used'}});
  await db.userRole.create({data:{companyId:c.id,userId:user.id,roleId:roles.get(key)}});
  if(assigned)await db.projectMember.create({data:{projectId:project.id,employeeId:employee.id,projectRole:code}});
  const tokens=await sessions.create({id:user.id,companyId:c.id,email:user.email,passwordHash:user.passwordHash});
  return {id:user.id,companyId:c.id,code,codes,employeeId:employee.id,tokens};
 }
 const store=await actor(company,'STOREKEEPER','store',true,storeCodes),pm=await actor(company,'PROJECT_MANAGER','pm',true,pmCodes),jai=await actor(company,'PROCUREMENT_OFFICER','jai',true,creatorCodes),nancy=await actor(company,'FINANCE_MANAGER','nancy',true,creatorCodes),unassigned=await actor(company,'PROJECT_MANAGER','unassigned',false,pmCodes),outside=await actor(foreign,'STOREKEEPER','foreign',false,storeCodes);
 assert.equal(new Set([store,pm,jai,nancy,unassigned,outside].map(a=>a.id)).size,6);
 async function call(a,path,{method='GET',body,status=200,code,csrf=true}={}){
  const response=await fetch(base+path,{method,redirect:'error',signal:AbortSignal.timeout(15000),headers:{Cookie:'erp_session='+a.tokens.sessionToken,...(csrf?{'X-CSRF-Token':a.tokens.csrfToken}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  assert.equal(response.status,status,method+' '+path+' unexpected HTTP status');
  if(status===204)return;
  const payload=await response.json();
  if(status>=400){assert.equal(payload.code,code);assert.ok(!Object.hasOwn(payload,'data'));return;}
  return payload.data;
 }
 for(const a of [store,pm,jai,nancy,unassigned,outside]){const me=await call(a,'/auth/me');assert.equal(me.id,a.id);assert.equal(me.companyId,a.companyId);assert.deepEqual(me.roleCodes,[a.code]);assert.deepEqual([...me.permissions].sort(),[...a.codes].sort());}
 const root='/inventory/material-code-requests',path=root+'/projects/'+project.id,master='/master-data/materials';
 const proposal=label=>({requestedName:'Synthetic fitting '+label+' '+suffix,suggestedCode:'SUG-'+label+'-'+suffix,suggestedUomCode:uom.uomCode,requestReason:'Synthetic site requirement'});
 const materialBody=(p,label)=>({materialCode:'MAT-'+label+'-'+suffix,materialName:p.requestedName,defaultUomId:uom.id});
 const post=(a,path,body,status=201,code,csrf=true)=>call(a,path,{method:'POST',body,status,code,csrf});
 const decide=(a,r,action,note,extra={},status=201,code,csrf=true)=>post(a,path+'/requests/'+r.requestId+'/events',{action,expectedVersion:r.version,expectedEventId:r.expectedEventId,note,...extra},status,code,csrf);
 const auditRows=()=>db.auditLog.findMany({where:{entityType:{in:['SS02_MATERIAL_CODE_REQUEST','MATERIAL']}},orderBy:{id:'asc'}});
 const materials=()=>db.material.findMany({orderBy:{id:'asc'}});
 const physicalSnapshot=()=>Promise.all([db.stockTransaction.findMany(),db.materialReservation.findMany(),db.directCostPosting.findMany(),db.supplierInvoice.findMany(),db.payment.findMany()]);
 const initial=await physicalSnapshot();assert.deepEqual(await auditRows(),[]);assert.deepEqual(await materials(),[]);
 const deniedWithoutWrite=async fn=>{const before=await auditRows(),m=await materials();await fn();assert.deepEqual(await auditRows(),before);assert.deepEqual(await materials(),m);assert.deepEqual(await physicalSnapshot(),initial);};
 const p=proposal('MAIN');
 await deniedWithoutWrite(async()=>{
  await post(store,master,materialBody(p,'DENIED'),403,'PERMISSION_DENIED');
  await post(pm,master,materialBody(p,'DENIED'),403,'PERMISSION_DENIED');
  await post(jai,path,p,403,'SS02_LIVE_ROLE_OR_PERMISSION_DENIED');
  await post(store,path,p,403,'CSRF_TOKEN_INVALID',false);
  await call(unassigned,path,{status:403,code:'PROJECT_ACCESS_DENIED'});
  await call(outside,path,{status:404,code:'PROJECT_NOT_FOUND'});
 });
 assert.deepEqual((await call(store,root+'/projects')).map(x=>x.id),[project.id]);
 assert.deepEqual(await call(unassigned,root+'/projects'),[]);
 const requested=await post(store,path,p);assert.equal(requested.status,'PENDING_PM');assert.equal(requested.version,1);assert.equal(requested.materialCreated,false);assert.deepEqual(await materials(),[]);
 await deniedWithoutWrite(async()=>{
  await decide(store,requested,'PM_APPROVE','Unauthorized Store decision',{},403,'SS02_LIVE_ROLE_OR_PERMISSION_DENIED');
  await decide(pm,requested,'PM_APPROVE','Missing CSRF',{},403,'CSRF_TOKEN_INVALID',false);
  await decide(jai,requested,'CREATOR_LINK','Premature creator link',{createdMaterialId:randomUUID()},403,'SS02_LIVE_ROLE_OR_PERMISSION_DENIED');
 });
 const approved=await decide(pm,requested,'PM_APPROVE','Independent site review');assert.equal(approved.status,'PENDING_CREATOR');assert.equal(approved.version,2);assert.deepEqual(await materials(),[]);
 await deniedWithoutWrite(async()=>{
  await decide(pm,requested,'PM_APPROVE','Stale prior decision',{},409,'SS02_STALE_REVIEW');
  await decide(jai,approved,'CREATOR_LINK','Missing material',{createdMaterialId:randomUUID()},409,'SS02_MATERIAL_NOT_MATCHING_REQUEST');
 });
 const material=await post(jai,master,materialBody(p,'MAIN'));assert.equal(material.materialName,p.requestedName);assert.equal(material.defaultUomId,uom.id);
 assert.equal((await call(jai,master+'/'+material.id)).id,material.id);
 await deniedWithoutWrite(async()=>{
  await decide(nancy,approved,'CREATOR_LINK','Different creator cannot claim source',{createdMaterialId:material.id},409,'SS02_AUTHORIZED_CANONICAL_CREATE_EVIDENCE_REQUIRED');
  await call(store,master+'/'+material.id,{status:403,code:'PERMISSION_DENIED'});
 });
 const linked=await decide(jai,approved,'CREATOR_LINK','Link actual canonical creation',{createdMaterialId:material.id});assert.equal(linked.status,'COMPLETED');assert.equal(linked.linkedMaterialId,material.id);assert.equal(linked.materialCreated,false);assert.equal(linked.version,3);
 const completed=(await call(store,path)).find(r=>r.requestId===requested.requestId);assert.equal(completed.status,'COMPLETED');assert.equal(completed.linkedMaterialId,material.id);assert.equal(completed.requestedByUserId,store.id);assert.equal(completed.pmUserId,pm.id);assert.equal(completed.creatorUserId,jai.id);assert.equal(completed.lastEventId,linked.expectedEventId);
 assert.deepEqual(await call(pm,path),await call(store,path));assert.deepEqual(await call(jai,path),await call(store,path));
 await deniedWithoutWrite(async()=>{
  await decide(jai,approved,'CREATOR_LINK','Stale link replay',{createdMaterialId:material.id},409,'SS02_STALE_REVIEW');
  await post(store,path,p,409,'SS02_MATERIAL_ALREADY_EXISTS');
 });
 const returned=await post(store,path,proposal('RETURN'));const terminal=await decide(pm,returned,'PM_RETURN','Return for corrected request');assert.equal(terminal.status,'RETURNED');assert.equal(terminal.version,2);
 await deniedWithoutWrite(()=>decide(jai,terminal,'CREATOR_LINK','Returned request cannot complete',{createdMaterialId:material.id},403,'SS02_LIVE_ROLE_OR_PERMISSION_DENIED'));
 const rows=await auditRows(),chain=rows.filter(r=>r.entityId===requested.requestId).sort((a,b)=>a.newValues.version-b.newValues.version);
 assert.deepEqual(chain.map(r=>r.action),['REQUEST','PM_APPROVE','CREATOR_LINK']);assert.deepEqual(chain.map(r=>r.actorUserId),[store.id,pm.id,jai.id]);
 for(let i=0;i<chain.length;i++){const v=chain[i].newValues;assert.equal(v.version,i+1);assert.equal(v.previousEventId,i?chain[i-1].id:null);assert.equal(v.effect,'NO_MATERIAL_WRITE');assert.equal(v.projectId,project.id);assert.equal(v.companyId,company.id);assert.equal(v.requestedName,p.requestedName);}
 const canonical=rows.filter(r=>r.entityType==='MATERIAL');assert.equal(canonical.length,1);assert.equal(canonical[0].entityId,material.id);assert.equal(canonical[0].actorUserId,jai.id);assert.equal(canonical[0].action,'CREATE');assert.ok(canonical[0].occurredAt>=chain[1].occurredAt);assert.ok(canonical[0].occurredAt<=chain[2].occurredAt);
 assert.equal(rows.length,6);assert.equal((await materials()).length,1);assert.deepEqual(await physicalSnapshot(),initial);
 await db.userSession.update({where:{id:jai.tokens.sessionId},data:{revokedAt:new Date()}});
 await deniedWithoutWrite(async()=>{await call(jai,path,{status:401,code:'INVALID_SESSION'});await post(jai,master,materialBody(proposal('REVOKED'),'REVOKED'),401,'INVALID_SESSION');});
 assert.equal((await call(store,path)).find(r=>r.requestId===returned.requestId).status,'RETURNED');
 console.log('ROLE_R15_SS02_CANONICAL_HTTP_JOURNEY_PASS');
}finally{try{if(app)await app.close();}finally{await rm(temp,{recursive:true,force:true});}}
