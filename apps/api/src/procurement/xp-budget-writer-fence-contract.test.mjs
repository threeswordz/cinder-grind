import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {advanceXpBudgetWriterFence as advance} from './xp-budget-writer-fence-contract.ts';
const id=n=>String(n).repeat(8)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(12);
const co=id(1),a=id(2),b=id(3),foreign=id(4);
const pin=(projectId,version=0n,companyId=co)=>({companyId,projectId,version});
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE fence(companyId TEXT,projectId TEXT,version INTEGER NOT NULL,PRIMARY KEY(companyId,projectId));');
 const insert=db.prepare('INSERT INTO fence VALUES(?,?,?)');for(const p of [pin(a),pin(b),pin(a,0n,foreign)])insert.run(p.companyId,p.projectId,p.version);
 const update=db.prepare('UPDATE fence SET version=version+1 WHERE companyId=? AND projectId=? AND version=? RETURNING companyId,projectId,version');update.setReadBigInts(true);
 const select=db.prepare('SELECT version FROM fence WHERE companyId=? AND projectId=?');select.setReadBigInts(true);
 const calls=[];const adapter={advance:async(tx,p)=>{assert.equal(tx,db);calls.push(p.projectId);return update.all(p.companyId,p.projectId,p.version);}};
 const context={tx:db,auth:{companyId:co},epoch:1n};
 const run=async(ids,pins,custom=adapter)=>{db.exec('BEGIN');try{const out=await advance(context,ids,pins,custom);db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}};
 return {db,adapter,calls,run,version:(projectId,companyId=co)=>select.get(companyId,projectId).version};
}
test('exact sorted compare-and-advance updates only scoped rows in one disposable transaction',async t=>{
 const f=fixture(t),out=await f.run([b,a],[pin(b),pin(a)]);assert.deepEqual(f.calls,[a,b]);assert.deepEqual(out.advanced,[pin(a,1n),pin(b,1n)]);assert.equal(out.runtimeAdmission,false);assert.equal(f.version(a,foreign),0n);
});
test('stale second pin rolls back first successful advance; fresh whole transaction succeeds',async t=>{
 const f=fixture(t);await f.run([b],[pin(b)]);f.calls.length=0;
 await assert.rejects(f.run([a,b],[pin(a),pin(b)]),/RETRY/);assert.deepEqual(f.calls,[a,b]);assert.equal(f.version(a),0n);assert.equal(f.version(b),1n);
 await f.run([b,a],[pin(a),pin(b,1n)]);assert.equal(f.version(a),1n);assert.equal(f.version(b),2n);
});
test('malformed scope, duplicate or missing pins, foreign Company and version overflow reject before writes',async t=>{
 const f=fixture(t);for(const [ids,pins] of [[[a,a],[pin(a),pin(a)]],[[a,b],[pin(a)]],[[a,b],[pin(a),pin(a)]],[[a],[pin(a,0n,foreign)]],[[a],[pin(a,-1n)]],[[a],[pin(a,9223372036854775807n)]],[[a],[pin(a,0)]]])await assert.rejects(f.run(ids,pins),/HOLD/);
 assert.deepEqual(f.calls,[]);assert.equal(f.version(a),0n);
});
test('wrong returned version, identity or duplicate receipt aborts and never retries in the failed transaction',async t=>{
 const f=fixture(t);for(const mutate of [p=>[{...p,version:99n}],p=>[{...p,companyId:foreign}],p=>[p,p]]){
  let n=0;await assert.rejects(f.run([a],[pin(a)],{advance:async(tx,p)=>{n++;const [r]=await f.adapter.advance(tx,p);return mutate(r);}}),/RETRY/);assert.equal(n,1);assert.equal(f.version(a),0n);
 }
 const error=Object.assign(Error('serialization'),{code:'40001'});let calls=0;await assert.rejects(f.run([a],[pin(a)],{advance:async()=>{calls++;throw error;}}),e=>e===error);assert.equal(calls,1);
});
