import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {rehearseDeploymentSmoke} from './r10-smoke-rehearsal.mjs';
const dirs=()=>readdirSync(realpathSync(tmpdir())).filter(n=>/^erp-infra-r(?:10-smoke|11-synthetic)-/.test(n)).sort();
async function run(scenario){const before=dirs(),r=await rehearseDeploymentSmoke(scenario);assert.deepEqual(dirs(),before);for(const k of ['productionAuthorized','hostExecutionVerified','databaseVerified','rtoVerified'])assert.equal(r[k],false);return r;}
test('legacy smoke and pinned asset transport execute on the same disposable HTTPS server',async()=>{
 const r=await run('pinned-healthy');assert.equal(r.status,'DISPOSABLE_HTTPS_PINNED_SMOKE_PASS');assert.equal(r.legacySmokePassed,true);assert.equal(r.transport.verified,4);assert.equal(r.transport.backendIdentityVerified,false);assert.deepEqual(r.requests,['/api/v1/health','/','/release.json','/assets/app.css','/assets/app.js','/release.json','/','/assets/app.js','/assets/app.css']);
});
for(const [scenario,code,requests] of [['pinned-stale-asset','HTTP_DIGEST_HOLD',['/api/v1/health','/','/release.json','/assets/app.css','/assets/app.js','/release.json','/','/assets/app.js']],['pinned-timeout','TRANSPORT_DEADLINE_HOLD',['/api/v1/health','/','/release.json','/assets/app.css','/assets/app.js','/release.json','/','/assets/app.js']]])test(scenario+' holds despite real legacy smoke success',async()=>{
 const r=await run(scenario);assert.equal(r.status,'HOLD');assert.equal(r.code,'PINNED_TRANSPORT_HOLD');assert.equal(r.legacySmokePassed,true);assert.equal(r.transport.code,code);assert.deepEqual(r.requests,requests);
});
test('stale release marker fails the hardened production operator before pinned transport',async()=>{const r=await run('pinned-stale-marker');assert.equal(r.code,'OPERATOR_SMOKE_HOLD');assert.equal(r.transport,undefined);assert.deepEqual(r.requests,['/api/v1/health','/','/release.json']);});
test('failed legacy health prevents all pinned transport requests',async()=>{const r=await run('pinned-health-failure');assert.equal(r.code,'OPERATOR_SMOKE_HOLD');assert.equal(r.transport,undefined);assert.deepEqual(r.requests,['/api/v1/health']);});
test('existing non-pinned successful smoke output remains compatible',async()=>{const r=await run('healthy');assert.equal(r.status,'DISPOSABLE_HTTPS_SMOKE_PASS');assert.equal(r.transport,undefined);assert.deepEqual(r.requests,['/api/v1/health','/','/release.json','/assets/app.js']);});
