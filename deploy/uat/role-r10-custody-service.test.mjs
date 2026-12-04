// Executes pinned production service methods, not a NestJS/Prisma/PG integration test.
// Only disposable in-memory SQLite, explicit framework/ORM seams, no network or grants.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {runCustodyJourney} from './role-r8-custody-journey.mjs';
const root=fileURLToPath(new URL('../../apps/api/src/',import.meta.url));
const ts=createRequire(new URL('../../apps/api/package.json',import.meta.url))('typescript');
const pins={'equipment/equipment-custody.service.ts':'e23fbd667603e4393b9a3f16d00e661791868bd3','equipment/equipment-custody-date.ts':'9c9496ca1aa99ab474312768ac8e547be0eb4909','inventory/approved-plan-start-reminder.ts':'3889f3ab76c95394b1bb3e852b7a2f9f9d3a04e2','projects/project-access.service.ts':'915aa4c6933c4828f74be7aee1feebf03c080652','authorization/project-scope.service.ts':'8ede6aa4012bd26c5ecb43706e2e26acac1449bd','authorization/authorization.service.ts':'547596459d30f13f1dc8cf5a4637d8553ca4efff'};
const blob=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
class FixtureException extends Error{constructor(body){super(body.code);this.body=body;}}
const common={Injectable:()=>x=>x,...Object.fromEntries(Object.entries({ConflictException:409,ForbiddenException:403,NotFoundException:404,UnprocessableEntityException:422}).map(([k,status])=>[k,class extends FixtureException{status=status;}]))};
// The only runtime substitute at module import is Nest's decorator/exception shell.
// TypeScript elides type-only imports; all domain/service/date code below is pinned.
const loaded=new Map();
function load(path){
 if(loaded.has(path))return loaded.get(path);
 const b=readFileSync(resolve(root,path));assert.ok(Object.hasOwn(pins,path));assert.equal(blob(b),pins[path]);
 const result=ts.transpileModule(b.toString('utf8'),{fileName:path,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,experimentalDecorators:true,emitDecoratorMetadata:false}});
 assert.deepEqual(result.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error),[]);
 const module={exports:{}};const require=id=>{if(id==='@nestjs/common')return common;assert.ok(id.startsWith('.'),'Unexpected import '+id);const full=resolve(root,dirname(path),id+'.ts');assert.ok(full.startsWith(root));return load(full.slice(root.length));};
 new Function('require','module','exports',result.outputText)(require,module,module.exports);loaded.set(path,module.exports);return module.exports;
}
const {EquipmentCustodyService}=load('equipment/equipment-custody.service.ts');
const {ProjectAccessService}=load('projects/project-access.service.ts');
const {ProjectScopeService}=load('authorization/project-scope.service.ts');
const {AuthorizationService}=load('authorization/authorization.service.ts');
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const companyId=uuid(1),projectId=uuid(2),equipmentId=uuid(3),borrowerEmployeeId=uuid(4),storeUserId=uuid(5),loanId=uuid(30);
const view='equipment.custody.view',manage='equipment.custody.manage';
const date=x=>new Date(x+'T00:00:00.000Z');
const issue={equipmentId,projectId,borrowerEmployeeId,siteLabel:'SYNTHETIC_SITE',issuedOn:date('2026-11-01'),dueOn:date('2026-11-03'),conditionOut:'SYNTHETIC_GOOD'};
const ret={returnedOn:date('2026-11-02'),conditionIn:'SYNTHETIC_RETURNED'};
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec("CREATE TABLE equipment(id TEXT PRIMARY KEY,company_id TEXT,equipment_code TEXT,equipment_name TEXT,is_active INTEGER,operational_status TEXT); CREATE TABLE employees(id TEXT PRIMARY KEY,employee_name TEXT); CREATE TABLE equipment_custody_loans(id TEXT PRIMARY KEY DEFAULT '"+loanId+"',company_id TEXT,equipment_id TEXT,project_id TEXT,borrower_employee_id TEXT,site_label TEXT,issued_on TEXT,due_on TEXT,condition_out TEXT,issued_by_user_id TEXT,returned_on TEXT,condition_in TEXT,returned_by_user_id TEXT,created_at TEXT DEFAULT '2026-11-01T00:00:00.000Z',updated_at TEXT); CREATE TABLE audit(action TEXT,entity TEXT,actor TEXT,payload TEXT); ");
 db.prepare('INSERT INTO equipment VALUES(?,?,?,?,?,?)').run(equipmentId,companyId,'CG00001','SYN_TOOL',1,'AVAILABLE');db.prepare('INSERT INTO employees VALUES(?,?)').run(borrowerEmployeeId,'SYN_BORROWER');
 const actors=Object.fromEntries(['store','unassigned','viewer','foreign'].map((k,i)=>[k,{userId:uuid(5+i),companyId:k==='foreign'?uuid(20):companyId,sessionId:uuid(50+i),permissions:k==='viewer'?[view]:[view,manage],roleCodes:['SYN_'+k]}]));
 const state={revoked:false,expired:false,inactive:false,foreignRole:false,stale:false,assigned:true,borrower:true,failAudit:null};let inTx=false;const queries=[];
 const find=(w,id)=>Object.values(actors).find(a=>a.userId===id&&a.companyId===w);
 const tx={userSession:{async findFirst({where:w}){assert.equal(w.revokedAt,null);assert.ok(w.expiresAt.gt instanceof Date);assert.equal(w.user.isActive,true);assert.equal(w.user.company.isActive,true);const a=find(w.user.companyId,w.userId);if(!a||a.sessionId!==w.id||state.revoked||state.expired)return null;return {user:{employee:{companyId:a.companyId,isActive:!state.inactive},userRoles:[{role:{companyId:state.foreignRole?uuid(99):a.companyId,isActive:true,roleCode:a.roleCodes[0],rolePermissions:(state.stale?[view]:a.permissions).map(permissionCode=>({permission:{permissionCode}}))}}]}};}},
 user:{async findFirst({where:w}){assert.equal(w.isActive,true);const a=find(w.companyId,w.id);return a?{employee:{id:a.userId,companyId:a.companyId,isActive:!state.inactive}}:null;}},
 project:{async findFirst({where:w}){if(w.AND){const [scope,p]=w.AND;return p.id===projectId&&scope.companyId===companyId&&!scope.id&&(!scope.members||[actors.store.userId,actors.viewer.userId].includes(scope.members.some.employeeId))?{id:projectId}:null;}return w.id===projectId&&w.companyId===companyId?{id:projectId}:null;}},
 equipmentAssignment:{async findFirst({where:w}){assert.deepEqual(w,{companyId,equipmentId,projectId,assignedTo:null,assignedFrom:{lte:issue.issuedOn}});return state.assigned?{id:uuid(60)}:null;}},
 employee:{async findFirst({where:w}){assert.deepEqual(w,{id:borrowerEmployeeId,companyId,isActive:true,projectMembers:{some:{projectId,isActive:true,OR:[{startDate:null},{startDate:{lte:issue.issuedOn}}],AND:[{OR:[{endDate:null},{endDate:{gte:issue.issuedOn}}]}]}}});return state.borrower?{id:borrowerEmployeeId}:null;}},
 async $queryRawUnsafe(sql,...args){queries.push({sql,args,inTx});if(!sql.startsWith('SELECT l.id'))assert.equal(inTx,true);const values=[];const translated=sql.replace(/\$(\d+)(?:::uuid|::date)?/g,(_,i)=>{const v=args[Number(i)-1];values.push(v instanceof Date?v.toISOString().slice(0,10):v);return '?';}).replace(/ FOR UPDATE/g,'').replace(/NOW\(\)/g,'CURRENT_TIMESTAMP');const rows=db.prepare(translated).all(...values).map(r=>({...r}));for(const r of rows)for(const k of ['issued_on','returned_on'])if(r[k])r[k]=date(r[k]);return rows;},
 async $transaction(fn){assert.equal(inTx,false);inTx=true;db.exec('BEGIN');try{const r=await fn(tx);db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}finally{inTx=false;}}};
 const audit={async record(e,transaction){assert.equal(transaction,tx);assert.equal(inTx,true);assert.equal(e.entityType,'EQUIPMENT_CUSTODY');db.prepare('INSERT INTO audit VALUES(?,?,?,?)').run(e.action,e.entityId,e.auth.userId,JSON.stringify(e.newValues));if(state.failAudit===e.action)throw Error('SYN_AUDIT_FAILURE');}};
 const svc=new EquipmentCustodyService(tx,new ProjectAccessService(tx,new ProjectScopeService(new AuthorizationService())),audit);
 const snapshot=()=>JSON.stringify([db.prepare('SELECT * FROM equipment_custody_loans ORDER BY id').all(),db.prepare('SELECT * FROM audit ORDER BY rowid').all()]);
 return {db,svc,state,actors,queries,snapshot,checkout:(a=actors.store)=>svc.checkout({auth:a},issue),returnLoan:(a=actors.store)=>svc.returnLoan({auth:a},loanId,ret)};
}
const reject=async(fn,code)=>assert.rejects(fn,e=>e.message===code);
test('existing R8 journey now executes actual pinned custody and Project access service methods',async t=>{const f=fixture(t);const candidateSha='b402c4c3da388c04ec3abb240bee9df773688abe',treeSha='cf1ed7984e9a282fb17ca3cba3caf023c1cd0547',fixtureKey='SYN_CUSTODY';const m={purpose:'DISPOSABLE_SYNTHETIC_CUSTODY',candidateSha,treeSha,fixtureKey,companyId,projectId,equipmentId,borrowerEmployeeId,storeUserId,issuedOn:'2026-11-01',dueOn:'2026-11-03',returnedOn:'2026-11-02'};const manifestBytes=Buffer.from(JSON.stringify(m));const result=await runCustodyJourney({manifestBytes,expectedManifestSha256:createHash('sha256').update(manifestBytes).digest('hex'),candidateSha,treeSha,call:async q=>{assert.equal(q.role,'STORE');assert.equal(q.candidateSha,candidateSha);assert.equal(q.treeSha,treeSha);assert.equal(q.fixtureKey,fixtureKey);try{let data;if(q.path==='/auth/me'){assert.equal(q.method,'GET');data={id:storeUserId,companyId,permissions:[view,manage]};}else if(q.path==='/equipment/custody?projectId='+projectId+'&equipmentId='+equipmentId){assert.equal(q.method,'GET');data=await f.svc.list(f.actors.store,projectId,equipmentId);}else if(q.path==='/equipment/custody/'+loanId+'/return'){assert.equal(q.method,'POST');data=await f.svc.returnLoan({auth:f.actors.store},loanId,{...q.body,returnedOn:date(q.body.returnedOn)});}else{assert.equal(q.path,'/equipment/custody');assert.equal(q.method,'POST');data=await f.svc.checkout({auth:f.actors.store},{...q.body,issuedOn:date(q.body.issuedOn),dueOn:date(q.body.dueOn)});}return {status:q.method==='GET'?200:201,body:JSON.parse(JSON.stringify({data}))};}catch(e){if(!(e instanceof FixtureException))throw e;return {status:e.status,body:e.body};}}});assert.equal(result.status,'SYNTHETIC_CUSTODY_JOURNEY_OBSERVED');assert.equal(result.calls,10);assert.deepEqual(f.db.prepare('SELECT action,entity,actor FROM audit ORDER BY rowid').all().map(x=>({...x})),['CHECKOUT','RETURN'].map(action=>({action,entity:loanId,actor:storeUserId})));assert.equal(f.db.prepare('SELECT returned_by_user_id FROM equipment_custody_loans').get().returned_by_user_id,storeUserId);assert.ok(f.queries.some(x=>x.sql.endsWith('FOR UPDATE')&&x.inTx));});
test('checkout audit insertion failure rolls back BOTH persisted loan and audit',async t=>{const f=fixture(t),before=f.snapshot();f.state.failAudit='CHECKOUT';await reject(()=>f.checkout(),'SYN_AUDIT_FAILURE');assert.equal(f.snapshot(),before);assert.ok(f.queries.some(x=>x.sql.startsWith('INSERT INTO equipment_custody_loans')));});
test('return audit insertion failure preserves exact original open loan and audit',async t=>{const f=fixture(t);await f.checkout();const before=f.snapshot();f.state.failAudit='RETURN';await reject(()=>f.returnLoan(),'SYN_AUDIT_FAILURE');assert.equal(f.snapshot(),before);assert.ok(f.queries.some(x=>x.sql.startsWith('UPDATE equipment_custody_loans')));});
test('live permission, session and Employee checks deny stale supplied manage without SQL mutation',async t=>{for(const key of ['stale','revoked','expired','inactive','foreignRole']){const f=fixture(t),before=f.snapshot();f.state[key]=true;await reject(()=>f.checkout(),'EQUIPMENT_CUSTODY_DENIED');assert.equal(f.snapshot(),before);assert.equal(f.queries.length,0);}});
test('unassigned, foreign Company and read-only actor cannot return the existing loan',async t=>{const f=fixture(t);await f.checkout();const before=f.snapshot();for(const [role,code] of [['unassigned','PROJECT_ACCESS_DENIED'],['foreign','EQUIPMENT_CUSTODY_NOT_FOUND'],['viewer','EQUIPMENT_CUSTODY_DENIED']]){await reject(()=>f.returnLoan(f.actors[role]),code);assert.equal(f.snapshot(),before);}assert.equal((await f.svc.list(f.actors.viewer,projectId,equipmentId)).length,1);});
test('missing assignment and out-of-scope borrower cannot insert loan/audit',async t=>{for(const [key,code] of [['assigned','EQUIPMENT_CUSTODY_PROJECT_ASSIGNMENT'],['borrower','EQUIPMENT_CUSTODY_BORROWER_OUT_OF_SCOPE']]){const f=fixture(t),before=f.snapshot();f.state[key]=false;await reject(()=>f.checkout(),code);assert.equal(f.snapshot(),before);assert.ok(!f.queries.some(x=>x.sql.startsWith('INSERT')));}});
test('new live access_all permission cannot widen stale request context',async t=>{const f=fixture(t),before=f.snapshot();const a=f.actors.unassigned;const supplied={...a,permissions:[...a.permissions]};a.permissions.push('projects.access_all');await reject(()=>f.checkout(supplied),'PROJECT_ACCESS_DENIED');assert.equal(f.snapshot(),before);});
test('revoked or stale return authority cannot touch an existing populated loan',async t=>{for(const key of ['stale','revoked','expired','inactive','foreignRole']){const f=fixture(t);await f.checkout();const before=f.snapshot(),count=f.queries.length;f.state[key]=true;await reject(()=>f.returnLoan(),'EQUIPMENT_CUSTODY_DENIED');assert.equal(f.snapshot(),before);assert.equal(f.queries.length,count);}});
