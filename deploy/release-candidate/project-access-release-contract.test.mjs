import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {projectAccessMigrationPins,projectAccessRoutines,verifyProjectAccessMigrationSource,admittedProjectAccessChanges,requiresProjectAccessLayer,verifyProjectAccessHistoricalIncrement,assertProjectAccessRehearsalEvidence} from './project-access-release-contract.mjs';
const [name]=Object.keys(projectAccessMigrationPins),path='apps/api/prisma/migrations/'+name+'/migration.sql';
test('admits only the exact migration, once',()=>{
 assert.equal(verifyProjectAccessMigrationSource(['20260101000000_other']),false);
 assert.equal(verifyProjectAccessMigrationSource(['20260101000000_other',name]),true);
 assert.throws(()=>verifyProjectAccessMigrationSource([name,name]),/duplicate/);
 assert.throws(()=>verifyProjectAccessMigrationSource([name],()=>Buffer.concat([readFileSync(path),Buffer.from('\nSELECT 1;')])),/Changed/);
 assert.deepEqual(admittedProjectAccessChanges(['A\t'+path]),['A\t'+path]);
 assert.deepEqual(admittedProjectAccessChanges(['']),[]);
 assert.ok(requiresProjectAccessLayer([path])&&!requiresProjectAccessLayer(['x']));
});
test('the migration names every pinned guard once and changes only functions',()=>{
 const sql=readFileSync(path,'utf8');
 for(const routine of projectAccessRoutines)assert.equal(sql.split("('"+routine+"', '").length,2,routine);
 assert.equal(sql.match(/', '[0-9a-f]{32}',/g).length,projectAccessRoutines.length);
 assert.doesNotMatch(sql,/\bnow\(\)|CURRENT_(?:DATE|TIMESTAMP)/i,'the start of a transaction must not decide access');
 assert.doesNotMatch(sql,/^\s*(?:GRANT|REVOKE|ALTER|DROP|INSERT|UPDATE|DELETE|CREATE)\b/mi);
});
const fake=(change={})=>{
 const state={rows:[{migration_name:name,checksum:createHash('sha256').update(readFileSync(path)).digest('hex'),finished:true,rolledBack:false}],guards:projectAccessRoutines.map(routine=>({routine})),...change};
 return {$queryRawUnsafe:async sql=>sql.includes('_prisma_migrations')?state.rows:state.guards};
};
const absent={rows:[],guards:[]},before={migrations:[]};
test('a historical upgrade must date every guard and a rollback must leave none',async()=>{
 assert.deepEqual(await verifyProjectAccessHistoricalIncrement(fake(),before,true),{present:true});
 assert.deepEqual(await verifyProjectAccessHistoricalIncrement(fake(absent),undefined,true),{present:false});
 assert.deepEqual(await verifyProjectAccessHistoricalIncrement(fake(absent),before,false),{present:false});
 for(const change of [absent,{rows:[]},{guards:projectAccessRoutines.slice(1).map(routine=>({routine}))},{guards:[...projectAccessRoutines,'public.other()'].map(routine=>({routine}))}])
  await assert.rejects(verifyProjectAccessHistoricalIncrement(fake(change),before,true));
 for(const key of Object.keys(absent))await assert.rejects(verifyProjectAccessHistoricalIncrement(fake({...absent,[key]:[{routine:'left over'}]}),before,false),/outside an approved upgrade/);
 await assert.rejects(verifyProjectAccessHistoricalIncrement(fake(),{migrations:[{migration_name:name}]},true),/Already-installed/);
});
test('the rehearsal receipt is bound to the migration, tree, history and rollback',()=>{
 const releaseTree='a'.repeat(40),projectAccess={releaseTree,historicalPreservation:'PASS',rollbackAbsence:'PASS'},good={migrationNames:[name],projectAccess};
 assert.doesNotThrow(()=>assertProjectAccessRehearsalEvidence(good,releaseTree,true));
 assert.doesNotThrow(()=>assertProjectAccessRehearsalEvidence({migrationNames:['x']},releaseTree,false));
 for(const bad of [{migrationNames:[name]},{projectAccess},...Object.keys(projectAccess).map(key=>({...good,projectAccess:{...projectAccess,[key]:'HOLD'}}))])
  assert.throws(()=>assertProjectAccessRehearsalEvidence(bad,releaseTree,true));
 assert.throws(()=>assertProjectAccessRehearsalEvidence(good,releaseTree,false));
 assert.throws(()=>assertProjectAccessRehearsalEvidence({projectAccess},releaseTree,false),/receipt/);
});
