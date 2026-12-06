import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdirSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {rehearseDisposableRollback} from './r9-rollback-rehearsal.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
function release(letter,{ready=true,migration='synthetic migration v1'}={}){
 const source={commit:letter.repeat(40),tree:(letter==='a'?'b':'d').repeat(40)};
 const files={'release.json':Buffer.from(JSON.stringify({source,ready})),'migration.sql':Buffer.from(migration),'web.txt':Buffer.from('fixture web '+letter)};
 return {manifest:{source,files:Object.entries(files).map(([path,b])=>({path,bytes:b.length,sha256:hash(b)}))},files};
}
const fixture=()=>({purpose:'synthetic-rollback-rehearsal',current:release('a'),previous:release('c')});
const dirs=()=>readdirSync(realpathSync(tmpdir())).filter(n=>n.startsWith('erp-infra-r9-rollback-')).sort();
async function run(f){const before=dirs();const result=await rehearseDisposableRollback(f);assert.deepEqual(dirs(),before,'disposable workspace must be removed');for(const k of ['productionAuthorized','hostExecutionVerified','httpsSmokeVerified','databaseCompatibilityVerified','rtoVerified'])assert.equal(result[k],false);return result;}
test('actual two-process rollback, offline HTTP, atomic pointer and predecessor web readback',async()=>{
 const f=fixture(),r=await run(f);assert.equal(r.status,'DISPOSABLE_ROLLBACK_REHEARSAL_PASS');assert.deepEqual(r.source,f.previous.manifest.source);assert.equal(r.compatibility.status,'DISPOSABLE_ROLLBACK_OPERATOR_GIT_PASS');assert.equal(r.compatibility.prismaSimulated,true);assert.equal(r.compatibility.databaseCompatibilityVerified,false);assert.notEqual(r.compatibility.fixtureCommits.rollback,r.compatibility.fixtureCommits.current);
 assert.deepEqual(r.completed,['artifacts-verified','fixture-migration-bytes-equal','fixture-rollback-operator-git-pass','current-smoke-pass','current-traffic-held','current-process-exited','atomic-pointer-readback','previous-smoke-pass']);
});
test('tampered predecessor bytes hold before any process or pointer work',async()=>{const f=fixture();f.previous.files['web.txt']=Buffer.from('fixture web x');const r=await run(f);assert.equal(r.code,'FIXTURE_ARTIFACT_HOLD');assert.deepEqual(r.completed,[]);});
test('manifest pin and actual release metadata mismatch hold',async()=>{const f=fixture();f.previous.manifest.source.tree='e'.repeat(40);const r=await run(f);assert.equal(r.code,'FIXTURE_ARTIFACT_HOLD');assert.deepEqual(r.completed,[]);});
test('changed migration fixture blocks rollback before starting either child',async()=>{const f=fixture();f.previous=release('c',{migration:'synthetic migration v2'});const r=await run(f);assert.equal(r.code,'FIXTURE_MIGRATION_BYTES_DIFFER');assert.deepEqual(r.completed,['artifacts-verified']);});
test('current readiness failure never attempts offline or pointer switch',async()=>{const f=fixture();f.current=release('a',{ready:false});const r=await run(f);assert.equal(r.stage,'current');assert.equal(r.code,'FIXTURE_HEALTH_HOLD');assert.deepEqual(r.completed,['artifacts-verified','fixture-migration-bytes-equal','fixture-rollback-operator-git-pass']);});
test('predecessor readiness failure is HOLD, not rollback success, with cleanup',async()=>{const f=fixture();f.previous=release('c',{ready:false});const r=await run(f);assert.equal(r.stage,'previous');assert.equal(r.code,'FIXTURE_HEALTH_HOLD');assert.equal(r.completed.at(-1),'atomic-pointer-readback');assert.equal(r.completed.includes('previous-smoke-pass'),false);});
test('arbitrary paths or oversized fixtures are not admitted',async()=>{const f=fixture();f.previous.manifest.files[0].path='../outside';assert.equal((await run(f)).code,'FIXTURE_MANIFEST_INVALID');const g=fixture();g.current.files['web.txt']=Buffer.alloc(65537);assert.equal((await run(g)).code,'FIXTURE_BYTES_INVALID');});
test('same release identity cannot qualify as rollback',async()=>{const f=fixture();f.previous=release('a');const r=await run(f);assert.equal(r.code,'FIXTURE_SOURCE_COLLISION');assert.deepEqual(r.completed,[]);});
test('explicit synthetic scope required',async()=>{const f=fixture();delete f.purpose;const r=await run(f);assert.equal(r.code,'FIXTURE_SHAPE_INVALID');assert.deepEqual(r.completed,[]);});
