import assert from 'node:assert/strict';
import test from 'node:test';
import {acquireXpReceivingProjects as acquire,XpReceivingScopeError as Scope,XpReceivingContentionError as Busy} from './xp-receiving-project-lock-contract.ts';
const id=n=>n.toString(16).padStart(8,'0')+'-0000-0000-0000-000000000000';
const a=id(1),b=id(2),c=id(3);
function fixture(){
 const calls=[],ids=[b,a,a],auth={companyId:id(4),userId:id(5),sessionId:id(6)};
 const tx={$queryRaw:async(sql,...values)=>{assert.match(sql.join('?'),/pg_try_advisory_xact_lock.*hashtextextended/);calls.push(values[0]);return [{acquired:true}];}};
 return {calls,ids,context:{tx,auth,epoch:1n}};
}
test('existing receiving namespace, sorted unique scope and immutable result',async()=>{
 const f=fixture(),locked=await acquire(f.context,f.ids);
 assert.deepEqual(locked,[a,b]);assert.deepEqual(f.calls,['receiving-project:'+a,'receiving-project:'+b]);assert.ok(Object.isFrozen(locked));
});
test('empty, malformed or foreign-shaped project and invalid authority fail before SQL',async()=>{
 for(const ids of [[],[a,''],[a,'not-uuid']]){const f=fixture();await assert.rejects(acquire(f.context,ids),Scope);assert.equal(f.calls.length,0);}
 const f=fixture();f.context.epoch=-1n;await assert.rejects(acquire(f.context,f.ids),Scope);assert.equal(f.calls.length,0);
});
test('late scope narrowing or expansion aborts before another lock or receipt',async()=>{
 for(const mutate of [f=>f.ids.splice(0,1),f=>f.ids.push(c)]){const f=fixture(),query=f.context.tx.$queryRaw;f.context.tx.$queryRaw=async(...args)=>{const rows=await query(...args);mutate(f);return rows;};await assert.rejects(acquire(f.context,f.ids),Scope);assert.equal(f.calls.length,1);}
});
test('transaction, Company, actor, session and epoch drift are denied',async()=>{
 for(const mutate of [f=>f.context.tx={},f=>f.context.auth.companyId=c,f=>f.context.auth.userId=c,f=>f.context.auth.sessionId=c,f=>f.context.epoch=2n]){const f=fixture(),query=f.context.tx.$queryRaw;f.context.tx.$queryRaw=async(...args)=>{const rows=await query(...args);mutate(f);return rows;};await assert.rejects(acquire(f.context,f.ids),Scope);assert.equal(f.calls.length,1);}
});
test('contended or ambiguous receipt stops immediately; SQL errors propagate unchanged',async()=>{
 for(const rows of [[],[{acquired:false}],[{acquired:true},{acquired:true}],[{acquired:1}]]){const f=fixture();let count=0;f.context.tx.$queryRaw=async()=>{count++;return rows;};await assert.rejects(acquire(f.context,f.ids),Busy);assert.equal(count,1);}
 const f=fixture(),failure=Error('40001');f.context.tx.$queryRaw=async()=>{throw failure;};await assert.rejects(acquire(f.context,f.ids),e=>e===failure);
});
