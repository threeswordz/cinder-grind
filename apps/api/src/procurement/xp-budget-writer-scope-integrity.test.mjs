import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {prepareXpBudgetWriter as prepare} from '../../dist/procurement/xp-budget-writer-boundary.js';
const id=n=>String(n).repeat(8)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(12);
const co=id(1),a=id(2),b=id(3),foreign=id(4);
function fixture(t){
 const db=new DatabaseSync(':memory:');t.after(()=>db.close());
 db.exec('CREATE TABLE fence(companyId TEXT,projectId TEXT,version INTEGER,PRIMARY KEY(companyId,projectId));');
 const insert=db.prepare('INSERT INTO fence VALUES(?,?,0)');for(const [c,p] of [[co,a],[co,b],[foreign,a]])insert.run(c,p);
 const get=db.prepare('SELECT companyId,projectId,version FROM fence WHERE companyId=? AND projectId=?');get.setReadBigInts(true);
 const update=db.prepare('UPDATE fence SET version=version+1 WHERE companyId=? AND projectId=? AND version=? RETURNING companyId,projectId,version');update.setReadBigInts(true);
 const context={tx:db,auth:{companyId:co},epoch:1n},ids=[b,a];let writes=0;
 const adapter={readPins:async(tx,c,scope)=>{assert.equal(tx,db);return scope.map(p=>get.get(c,p)).filter(Boolean);},advance:async(tx,p)=>{assert.equal(tx,db);writes++;return update.all(p.companyId,p.projectId,p.version);},readEvidence:async(tx,scope)=>{assert.equal(tx,db);return {affectedProjectIds:scope,value:'evidence'};}};
 const run=async(custom=adapter)=>{db.exec('BEGIN');try{const r=await prepare(context,ids,custom);db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}};
 return {context,ids,adapter,run,writes:()=>writes,version:(p,c=co)=>get.get(c,p).version};
}
test('callback cannot narrow frozen sorted scope before pin read or after writes',async t=>{
 const f=fixture(t);await assert.rejects(f.run({...f.adapter,readPins:async(tx,c,scope)=>{scope.pop();return f.adapter.readPins(tx,c,scope);}}),TypeError);assert.equal(f.writes(),0);
 await assert.rejects(f.run({...f.adapter,readEvidence:async(tx,scope)=>{scope.pop();return f.adapter.readEvidence(tx,scope);}}),TypeError);assert.equal(f.version(a),0n);assert.equal(f.version(b),0n);
});
test('caller-owned scope and authority drift at async boundaries abort before evidence or rollback all advances',async t=>{
 const f=fixture(t);await assert.rejects(f.run({...f.adapter,readPins:async(...args)=>{const r=await f.adapter.readPins(...args);f.ids.pop();return r;}}),/HOLD/);assert.equal(f.writes(),0);f.ids.push(a);
 await assert.rejects(f.run({...f.adapter,advance:async(...args)=>{const r=await f.adapter.advance(...args);f.context.auth.companyId=foreign;return r;}}),/HOLD/);assert.equal(f.version(a),0n);assert.equal(f.version(b),0n);assert.equal(f.version(a,foreign),0n);
});
test('late epoch drift at readback rolls back advances; detached receipt is immutable',async t=>{
 const f=fixture(t);let reads=0;await assert.rejects(f.run({...f.adapter,readPins:async(...args)=>{const r=await f.adapter.readPins(...args);if(++reads===2)f.context.epoch++;return r;}}),/HOLD/);assert.equal(f.version(a),0n);assert.equal(f.version(b),0n);
 const r=await f.run();assert.equal(f.version(a),1n);assert.equal(f.version(b),1n);assert.ok(Object.isFrozen(r.advanced));assert.ok(r.advanced.every(Object.isFrozen));assert.throws(()=>r.advanced[0].version=8n,TypeError);
});
