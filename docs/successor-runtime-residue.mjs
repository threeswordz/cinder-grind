// Read-only reconciliation of the one previously blocked C HTTP attempt.
// Earlier issued-cookie hashes were not sealed; never assert that prior issuance was independently bound.
import assert from 'node:assert/strict';
import {planSha} from './successor-phase-b1-upgrade.mjs';
import {statePin} from './successor-phase-b3-recovery.mjs';
import {target} from './successor-runtime-clone.mjs';
const need=(ok,c)=>{if(!ok)throw Error(c);},same=(a,b)=>assert.deepEqual(a,b);
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const authTables=['users','user_sessions','login_rate_limit_buckets'];
export function verifyPriorReceipts(attempt,result){
 same(attempt,{planSha,statePin,target,automaticRetryAllowed:false});
 same(result,{status:'SUCCESSOR_RUNTIME_CLONE_BLOCKED',phase:'HTTP',reason:'HTTP_PROOF',claimed:true,automaticRetryAllowed:false,productionAuthorized:false});
}
export function readRolePassword(pass,admin,p,adminRole){
 need(hex(admin),'ADMIN_CREDENTIAL');
 const prefix='*:5432:postgres:'+adminRole+':'+admin+'\n*:5432:'+p.database+':'+p.role+':';
 need(pass.startsWith(prefix)&&pass.endsWith('\n'),'CREDENTIAL_FORMAT');
 const secret=pass.slice(prefix.length,-1);need(hex(secret)&&secret!==admin,'ROLE_CREDENTIAL');return secret;
}
export function verifyPriorLog(raw,f){
 need(typeof raw==='string'&&Buffer.byteLength(raw)===155525,'PRIOR_LOG_SIZE');
 const log=raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
 const events=[];
 for(const line of log.split('\n')){
  const t=line.match(/"timestamp"\s*:\s*"([^"]+)"/),m=line.match(/"method"\s*:\s*"([A-Z]+)"/),p=line.match(/"path"\s*:\s*"([^"]+)"/),s=line.match(/"status"\s*:\s*(\d{3})/);
  if(!t||!m||!p||!s)continue;
  const at=Date.parse(t[1]);need(Number.isFinite(at)&&(!events.length||at>=events.at(-1).at),'PRIOR_LOG_CLOCK');
  events.push({at,method:m[1],path:p[1],status:Number(s[1])});
 }
 need(events.length===37&&events[0].path==='/api/v1/health/ready'&&events[0].status===200,'PRIOR_LOG_COUNT');
 const health=events.filter(e=>e.path==='/api/v1/health/ready');need(health.length===12&&health.every(e=>e.method==='GET'&&e.status===200),'PRIOR_HEALTH');
 const actual=events.filter(e=>e.path!=='/api/v1/health/ready'),dormant=['/accounting/synthetic-scopes/'+f.company+'/accounts','/hr/request-scopes/'+f.company+'/requests'];
 const get=(p,s)=>['GET','/api/v1'+p,s],post=(p,s)=>['POST','/api/v1'+p,s];
 const expected=[get('/hr/attendance/site-projects',401),...dormant.map(p=>get(p,404))];
 for(let i=0;i<4;i++)expected.push(post('/auth/login',201),get('/auth/me',200));
 expected.push(...dormant.map(p=>get(p,404)),...['/hr/companies/'+f.company+'/attendance-review-projects','/hr/companies/'+f.foreignCompany+'/attendance-review-projects','/hr/companies/'+f.company+'/office-attendance/2026-11-01','/hr/attendance/site-projects'].map(p=>get(p,404)));
 for(let i=0;i<4;i++)expected.push(post('/auth/logout',204),get('/auth/me',401));
 same(actual.map(e=>[e.method,e.path,e.status]),expected);
 const fourth=actual[10],lastScope=actual[16];need(lastScope.at-fourth.at===37139,'PRIOR_DEADLINE_WINDOW');
 return Object.freeze({started:events[0].at,finished:events.at(-1).at,events:37,extraCheckMs:37139});
}
export function verifyPreservedFull(sealed,current){
 same(Object.keys(current.tables),Object.keys(sealed.tables));
 same(current.history,sealed.history);same(current.historicalMigrationRows,sealed.historicalMigrationRows);
 for(const n of Object.keys(sealed.tables)){need(Array.isArray(current.tables[n])&&current.tables[n].every(hex),'C_ROW_HASH');if(!authTables.includes(n))same(current.tables[n],sealed.tables[n]);}
 need(current.tables.user_sessions.length===sealed.tables.user_sessions.length+4,'PRIOR_SESSION_COUNT');
 need(current.tables.users.length===sealed.tables.users.length,'PRIOR_USER_COUNT');
}
const full="encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex')";
const stable="encode(sha256(convert_to((to_jsonb(t)-ARRAY['last_login_at','updated_at']::text[])::text,'UTF8')),'hex')";
const ts=c=>`to_char(${c} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
export async function readSourceAuth(db,pin,sealed){
 return db.$transaction(async tx=>{
  await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
  const [d]=await tx.$queryRawUnsafe("SELECT current_database() AS db,current_user AS role,current_setting('transaction_read_only') AS ro,current_setting('transaction_isolation') AS iso,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid");
  same(d,{db:pin.database,role:pin.role,ro:'on',iso:'repeatable read',oid:String(pin.oid)});
  const users=await tx.$queryRawUnsafe(`SELECT id::text AS id,${full} AS hash,${stable} AS stable,${ts('last_login_at')} AS login,${ts('updated_at')} AS updated FROM public.users t ORDER BY id`);
  const buckets=await tx.$queryRawUnsafe(`SELECT client_key AS key,${full} AS hash,${ts('reset_at')} AS reset FROM public.login_rate_limit_buckets t ORDER BY client_key`);
  same(users.map(r=>r.hash).sort(),sealed.tables.users);
  same(buckets.map(r=>r.hash).sort(),sealed.tables.login_rate_limit_buckets);
  return {users,buckets};
 },{isolationLevel:'RepeatableRead',timeout:30000});
}
export function verifyPriorResidue({sealed,current,sessionHashes,snapshot,sourceAuth,actors,window,verifyPersisted}){
 verifyPreservedFull(sealed,current);
 need(typeof verifyPersisted==='function'&&window?.events===37&&window.extraCheckMs===37139&&Number.isFinite(window.started)&&Number.isFinite(window.finished)&&window.finished>window.started,'PRIOR_WINDOW');
 need(Date.parse(snapshot.clock)>=window.finished,'PRIOR_CLOCK');
 same(sourceAuth.users.map(r=>r.hash).sort(),sealed.tables.users);
 same(sourceAuth.buckets.map(r=>r.hash).sort(),sealed.tables.login_rate_limit_buckets);
 same(snapshot.users.map(r=>r.hash).sort(),current.tables.users);
 same(snapshot.buckets.map(r=>r.hash).sort(),current.tables.login_rate_limit_buckets);
 need(Array.isArray(sessionHashes)&&sessionHashes.every(r=>uuid(r.id)&&hex(r.hash))&&new Set(sessionHashes.map(r=>r.id)).size===sessionHashes.length,'PRIOR_SESSION_HASHES');
 same(sessionHashes.map(r=>r.hash).sort(),current.tables.user_sessions);
 same(snapshot.sessions.map(r=>r.id).sort(),sessionHashes.map(r=>r.id).sort());
 const oldCounts=new Map();for(const h of sealed.tables.user_sessions)oldCounts.set(h,(oldCounts.get(h)??0)+1);
 const oldIds=new Set();for(const r of sessionHashes){const n=oldCounts.get(r.hash)??0;if(n){oldIds.add(r.id);oldCounts.set(r.hash,n-1);}}
 need([...oldCounts.values()].every(n=>n===0)&&oldIds.size===sealed.tables.user_sessions.length,'PRIOR_HISTORICAL_SESSIONS');
 const historical=snapshot.sessions.filter(r=>oldIds.has(r.id)),added=snapshot.sessions.filter(r=>!oldIds.has(r.id));
 const ids=Object.values(actors).map(a=>a.id).sort();need(ids.length===4&&new Set(ids).size===4&&ids.every(uuid),'PRIOR_ACTORS');
 same(added.map(r=>r.userId).sort(),ids);
 need(added.every(r=>r.revokedAt!==null&&Date.parse(r.createdAt)>=window.started&&Date.parse(r.revokedAt)<=window.finished&&Date.parse(r.revokedAt)>=Date.parse(r.createdAt)),'PRIOR_REVOKED');
 need(snapshot.sessions.every(r=>r.revokedAt!==null||Date.parse(r.expiresAt)<=Date.parse(snapshot.clock)),'ACTIVE_SESSIONS');
 const start=new Date(window.started).toISOString(),finish=new Date(window.finished).toISOString();
 // Historical session rows and all audit rows match sealed B3 hashes. Old users
 // and rate buckets are independently recovered from the preserved original
 // ONLY when their full row hashes match the sealed successor B3 state.
 const prior={...snapshot,clock:start,sessions:historical,users:sourceAuth.users,buckets:sourceAuth.buckets};
 // Use persisted token hashes only for structural/time/actor reconciliation;
 // this is NOT the independent issued-cookie proof required for the new run.
 const expectedSessions=added.map(({userId,tokenHash,csrfTokenHash})=>({userId,tokenHash,csrfTokenHash}));
 const proof=verifyPersisted({source:prior,baseline:prior,after:snapshot,expectedSessions,expectedAudits:[],startedAt:start,finishedAt:finish});
 need(proof.status==='M7_PERSISTED_PREPARATION_CHECK_PASS'&&proof.newRevokedSessions===4&&proof.newAudits===0&&proof.activeSessions===0,'PRIOR_PERSISTED');
 return Object.freeze({historicalSessionsPreserved:historical.length,priorRevokedSessions:4,priorDownloadAudits:0,activeSessions:0,priorIssuedBindingsAvailable:false,originalAuthRowsMatchedSealedB3:true,nonAuthRowsMatchedSealedB3:true});
}
