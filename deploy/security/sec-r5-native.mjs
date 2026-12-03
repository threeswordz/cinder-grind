// Held synthetic native delta. No production or restricted-role admission claim.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {assertTarget,assertCatalog} from './sec-r4-evidence.mjs';
import {verifyDenied} from './sec05-denial-receipt.mjs';
import {verifyReset} from './sec01-session-receipt.mjs';
import {verifyGrant,verifyDocumentBoundary} from './sec-r5-boundaries.mjs';
import {verifyProjectProjection} from './sec03-document-projection-receipt.mjs';
export function target(env){
 const u=new URL(env.DATABASE_URL??'');assert.ok(/^\/erp_security_r5_[a-f0-9]{12}$/.test(u.pathname),'ROUND5_TARGET_HOLD');
 u.pathname=u.pathname.replace('r5_','r4_');assertTarget({...env,DATABASE_URL:u.href});return u.pathname.slice(1).replace('r4_','r5_');
}
async function run(){
 const name=target(process.env),require=createRequire(new URL('../../apps/api/package.json',import.meta.url));require('reflect-metadata');
 const {NestFactory}=require('@nestjs/core'),{AppModule}=require('./dist/app.module.js'),{PrismaService}=require('./dist/prisma/prisma.service.js'),{PasswordService}=require('./dist/auth/password.service.js');
 const {securityHeadersMiddleware}=require('./dist/common/security-headers.js'),{ProblemDetailsFilter}=require('./dist/common/problem-details.filter.js'),{CorrelationIdMiddleware}=require('./dist/common/correlation-id.middleware.js'),{OperationalLoggingMiddleware}=require('./dist/common/operational-logging.middleware.js');
 const db=new PrismaService();let app,storage;const logs=[],sessions=[];
 try{
  await db.$connect();assertCatalog(await db.$queryRaw`SELECT current_database() AS name, current_user = pg_get_userbyid(datdba) AS owned, current_setting('server_version_num')::int AS version FROM pg_database WHERE datname=current_database()`,name);
  assert.equal(await db.company.count(),0);assert.equal(await db.user.count(),0);
  storage=await mkdtemp(join(tmpdir(),'erp-security-r5-'));process.env.STORAGE_ROOT=storage;process.env.HR_PRIVATE_KEYS=JSON.stringify({synthetic:randomBytes(32).toString('base64')});process.env.HR_PRIVATE_ACTIVE_KEY_ID='synthetic';
  const password=randomBytes(32).toString('hex'),passwordHash=await new PasswordService().hash(password);
  const codes=['projects.project.view','admin.users.manage','admin.permissions.assign','documents.document.view','documents.document.upload','documents.document.link','hr.documents.view','hr.documents.manage'];
  const permissions=await db.permission.findMany({where:{permissionCode:{in:codes}}});assert.equal(permissions.length,codes.length);
  const company=await db.company.create({data:{companyCode:'R5-A',companyName:'Synthetic A'}}),foreign=await db.company.create({data:{companyCode:'R5-B',companyName:'Synthetic B'}});
  const customer=await db.customer.create({data:{companyId:company.id,customerCode:'R5-C',customerName:'Synthetic customer'}});
  const project=await db.project.create({data:{companyId:company.id,customerId:customer.id,projectCode:'R5-P',projectName:'Synthetic project',contractValue:'0',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2027-12-31')}});
  async function role(companyId,tag,grants,isActive=true){const r=await db.role.create({data:{companyId,roleCode:tag,roleName:tag,isActive}});await db.rolePermission.createMany({data:permissions.filter(p=>grants.includes(p.permissionCode)).map(p=>({roleId:r.id,permissionId:p.id}))});return r;}
  async function actor(c,tag,grants){const employee=await db.employee.create({data:{companyId:c.id,employeeCode:tag,employeeName:'Synthetic actor'}}),r=await role(c.id,tag,grants),user=await db.user.create({data:{companyId:c.id,employeeId:employee.id,email:tag.toLowerCase()+'@example.invalid',displayName:tag,passwordHash}});await db.userRole.create({data:{companyId:c.id,userId:user.id,roleId:r.id}});if(c.id===company.id)await db.projectMember.create({data:{projectId:project.id,employeeId:employee.id,projectRole:tag}});return {user,employee,role:r};}
  const admin=await actor(company,'ADMIN',['admin.users.manage','admin.permissions.assign']),viewer=await actor(company,'VIEWER',['projects.project.view','documents.document.view']),hr=await actor(company,'HR',['documents.document.view','documents.document.upload','documents.document.link','hr.documents.view','hr.documents.manage']),other=await actor(foreign,'FOREIGN',['documents.document.view']);
  const inactive=await role(company.id,'INACTIVE',[],false),replacement=await role(company.id,'REPLACEMENT',['projects.project.view']);
  await db.hrCompanyAccess.create({data:{companyId:company.id,userId:hr.user.id,category:'documents',reasonCode:'OWNER_APPROVED_SCOPE',updatedByUserId:admin.user.id}});
  const type=await db.documentType.create({data:{companyId:company.id,documentTypeCode:'R5-D',documentTypeName:'Synthetic evidence'}});
  const logger={log(message,context){if(context==='Operational'&&typeof message==='string')logs.push(JSON.parse(message));},error(){},warn(){},debug(){},verbose(){},fatal(){}};
  app=await NestFactory.create(AppModule,{logger});app.setGlobalPrefix('api/v1');const corr=new CorrelationIdMiddleware(),op=new OperationalLoggingMiddleware();app.use(corr.use.bind(corr));app.use(op.use.bind(op));app.use(securityHeadersMiddleware(false));app.useGlobalFilters(new ProblemDetailsFilter());await app.listen(0,'127.0.0.1');const base=(await app.getUrl())+'/api/v1';
  const call=(path,s,method='GET',body,csrf=true)=>fetch(base+path,{method,redirect:'error',signal:AbortSignal.timeout(10000),headers:{...(s?{Cookie:s.cookie,...(csrf?{'x-csrf-token':s.csrf}:{})}:{}),...(body&&!(body instanceof FormData)?{'Content-Type':'application/json'}:{})},...(body?{body:body instanceof FormData?body:JSON.stringify(body)}:{})});
  async function login(a){const r=await call('/auth/login',null,'POST',{email:a.user.email,password});assert.equal(r.status,201);const s={a,cookie:r.headers.get('set-cookie').split(';')[0],csrf:(await r.json()).data.csrfToken};sessions.push(s);assert.equal((await(await call('/auth/me',s)).json()).data.id,a.user.id);return s;}
  const sa=await login(admin),sv=await login(viewer),sv2=await login(viewer),sh=await login(hr),so=await login(other);
  const snapshot=async()=>({roles:await db.userRole.findMany({orderBy:{id:'asc'}}),permissions:await db.rolePermission.findMany({orderBy:{id:'asc'}}),sessions:await db.userSession.findMany({orderBy:{id:'asc'}}),audits:await db.auditLog.findMany({orderBy:{id:'asc'}}),documents:await db.document.findMany({orderBy:{id:'asc'}}),links:await db.documentLink.findMany({orderBy:{id:'asc'}})});
  let denials=0;
  async function deny(path,s,status,code,detail,method='GET',body,csrf=true){const before=await snapshot(),response=await call(path,s,method,body,csrf);await verifyDenied({response,method,path:'/api/v1'+path,status,code,detail,before,after:await snapshot(),logs});denials++;}
  const roles=a=>'/admin/users/'+a.user.id+'/roles',perms=a=>'/admin/roles/'+a.role.id+'/permissions';
  await deny(roles(admin),sa,403,'SELF_ROLE_CHANGE_DENIED','You cannot change your own role assignments through User Management.','PUT',{roleIds:[replacement.id]});
  await deny(roles(other),sa,404,'ADMIN_RECORD_NOT_FOUND','User not found.','PUT',{roleIds:[replacement.id]});
  for(const id of [other.role.id,inactive.id])await deny(roles(viewer),sa,422,'INVALID_ROLE','All assigned Roles must be active and belong to the same company.','PUT',{roleIds:[id]});
  await deny(perms(admin),sa,403,'SELF_ROLE_PERMISSION_CHANGE_DENIED','You cannot change Permissions on a Role currently assigned to your own account.','PUT',{permissionCodes:[]});
  await deny(perms(viewer),sa,422,'UNKNOWN_PERMISSION','One or more permission codes are not system-defined.','PUT',{permissionCodes:['synthetic.unknown.permission']});
  await deny(roles(hr),sv,403,'PERMISSION_DENIED','You do not have permission to perform this action.','PUT',{roleIds:[]});
  await deny(roles(viewer),sa,403,'CSRF_TOKEN_INVALID','A valid CSRF token is required.','PUT',{roleIds:[replacement.id]},false);
  // New positive role replacement (not the completed password reset journey).
  const selected=()=>db.userSession.findMany({select:{id:true,userId:true,tokenHash:true,csrfTokenHash:true,expiresAt:true,revokedAt:true}}),beforeChange=await selected(),beforeRoles=await db.userRole.findMany(),started=new Date();
  const changed=await call(roles(viewer),sa,'PUT',{roleIds:[replacement.id]});assert.equal(changed.status,200);await changed.text();verifyReset(beforeChange,await selected(),viewer.user.id,started,new Date());
  assert.deepEqual((await db.userRole.findMany({where:{userId:viewer.user.id},select:{roleId:true}})).map(x=>x.roleId),[replacement.id]);
  const correlationId=changed.headers.get('x-correlation-id'),changes=await db.auditLog.findMany({where:{correlationId}});verifyGrant({before:beforeRoles,after:await db.userRole.findMany(),audits:changes,logs,companyId:company.id,actorId:admin.user.id,targetId:viewer.user.id,roleId:replacement.id,correlationId,path:'/api/v1'+roles(viewer)});
  for(const s of [sv,sv2])assert.equal((await call('/auth/me',s)).status,401);for(const s of [sa,sh,so])assert.equal((await call('/auth/me',s)).status,200);
  const renewed=await login(viewer);assert.equal((await call('/auth/me',renewed)).status,200);await deny('/documents/projects/'+project.id,renewed,403,'PERMISSION_DENIED','You do not have permission to perform this action.');
  const ordinary=Buffer.from('%PDF-1.4\nSynthetic ordinary document\n'),secret=Buffer.from('SYNTHETIC_PRIVATE_'+randomUUID());
  const projectPath='/documents/projects/'+project.id,hrPath='/hr/companies/'+company.id+'/employees/'+hr.employee.id+'/documents';
  function form(bytes,privateDoc){const f=new FormData();f.set('documentTypeId',type.id);if(privateDoc){f.set('requestId',randomUUID());f.set('expectedVersion','0');}f.set('file',new Blob([bytes],{type:privateDoc?'text/plain':'application/pdf'}),privateDoc?'private.txt':'ordinary.pdf');return f;}
  let r=await call(projectPath,sh,'POST',form(ordinary,false));assert.equal(r.status,201);const doc=(await r.json()).data.id;
  r=await call(hrPath,sh,'POST',form(secret,true));assert.equal(r.status,201);await r.text();const attachment=await db.hrDocumentAttachment.findFirstOrThrow({where:{employeeId:hr.employee.id,version:1}});
  await verifyDocumentBoundary({listing:await call(projectPath,sh),ordinary:await call(projectPath+'/'+doc+'/download',sh),privateFile:await call(hrPath+'/'+attachment.id+'/download',sh),ordinaryId:doc,privateId:attachment.documentId,ordinaryBytes:ordinary,privateBytes:secret});
  const expected=await db.document.findUniqueOrThrow({where:{id:doc},select:{id:true,documentTypeId:true,fileName:true,storageProvider:true,mimeType:true,fileSizeBytes:true,checksum:true,uploadedAt:true,isActive:true,documentType:{select:{id:true,documentTypeCode:true,documentTypeName:true}},uploadedBy:{select:{id:true,displayName:true}}}});
  await verifyProjectProjection(await call(projectPath,sh),{...expected,uploadedAt:expected.uploadedAt.toISOString()},attachment.documentId);
  await deny(projectPath+'/'+attachment.documentId+'/download',sh,404,'DOCUMENT_NOT_FOUND','Document not found.');
  await deny(projectPath+'/'+doc+'/download',so,404,'PROJECT_NOT_FOUND','Project not found.');
  await deny(hrPath+'/'+attachment.id+'/download',sa,403,'PERMISSION_DENIED','You do not have permission to perform this action.');
  for(const s of sessions){assert.ok([204,401].includes((await call('/auth/logout',s,'POST')).status));assert.equal((await call('/auth/me',s)).status,401);}
  assert.equal(await db.userSession.count({where:{revokedAt:null,expiresAt:{gt:new Date()}}}),0);
  process.stdout.write(JSON.stringify({status:'SEC_R5_NATIVE_PASS',denials,roleReplacement:true,privateDocumentBoundary:true,restrictedRuntimeVerified:false,productionAuthorized:false})+'\n');
 }finally{try{await app?.close();}finally{await db.$disconnect();if(storage)await rm(storage,{recursive:true,force:true});delete process.env.HR_PRIVATE_KEYS;delete process.env.HR_PRIVATE_ACTIVE_KEY_ID;}}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))run().catch(()=>{process.stderr.write('SEC_R5_NATIVE_HOLD\n');process.exitCode=1;});
