// Actual ERP adapter; run only against a freshly migrated disposable database.
// No schema, migration, retained data, deployment or Production operations.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {probeSecurity} from './sec01-http-probe.mjs';

export function assertDisposableTarget(env){
 let url;try{url=new URL(env.DATABASE_URL??'');}catch{throw new Error('DISPOSABLE_SECURITY_DATABASE_REQUIRED');}
 assert.ok(env.SECURITY_DISPOSABLE_ACK==='YES'&&env.NODE_ENV==='test'&&['postgresql:','postgres:'].includes(url.protocol)&&['127.0.0.1','localhost'].includes(url.hostname)&&/^\/erp_security_r2_[a-f0-9]{12}$/.test(url.pathname)&&!url.hash&&[...url.searchParams].every(([k,v])=>k==='schema'&&v==='public'),'DISPOSABLE_SECURITY_DATABASE_REQUIRED');
 assert.ok(!env.XP_MIGRATION_DATABASE_URL,'MIGRATION_CREDENTIAL_NOT_ALLOWED');
 return url.pathname.slice(1);
}
async function run(){
 const expected=assertDisposableTarget(process.env);
 const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
 require('reflect-metadata');
 const {NestFactory}=require('@nestjs/core');
 const {AppModule}=require('./dist/app.module.js');
 const {PrismaService}=require('./dist/prisma/prisma.service.js');
 const {PasswordService}=require('./dist/auth/password.service.js');
 const {securityHeadersMiddleware}=require('./dist/common/security-headers.js');
 const {ProblemDetailsFilter}=require('./dist/common/problem-details.filter.js');
 const db=new PrismaService();let app,storage;
 try{
  await db.$connect();
  const result=await db.$queryRaw`SELECT current_database() AS name`;
  assert.ok(result.length===1&&result[0].name===expected,'DATABASE_IDENTITY_MISMATCH');
  assert.equal(await db.company.count(),0,'DISPOSABLE_COMPANIES_NOT_EMPTY');
  assert.equal(await db.user.count(),0,'DISPOSABLE_USERS_NOT_EMPTY');
  storage=await mkdtemp(join(tmpdir(),'erp-security-r2-'));process.env.STORAGE_ROOT=storage;
  const permission=await db.permission.findUniqueOrThrow({where:{permissionCode:'projects.project.view'}});
  const password=randomBytes(32).toString('hex'),passwordHash=await new PasswordService().hash(password);
  const actors=await db.$transaction(async tx=>{
   const companies=[];for(const n of [1,2])companies.push(await tx.company.create({data:{companyCode:'SEC'+n,companyName:'Synthetic security company '+n}}));
   const result=[];
   for(const n of [1,2,3]){
    const companyId=companies[n===3?1:0].id;
    const customer=await tx.customer.create({data:{companyId,customerCode:'SEC-C'+n,customerName:'Synthetic customer'}});
    const project=await tx.project.create({data:{companyId,customerId:customer.id,projectCode:'SEC-P'+n,projectName:'Synthetic security project '+n,contractValue:'0',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2027-12-31')}});
    const employee=await tx.employee.create({data:{companyId,employeeCode:'SEC-E'+n,employeeName:'Synthetic employee'}});
    const user=await tx.user.create({data:{companyId,employeeId:employee.id,email:'sec-r2-'+n+'@example.invalid',displayName:'Synthetic security actor',passwordHash}});
    const role=await tx.role.create({data:{companyId,roleCode:'SEC-R'+n,roleName:'Synthetic project viewer'}});
    await tx.rolePermission.create({data:{roleId:role.id,permissionId:permission.id}});
    await tx.userRole.create({data:{companyId,userId:user.id,roleId:role.id}});
    await tx.projectMember.create({data:{projectId:project.id,employeeId:employee.id,projectRole:'Synthetic viewer'}});
    result.push({userId:user.id,companyId,projectId:project.id,email:user.email,password});
   }
   return result;
  });
  app=await NestFactory.create(AppModule,{logger:false});app.setGlobalPrefix('api/v1');app.use(securityHeadersMiddleware(false));app.useGlobalFilters(new ProblemDetailsFilter());await app.listen(0,'127.0.0.1');
  const proof=await probeSecurity({base:(await app.getUrl())+'/api/v1',disposable:true,actors});
  const active=await db.userSession.count({where:{userId:{in:actors.map(a=>a.userId)},revokedAt:null,expiresAt:{gt:new Date()}}});assert.equal(active,0,'ACTIVE_SYNTHETIC_SESSIONS_REMAIN');
  process.stdout.write(JSON.stringify({...proof,activeSessions:active,actualApplication:true})+'\n');
 }finally{try{await app?.close();}finally{await db.$disconnect();if(storage)await rm(storage,{recursive:true,force:true});}}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 run().catch(()=>{process.stderr.write('SEC01_ACTUAL_ERP_HTTP_HOLD\n');process.exitCode=1;});
}
