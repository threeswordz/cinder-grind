import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {assessRequestLogs} from './sec05-request-log-preflight.mjs';
const row=(n,patch={})=>({timestamp:'2026-12-03T00:00:00.000Z',event:'http.request',method:'GET',path:'/api/v1/projects',status:200,durationMs:1,correlationId:'00000000-0000-0000-0000-'+String(n).padStart(12,'0'),...patch});
const login=(n,status)=>row(n,{event:'auth.login',method:'POST',path:'/api/v1/auth/login',status,outcome:status<400?'success':'failure'});
const json=rows=>rows.map(x=>JSON.stringify(x)).join('\n');
test('aggregates actual request event shape without releasing path or correlation',()=>{const out=assessRequestLogs(json([login(1,201),login(2,401),login(3,429),row(4,{status:403}),row(5,{status:404}),row(6,{status:503})]));assert.equal(out.status,'REQUEST_LOG_SHAPE_VERIFIED');assert.deepEqual(out.counts,{requests:6,loginSuccess:1,loginFailure:2,unauthorized:1,forbidden:1,notFound:1,rateLimited:1,serverError:1});assert.equal(out.completeAuditVerified,false);assert.equal(out.incidentThresholdApplied,false);assert.equal(out.productionAuthorized,false);assert.ok(!JSON.stringify(out).includes('/api/v1/'));});
test('rejects added password, token or confidential fields without printing values',()=>{for(const k of ['password','csrfToken','cookie','privatePayload']){const out=assessRequestLogs(json([row(1,{[k]:'SYNTHETIC_SECRET_567'})]));assert.ok(out.gaps.includes('REQUEST_FIELDS_INVALID'));assert.ok(!JSON.stringify(out).includes('SYNTHETIC_SECRET_567'));assert.equal(out.counts.requests,0);}});
test('query strings, noncanonical dates, malformed IDs and invalid status fail closed',()=>{for(const patch of [{path:'/api/v1/projects?token=synthetic'},{timestamp:'2026-12-03'},{correlationId:'bad'},{status:'401'},{durationMs:-1}])assert.ok(assessRequestLogs(json([row(1,patch)])).gaps.includes('REQUEST_VALUE_INVALID'));});
test('login outcome contradictions and duplicated correlation receipts fail closed',()=>{assert.ok(assessRequestLogs(json([{...login(1,401),outcome:'success'}])).gaps.includes('LOGIN_EVENT_INCONSISTENT'));assert.ok(assessRequestLogs(json([row(1),row(1,{status:403})])).gaps.includes('DUPLICATE_CORRELATION'));});
test('empty, oversized, malformed and unrelated log inputs do not imply complete audit',()=>{for(const data of ['',null,'x'.repeat(2_000_001),'{bad}',json([{event:'service.start'}])])assert.equal(assessRequestLogs(data).status,'LOG_EVIDENCE_HOLD');});
test('CLI returns nonzero and sanitized evidence for invalid input',()=>{const script=fileURLToPath(new URL('./sec05-request-log-preflight.mjs',import.meta.url));assert.throws(()=>execFileSync(process.execPath,[script],{input:json([row(1,{password:'SYNTHETIC_SECRET_567'})]),encoding:'utf8'}),e=>{assert.equal(e.status,1);assert.equal(JSON.parse(e.stdout).status,'LOG_EVIDENCE_HOLD');assert.ok(!e.stdout.includes('SYNTHETIC_SECRET_567'));return true;});});
test('shadowed literal and escaped JSON members fail closed without exposing hidden values',()=>{
 const valid=json([row(1)]);
 for(const raw of [valid.replace('"status":','"status":403,"status":'),valid.replace('"status":','"\\u0073tatus":403,"status":'),valid.replace('"path":','"path":"PRIVATE_CANARY","path":')]){
  assert.deepEqual(JSON.parse(raw),JSON.parse(valid));
  const result=assessRequestLogs(raw);
  assert.equal(result.status,'LOG_EVIDENCE_HOLD');assert.ok(result.gaps.includes('INVALID_JSON_RECORD'));assert.equal(result.counts.requests,0);assert.ok(!JSON.stringify(result).includes('PRIVATE_CANARY'));
 }
});
