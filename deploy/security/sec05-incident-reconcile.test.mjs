import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {reconcileIncident} from './sec05-incident-reconcile.mjs';
const scenarios=[['LOGIN_FAILURE','POST','/api/v1/auth/login',401],['IDENTITY_BEFORE','GET','/api/v1/auth/me',200],['CSRF_DENIAL','POST','/api/v1/auth/logout',403],['LOGOUT','POST','/api/v1/auth/logout',204],['REVOKED_REPLAY','GET','/api/v1/auth/me',401],['PEER_PRESERVED','GET','/api/v1/auth/me',200]];
const json=logs=>logs.map(x=>JSON.stringify(x)).join('\n');
function fixture(){const base=Date.parse('2026-12-03T00:00:00.000Z');const receipts=scenarios.map(([scenario,method,path,status],i)=>({scenario,method,path,status,correlationId:randomUUID(),startedMs:base+i*100,endedMs:base+i*100+50}));const logs=receipts.map(r=>({timestamp:new Date(r.startedMs+25).toISOString(),event:r.scenario==='LOGIN_FAILURE'?'auth.login':'http.request',method:r.method,path:r.path,status:r.status,durationMs:25,correlationId:r.correlationId,...(r.scenario==='LOGIN_FAILURE'?{outcome:'failure'}:{})}));return {receipts,logs};}
const run=({receipts,logs})=>reconcileIncident({receipts,logText:json(logs)});
test('exact trace matches every incident response without claiming containment',()=>{const result=run(fixture());assert.equal(result.status,'SYNTHETIC_INCIDENT_CORRELATION_PASS');assert.equal(result.matched,6);assert.equal(result.incidentContained,false);assert.equal(result.actorIdentityVerified,false);assert.equal(result.productionAuthorized,false);});
test('missing, duplicate and altered logs fail closed',()=>{for(const mutate of [f=>f.logs.pop(),f=>f.logs.push(f.logs[0]),f=>f.logs[4].status=200,f=>f.logs[4].path='/api/v1/projects',f=>f.logs[4].timestamp=new Date(0).toISOString()]){const f=fixture();mutate(f);assert.equal(run(f).status,'INCIDENT_RECONCILIATION_HOLD');}});
test('reordered, incomplete and reused receipts fail closed',()=>{for(const mutate of [f=>f.receipts.pop(),f=>f.receipts.reverse(),f=>f.receipts[5].correlationId=f.receipts[1].correlationId,f=>f.receipts[3].status=200]){const f=fixture();mutate(f);assert.equal(run(f).status,'INCIDENT_RECONCILIATION_HOLD');}});
test('secret-bearing log or receipt fields never leave the reconciler',()=>{for(const mutate of [f=>f.logs[0].password='PRIVATE_CANARY',f=>f.receipts[0].cookie='PRIVATE_CANARY']){const f=fixture();mutate(f);const out=run(f);assert.equal(out.status,'INCIDENT_RECONCILIATION_HOLD');assert.ok(!JSON.stringify(out).includes('PRIVATE_CANARY'));}});
test('untrusted receipt durations and overlapping observations fail closed',()=>{for(const mutate of [f=>f.receipts[1].endedMs=f.receipts[1].startedMs-1,f=>f.receipts[1].endedMs+=30_001,f=>f.receipts[1].startedMs=f.receipts[0].startedMs]){const f=fixture();mutate(f);assert.equal(run(f).status,'INCIDENT_RECONCILIATION_HOLD');}});
test('actual loopback response correlation and server completion log round trip',async t=>{const logs=[],receipts=[];let n=0;const server=createServer((req,res)=>{const [,method,path,status]=scenarios[n++];const correlationId=randomUUID();assert.equal(req.method,method);assert.equal(req.url,path);res.setHeader('X-Correlation-ID',correlationId);res.statusCode=status;res.once('finish',()=>logs.push({timestamp:new Date().toISOString(),event:path.endsWith('/login')?'auth.login':'http.request',method,path,status,durationMs:0,correlationId,...(path.endsWith('/login')?{outcome:'failure'}:{})}));res.end();});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));for(const [scenario,method,path,status] of scenarios){const startedMs=Date.now();const r=await fetch('http://127.0.0.1:'+server.address().port+path,{method,redirect:'error'});await r.text();receipts.push({scenario,method,path,status:r.status,correlationId:r.headers.get('x-correlation-id'),startedMs,endedMs:Date.now()});assert.equal(r.status,status);}assert.equal(run({receipts,logs}).matched,6);assert.equal(run({receipts,logs}).status,'SYNTHETIC_INCIDENT_CORRELATION_PASS');});
test('incident correlation refuses shadowed status and confidential path members before matching',()=>{
 const {receipts,logs}=fixture(),valid=json(logs);
 for(const logText of [valid.replace('"status":','"status":200,"status":'),valid.replace('"path":','"\\u0070ath":"PRIVATE_CANARY","path":')]){
  assert.deepEqual(logText.split('\n').map(line=>JSON.parse(line)),logs);
  const result=reconcileIncident({receipts,logText});
  assert.equal(result.status,'INCIDENT_RECONCILIATION_HOLD');assert.ok(result.gaps.includes('REQUEST_LOG_SHAPE_HOLD'));assert.equal(result.matched,0);assert.ok(!JSON.stringify(result).includes('PRIVATE_CANARY'));
 }
});
