// Round 3 actual application matrix. Only a newly migrated, seeded, owned test DB.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {probeConfidential} from './sec03-confidential-probe.mjs';

export function assertRound3Target(env){
 let url;try{url=new URL(env.DATABASE_URL??'');}catch{throw new Error('OWNED_SECURITY_TARGET_REQUIRED');}
 assert.ok(env.NODE_ENV==='test'&&env.SECURITY_DISPOSABLE_ACK==='YES'&&['postgresql:','postgres:'].includes(url.protocol)&&url.hostname==='127.0.0.1'&&url.port&&url.username&&/^\/erp_security_r3_[a-f0-9]{12}$/.test(url.pathname)&&!url.hash&&[...url.searchParams].length===1&&url.searchParams.get('schema')==='public','OWNED_SECURITY_TARGET_REQUIRED');
 assert.ok(!Object.keys(env).some(k=>k.startsWith('HR_PRIVATE_')||k.startsWith('XP_CHECK_')||k==='XP_MIGRATION_DATABASE_URL'),'NON_SYNTHETIC_CREDENTIAL_ENVIRONMENT');
 return url.pathname.slice(1);
}
export function assertOwnedDatabase(rows,expected){
 assert.ok(Array.isArray(rows)&&rows.length===1&&rows[0].name===expected&&rows[0].owned===true,'DATABASE_OWNERSHIP_HOLD');
}
async function run(){
 const expected=assertRound3Target(process.env);
 const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
 require('reflect-metadata');
 const {NestFactory}=require('@nestjs/core');
 const {AppModule}=require('./dist/app.module.js');
 const {PrismaService}=require('./dist/prisma/prisma.service.js');
 const {PasswordService}=require('./dist/auth/password.service.js');
 const {securityHeadersMiddleware}=require('./dist/common/security-headers.js');
 const {ProblemDetailsFilter}=require('./dist/common/problem-details.filter.js');
 const {CorrelationIdMiddleware}=require('./dist/common/correlation-id.middleware.js');
 const db=new PrismaService();let app,storage;
 try{
  await db.$connect();
  assertOwnedDatabase(await db.$queryRaw`SELECT current_database() AS name, current_user = pg_get_userbyid(datdba) AS owned FROM pg_database WHERE datname = current_database()`,expected);
  assert.equal(await db.company.count(),0,'DISPOSABLE_COMPANIES_NOT_EMPTY');
  assert.equal(await db.user.count(),0,'DISPOSABLE_USERS_NOT_EMPTY');
  storage=await mkdtemp(join(tmpdir(),'erp-security-r3-'));process.env.STORAGE_ROOT=storage;
  process.env.HR_PRIVATE_KEYS=JSON.stringify({synthetic:randomBytes(32).toString('base64')});process.env.HR_PRIVATE_ACTIVE_KEY_ID='synthetic';
  const codes=['projects.project.view','hr.bank.view','hr.bank.manage','finance.ap.view'];
  const permissions=await db.permission.findMany({where:{permissionCode:{in:codes}}});assert.equal(permissions.length,codes.length,'SEEDED_PERMISSIONS_REQUIRED');
  const password=randomBytes(32).toString('hex'),passwordHash=await new PasswordService().hash(password);
  const actors=await db.$transaction(async tx=>{
   const companies=[];for(const n of [1,2])companies.push(await tx.company.create({data:{companyCode:'SEC-R3-'+n,companyName:'Synthetic security company '+n}}));
   const result=[];
   for(const n of [1,2,3]){
    const companyId=companies[n===3?1:0].id;
    const customer=await tx.customer.create({data:{companyId,customerCode:'SEC-C'+n,customerName:'Synthetic customer'}});
    const project=await tx.project.create({data:{companyId,customerId:customer.id,projectCode:'SEC-P'+n,projectName:'Synthetic security project '+n,contractValue:'0',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2027-12-31')}});
    const employee=await tx.employee.create({data:{companyId,employeeCode:'SEC-E'+n,employeeName:'Synthetic employee'}});
    const user=await tx.user.create({data:{companyId,employeeId:employee.id,email:'sec-r3-'+n+'@example.invalid',displayName:'Synthetic security actor',passwordHash}});
    const role=await tx.role.create({data:{companyId,roleCode:'SEC-R'+n,roleName:'Synthetic scoped viewer'}});
    for(const p of permissions.filter(p=>n!==1||p.permissionCode==='projects.project.view'))await tx.rolePermission.create({data:{roleId:role.id,permissionId:p.id}});
    await tx.userRole.create({data:{companyId,userId:user.id,roleId:role.id}});
    await tx.projectMember.create({data:{projectId:project.id,employeeId:employee.id,projectRole:'Synthetic viewer'}});
    result.push({userId:user.id,companyId,projectId:project.id,employeeId:employee.id,email:user.email,password});
   }
   // Direct fixture grants are not the administrative workflow or retained grants.
   for(const x of result.slice(1)){
    const administrator=await tx.user.create({data:{companyId:x.companyId,email:'sec-fixture-admin-'+x.companyId+'@example.invalid',displayName:'Synthetic grant fixture actor',passwordHash}});
    await tx.hrCompanyAccess.create({data:{companyId:x.companyId,userId:x.userId,category:'bank',reasonCode:'OWNER_APPROVED_SCOPE',updatedByUserId:administrator.id}});
   }
   return result;
  });
  app=await NestFactory.create(AppModule,{logger:false});app.setGlobalPrefix('api/v1');const correlation=new CorrelationIdMiddleware();app.use(correlation.use.bind(correlation));app.use(securityHeadersMiddleware(false));app.useGlobalFilters(new ProblemDetailsFilter());await app.listen(0,'127.0.0.1');
  const base=(await app.getUrl())+'/api/v1';
  // Round 2 transport fixtures are accepted; this is the first actual ERP run.
  const {probeSecurity}=await import('./sec01-http-probe.mjs');
  const generic=await probeSecurity({base,disposable:true,actors});
  const proof=await probeConfidential({base,disposable:true,actors});
  assert.equal(await db.hrPrivateRevision.count({where:{employeeId:{in:actors.map(a=>a.employeeId)},category:'bank'}}),2,'UNEXPECTED_PRIVATE_REVISION_COUNT');
  const active=await db.userSession.count({where:{userId:{in:actors.map(a=>a.userId)},revokedAt:null,expiresAt:{gt:new Date()}}});assert.equal(active,0,'ACTIVE_SYNTHETIC_SESSIONS_REMAIN');
  process.stdout.write(JSON.stringify({...proof,generic,activeSessions:active,actualApplication:true})+'\n');
 }finally{try{await app?.close();}finally{await db.$disconnect();if(storage)await rm(storage,{recursive:true,force:true});delete process.env.HR_PRIVATE_KEYS;delete process.env.HR_PRIVATE_ACTIVE_KEY_ID;}}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))run().catch(()=>{process.stderr.write('SEC03_ACTUAL_ERP_HTTP_HOLD\n');process.exitCode=1;});
