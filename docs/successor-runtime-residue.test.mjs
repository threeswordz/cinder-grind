import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {planSha} from './successor-phase-b1-upgrade.mjs';
import {statePin} from './successor-phase-b3-recovery.mjs';
import {target} from './successor-runtime-clone.mjs';
import {verifyPriorReceipts,verifyPriorLog,readRolePassword,verifyPreservedFull,readSourceAuth,verifyPriorResidue} from './successor-runtime-residue.mjs';
import {verifyM7PersistedEvidence} from '../deploy/uat/m7-persisted-evidence.mjs';
const h=x=>createHash('sha256').update(String(x)).digest('hex');
const uid=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
const start=Date.parse('2026-11-29T13:00:00Z'),at=ms=>new Date(start+ms).toISOString();
const fixture={company:uid(10),foreignCompany:uid(11)};
function priorLog(){
 const rows=[],add=(ms,method,path,status)=>rows.push({timestamp:at(ms),method,path:'/api/v1'+path,status});
 const health=ms=>add(ms,'GET','/health/ready',200);
 health(0);health(187);health(6468);add(6470,'GET','/hr/attendance/site-projects',401);
 health(12624);add(12625,'GET','/accounting/synthetic-scopes/'+fixture.company+'/accounts',404);
 health(18900);add(18902,'GET','/hr/request-scopes/'+fixture.company+'/requests',404);health(38147);
 for(const [l,m] of [[51126,51138],[51319,51325],[51502,51508],[51686,51691]]){add(l,'POST','/auth/login',201);add(m,'GET','/auth/me',200);}
 const scope=['/accounting/synthetic-scopes/'+fixture.company+'/accounts','/hr/request-scopes/'+fixture.company+'/requests','/hr/companies/'+fixture.company+'/attendance-review-projects','/hr/companies/'+fixture.foreignCompany+'/attendance-review-projects','/hr/companies/'+fixture.company+'/office-attendance/2026-11-01','/hr/attendance/site-projects'];
 for(const [i,[a,b]] of [[57845,57846],[64124,64125],[70281,70297],[76461,76474],[82663,82675],[88818,88830]].entries()){health(a);add(b,'GET',scope[i],404);}
 for(const [a,b] of [[88840,88844],[88851,88856],[88862,88865],[88871,88874]]){add(a,'POST','/auth/logout',204);add(b,'GET','/auth/me',401);}
 const raw=rows.map(x=>'\x1b[32m'+JSON.stringify(x)+'\x1b[0m').join('\n')+'\n';return raw+'#'.repeat(155525-Buffer.byteLength(raw));
}
function state(){
 const actors=Object.fromEntries([1,2,3,4].map(i=>['a'+i,{id:uid(i)}]));
 const oldUser=i=>({id:uid(i),hash:h('olduser'+i),stable:h('stable'+i),login:at(-100000),updated:at(-100000)});
 const oldUsers=[1,2,3,4,5].map(oldUser),newUsers=oldUsers.map((u,i)=>i===4?u:{...u,hash:h('newuser'+i),login:at(51000+i*100),updated:at(51100+i*100)});
 const session=(i,user,created,revoked)=>({id:uid(i),userId:uid(user),tokenHash:h('token'+i),csrfTokenHash:h('csrf'+i),createdAt:at(created),revokedAt:at(revoked),expiresAt:at(revoked+3600000),lastSeenAt:null});
 const old=[session(20,5,-200000,-190000)],added=[1,2,3,4].map(i=>session(20+i,i,51000+i*100,88000+i*100));
 const sessions=[...old,...added],sessionHashes=sessions.map(s=>({id:s.id,hash:h(s.id)}));
 const bucket={key:h('expired-client'),hash:h('oldbucket'),reset:at(-100000)};
 const sealed={tables:{audit_logs:[h('old-audit')],business:[h('business')],roles:[h('roles')],users:oldUsers.map(r=>r.hash).sort(),user_sessions:[sessionHashes[0].hash],login_rate_limit_buckets:[bucket.hash]},history:[{migration_name:'a',checksum:h('a')}],historicalMigrationRows:[h('migration')]};
 const current=structuredClone(sealed);current.tables.users=newUsers.map(r=>r.hash).sort();current.tables.user_sessions=sessionHashes.map(r=>r.hash).sort();current.tables.login_rate_limit_buckets=[];
 const audits=[{id:uid(30),companyId:fixture.company,actorUserId:uid(5),entityType:'HR',entityId:uid(31),action:'OLD',occurredAt:at(-100000),oldValues:null,newValues:null,correlationId:null}];
 const snapshot={clock:at(100000),sessions,audits,users:newUsers,buckets:[],businessRowsSha256:h('business-rows'),grantsSha256:h('grants'),sourceStateSha256:h('source')};
 return {sealed,current,sessionHashes,snapshot,sourceAuth:{users:oldUsers,buckets:[bucket]},actors,window:verifyPriorLog(priorLog(),fixture),verifyPersisted:verifyM7PersistedEvidence};
}
test('prior receipt contract rejects a different attempt or result',()=>{const a={planSha,statePin,target,automaticRetryAllowed:false},b={status:'SUCCESSOR_RUNTIME_CLONE_BLOCKED',phase:'HTTP',reason:'HTTP_PROOF',claimed:true,automaticRetryAllowed:false,productionAuthorized:false};verifyPriorReceipts(a,b);assert.throws(()=>verifyPriorReceipts({...a,automaticRetryAllowed:true},b));assert.throws(()=>verifyPriorReceipts(a,{...b,claimed:false}));});
test('existing credential format admits only exact separate private role password',()=>{const p={database:'db',role:'role'},admin=h('admin'),secret=h('role'),pass='*:5432:postgres:admin:'+admin+'\n*:5432:db:role:'+secret+'\n';assert.equal(readRolePassword(pass,admin,p,'admin'),secret);assert.throws(()=>readRolePassword(pass+'extra',admin,p,'admin'));assert.throws(()=>readRolePassword(pass.replace(secret,admin),admin,p,'admin'));});
test('actual 37-event timing contract admits log and rejects altered requests or timing',()=>{const log=priorLog(),v=verifyPriorLog(log,fixture);assert.equal(v.extraCheckMs,37139);assert.equal(v.finished-v.started,88874);assert.throws(()=>verifyPriorLog(log.replace('"status":404','"status":200'),fixture));assert.throws(()=>verifyPriorLog(log.replace(at(88830),at(88831)),fixture));assert.throws(()=>verifyPriorLog(log+'x',fixture));});
test('prior residue admits four revoked actors and zero audits via exact persisted verifier',()=>{const p=verifyPriorResidue(state());assert.deepEqual(p,{historicalSessionsPreserved:1,priorRevokedSessions:4,priorDownloadAudits:0,activeSessions:0,priorIssuedBindingsAvailable:false,originalAuthRowsMatchedSealedB3:true,nonAuthRowsMatchedSealedB3:true});});
for(const [name,mutate] of [
 ['non-auth business drift',f=>f.current.tables.business=[h('changed')]],['grant drift',f=>f.current.tables.roles=[h('changed')]],['audit drift',f=>f.current.tables.audit_logs.push(h('new-audit'))],['migration drift',f=>f.current.history=[]],
 ['missing historical session',f=>{f.sessionHashes[0].hash=h('changed');f.current.tables.user_sessions=f.sessionHashes.map(r=>r.hash).sort();}],
 ['extra prior session',f=>f.current.tables.user_sessions.push(h('extra'))],['wrong actor',f=>f.snapshot.sessions[1].userId=uid(5)],['active prior session',f=>f.snapshot.sessions[1].revokedAt=null],
 ['session outside prior window',f=>f.snapshot.sessions[1].revokedAt=at(90000)],['changed original auth',f=>f.sourceAuth.users[0].hash=h('changed')],['changed stable actor fields',f=>f.snapshot.users[0].stable=h('changed')],['unexpected bucket',f=>{const b={key:h('new-client'),hash:h('new-bucket'),reset:at(200000)};f.snapshot.buckets=[b];f.current.tables.login_rate_limit_buckets=[b.hash];}],['missing actor login update',f=>f.snapshot.users[0].login=at(-1000)],['changed current user hash',f=>f.snapshot.users[0].hash=h('changed')]
])test('reject '+name,()=>{const f=state();mutate(f);assert.throws(()=>verifyPriorResidue(f));});
test('source auth reads only pinned repeatable-read source and requires sealed full hashes',async()=>{const f=state(),pin={database:'source',role:'source_role',oid:1};let readonly=false;const db={$transaction:async(fn,opts)=>{assert.equal(opts.isolationLevel,'RepeatableRead');return fn({$executeRawUnsafe:async q=>{assert.equal(q,'SET TRANSACTION READ ONLY');readonly=true;},$queryRawUnsafe:async q=>{assert.equal(readonly,true);if(q.includes('current_database()'))return [{db:pin.database,role:pin.role,ro:'on',iso:'repeatable read',oid:'1'}];if(q.includes('public.users'))return f.sourceAuth.users;if(q.includes('public.login_rate_limit_buckets'))return f.sourceAuth.buckets;throw Error('unexpected query');}});}};assert.deepEqual(await readSourceAuth(db,pin,f.sealed),f.sourceAuth);const bad=structuredClone(f.sealed);bad.tables.users=[h('wrong')];await assert.rejects(readSourceAuth(db,pin,bad));});
