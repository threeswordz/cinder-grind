import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {executeCustodyHttp} from './role-r9-custody-http.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const candidateSha='158173784864ef6e062ba4584958c5a0b5ff5be6',treeSha='e4d57b56d43516aaa67cbdee9a19e421ad864b6c';
const m={purpose:'DISPOSABLE_SYNTHETIC_CUSTODY',candidateSha,treeSha,fixtureKey:'SYN_CUSTODY',companyId:uuid(1),projectId:uuid(2),equipmentId:uuid(3),borrowerEmployeeId:uuid(4),storeUserId:uuid(5),issuedOn:'2026-11-01',dueOn:'2026-11-03',returnedOn:'2026-11-02'};
const roles=['STORE','UNASSIGNED','VIEWER','FOREIGN'];
const actors=Object.fromEntries(roles.map((r,i)=>[r,{userId:uuid(5+i),companyId:r==='FOREIGN'?uuid(20):m.companyId}]));
const sessions=Object.fromEntries(roles.map(r=>[r,{cookie:'erp_session=synthetic_session_token_'+r,csrf:'synthetic_csrf_token_'+r}]));
const root='/api/v1/equipment/custody',list=root+'?projectId='+m.projectId+'&equipmentId='+m.equipmentId;
async function fixture(fault={},overrides={}){
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE loans(id TEXT PRIMARY KEY, row TEXT NOT NULL); CREATE TABLE audit(action TEXT NOT NULL);');
 const read=()=>db.prepare('SELECT row FROM loans').all().map(x=>JSON.parse(x.row));
 const store=(row,action)=>{db.exec('BEGIN');try{db.prepare('INSERT INTO loans(id,row) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET row=excluded.row').run(row.id,JSON.stringify(row));if(action)db.prepare('INSERT INTO audit VALUES (?)').run(action);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}};
 const calls=[],identityCount={};let checks=0;const issues=[];
 const server=createServer(async(req,res)=>{
  const role=roles.find(k=>sessions[k].cookie===req.headers.cookie);calls.push([role,req.method,req.url]);
  const reply=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
  const deny=(status,code,extra={})=>reply(status,{code,...extra});
  const ok=(data,status=200)=>reply(status,{data});
  try{
   if(!role)return deny(401,'AUTHENTICATION_REQUIRED');
   if(req.url==='/api/v1/auth/me'){identityCount[role]=(identityCount[role]??0)+1;const permissions=['equipment.custody.view',...(role==='STORE'?['equipment.custody.manage']:[])];if(fault.drift===role&&identityCount[role]>1)permissions.push('other.view');if(fault.viewerGrant&&role==='VIEWER')permissions.push('equipment.custody.manage');return ok({...{id:actors[role].userId,companyId:actors[role].companyId},...(fault.actor===role?{id:uuid(100)}:{}),permissions});}
   if(req.method==='GET'&&req.url===list){if(role==='UNASSIGNED'){if(fault.redirect){res.writeHead(302,{Location:'/api/v1/auth/me'});return res.end();}return deny(fault.unauthenticated?401:403,fault.unauthenticated?'AUTHENTICATION_REQUIRED':'PROJECT_ACCESS_DENIED',fault.leak?{data:'PRIVATE_SENTINEL'}:{});}if(role==='FOREIGN')return deny(fault.foreign403?403:404,fault.foreign403?'PROJECT_ACCESS_DENIED':'PROJECT_NOT_FOUND');return ok(read());}
   if(req.method!=='POST')return deny(404,'UNEXPECTED');
   if(req.headers['x-csrf-token']!==sessions[role].csrf)return deny(403,'CSRF_TOKEN_INVALID');
   const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks));
   if(role==='VIEWER'){if(fault.viewerMutation){const row=read()[0];store({...row,...body,returnedByUserId:actors.VIEWER.userId},'BAD_RETURN');}return deny(403,fault.viewerCsrf?'CSRF_TOKEN_INVALID':'PERMISSION_DENIED');}
   if(role!=='STORE')return deny(403,'PERMISSION_DENIED');
   const row=read()[0];
   if(req.url===root){if(row)return deny(409,'EQUIPMENT_ALREADY_CHECKED_OUT');const created={id:uuid(30),companyId:m.companyId,...body,issuedByUserId:m.storeUserId,returnedOn:null,conditionIn:null,returnedByUserId:null};store(created,'CHECKOUT');if(fault.lost){req.socket.destroy();return;}return ok({id:created.id},201);}
   if(req.url===root+'/'+uuid(30)+'/return'){if(row.returnedOn)return deny(409,'EQUIPMENT_CUSTODY_ALREADY_RETURNED');store({...row,...body,returnedByUserId:m.storeUserId},'RETURN');return ok({id:row.id,...body},201);}
   return deny(404,'UNEXPECTED');
  }catch(e){issues.push(e.message);if(!res.headersSent)deny(500,'FIXTURE');else res.end();}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const baseUrl='http://127.0.0.1:'+server.address().port+'/api/v1';
 const scope={purpose:'DISPOSABLE_SYNTHETIC_HTTP',candidateSha,treeSha,fixtureKey:m.fixtureKey,baseUrl,actors,...overrides.scope};
 const manifestBytes=Buffer.from(JSON.stringify({...m,...overrides.manifest})),scopeBytes=Buffer.from(JSON.stringify(scope));
 const verifyDisposable=async pin=>{checks++;assert.equal(pin.baseUrl,baseUrl);assert.equal(pin.candidateSha,candidateSha);assert.equal(pin.treeSha,treeSha);assert.equal(pin.manifestSha256,hash(manifestBytes));assert.equal(pin.scopeSha256,hash(scopeBytes));return !fault.blockAt||checks<fault.blockAt;};
 try{const result=await executeCustodyHttp({manifestBytes,expectedManifestSha256:hash(manifestBytes),candidateSha,treeSha,scopeBytes,expectedScopeSha256:hash(scopeBytes),sessions,verifyDisposable,...overrides.input});assert.deepEqual(issues,[]);return {result,calls,checks,rows:read(),audit:db.prepare('SELECT action FROM audit ORDER BY rowid').all().map(x=>x.action)};}finally{server.closeAllConnections();await new Promise(r=>server.close(r));db.close();}
}
const blocked=async(fault,code,cleanup=true,overrides={})=>{const x=await fixture(fault,overrides);assert.equal(x.result.status,'BLOCKED');assert.equal(x.result.reason,'ROLE_R9_'+code);assert.equal(x.result.cleanupRequired,cleanup);assert.equal(x.result.negativeProbes,0);assert.equal(x.result.acceptedRequirements,0);assert.ok(!JSON.stringify(x.result).includes('PRIVATE_SENTINEL'));return x;};
test('R8 runner through actual HTTP, borrowed cookies/CSRF, SQLite checkout/return and three scoped denials',async()=>{const x=await fixture();assert.equal(x.result.status,'SYNTHETIC_CUSTODY_HTTP_OBSERVED');assert.equal(x.result.journeyCalls,10);assert.equal(x.result.negativeProbes,3);assert.equal(x.result.requests,22);assert.equal(x.calls.length,22);assert.equal(x.checks,44);assert.deepEqual(x.audit,['CHECKOUT','RETURN']);assert.equal(x.rows.length,1);assert.equal(x.rows[0].returnedByUserId,m.storeUserId);assert.equal(x.result.auditVerified,false);assert.equal(x.result.runtimeIdentityVerified,false);assert.equal(x.result.acceptedRequirements,0);});
test('wrong externally pinned scope, non-loopback, alias or invalid manifest never connects',async()=>{for(const [overrides,code] of [[{input:{expectedScopeSha256:'f'.repeat(64)}},'PIN'],[{scope:{baseUrl:'http://example.invalid/api/v1'}},'ORIGIN'],[{input:{sessions:{...sessions,VIEWER:sessions.STORE}}},'SESSIONS'],[{manifest:{purpose:'PRODUCTION'}},'JOURNEY']]){const x=await blocked({},code,false,overrides);assert.equal(x.calls.length,0);assert.equal(x.checks,0);}});
test('independent disposable ownership rechecked before any network and after request',async()=>{const a=await blocked({blockAt:1},'DISPOSABLE_AUTHORITY',false);assert.equal(a.calls.length,0);const b=await blocked({blockAt:6},'DISPOSABLE_AUTHORITY',true);assert.equal(b.calls.length,3);assert.deepEqual(b.audit,['CHECKOUT']);});
test('same-company unassigned denial is not 401; foreign denial must be not found',async()=>{for(const fault of [{unauthenticated:true},{foreign403:true},{leak:true}]){const x=await blocked(fault,'NEGATIVE');assert.deepEqual(x.audit,['CHECKOUT']);assert.equal(x.rows[0].returnedOn,null);}});
test('read-only actor must be independently bound and not possess manage permission',async()=>{for(const fault of [{actor:'VIEWER'},{viewerGrant:true}]){const x=await blocked(fault,'ACTOR');assert.deepEqual(x.audit,['CHECKOUT']);}});
test('CSRF failure cannot masquerade as read-only business denial',async()=>{const x=await blocked({viewerCsrf:true},'NEGATIVE');assert.deepEqual(x.audit,['CHECKOUT']);});
test('negative response that actually changes persistent state stops before legitimate return',async()=>{const x=await blocked({viewerMutation:true},'NEGATIVE_MUTATION');assert.deepEqual(x.audit,['CHECKOUT','BAD_RETURN']);assert.equal(x.rows[0].returnedByUserId,actors.VIEWER.userId);});
test('negative actor and final Store authority drift fail closed',async()=>{await blocked({drift:'VIEWER'},'AUTHORITY_DRIFT');const x=await blocked({drift:'STORE'},'FINAL');assert.deepEqual(x.audit,['CHECKOUT','RETURN']);});
test('redirect is refused and lost checkout response never retried; cleanup remains required',async()=>{await blocked({redirect:true},'HTTP');const x=await blocked({lost:true},'HTTP');assert.deepEqual(x.audit,['CHECKOUT']);assert.equal(x.calls.filter(c=>c[1]==='POST').length,1);});
