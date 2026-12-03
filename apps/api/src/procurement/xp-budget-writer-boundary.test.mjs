import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {prepareXpBudgetWriter as prepare} from '../../dist/procurement/xp-budget-writer-boundary.js';
const id=n=>String(n).repeat(8)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(12);
const co=id(1),a=id(2),b=id(3),foreign=id(4);
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE fence(companyId TEXT,projectId TEXT,version INTEGER,PRIMARY KEY(companyId,projectId)); CREATE TABLE effect(projectId TEXT,amount INTEGER);');
 const insert=db.prepare('INSERT INTO fence VALUES(?,?,0)');for(const [c,p] of [[co,a],[co,b],[foreign,a]])insert.run(c,p);
 const get=db.prepare('SELECT companyId,projectId,version FROM fence WHERE companyId=? AND projectId=?');get.setReadBigInts(true);
 const update=db.prepare('UPDATE fence SET version=version+1 WHERE companyId=? AND projectId=? AND version=? RETURNING companyId,projectId,version');update.setReadBigInts(true);
 const calls=[];const adapter={readPins:async(tx,c,ids)=>{assert.equal(tx,db);calls.push('pins');return ids.map(p=>get.get(c,p)).filter(Boolean);},advance:async(tx,p)=>{assert.equal(tx,db);calls.push(p.projectId);return update.all(p.companyId,p.projectId,p.version);},readEvidence:async(tx,ids)=>{assert.equal(tx,db);calls.push('evidence');return {affectedProjectIds:ids,value:'raw source'};}};
 const context={tx:db,auth:{companyId:co},epoch:1n};
 const run=async(custom=adapter,effect=()=>{},ids=[b,a])=>{db.exec('BEGIN');try{const result=await prepare(context,ids,custom);effect(result);db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
 return {db,adapter,calls,run,version:(p,c=co)=>get.get(c,p).version};
}
test('version advances precede evidence and readback, business effect can commit in same outer transaction',async t=>{
 const f=fixture(t),result=await f.run(f.adapter,r=>{assert.equal(r.runtimeAdmission,false);f.db.prepare('INSERT INTO effect VALUES(?,?)').run(a,1);});
 assert.deepEqual(f.calls,['pins',a,b,'evidence','pins']);assert.deepEqual(result.advanced.map(p=>p.version),[1n,1n]);assert.equal(f.version(a,foreign),0n);assert.equal(f.db.prepare('SELECT count(*) AS n FROM effect').get().n,1);
});
test('late scope change, incomplete evidence or readback mismatch rolls back all advances',async t=>{
 const f=fixture(t);for(const ids of [[a],[a,b,foreign],[a,a]]){await assert.rejects(f.run({...f.adapter,readEvidence:async()=>({affectedProjectIds:ids,value:0})}),/HOLD/);assert.equal(f.version(a),0n);assert.equal(f.version(b),0n);}
 let count=0;await assert.rejects(f.run({...f.adapter,readPins:async(...args)=>{const rows=await f.adapter.readPins(...args);return ++count===2?rows.map(p=>({...p,version:0n})):rows;}}),/HOLD/);assert.equal(f.version(a),0n);
});
test('false adapter receipt cannot pass actual readback; missing pin prevents any evidence read',async t=>{
 const f=fixture(t);await assert.rejects(f.run({...f.adapter,advance:async(tx,p)=>[{...p,version:p.version+1n}]}),/HOLD/);assert.equal(f.version(a),0n);
 f.calls.length=0;await assert.rejects(f.run({...f.adapter,readPins:async()=>[]}),/HOLD/);assert.deepEqual(f.calls,[]);
});
test('domain failure rolls back version rows and actual effect; a fresh transaction succeeds',async t=>{
 const f=fixture(t);await assert.rejects(f.run(f.adapter,()=>{f.db.prepare('INSERT INTO effect VALUES(?,?)').run(a,1);throw Error('domain failure');}),/domain failure/);assert.equal(f.version(a),0n);assert.equal(f.db.prepare('SELECT count(*) AS n FROM effect').get().n,0);
 await f.run();assert.equal(f.version(a),1n);assert.equal(f.version(b),1n);
});
