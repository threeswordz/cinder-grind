// New Round 4 scenarios only; never reuse a retained or Round 3 database.
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {assertTarget,assertCatalog,verifyPopulatedAp,verifyAuditPair} from './sec-r4-evidence.mjs';
import {assertDenialEnvelope} from './sec03-denial-response.mjs';
import {verifyExpiry,verifyReset} from './sec01-session-receipt.mjs';
// Diagnostic output is restricted to fixed stages, safe assertion labels and HTTP status numbers.
let stage='TARGET';
let httpStatus=null;
let serverFailure=null;
// Record only known SQLSTATE/Prisma codes and fixed classifications, never
// raw exception messages, query parameters, response bodies or credentials.
function classifyServerFailure(error){
 const meta=error?.meta;
 const rawCode=typeof error?.code==='string'?error.code:'';
 const rawState=typeof meta?.code==='string'?meta.code:'';
 const detail=[error?.message,meta?.message].filter(v=>typeof v==='string').join('\n');
 const labels=[
  ['SECURITY_EVENT_PROVENANCE','XP security event evidence not authorized'],
  ['WRITER_FENCE_MISSING','XP Company writer fence not advanced'],
  ['WRITER_RETRY','XP retry from Company authority fence'],
  ['EPOCH_ADVANCE_INVALID','XP authority epoch advance invalid'],
  ['EPOCH_MISSING','XP authority epoch missing'],
  ['SECURITY_TARGET','XP security invalidation target not authorized'],
  ['SECURITY_SCOPE','XP security invalidation scope missing or ambiguous'],
  ['SERIALIZABLE_REQUIRED','XP authority writer requires serializable'],
  ['XID_CAST','cannot cast type xid8 to xid'],
  ['MISSING_FUNCTION','does not exist'],
  ['TRANSACTION_EXPIRED','Transaction already closed'],
 ];
 return {prismaCode:/^P[0-9]{4}$/.test(rawCode)?rawCode:null,sqlState:/^[0-9A-Z]{5}$/.test(rawState)?rawState:null,kind:labels.find(([,phrase])=>detail.includes(phrase))?.[0]??'UNCLASSIFIED'};
}
async function run(){
 const name=assertTarget(process.env),require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
 stage='MODULE_LOAD';
 require('reflect-metadata');const {NestFactory}=require('@nestjs/core');
 const {AppModule}=require('./dist/app.module.js'),{PrismaService}=require('./dist/prisma/prisma.service.js'),{PasswordService}=require('./dist/auth/password.service.js');
 const {securityHeadersMiddleware}=require('./dist/common/security-headers.js'),{ProblemDetailsFilter}=require('./dist/common/problem-details.filter.js'),{CorrelationIdMiddleware}=require('./dist/common/correlation-id.middleware.js'),{OperationalLoggingMiddleware}=require('./dist/common/operational-logging.middleware.js');
 const db=new PrismaService();let app,storage;const logs=[];
 try{
  stage='DATABASE_CATALOG';
  await db.$connect();assertCatalog(await db.$queryRaw`SELECT current_database() AS name, current_user = pg_get_userbyid(datdba) AS owned, current_setting('server_version_num')::int AS version FROM pg_database WHERE datname=current_database()`,name);
  assert.equal(await db.company.count(),0,'COMPANIES_NOT_EMPTY');assert.equal(await db.user.count(),0,'USERS_NOT_EMPTY');
  storage=await mkdtemp(join(tmpdir(),'erp-security-r4-'));process.env.STORAGE_ROOT=storage;
  stage='PERMISSION_CATALOG';
  const codes=['projects.project.view','finance.ap.view','finance.supplier_invoice.create','finance.supplier_invoice.submit','finance.supplier_invoice.approve','finance.supplier_invoice.view','admin.users.manage'];
  const permissions=await db.permission.findMany({where:{permissionCode:{in:codes}}});assert.equal(permissions.length,codes.length,'SEEDED_PERMISSIONS_REQUIRED');
  stage='SYNTHETIC_ACTORS';
  const password=randomBytes(32).toString('hex'),passwordHash=await new PasswordService().hash(password);
  const actor=async(companyId,tag,projectId,grants)=>{
   const employee=await db.employee.create({data:{companyId,employeeCode:tag,employeeName:'Synthetic actor'}});
   const user=await db.user.create({data:{companyId,employeeId:employee.id,email:tag+'@example.invalid',displayName:'Synthetic actor',passwordHash}});
   const role=await db.role.create({data:{companyId,roleCode:tag.toUpperCase(),roleName:tag}});
   await db.userRole.create({data:{companyId,userId:user.id,roleId:role.id}});
   await db.rolePermission.createMany({data:permissions.filter(p=>grants.includes(p.permissionCode)).map(p=>({roleId:role.id,permissionId:p.id}))});
   if(projectId)await db.projectMember.create({data:{projectId,employeeId:employee.id,projectRole:tag}});
   return {userId:user.id,companyId,roleId:role.id,email:user.email};
  };
  const companies=[];for(const n of [1,2])companies.push(await db.company.create({data:{companyCode:'R4-'+n,companyName:'Synthetic security company',baseCurrencyCode:'THB'}}));
  const projects=[];for(const n of [1,2,3]){
   const companyId=companies[n===3?1:0].id;
   const customer=await db.customer.create({data:{companyId,customerCode:'R4-C'+n,customerName:'Synthetic customer'}});
   const project=await db.project.create({data:{companyId,customerId:customer.id,projectCode:'R4-P'+n,projectName:'Synthetic project',contractValue:'0',plannedStartDate:new Date('2026-01-01'),plannedCompletionDate:new Date('2027-12-31')}});
   const supplier=await db.supplier.create({data:{companyId,supplierCode:'R4-S'+n,supplierName:'Synthetic supplier '+n}});
   const maker=await actor(companyId,'maker'+n,project.id,['finance.ap.view','finance.supplier_invoice.view','finance.supplier_invoice.create','finance.supplier_invoice.submit','projects.project.view']);
   const checker=await actor(companyId,'checker'+n,project.id,['finance.supplier_invoice.approve','finance.supplier_invoice.view']);
   const workflow=await db.approvalWorkflow.create({data:{companyId,workflowCode:'R4-W'+n,workflowName:'Synthetic independent check',entityType:'SUPPLIER_INVOICE',steps:{create:{stepNo:1,stepName:'Independent approval',requiredApprovals:1,stepRoles:{create:{roleId:checker.roleId}}}}}});
   projects.push({project,supplier,maker,checker,workflow,amount:(100+n)+'.45',reference:'R4-'+randomUUID()});
  }
  const outsider=await actor(companies[0].id,'outsider',projects[0].project.id,['projects.project.view']);
  const admin=await actor(companies[0].id,'administrator',null,['admin.users.manage']);
  // Capture the real middleware output, not reconstructed request events.
  const logger={log(message,context){if(context==='Operational'&&typeof message==='string'){try{logs.push(JSON.parse(message));}catch{throw Error('OPERATIONAL_LOG_INVALID');}}},error(){},warn(){},debug(){},verbose(){},fatal(){}};
  stage='APPLICATION_START';
  app=await NestFactory.create(AppModule,{logger});app.setGlobalPrefix('api/v1');const correlation=new CorrelationIdMiddleware(),operational=new OperationalLoggingMiddleware();app.use(correlation.use.bind(correlation));app.use(operational.use.bind(operational));app.use(securityHeadersMiddleware(false));const filter=new ProblemDetailsFilter(),originalCatch=filter.catch.bind(filter);
  filter.catch=(exception,host)=>{if(stage==='ADMIN_RESET')serverFailure=classifyServerFailure(exception);return originalCatch(exception,host);};
  app.useGlobalFilters(filter);await app.listen(0,'127.0.0.1');const base=(await app.getUrl())+'/api/v1';
  const sessions=[];let requestCount=0;
  const call=async(path,s,method='GET',body)=>{const r=await fetch(base+path,{method,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000),headers:{...(s?{Cookie:s.cookie,'x-csrf-token':s.csrf}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});requestCount++;httpStatus=r.status;return r;};
  function check(r,status){assert.equal(r.status,status,'HTTP_STATUS');assert.ok(/(?:^|,)\s*no-store\s*(?:,|$)/i.test(r.headers.get('cache-control')??''),'CACHE_HOLD');}
  async function login(a,p=password){const r=await call('/auth/login',null,'POST',{email:a.email,password:p});check(r,201);const cookie=r.headers.get('set-cookie')?.split(';')[0],csrf=(await r.json()).data?.csrfToken;assert.ok(cookie?.startsWith('erp_session=')&&csrf,'LOGIN_HOLD');const s={a,cookie,csrf,hash:createHash('sha256').update(cookie.slice(12)).digest('hex')};sessions.push(s);const me=await call('/auth/me',s);check(me,200);assert.equal((await me.json()).data.id,a.userId,'IDENTITY_HOLD');return s;}
  async function deny(path,s,status,code,method='GET',body){const r=await call(path,s,method,body);check(r,status);assert.ok(!r.headers.has('content-disposition'),'DENIAL_ATTACHMENT');if(code==='PERMISSION_DENIED'){const p=await r.json();assert.ok(Object.keys(p).sort().join(',')==='code,correlationId,detail,instance,status,title,type'&&p.code===code&&p.status===403&&p.detail==='You do not have permission to perform this action.'&&p.instance==='/api/v1'+path,'DENIAL_DISCLOSURE');}else await assertDenialEnvelope(r,code,path);return r;}
  async function audit(r,method,path,s,entityType,entityId,action,newValues){const correlationId=r.headers.get('x-correlation-id');const audits=await db.auditLog.findMany({where:{correlationId}});verifyAuditPair({receipt:{correlationId,method,path:'/api/v1'+path,status:r.status},logs,audits,expected:{method,path:'/api/v1'+path,status:r.status,companyId:s.a.companyId,actorUserId:s.a.userId,entityId,entityType,action,newValues}});}
  const date='2026-12-03';
  for(const p of projects){
   stage='INVOICE_LOGIN';
   p.session=await login(p.maker);const checker=await login(p.checker),root='/finance/projects/'+p.project.id+'/supplier-invoices';
   stage='INVOICE_CREATE';
   let r=await call(root,p.session,'POST',{supplierId:p.supplier.id,supplierReference:p.reference,invoiceDate:date,createKey:randomUUID(),lines:[{description:'Synthetic invoice',amount:p.amount}]});check(r,201);const invoice=(await r.json()).data;assert.ok(invoice.id,'INVOICE_ID');
   stage='INVOICE_SUBMIT';
   r=await call('/finance/supplier-invoices/'+invoice.id+'/submit',p.session,'POST',{workflowCode:p.workflow.workflowCode,actionKey:randomUUID()});check(r,201);assert.equal((await r.json()).data.state,'SUBMITTED');
   stage='INVOICE_APPROVE';
   r=await call('/finance/supplier-invoices/'+invoice.id+'/approve',checker,'POST',{actionKey:randomUUID(),comment:'Synthetic independent approval'});check(r,201);assert.equal((await r.json()).data.state,'APPROVED');
   stage='INVOICE_PERSISTENCE';
   const persisted=await db.supplierInvoice.findUniqueOrThrow({where:{id:invoice.id}});assert.ok(persisted.state==='APPROVED'&&persisted.companyId===p.project.companyId&&persisted.projectId===p.project.id&&persisted.approvedByUserId===p.checker.userId&&persisted.totalAmount.toFixed(2)===p.amount,'PERSISTED_AP_HOLD');p.expected={id:invoice.id,number:persisted.supplierInvoiceNumber,reference:p.reference,supplierId:p.supplier.id,supplierCode:p.supplier.supplierCode,supplierName:p.supplier.supplierName,date,amount:p.amount};
  }
  const ap=p=>'/finance/projects/'+p.project.id+'/accounts-payable';
  stage='AP_READ_EXPORT_AUDIT';
  for(const p of projects){const r=await call(ap(p),p.session);check(r,200);const e=await call(ap(p)+'/export',p.session);check(e,200);assert.ok(e.headers.get('content-type')?.startsWith('text/csv'),'CSV_TYPE');verifyPopulatedAp(await r.json(),Buffer.from(await e.arrayBuffer()),p.expected);await audit(e,'GET',ap(p)+'/export',p.session,'PROJECT',p.project.id,'EXPORT_ACCOUNTS_PAYABLE',{rowCount:1,currencies:['THB']});}
  stage='AP_DENIALS';
  const limited=await login(outsider),a=projects[0],peer=projects[1],foreign=projects[2];
  for(const suffix of ['', '/export']){await deny(ap(a)+suffix,limited,403,'PERMISSION_DENIED');await deny(ap(peer)+suffix,a.session,403,'PROJECT_ACCESS_DENIED');await deny(ap(foreign)+suffix,a.session,404,'PROJECT_NOT_FOUND');}
  console.log('SEC_R4_POPULATED_AP_AND_DENIALS_PASS');
  // Persist expiry in this owned synthetic DB. The original cookie and CSRF must fail.
  stage='SESSION_EXPIRY';
  const snapshot=()=>db.userSession.findMany({select:{id:true,userId:true,tokenHash:true,csrfTokenHash:true,expiresAt:true,revokedAt:true}});
  const expire=await login(a.maker),beforeExpiry=await snapshot(),target=beforeExpiry.find(x=>x.userId===a.maker.userId&&x.tokenHash===expire.hash);assert.ok(target,'EXPIRY_TARGET_HOLD');
  assert.equal((await db.userSession.updateMany({where:{id:target.id,userId:a.maker.userId,tokenHash:expire.hash,revokedAt:null},data:{expiresAt:new Date(Date.now()-1000)}})).count,1);verifyExpiry(beforeExpiry,await snapshot(),target.id,new Date());
  for(const path of ['/auth/me','/auth/csrf',ap(a)])await deny(path,expire,401,'INVALID_SESSION');await deny('/auth/logout',expire,401,'INVALID_SESSION','POST');
  console.log('SEC_R4_PERSISTED_EXPIRY_PASS');
  // Canonical admin password reset, not a fabricated revokedAt update.
  stage='ADMIN_RESET';
  const second=await login(a.maker),administrator=await login(admin),reset='/admin/users/'+a.maker.userId+'/reset-password',replacement=randomBytes(32).toString('hex');
  const beforeReset=await snapshot(),started=new Date();const r=await call(reset,administrator,'POST',{password:replacement});check(r,204);await r.text();const ended=new Date();verifyReset(beforeReset,await snapshot(),a.maker.userId,started,ended);await audit(r,'POST',reset,administrator,'USER',a.maker.userId,'RESET_PASSWORD',{sessionsRevoked:true});
  const resetEvents=await db.auditLog.findMany({where:{correlationId:r.headers.get('x-correlation-id'),action:'XP_SECURITY_REVOCATION'}});
  assert.equal(resetEvents.length,1,'RESET_SECURITY_EVENT_COUNT');
  const securityEvent=resetEvents[0];
  assert.equal(securityEvent.companyId,a.maker.companyId,'RESET_EVENT_COMPANY');
  assert.equal(securityEvent.actorUserId,admin.userId,'RESET_EVENT_ACTOR');
  assert.equal(securityEvent.entityType,'USER','RESET_EVENT_ENTITY');
  assert.equal(securityEvent.entityId,a.maker.userId,'RESET_EVENT_TARGET');
  assert.deepEqual(securityEvent.newValues,{reason:'PASSWORD_RESET',scope:'USER'},'RESET_EVENT_PAYLOAD');
  const fence=await db.$queryRaw`SELECT last_writer_tx AS marker FROM public.xp_company_authority_epoch WHERE company_id=${a.maker.companyId}::uuid`;
  assert.equal(fence.length,1,'RESET_FENCE_ROW');
  assert.equal(fence[0].marker,null,'RESET_FENCE_MARKER_NOT_CLEARED');
  console.log('SEC_R4_ADMIN_RESET_PROVENANCE_PASS');
  stage='RESET_DENIALS';
  assert.equal(await db.userSession.count({where:{userId:a.maker.userId,revokedAt:null}}),0,'RESET_PERSISTENCE_HOLD');
  for(const s of [a.session,second]){await deny('/auth/me',s,401,'INVALID_SESSION');await deny(ap(a)+'/export',s,401,'INVALID_SESSION');}
  check(await call('/auth/me',peer.session),200);check(await call('/auth/me',foreign.session),200);
  stage='OLD_PASSWORD_DENIAL';
  const oldLogin=await call('/auth/login',null,'POST',{email:a.maker.email,password});check(oldLogin,401);assert.ok(!oldLogin.headers.has('set-cookie'),'OLD_PASSWORD_COOKIE_HOLD');
  stage='NEW_PASSWORD_LOGIN';
  const fresh=await login(a.maker,replacement);check(await call(ap(a),fresh),200);
  stage='SESSION_CLEANUP';
  for(const s of sessions){const response=await call('/auth/logout',s,'POST');assert.ok([204,401].includes(response.status),'CLEANUP_HOLD');assert.equal((await call('/auth/me',s)).status,401,'CLEANUP_REPLAY_HOLD');}
  assert.equal(await db.userSession.count({where:{revokedAt:null,expiresAt:{gt:new Date()}}}),0,'LIVE_SESSIONS_REMAIN');
  process.stdout.write(JSON.stringify({status:'SEC_R4_NATIVE_PASS',requestCount,populatedApProjects:3,adminResetAudit:1,apExportAudits:3,productionAuthorized:false})+'\n');
 }finally{try{await app?.close();}finally{await db.$disconnect();if(storage)await rm(storage,{recursive:true,force:true});}}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))run().catch(error=>{
 const first=String(error?.message??'').split('\n')[0];
 // Never expose exception bodies, stack traces, UUIDs, session tokens or DB URLs.
 const label=/^[A-Z][A-Z0-9_]{2,60}$/.test(first)?first:null;
 const code=typeof error?.code==='string'&&/^(?:P[0-9]{4}|ERR_ASSERTION|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|ECONNREFUSED)$/.test(error.code)?error.code:null;
 const expected=typeof error?.expected==='number'&&Number.isInteger(error.expected)&&error.expected>=100&&error.expected<=599?error.expected:null;
 process.stderr.write(JSON.stringify({status:'SEC_R4_NATIVE_HOLD',stage,label,code,httpStatus,expectedHttpStatus:expected,serverFailure})+'\n');process.exitCode=1;
});
