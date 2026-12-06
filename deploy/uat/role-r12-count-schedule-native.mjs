// NANCY-07 / SS12: real HTTP + PostgreSQL journey, only in a fresh coordinator-owned fixture.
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
const temp=await mkdtemp(join(tmpdir(),'erp-role-r12-'));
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
 const suffix=randomUUID().slice(0,8),view='inventory.stock_count.view';
 const permission=await db.permission.upsert({where:{permissionCode:view},update:{},create:{permissionCode:view,moduleCode:'INVENTORY'}});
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
   await db.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});roles.set(key,role.id);
  }
  const employee=await db.employee.create({data:{companyId:c.id,employeeCode:label+'-'+suffix,employeeName:'Synthetic '+label}});
  const user=await db.user.create({data:{companyId:c.id,employeeId:employee.id,email:label+'-'+suffix+'@example.invalid',displayName:'Synthetic '+label,passwordHash:'not-used'}});
  await db.userRole.create({data:{companyId:c.id,userId:user.id,roleId:roles.get(key)}});
  if(assigned)await db.projectMember.create({data:{projectId:project.id,employeeId:employee.id,projectRole:code}});
  const tokens=await sessions.create({id:user.id,companyId:c.id,email:user.email,passwordHash:user.passwordHash});
  return {id:user.id,companyId:c.id,code,employeeId:employee.id,tokens};
 }
 const n=await actor(company,'FINANCE_MANAGER','fm',true),s=await actor(company,'STOREKEEPER','store',true),p=await actor(company,'PROJECT_MANAGER','pm',true),f=await actor(company,'PROJECT_ENGINEER','engineer',true),u=await actor(company,'STOREKEEPER','unassigned',false),x=await actor(foreign,'FINANCE_MANAGER','foreign',false);
 async function call(a,path,{method='GET',body,status=200,code,csrf=true}={}){
  const response=await fetch(base+path,{method,redirect:'error',signal:AbortSignal.timeout(15000),headers:{Cookie:'erp_session='+a.tokens.sessionToken,...(csrf?{'X-CSRF-Token':a.tokens.csrfToken}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  assert.equal(response.status,status,method+' '+path+' unexpected HTTP status');
  if(status===204)return;
  const payload=await response.json();
  if(status>=400){assert.equal(payload.code,code);assert.ok(!Object.hasOwn(payload,'data'));return;}
  if(path.startsWith('/inventory/'))assert.equal(response.headers.get('cache-control'),'private, no-store');
  return payload.data;
 }
 for(const a of [n,s,p,f,u,x]){const me=await call(a,'/auth/me');assert.equal(me.id,a.id);assert.equal(me.companyId,a.companyId);assert.deepEqual(me.roleCodes,[a.code]);assert.deepEqual(me.permissions,[view]);}
 const path='/inventory/stock-count-schedules/projects/'+project.id+'/sites/'+site.id,read=path+'?asOfDate=2026-11-30';
 const body={materialCategory:'Cement',firstDueDate:'2026-11-29',intervalDays:14,status:'ACTIVE',reason:'Synthetic schedule',expectedPreviousEventId:null};
 const set=(a,input=body,status=201,code,csrf=true)=>call(a,path,{method:'POST',body:input,status,code,csrf});
 const auditRows=()=>db.auditLog.findMany({where:{companyId:company.id,entityType:'STOCK_COUNT_SCHEDULE',entityId:site.id,action:'SET'},orderBy:{id:'asc'}});
 const physical=()=>Promise.all([db.stockCount.findMany({where:{companyId:company.id}}),db.stockTransaction.findMany({where:{companyId:company.id}}),db.directCostPosting.findMany({where:{companyId:company.id}})]);
 const before=await physical();assert.deepEqual(before,[[],[],[]]);assert.deepEqual(await auditRows(),[]);
 assert.deepEqual((await call(s,read)).schedules,[]);
 const first=await set(n);assert.equal(first.version,1);assert.equal(first.changedByUserId,n.id);assert.equal(first.financeWriteOffAuthorized,false);
 const current=await call(s,read);assert.deepEqual(await call(p,read),current);assert.equal(current.schedules.length,1);assert.equal(current.schedules[0].nextDueDate,'2026-12-13');assert.equal(current.completedPhysicalCountsAssessed,false);
 const old=await auditRows();assert.equal(old.length,1);assert.equal(old[0].id,current.schedules[0].lastEventId);assert.equal(old[0].actorUserId,n.id);assert.equal(old[0].newValues.effect,'SITE_COUNT_CALENDAR_ONLY_NO_QUANTITY_OR_FINANCE');
 for(const a of [s,p,f])await set(a,body,403,'COUNT_SCHEDULE_LIVE_PERMISSION_DENIED');
 await call(f,read,{status:403,code:'COUNT_SCHEDULE_LIVE_PERMISSION_DENIED'});
 await call(u,read,{status:403,code:'PROJECT_ACCESS_DENIED'});await call(x,read,{status:404,code:'PROJECT_NOT_FOUND'});
 await set(n,body,403,'CSRF_TOKEN_INVALID',false);await set(n,body,409,'COUNT_SCHEDULE_STALE_VERSION');
 await call(n,path.replace(site.id,central.id)+'?asOfDate=2026-11-30',{status:422,code:'COUNT_SCHEDULE_ACTIVE_SITE_WAREHOUSE_REQUIRED'});
 assert.deepEqual(await auditRows(),old);assert.deepEqual(await call(s,read),current);
 const second=await set(n,{...body,status:'PAUSED',expectedPreviousEventId:old[0].id});assert.equal(second.version,2);
 const paused=await call(p,read);assert.equal(paused.schedules[0].nextDueDate,null);assert.equal(paused.schedules[0].status,'PAUSED');
 const rows=await auditRows();assert.equal(rows.length,2);const tail=rows.find(row=>row.id===paused.schedules[0].lastEventId);assert.equal(tail.actorUserId,n.id);assert.equal(tail.newValues.previousEventId,old[0].id);assert.equal(tail.newValues.version,2);
 await call(s,'/auth/logout',{method:'POST',status:204});await call(s,read,{status:401,code:'INVALID_SESSION'});
 assert.deepEqual(await auditRows(),rows);assert.deepEqual(await physical(),before);
 console.log('ROLE_R12_COUNT_SCHEDULE_NATIVE_JOURNEY_PASS');
}finally{try{if(app)await app.close();}finally{await rm(temp,{recursive:true,force:true});}}
