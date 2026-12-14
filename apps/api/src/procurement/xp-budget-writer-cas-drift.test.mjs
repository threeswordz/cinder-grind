import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {advanceXpBudgetWriterFence as advance} from '../../dist/procurement/xp-budget-writer-fence-contract.js';
import {prepareXpBudgetWriter as prepare} from '../../dist/procurement/xp-budget-writer-boundary.js';
const id=n=>String(n).repeat(8)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(12);
const company=id(1),a=id(2),b=id(3),foreign=id(4);
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE versions(companyId TEXT,projectId TEXT,version INTEGER,PRIMARY KEY(companyId,projectId));');
 const insert=db.prepare('INSERT INTO versions VALUES(?,?,0)');for(const [c,p] of [[company,a],[company,b],[foreign,a]])insert.run(c,p);
 const read=db.prepare('SELECT companyId,projectId,version FROM versions WHERE companyId=? AND projectId=?');read.setReadBigInts(true);
 const cas=db.prepare('UPDATE versions SET version=version+1 WHERE companyId=? AND projectId=? AND version=? RETURNING companyId,projectId,version');cas.setReadBigInts(true);
 const context={tx:db,auth:{companyId:company},epoch:1n},ids=[b,a],pins=[read.get(company,b),read.get(company,a)],calls=[];
 let evidenceCalls=0;
 const run=async(mode,drift)=>{db.exec('BEGIN');try{
  const adapter={readPins:async(tx,c,scope)=>scope.map(p=>read.get(c,p)),advance:async(tx,p)=>{
   assert.equal(tx,db);calls.push(p.projectId);const rows=cas.all(p.companyId,p.projectId,p.version);
   if(calls.length===1)drift(context,ids,pins);return rows;
  },readEvidence:async(tx,scope)=>{evidenceCalls++;return {affectedProjectIds:scope,value:'fixture'};}};
  const result=mode==='direct'?await advance(context,ids,pins,adapter):await prepare(context,ids,adapter);
  db.exec('COMMIT');return result;
 }catch(e){db.exec('ROLLBACK');throw e;}};
 return {run,calls,evidenceCalls:()=>evidenceCalls,version:(p,c=company)=>read.get(c,p).version};
}
for(const mode of ['direct','composed']){
 test(`${mode}: Company, epoch, transaction and Project-union drift stops before second CAS`,async t=>{
  for(const drift of [ctx=>ctx.auth.companyId=foreign,ctx=>ctx.epoch++,ctx=>ctx.tx={},(ctx,ids)=>ids.pop()]){
   const f=fixture(t);await assert.rejects(f.run(mode,drift),/HOLD/);
   assert.deepEqual(f.calls,[a]);assert.equal(f.evidenceCalls(),0);
   assert.equal(f.version(a),0n);assert.equal(f.version(b),0n);assert.equal(f.version(a,foreign),0n);
  }
 });
 test(`${mode}: unchanged scope advances both rows and leaves foreign Company untouched`,async t=>{
  const f=fixture(t),result=await f.run(mode,()=>{});
  assert.deepEqual(f.calls,[a,b]);assert.equal(f.evidenceCalls(),mode==='composed'?1:0);
  assert.deepEqual(result.advanced.map(p=>p.version),[1n,1n]);assert.equal(result.runtimeAdmission,false);
  assert.equal(f.version(a),1n);assert.equal(f.version(b),1n);assert.equal(f.version(a,foreign),0n);
 });
}
