import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {rehearseRollbackCompatibility} from './r13-rollback-compatibility.mjs';
const bytes=Buffer.from('synthetic migration bytes');
const calls=['prisma:validate','--filter @construction-erp/api exec prisma migrate status'];
const dirs=()=>readdirSync(realpathSync(tmpdir())).filter(n=>n.startsWith('erp-infra-r13-compat-')).sort();
function run(a,b,mode){const before=dirs(),r=rehearseRollbackCompatibility(a,b,mode);assert.deepEqual(dirs(),before);for(const k of ['productionAuthorized','databaseCompatibilityVerified','hostExecutionVerified'])assert.equal(r[k],false);assert.equal(r.prismaSimulated,true);return r;}
test('actual Git commits and operator accept identical migration history with explicit Prisma seam',()=>{const r=run(bytes,bytes);assert.equal(r.status,'DISPOSABLE_ROLLBACK_OPERATOR_GIT_PASS');assert.notEqual(r.fixtureCommits.rollback,r.fixtureCommits.current);assert.deepEqual(r.calls,calls);assert.equal(Object.keys(r.operatorBlobs).length,2);});
test('real Git migration diff stops before any Prisma command',()=>{const r=run(bytes,Buffer.from('different'));assert.equal(r.code,'MIGRATION_HISTORY_HOLD');assert.deepEqual(r.calls,[]);});
for(const [mode,code,expected] of [['dirty','ROLLBACK_DIRTY_HOLD',[]],['wrong-checkout','ROLLBACK_CHECKOUT_HOLD',[]],['missing-current','CURRENT_HISTORY_HOLD',[]],['prisma-validate-fails','SIMULATED_PRISMA_HOLD',calls.slice(0,1)],['prisma-status-fails','SIMULATED_PRISMA_HOLD',calls]])test(mode+' prevents operator success',()=>{const r=run(bytes,bytes,mode);assert.equal(r.status,'HOLD');assert.equal(r.code,code);assert.deepEqual(r.calls,expected);});
test('invalid inputs cannot select host paths, arbitrary modes or oversized bytes',()=>{for(const [a,b,mode] of [['/tmp/host',bytes,'normal'],[bytes,bytes,'/bin/sh'],[Buffer.alloc(65537),bytes,'normal']])assert.equal(run(a,b,mode).code,'FIXTURE_INPUT_INVALID');});

for(const mode of ['schema-changed','schema-replaced-current','schema-missing-both','schema-missing-current','schema-symlink-both','schema-empty-both'])test(mode+' stops before any Prisma operation despite identical migration history',()=>{const r=run(bytes,bytes,mode);assert.equal(r.status,'HOLD');assert.equal(r.code,'SCHEMA_CONTRACT_HOLD');assert.deepEqual(r.calls,[]);});
for(const mode of ['migration-tree-missing-both','migration-lock-missing-both'])test(mode+' does not constitute a verified migration contract',()=>{const r=run(bytes,bytes,mode);assert.equal(r.status,'HOLD');assert.equal(r.code,'MIGRATION_TREE_HOLD');assert.deepEqual(r.calls,[]);});
