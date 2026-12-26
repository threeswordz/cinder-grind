import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {rehearseDeploymentSmoke} from './r10-smoke-rehearsal.mjs';
const dirs=()=>readdirSync(realpathSync(tmpdir())).filter(n=>n.startsWith('erp-infra-r10-smoke-')).sort();
async function run(scenario){const before=dirs(),r=await rehearseDeploymentSmoke(scenario);assert.deepEqual(dirs(),before);for(const k of ['productionAuthorized','hostExecutionVerified','databaseVerified','rtoVerified'])assert.equal(r[k],false);return r;}
test('actual hardened smoke shell, exact Git checkout and trusted fixture HTTPS pass',async()=>{
 const r=await run('healthy');assert.equal(r.status,'DISPOSABLE_HTTPS_SMOKE_PASS');assert.deepEqual(r.requests,['/api/v1/health','/','/release.json','/assets/app.js']);assert.equal(Object.keys(r.operatorBlobs).length,5);
});
for(const [scenario,requests] of [['wrong-release',[]],['unsafe-config',[]],['untrusted-tls',[]],['health-http',['/api/v1/health']],['health-json',['/api/v1/health']],['wrong-web',['/api/v1/health','/']],['redirect',['/api/v1/health']]])test(scenario+' holds in existing operator with expected requests',async()=>{
 const r=await run(scenario);assert.equal(r.status,'HOLD');assert.equal(r.code,'OPERATOR_SMOKE_HOLD');assert.deepEqual(r.requests,requests);
});
test('arbitrary scenario cannot select a path or command',async()=>{const r=await run('/not-a-fixture');assert.equal(r.code,'FIXTURE_SCENARIO_INVALID');assert.deepEqual(r.requests,[]);});
