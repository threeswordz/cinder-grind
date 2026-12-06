import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {prepareXpBudgetWriter} from '../../dist/procurement/xp-budget-writer-boundary.js';
import {heldXpBudgetVersionStore} from '../../dist/authorization/xp-budget-version-store.js';
const id=n=>String(n).repeat(8)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(12);
const c=id(1),p=id(2),q=id(3),other=id(4);
function fixture(t,failSecond=false){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE versions(companyId TEXT,projectId TEXT,version INTEGER,PRIMARY KEY(companyId,projectId));');
 const insert=db.prepare('INSERT INTO versions VALUES(?,?,0)');for(const [company,project] of [[c,p],[c,q],[other,p]])insert.run(company,project);
 const read=db.prepare('SELECT companyId,projectId,version FROM versions WHERE companyId=? AND projectId=?');read.setReadBigInts(true);
 const advance=db.prepare('UPDATE versions SET version=version+1 WHERE companyId=? AND projectId=? AND version=? RETURNING companyId,projectId,version');advance.setReadBigInts(true);
 const calls=[];let evidenceCalls=0;
 const tx={async $queryRaw(sql,...args){
  const statement=sql.join('?');calls.push([statement,...args]);
  if(statement==='SELECT "companyId","projectId",version FROM public.xp_project_budget_version_read(?::uuid,?::uuid)')return read.all(...args);
  if(statement==='SELECT "companyId","projectId",version FROM public.xp_project_budget_version_advance(?::uuid,?::uuid,?::bigint)')return failSecond&&args[1]===q?[]:advance.all(...args);
  throw Error('UNEXPECTED_SQL');
 }};
 const context={tx,auth:{companyId:c},epoch:1n};
 const run=async()=>{db.exec('BEGIN');try{
  const result=await prepareXpBudgetWriter(context,[q,p],{...heldXpBudgetVersionStore,readEvidence:async(actual,ids)=>{
   assert.equal(actual,tx);evidenceCalls++;
   assert.deepEqual(ids,[p,q]);assert.equal(read.get(c,p).version,1n);assert.equal(read.get(c,q).version,1n);
   return {affectedProjectIds:ids,value:'fixture-evidence'};
  }});db.exec('COMMIT');return result;
 }catch(error){db.exec('ROLLBACK');throw error;}};
 return {run,calls,evidenceCalls:()=>evidenceCalls,version:(project,company=c)=>read.get(company,project).version};
}
test('actual held boundary and raw-query adapter compose over a transactional version store',async t=>{
 const f=fixture(t),r=await f.run();assert.deepEqual(r.advanced,[{companyId:c,projectId:p,version:1n},{companyId:c,projectId:q,version:1n}]);
 assert.deepEqual(f.calls.map(call=>call.slice(1)),[[c,p],[c,q],[c,p,0n],[c,q,0n],[c,p],[c,q]]);
 assert.equal(f.evidenceCalls(),1);assert.equal(f.version(p),1n);assert.equal(f.version(q),1n);assert.equal(f.version(p,other),0n);
 assert.equal(r.runtimeAdmission,false);assert.equal(r.completeBudgetAvailability,false);
});
test('empty second CAS propagates through both real components and rolls back first update',async t=>{
 const f=fixture(t,true);await assert.rejects(f.run(),/XP_BUDGET_WRITER_FENCE_RETRY/);
 assert.equal(f.calls.length,4);assert.equal(f.evidenceCalls(),0);assert.equal(f.version(p),0n);assert.equal(f.version(q),0n);assert.equal(f.version(p,other),0n);
});
