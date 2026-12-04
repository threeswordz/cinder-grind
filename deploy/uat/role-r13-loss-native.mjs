// SS13: real HTTP + PostgreSQL loss-case journey, only in a fresh coordinator-owned fixture.
// No retained database, named-user grant, production runtime, or human acceptance.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runLossJourney} from './role-r13-loss-journey.mjs';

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
const temp=await mkdtemp(join(tmpdir(),'erp-role-r13-'));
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
 const suffix=randomUUID().slice(0,8),codes=['inventory.stock.view','documents.document.view'];
 const permissions=await Promise.all(codes.map(permissionCode=>db.permission.upsert({where:{permissionCode},update:{},create:{permissionCode,moduleCode:permissionCode.startsWith('inventory.')?'INVENTORY':'DOCUMENTS'}})));
 const company=await db.company.create({data:{companyCode:'R12-'+suffix,companyName:'Disposable R12'}});
 const foreign=await db.company.create({data:{companyCode:'F12-'+suffix,companyName:'Disposable foreign'}});
 const customer=await db.customer.create({data:{companyId:company.id,customerCode:'C-'+suffix,customerName:'Synthetic customer'}});
 const project=await db.project.create({data:{companyId:company.id,customerId:customer.id,projectCode:'P-'+suffix,projectName:'Synthetic site',contractValue:'1000',plannedStartDate:new Date('2026-11-01T00:00:00Z'),plannedCompletionDate:new Date('2026-12-31T00:00:00Z')}});
 const site=await db.warehouse.create({data:{companyId:company.id,projectId:project.id,warehouseCode:'S-'+suffix,warehouseName:'Synthetic site',isSiteWarehouse:true}});
 const central=await db.warehouse.create({data:{companyId:company.id,warehouseCode:'M-'+suffix,warehouseName:'Synthetic central',isSiteWarehouse:false}});
 const uom=await db.unitOfMeasure.create({data:{companyId:company.id,uomCode:'EA',uomName:'Each',decimalPlaces:0}});
 await db.material.create({data:{companyId:company.id,materialCode:'MAT-'+suffix,materialName:'Synthetic cement',materialCategory:'Cement',defaultUomId:uom.id}});
 const roles=new Map();
 async function actor(c,code,label,assigned){
  const key=c.id+':'+code;
  if(!roles.has(key)){
   const role=await db.role.create({data:{companyId:c.id,roleCode:code,roleName:'Synthetic '+code}});
   await db.rolePermission.createMany({data:permissions.map(permission=>({roleId:role.id,permissionId:permission.id}))});roles.set(key,role.id);
  }
  const employee=await db.employee.create({data:{companyId:c.id,employeeCode:label+'-'+suffix,employeeName:'Synthetic '+label}});
  const user=await db.user.create({data:{companyId:c.id,employeeId:employee.id,email:label+'-'+suffix+'@example.invalid',displayName:'Synthetic '+label,passwordHash:'not-used'}});
  await db.userRole.create({data:{companyId:c.id,userId:user.id,roleId:roles.get(key)}});
  if(assigned)await db.projectMember.create({data:{projectId:project.id,employeeId:employee.id,projectRole:code}});
  const tokens=await sessions.create({id:user.id,companyId:c.id,email:user.email,passwordHash:user.passwordHash});
  return {id:user.id,companyId:c.id,code,employeeId:employee.id,tokens};
 }
 const n=await actor(company,'FINANCE_MANAGER','fm',true),s=await actor(company,'STOREKEEPER','store',true),p=await actor(company,'PROJECT_MANAGER','pm',true),f=await actor(company,'PROJECT_ENGINEER','engineer',true),u=await actor(company,'STOREKEEPER','unassigned',false),x=await actor(foreign,'FINANCE_MANAGER','foreign',false),ben=await actor(company,'MANAGEMENT','mgmt',true),dual=await actor(company,'STOREKEEPER','dual',true);
 await db.userRole.create({data:{companyId:company.id,userId:dual.id,roleId:roles.get(company.id+':PROJECT_MANAGER')}});
 const actors={store:s,pm:p,ben,nancy:n,foreman:f,unassigned:u,foreign:x,dual};
 async function call(a,path,{method='GET',body,status=200,code,csrf=true}={}){
  const response=await fetch(base+path,{method,redirect:'error',signal:AbortSignal.timeout(15000),headers:{Cookie:'erp_session='+a.tokens.sessionToken,...(csrf?{'X-CSRF-Token':a.tokens.csrfToken}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  assert.equal(response.status,status,method+' '+path+' unexpected HTTP status');
  if(status===204)return;
  const payload=await response.json();
  if(status>=400){assert.equal(payload.code,code);assert.ok(!Object.hasOwn(payload,'data'));return;}
  if(path.startsWith('/inventory/'))assert.equal(response.headers.get('cache-control'),'private, no-store');
  return payload.data;
 }
 for(const a of Object.values(actors)){const me=await call(a,'/auth/me');assert.equal(me.id,a.id);assert.equal(me.companyId,a.companyId);assert.deepEqual([...me.roleCodes].sort(),a===dual?['PROJECT_MANAGER','STOREKEEPER']:[a.code]);assert.deepEqual([...me.permissions].sort(),[...codes].sort());}
 // Metadata-only synthetic PROJECT evidence; this is not upload or document-byte verification.
 const dt=await db.documentType.create({data:{companyId:company.id,documentTypeCode:'LOSS',documentTypeName:'Synthetic loss evidence'}});
 const doc=await db.document.create({data:{companyId:company.id,documentTypeId:dt.id,fileName:'synthetic-loss.txt',storageProvider:'LOCAL',storageKey:'synthetic-'+suffix,mimeType:'text/plain',fileSizeBytes:20,checksum:'a'.repeat(64),uploadedByUserId:s.id}});
 await db.documentLink.create({data:{documentId:doc.id,entityType:'PROJECT',entityId:project.id,linkedByUserId:s.id}});
 const material=await db.material.findFirstOrThrow({where:{companyId:company.id}});
 const input={projectId:project.id,warehouseId:site.id,materialId:material.id,uomId:uom.id,quantity:'3.5000',kind:'DAMAGE',occurredOn:'2026-11-22',finderName:'Synthetic finder',place:'Synthetic site warehouse',cause:'Synthetic damage report',proposedDisposition:'DISPOSAL',evidenceDocumentIds:[doc.id]};
 const auditRows=()=>db.auditLog.findMany({where:{entityType:'STOCK_LOSS_CASE'},orderBy:{id:'asc'}});
 const physicalSnapshot=()=>Promise.all([db.stockCount.findMany(),db.stockTransaction.findMany(),db.directCostPosting.findMany(),db.supplierInvoice.findMany(),db.payment.findMany()]);
 const mutateEvidence=()=>db.document.update({where:{id:doc.id},data:{checksum:'b'.repeat(64)}});
 await runLossJourney({call,actors,input,auditRows,physicalSnapshot,mutateEvidence});
 console.log('ROLE_R13_SS13_NATIVE_JOURNEY_PASS');
}finally{try{if(app)await app.close();}finally{await rm(temp,{recursive:true,force:true});}}
