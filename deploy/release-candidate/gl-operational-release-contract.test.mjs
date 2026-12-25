import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {glOperationalMigrationPins,glOperationalTables,glOperationalTriggers,verifyGlOperationalMigrationSource,admittedGlOperationalChanges,verifyGlOperationalHistoricalIncrement,assertGlOperationalRehearsalEvidence,requiresGlOperationalLayer} from './gl-operational-release-contract.mjs';
const names=Object.keys(glOperationalMigrationPins),pathOf=name=>'apps/api/prisma/migrations/'+name+'/migration.sql';
const rows=names.map(name=>'A\t'+pathOf(name));
test('admits all seven exact migrations or none',()=>{
 assert.equal(names.length,7);
 assert.equal(verifyGlOperationalMigrationSource(['20260101000000_other']),false);
 assert.equal(verifyGlOperationalMigrationSource(['20260101000000_other',...names]),true);
 for(const name of names)assert.throws(()=>verifyGlOperationalMigrationSource(names.filter(n=>n!==name)),/Partial or duplicate/);
 assert.throws(()=>verifyGlOperationalMigrationSource([...names,names[0]]),/Partial or duplicate/);
 for(const name of names)assert.throws(()=>verifyGlOperationalMigrationSource(names,p=>p===pathOf(name)?Buffer.concat([readFileSync(p),Buffer.from('\nSELECT 1;')]):readFileSync(p)),/Changed operational GL migration/);
});
test('explains only added files, so edits, deletions and extra migrations stay unexplained',()=>{
 assert.deepEqual(admittedGlOperationalChanges(['A\t'+pathOf('20260101000000_other')]),[]);
 assert.deepEqual(admittedGlOperationalChanges(['']),[]);
 assert.deepEqual(admittedGlOperationalChanges(rows),rows);
 assert.deepEqual(admittedGlOperationalChanges(['M'+rows[0].slice(1),...rows.slice(1)]),rows);
 assert.ok(requiresGlOperationalLayer([pathOf(names[3])])&&!requiresGlOperationalLayer(['x']));
});
const fake=(change={})=>{
 const state={rows:names.map(name=>({migration_name:name,checksum:createHash('sha256').update(readFileSync(pathOf(name))).digest('hex'),finished:true,rolledBack:false})),
  schemas:[{nspname:'gl_operational_private'}],tables:glOperationalTables.map(tablename=>({tablename})),triggers:glOperationalTriggers.map(name=>({name,enabled:'O'})),counts:[{count:'0'}],grants:[{count:'0'}],...change};
 return {$queryRawUnsafe:async sql=>sql.includes('_prisma_migrations')?state.rows:sql.includes('pg_tables')?state.tables:sql.includes('aclexplode')?state.grants:sql.includes('pg_trigger')?state.triggers:sql.includes('SELECT nspname')?state.schemas:state.counts};
};
const absent={rows:[],schemas:[],tables:[],triggers:[]},before={migrations:[]};
test('historical upgrade must install the exact empty, ungranted layer and leave none on rollback',async()=>{
 assert.deepEqual(await verifyGlOperationalHistoricalIncrement(fake(),before,true),{present:true});
 assert.deepEqual(await verifyGlOperationalHistoricalIncrement(fake(absent),undefined,true),{present:false});
 assert.deepEqual(await verifyGlOperationalHistoricalIncrement(fake(absent),before,false),{present:false});
 for(const change of [absent,{rows:[]},{tables:[{tablename:'rule_proposals'}]},{triggers:glOperationalTriggers.slice(1).map(name=>({name,enabled:'O'}))},{triggers:glOperationalTriggers.map((name,i)=>({name,enabled:i?'O':'D'}))},{counts:[{count:'1'}]},{grants:[{count:'1'}]}])
  await assert.rejects(verifyGlOperationalHistoricalIncrement(fake(change),before,true));
 for(const key of Object.keys(absent))await assert.rejects(verifyGlOperationalHistoricalIncrement(fake({...absent,[key]:[{leftover:true}]}),before,false),/outside an approved upgrade/);
 await assert.rejects(verifyGlOperationalHistoricalIncrement(fake(),{migrations:[{migration_name:names[0]}]},true),/Already-installed/);
});
test('rehearsal receipt is bound to the full group, exact tree, history and rollback',()=>{
 const releaseTree='a'.repeat(40),glOperational={releaseTree,historicalPreservation:'PASS',rollbackAbsence:'PASS'},good={migrationNames:names,glOperational};
 assert.doesNotThrow(()=>assertGlOperationalRehearsalEvidence(good,releaseTree,true));
 assert.doesNotThrow(()=>assertGlOperationalRehearsalEvidence({migrationNames:['x']},releaseTree,false));
 for(const bad of [{migrationNames:names},{...good,migrationNames:names.slice(1)},...Object.keys(glOperational).map(key=>({...good,glOperational:{...glOperational,[key]:'HOLD'}}))])
  assert.throws(()=>assertGlOperationalRehearsalEvidence(bad,releaseTree,true));
 assert.throws(()=>assertGlOperationalRehearsalEvidence(good,releaseTree,false));
 assert.throws(()=>assertGlOperationalRehearsalEvidence({glOperational},releaseTree,false),/receipt/);
});
