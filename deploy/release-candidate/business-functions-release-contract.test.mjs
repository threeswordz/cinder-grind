import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import * as c from './business-functions-release-contract.mjs';
import {classifySchema} from './schema-contract.mjs';
import {assertHistoricalTables} from './historical-snapshot.mjs';
const names=Object.keys(c.businessMigrationPins),pathOf=name=>'apps/api/prisma/migrations/'+name+'/migration.sql';
const rows=names.map(name=>'A\t'+pathOf(name)),schema=readFileSync('apps/api/prisma/schema.prisma','utf8'),prior=c.stripBusinessSchema(schema);
test('the exact schema returns to its predecessor; partial, edited or removed layers are refused',()=>{
 assert.equal(prior.present,true);assert.deepEqual(c.stripBusinessSchema(prior.text),{text:prior.text,present:false});
 assert.equal(classifySchema(prior.text,schema),'migration-aware-business-functions-schema');assert.equal(classifySchema(schema,schema),'migration-aware-sql-only');
 assert.throws(()=>classifySchema(schema,prior.text),/removal prohibited/);
 for(const bad of [schema+'\n',schema.replace('model PettyCashFund {','model PettyCashFunds {'),schema.replace(/^model BankLatePayment \{[\s\S]*?^\}\n/m,'')])assert.throws(()=>c.stripBusinessSchema(bad),/Unknown or partial/);
});
test('admits all twenty-three exact migrations or none, and explains only added files',()=>{
 assert.equal(names.length,23);const add=c.businessUpgradeLayer();assert.deepEqual(add.migrations.map(m=>m.name),names);assert.ok(add.migrations.every(m=>/^[a-f0-9]{64}$/.test(m.checksum)));assert.equal(add.tables.length,48);assert.deepEqual(c.businessUpgradeLayer(['x']),{migrations:[],tables:[]});assert.equal(c.verifyBusinessMigrationSource(['x']),false);assert.equal(c.verifyBusinessMigrationSource(['x',...names]),true);
 for(const name of names){
  assert.throws(()=>c.verifyBusinessMigrationSource(names.filter(n=>n!==name)),/Partial or duplicate/);
  assert.throws(()=>c.verifyBusinessMigrationSource(names,p=>p===pathOf(name)?Buffer.concat([readFileSync(p),Buffer.from('\n')]):readFileSync(p)),/Changed business function/);
 }
 assert.throws(()=>c.verifyBusinessMigrationSource([...names,names[0]]),/Partial or duplicate/);
 assert.deepEqual(c.admittedBusinessChanges(['']),[]);assert.deepEqual(c.admittedBusinessChanges(rows),rows);assert.deepEqual(c.admittedBusinessChanges(['M'+rows[0].slice(1),...rows.slice(1)]),rows);
 assert.ok(c.requiresBusinessLayer([pathOf(names[3])])&&!c.requiresBusinessLayer(['x']));
});
const catalog=c.businessCatalog().map((p,i)=>({id:'00000000-0000-4000-8000-'+String(i).padStart(12,'0'),...p})),guards=Object.entries(c.businessTriggers).flatMap(([t,l])=>l.map(n=>t+'.'+n));
const fake=(change={})=>{
 const s={functions:[{...c.businessFunctionSecurity}],bindings:[{...c.businessBindingSecurity}],rows:names.map(name=>({migration_name:name,checksum:createHash('sha256').update(readFileSync(pathOf(name))).digest('hex'),finished:true,rolledBack:false})),tables:c.businessTables.map(tablename=>({tablename})),triggers:guards.map(name=>({name,enabled:'O'})),permissions:catalog,roles:[{count:'0'}],counts:[{count:'0'}],acl:[],columns:[{count:'0'}],...change};
 return {$queryRawUnsafe:async(q,target)=>q.includes('pg_proc')?(target===c.businessBinding?s.bindings:s.functions):q.includes('_prisma_migrations')?s.rows:q.includes('pg_tables')?s.tables:q.includes('pg_trigger')?s.triggers:q.includes('role_permissions')?s.roles:q.includes('FROM public.permissions')?s.permissions:q.includes('aclexplode')?s.acl:q.includes('attacl')?s.columns:s.counts};
};
const reads=c.businessReads.map(name=>({name,privilege:'SELECT',grantable:false,grantee:'16'}));
const none={rows:[],tables:[],triggers:[],permissions:[],functions:[],bindings:[]},before={migrations:[]};
test('an upgrade installs the exact empty, ungranted layer and a rollback leaves none',async()=>{
 assert.deepEqual([catalog.length,c.businessTables.length,guards.length],[53,48,158]);
 assert.deepEqual(await c.verifyBusinessHistoricalIncrement(fake(),before,true),{present:true,ids:catalog.map(p=>p.id)});assert.equal((await c.verifyBusinessHistoricalIncrement(fake({acl:reads}),before,true)).present,true);
 for(const [b,approved] of [[undefined,true],[before,false]])assert.deepEqual(await c.verifyBusinessHistoricalIncrement(fake(none),b,approved),{present:false,ids:[]});
 for(const change of [none,{functions:[]},{functions:[{...c.businessFunctionSecurity,everyone:true}]},{functions:[{...c.businessFunctionSecurity,definer:false}]},{functions:[{...c.businessFunctionSecurity,regrantable:true}]},{bindings:[]},{bindings:[{...c.businessBindingSecurity,everyone:true}]},{bindings:[{...c.businessBindingSecurity,definer:false}]},{bindings:[{...c.businessBindingSecurity,regrantable:true}]},{bindings:[{...c.businessBindingSecurity,volatility:'s'}]},{rows:[]},{tables:[]},{triggers:guards.slice(1).map(name=>({name,enabled:'O'}))},{triggers:guards.map((name,i)=>({name,enabled:i?'O':'D'}))},{permissions:catalog.slice(1)},{permissions:catalog.map(p=>({...p,id:catalog[0].id}))},{permissions:catalog.map((p,i)=>i?p:{...p,description:'x'})},{roles:[{count:'1'}]},{counts:[{count:'1'}]},{columns:[{count:'1'}]},{acl:reads.slice(1)},{acl:[...reads,{...reads[0],name:'petty_cash_funds'}]},...[{privilege:'INSERT'},{grantable:true},{grantee:'17'}].map(x=>({acl:reads.map((row,i)=>i?row:{...row,...x})})),{acl:reads.map(row=>({...row,grantee:'0'}))}])
  await assert.rejects(c.verifyBusinessHistoricalIncrement(fake(change),before,true));
 for(const key of Object.keys(none))await assert.rejects(c.verifyBusinessHistoricalIncrement(fake({...none,[key]:[{left:true}]}),before,false),/outside an approved upgrade/);
 await assert.rejects(c.verifyBusinessHistoricalIncrement(fake(),{migrations:[{migration_name:names[0]}]},true),/Already-installed/);
});
test('historical comparison accepts only the complete empty table group',()=>{
 const empty={count:'0',digest:createHash('sha256').update('').digest('hex')},old=Object.fromEntries(['payments','customer_boq_versions'].map(n=>[n,{count:'1',digest:'x'}])),next={...old,...Object.fromEntries(c.businessTables.map(n=>[n,empty]))};
 const check=(after,proof={present:true})=>assertHistoricalTables(old,after,...Array(20).fill(false),proof);
 check(next);assert.throws(()=>check(next,null));assert.throws(()=>check(old));assert.throws(()=>check({...next,payment_plans:{count:'1',digest:'y'}}));assert.throws(()=>check({...next,payments:{count:'2',digest:'z'}}));assert.throws(()=>check({...next,extra_table:empty}));
});
test('the rehearsal receipt is bound to the full group, exact tree, history and rollback',()=>{
 const releaseTree='a'.repeat(40),businessFunctions={releaseTree,historicalPreservation:'PASS',rollbackAbsence:'PASS'},good={migrationNames:names,businessFunctions};
 c.assertBusinessRehearsalEvidence(good,releaseTree,true);c.assertBusinessRehearsalEvidence({migrationNames:['x']},releaseTree,false);
 for(const bad of [{migrationNames:names},{...good,migrationNames:names.slice(1)},...Object.keys(businessFunctions).map(key=>({...good,businessFunctions:{...businessFunctions,[key]:'HOLD'}}))])assert.throws(()=>c.assertBusinessRehearsalEvidence(bad,releaseTree,true));
 assert.throws(()=>c.assertBusinessRehearsalEvidence(good,releaseTree,false));assert.throws(()=>c.assertBusinessRehearsalEvidence({businessFunctions},releaseTree,false),/receipt/);
});
test('the restricted login reads exactly the listed tables in the rehearsal grants',()=>{
 const sql=readFileSync('deploy/release-candidate/xp-billing-rehearsal-runtime.sql','utf8').replace(/--.*$/gm,'');
 const found=[...sql.matchAll(/GRANT ([A-Z]+)( \([^)]*\))? ON\s+([^;]*?)\sTO /g)].flatMap(([,right,columns,list])=>c.businessTables.filter(t=>new RegExp('public\\.'+t+'\\b').test(list)).map(t=>right+(columns??'')+' '+t));
 assert.deepEqual(found.sort(),c.businessReads.map(t=>'SELECT '+t));
});
