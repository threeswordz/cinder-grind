// PM09: actual posted issue -> authenticated document evidence -> independent review.
// Fresh Coordinator-owned disposable PG17.11 only; no policy/early-use activation.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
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
const temp=await mkdtemp(join(tmpdir(),'erp-role-r16-'));
let app;
try{
 process.env.STORAGE_ROOT=join(temp,'docs');
 process.env.DOCUMENT_UPLOAD_TEMP_ROOT=join(temp,'uploads');
 require('reflect-metadata');
 const {NestFactory}=require('@nestjs/core');
 const {AppModule}=require('./dist/app.module.js');
 const {PrismaService}=require('./dist/prisma/prisma.service.js');
 const {ProblemDetailsFilter}=require('./dist/common/problem-details.filter.js');
 const {securityHeadersMiddleware}=require('./dist/common/security-headers.js');
 const {materialRequestFixture}=require('./dist/inventory/material-request-test-fixture.js');
 app=await NestFactory.create(AppModule,{logger:['error'],abortOnError:false});
 app.setGlobalPrefix('api/v1');app.use(securityHeadersMiddleware(false));app.useGlobalFilters(new ProblemDetailsFilter());
 await app.listen(0,'127.0.0.1');
 const db=app.get(PrismaService);
 await admit(db);
 const base='http://127.0.0.1:'+app.getHttpServer().address().port+'/api/v1';
 // Existing canonical test fixture creates opening count through approval, then
 // separately posts source issues through the existing approved service path.
 // This setup is not new stock-count or issue-posting acceptance/credit.
 const f=await materialRequestFixture(db);
 const main=await f.issue('2'),adverse=await f.issue('1'),draft=await f.issue('1',false);
 assert.ok(main.postedAt&&adverse.postedAt&&!draft.postedAt);
 assert.equal(main.createdByUserId,f.store.user.id);
 assert.equal(adverse.createdByUserId,f.store.user.id);
 await db.role.update({where:{id:f.store.role.id},data:{roleCode:'STOREKEEPER'}});
 await db.role.update({where:{id:f.manager.role.id},data:{roleCode:'PROJECT_MANAGER'}});
 // PM upload/link are deliberate disposable adverse capabilities only, so
 // self-uploaded-evidence rejection is exercised past the permission guard.
 const pmExtra=['documents.document.view','documents.document.upload','documents.document.link'];
 const extras=await db.permission.findMany({where:{permissionCode:{in:pmExtra}}});
 assert.equal(extras.length,pmExtra.length);
 await db.rolePermission.createMany({data:extras.map(p=>({roleId:f.manager.role.id,permissionId:p.id})),skipDuplicates:true});
 await db.userRole.create({data:{companyId:f.company.id,userId:f.outsider.user.id,roleId:f.store.role.id}});
 const store=f.store,pm=f.manager,outsider=f.outsider,documentOnly=f.documentOnly;
 const root='/inventory/urgent-issue-documents/',source=id=>root+id;
 const docRoot=id=>'/documents/projects/'+f.project.id+'/targets/MATERIAL_ISSUE/'+id;
 async function call(a,path,{method='GET',body,status=200,code,csrf=true,bytes=false}={}){
  const multipart=body instanceof FormData;
  const response=await fetch(base+path,{method,redirect:'error',signal:AbortSignal.timeout(30000),headers:{Cookie:'erp_session='+a.session.sessionToken,...(csrf?{'X-CSRF-Token':a.session.csrfToken}:{}),...(body&&!multipart?{'Content-Type':'application/json'}:{})},...(body?{body:multipart?body:JSON.stringify(body)}:{})});
  assert.equal(response.status,status,method+' '+path+' unexpected HTTP status');
  if(status<400&&bytes)return Buffer.from(await response.arrayBuffer());
  const payload=await response.json();
  if(status>=400){if(code)assert.equal(payload.code,code);assert.ok(!Object.hasOwn(payload,'data'));return;}
  if(path.startsWith(root))assert.equal(response.headers.get('cache-control'),'private, no-store');
  return payload.data;
 }
 const post=(a,path,body,status=201,code,csrf=true)=>call(a,path,{method:'POST',body,status,code,csrf});
 for(const [a,role,permissions] of [[store,'STOREKEEPER',['inventory.issue.create','inventory.issue.view','documents.document.view']],[pm,'PROJECT_MANAGER',['inventory.issue.approve','inventory.issue.view',...pmExtra]],[outsider,'STOREKEEPER',['inventory.issue.view','documents.document.view']]]){
  const me=await call(a,'/auth/me');assert.equal(me.id,a.user.id);assert.equal(me.companyId,f.company.id);assert.ok(me.roleCodes.includes(role));for(const p of permissions)assert.ok(me.permissions.includes(p));
 }
 const type=await db.documentType.findFirstOrThrow({where:{companyId:f.company.id,documentTypeCode:'SIGNED'}});
 const evidence=Buffer.from('Synthetic urgent issue document evidence, no real information.\n');
 const hash=createHash('sha256').update(evidence).digest('hex');
 async function upload(a,id){
  const form=new FormData();form.set('documentTypeId',type.id);form.set('file',new Blob([evidence],{type:'text/plain'}),'urgent-evidence.txt');
  const doc=await post(a,docRoot(id),form);assert.equal(doc.checksum,hash);assert.equal(doc.fileSizeBytes,evidence.length);assert.equal(doc.uploadedBy.id,a.user.id);
  const links=await db.documentLink.findMany({where:{documentId:doc.id}});assert.equal(links.length,2);assert.ok(links.some(l=>l.entityType==='PROJECT'&&l.entityId===f.project.id));assert.ok(links.some(l=>l.entityType==='MATERIAL_ISSUE'&&l.entityId===id));
  return doc;
 }
 const auditRows=()=>db.auditLog.findMany({where:{entityType:'MATERIAL_ISSUE_URGENT_DOCS'},orderBy:{id:'asc'}});
 const physical=()=>Promise.all([db.materialIssue.findMany({orderBy:{id:'asc'}}),db.materialIssueItem.findMany({orderBy:{id:'asc'}}),db.stockTransaction.findMany({orderBy:{id:'asc'}}),db.materialReservation.findMany({orderBy:{id:'asc'}}),db.directCostPosting.findMany({orderBy:{id:'asc'}}),db.supplierInvoice.findMany({orderBy:{id:'asc'}}),db.payment.findMany({orderBy:{id:'asc'}})]);
 const baseline=await physical();assert.deepEqual(await auditRows(),[]);
 const denied=async fn=>{const before=await auditRows();await fn();assert.deepEqual(await auditRows(),before);assert.deepEqual(await physical(),baseline);};
 const read=(a,id)=>call(a,source(id));
 const register=(a,id,status=201,code,csrf=true)=>post(a,source(id)+'/register',{reason:'Approved issue requires outstanding document completion'},status,code,csrf);
 const submit=(a,id,doc,status=201,code)=>post(a,source(id)+'/submit',{documentIds:[doc.id],completionNote:'Synthetic evidence completed'},status,code);
 const decide=(a,id,state,decision,status=201,code,csrf=true)=>post(a,source(id)+'/decision',{decision,expectedSubmissionEventId:state.lastEventId,expectedFingerprint:state.evidenceFingerprint,note:'Independent evidence check'},status,code,csrf);
 assert.equal((await read(store,main.id)).record,null);
 await denied(async()=>{
  await register(store,draft.id,409,'PM09_CANONICAL_POSTED_ISSUE_REQUIRED');
  await register(store,main.id,403,'CSRF_TOKEN_INVALID',false);
  await call(outsider,source(main.id),{status:403,code:'PROJECT_ACCESS_DENIED'});
  await call(documentOnly,source(main.id),{status:403,code:'PERMISSION_DENIED'});
 });
 const registered=await register(store,main.id);const due=new Date(main.postedAt.getTime()+48*60*60*1000).toISOString();assert.equal(registered.dueAt,due);assert.equal(registered.recordedAsLate,false);
 let state=(await read(pm,main.id)).record;assert.equal(state.status,'OPEN');assert.equal(state.sourcePostedAt,main.postedAt.toISOString());assert.equal(state.dueAt,due);
 await denied(()=>register(store,main.id,409,'PM09_ALREADY_REGISTERED'));
 const doc=await upload(store,main.id),pmDoc=await upload(pm,adverse.id);
 assert.deepEqual(await call(pm,docRoot(main.id)+'/'+doc.id+'/download',{bytes:true}),evidence);
 await call(documentOnly,'/documents/projects/'+f.project.id+'/'+doc.id+'/download',{status:404,code:'DOCUMENT_NOT_FOUND'});
 await denied(()=>submit(store,main.id,pmDoc,409,'PM09_EVIDENCE_SOURCE_MISSING'));
 await submit(store,main.id,doc);state=(await read(pm,main.id)).record;assert.equal(state.status,'SUBMITTED');assert.equal(state.sourceCurrent,true);assert.equal(state.docsUploadedByDeadline,true);assert.deepEqual(state.documentIds,[doc.id]);
 const first=state;
 await denied(async()=>{
  await decide(store,main.id,state,'CLOSE',403,'PERMISSION_DENIED');
  await decide(pm,main.id,state,'CLOSE',403,'CSRF_TOKEN_INVALID',false);
  await decide(pm,main.id,{...state,evidenceFingerprint:'f'.repeat(64)},'CLOSE',409,'PM09_STALE_OR_UNSUBMITTED_EVIDENCE');
 });
 await decide(pm,main.id,state,'RETURN');state=(await read(store,main.id)).record;assert.equal(state.status,'RETURNED');assert.equal(state.reviewedByUserId,pm.user.id);
 await submit(store,main.id,doc);state=(await read(pm,main.id)).record;assert.equal(state.status,'SUBMITTED');assert.notEqual(state.lastEventId,first.lastEventId);assert.equal(state.evidenceFingerprint,first.evidenceFingerprint);
 await denied(()=>decide(pm,main.id,first,'CLOSE',409,'PM09_STALE_OR_UNSUBMITTED_EVIDENCE'));
 const final=await decide(pm,main.id,state,'CLOSE');assert.equal(final.decision,'CLOSE');assert.equal(final.onTime,true);
 state=(await read(store,main.id)).record;assert.equal(state.status,'CLOSED');assert.equal(state.onTime,true);assert.equal(state.reviewedByUserId,pm.user.id);assert.equal(state.sourceCurrent,true);assert.equal(state.overdue,false);assert.equal(state.authority,'DOCUMENT_TRACKING_ONLY_NO_STOCK_POSTING');
 assert.deepEqual((await read(pm,main.id)).record,state);
 await denied(()=>submit(store,main.id,doc,409,'PM09_NOT_OPEN_FOR_EVIDENCE'));
 await register(store,adverse.id);await submit(store,adverse.id,pmDoc);
 const self=(await read(pm,adverse.id)).record;assert.equal(self.status,'SUBMITTED');
 await denied(()=>decide(pm,adverse.id,self,'CLOSE',403,'PM09_SELF_UPLOADED_EVIDENCE_REVIEW_DENIED'));
 const rows=await auditRows(),mainRows=rows.filter(r=>r.entityId===main.id);
 const chain=[mainRows.find(r=>r.action==='REGISTER')];
 while(chain.length<mainRows.length){const next=mainRows.filter(r=>r.newValues.previousEventId===chain.at(-1).id);assert.equal(next.length,1);chain.push(next[0]);}
 assert.deepEqual(chain.map(r=>r.action),['REGISTER','SUBMIT','RETURN','SUBMIT','CLOSE']);assert.deepEqual(chain.map(r=>r.actorUserId),[store.user.id,store.user.id,pm.user.id,store.user.id,pm.user.id]);assert.equal(chain.at(-1).id,state.lastEventId);assert.equal(chain.at(-1).newValues.reviewedSubmissionEventId,chain[3].id);assert.equal(chain.at(-1).newValues.outstandingStockOrPaymentChanged,false);assert.equal(rows.length,7);
 const removed=await db.projectMember.updateMany({where:{projectId:f.project.id,employeeId:pm.employee.id,isActive:true},data:{isActive:false}});assert.equal(removed.count,1);
 await denied(()=>call(pm,source(main.id),{status:403,code:'PROJECT_ACCESS_DENIED'}));
 assert.deepEqual((await read(store,main.id)).record,state);assert.deepEqual(await physical(),baseline);
 console.log('ROLE_R16_PM09_URGENT_DOCUMENTS_NATIVE_JOURNEY_PASS');
}finally{try{if(app)await app.close();}finally{await rm(temp,{recursive:true,force:true});}}
