import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {siteChangeMigrationPins,siteChangeCatalog,verifySiteChangeMigrationSource,admittedSiteChangeMigrations,requiresSiteChangeLayer,verifySiteChangeHistoricalIncrement,assertSiteChangeRehearsalEvidence} from './site-change-release-contract.mjs';
const [name]=Object.keys(siteChangeMigrationPins),path='apps/api/prisma/migrations/'+name+'/migration.sql';
test('admits only the exact migration, once',()=>{
 assert.equal(verifySiteChangeMigrationSource(['20260101000000_other']),false);
 assert.equal(verifySiteChangeMigrationSource(['20260101000000_other',name]),true);
 assert.throws(()=>verifySiteChangeMigrationSource([name,name]),/duplicate/);
 assert.throws(()=>verifySiteChangeMigrationSource([name],()=>Buffer.concat([readFileSync(path),Buffer.from('\nSELECT 1;')])),/Changed/);
 assert.deepEqual(admittedSiteChangeMigrations(['A\t'+path]),['A\t'+path]);
 assert.deepEqual(admittedSiteChangeMigrations(['']),[]);
 assert.ok(requiresSiteChangeLayer([path])&&!requiresSiteChangeLayer(['x']));
});
test('the migration only defines the two permissions the API asks for, and grants nothing',()=>{
 const sql=readFileSync(path,'utf8'),contract=readFileSync('apps/api/src/site-changes/site-change-contract.ts','utf8');
 for(const row of siteChangeCatalog){
  assert.ok(sql.includes("('"+[row.id,row.permission_code,row.module_code,row.description.replaceAll("'","''")].join("','")+"')"),row.permission_code);
  assert.ok(contract.includes("'"+row.permission_code+"'"));
 }
 assert.equal(sql.match(/^\s*\('/gm).length,siteChangeCatalog.length);
 assert.equal(sql.match(/;$/gm).length,1);
 assert.doesNotMatch(sql,/role_permissions|\b(?:GRANT|ALTER|DROP|UPDATE|DELETE|CREATE)\b/);
});
const fake=(change={})=>{
 const state={rows:[{migration_name:name,checksum:createHash('sha256').update(readFileSync(path)).digest('hex'),finished:true,rolledBack:false}],catalog:siteChangeCatalog.map(row=>({...row})),grants:'0',...change};
 return {$queryRawUnsafe:async sql=>sql.includes('_prisma_migrations')?state.rows:sql.includes('role_permissions')?[{count:state.grants}]:state.catalog};
};
const absent={rows:[],catalog:[]},before={migrations:[]};
test('a historical upgrade must add both definitions ungranted and a rollback must leave none',async()=>{
 assert.deepEqual(await verifySiteChangeHistoricalIncrement(fake(),before,true),{present:true,ids:siteChangeCatalog.map(row=>row.id)});
 for(const args of [[undefined,true],[before,false]])assert.deepEqual(await verifySiteChangeHistoricalIncrement(fake(absent),...args),{present:false,ids:[]});
 for(const change of [absent,{rows:[]},{grants:'1'},{catalog:siteChangeCatalog.slice(1)},{catalog:siteChangeCatalog.map(row=>({...row,description:'other'}))}])
  await assert.rejects(verifySiteChangeHistoricalIncrement(fake(change),before,true));
 for(const key of Object.keys(absent))await assert.rejects(verifySiteChangeHistoricalIncrement(fake({...absent,[key]:[{id:'left over'}]}),before,false),/outside an approved upgrade/);
 await assert.rejects(verifySiteChangeHistoricalIncrement(fake(),{migrations:[{migration_name:name}]},true),/Already-installed/);
});
test('the rehearsal receipt is bound to the migration, tree, history and rollback',()=>{
 const releaseTree='a'.repeat(40),siteChange={releaseTree,historicalPreservation:'PASS',rollbackAbsence:'PASS'},good={migrationNames:[name],siteChange};
 assert.doesNotThrow(()=>assertSiteChangeRehearsalEvidence(good,releaseTree,true));
 assert.doesNotThrow(()=>assertSiteChangeRehearsalEvidence({migrationNames:['x']},releaseTree,false));
 for(const bad of [{migrationNames:[name]},{siteChange},...Object.keys(siteChange).map(key=>({...good,siteChange:{...siteChange,[key]:'HOLD'}}))])
  assert.throws(()=>assertSiteChangeRehearsalEvidence(bad,releaseTree,true));
 assert.throws(()=>assertSiteChangeRehearsalEvidence(good,releaseTree,false));
 assert.throws(()=>assertSiteChangeRehearsalEvidence({siteChange},releaseTree,false),/receipt/);
});
