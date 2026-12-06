import assert from 'node:assert/strict';
import test from 'node:test';
import {withXpBudgetConsumptionLocks as lock} from './xp-budget-consumption-lock.ts';
const id=n=>String(n).repeat(8)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(12);
const company=id(1),a=id(2),b=id(3),c=id(4);
const context=tx=>({tx,auth:{companyId:company,permissions:['budget.cost.full_view']},epoch:1n});
function fixture(held=new Map(),name='a',isolation='serializable'){
 const calls=[];
 const tx={$queryRaw:async(strings,...values)=>{
  if(strings.join('').includes('current_setting')){calls.push('isolation');return [{transaction_isolation:isolation}];}
  assert.match(strings.join('?'),/pg_try_advisory_xact_lock\(pg_catalog.hashtextextended\(\?,0\)\)/);
  const [key]=values;calls.push(key);
  if(held.has(key)&&held.get(key)!==name)return [{acquired:false}];
  held.set(key,name);return [{acquired:true}];
 }};
 const scope=async(client,ids)=>{assert.equal(client,tx);calls.push('scope:'+ids.join(','));return true;};
 const read=async(client,ids)=>{assert.equal(client,tx);calls.push('read');return {affectedProjectIds:ids,evidence:'raw source'};};
 const finish=()=>{for(const [k,v] of held)if(v===name)held.delete(k);};
 return {tx,calls,scope,read,finish};
}
test('canonical sorted company/project keys precede every evidence read',async()=>{
 const f=fixture();const result=await lock(context(f.tx),[b,a],f.scope,f.read);
 assert.deepEqual(f.calls,['scope:'+a+','+b,'isolation','xp-budget-consumption:v1:'+company+':'+a,'xp-budget-consumption:v1:'+company+':'+b,'read']);
 assert.deepEqual(result,{evidence:'raw source',lockedProjectIds:[a,b],completeBudgetAvailability:false,runtimeAdmission:false});
});
test('invalid scope and non-serializable transaction fail before lock/read',async()=>{
 const f=fixture();for(const ids of [[],[a,a],['bad']])await assert.rejects(lock(context(f.tx),ids,f.scope,f.read),/HOLD/);
 await assert.rejects(lock({...context(f.tx),auth:{companyId:company,permissions:[]}},[a],f.scope,f.read),/HOLD/);
 await assert.rejects(lock(context(f.tx),[a],async()=>false,f.read),/HOLD/);assert.deepEqual(f.calls,[]);
 const g=fixture(new Map(),'g','read committed');await assert.rejects(lock(context(g.tx),[a],g.scope,g.read),/HOLD/);assert.equal(g.calls.length,2);
});
test('overlapping asynchronous transactions fail without read or in-transaction retry; fresh transaction may proceed',async()=>{
 const held=new Map(),first=fixture(held,'first'),second=fixture(held,'second'),unrelated=fixture(held,'unrelated');
 let entered,release;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
 const running=lock(context(first.tx),[b,a],first.scope,async(tx,ids)=>{entered();await gate;return first.read(tx,ids);});
 await ready;
 try{
  await assert.rejects(lock(context(second.tx),[b],second.scope,second.read),/RETRY/);
  assert.ok(!second.calls.includes('read'));
  assert.equal((await lock(context(unrelated.tx),[c],unrelated.scope,unrelated.read)).evidence,'raw source');
 }finally{release();await running;first.finish();second.finish();unrelated.finish();}
 const fresh=fixture(held,'fresh');assert.equal((await lock(context(fresh.tx),[b],fresh.scope,fresh.read)).evidence,'raw source');fresh.finish();
});
test('scope expansion fails closed and read error propagates without retry',async()=>{
 const f=fixture();await assert.rejects(lock(context(f.tx),[a],f.scope,async()=>({affectedProjectIds:[a,c],evidence:'must not escape'})),/HOLD/);
 const g=fixture();const failure=Object.assign(Error('serialization failure'),{code:'40001'});let reads=0;
 await assert.rejects(lock(context(g.tx),[a],g.scope,async()=>{reads++;throw failure;}),e=>e===failure);assert.equal(reads,1);
});
test('scope callback cannot shrink checked lock union or mutate caller scope',async()=>{
 const f=fixture();await assert.rejects(lock(context(f.tx),[b,a],async(tx,ids)=>{ids.pop();return true;},f.read),TypeError);assert.deepEqual(f.calls,[]);
 const requested=[a,b];await assert.rejects(lock(context(f.tx),requested,async()=>{requested.pop();return true;},f.read),/HOLD/);assert.deepEqual(f.calls,[]);
});
test('company, epoch, permission and transaction drift during lock acquisition deny evidence',async()=>{
 for(const drift of [ctx=>ctx.auth.companyId=c,ctx=>ctx.epoch++,ctx=>ctx.auth.permissions.pop(),ctx=>ctx.tx={}]){
  const f=fixture(),ctx=context(f.tx),query=f.tx.$queryRaw;
  f.tx.$queryRaw=async(...args)=>{const rows=await query(...args);if(args[1])drift(ctx);return rows;};
  await assert.rejects(lock(ctx,[a,b],f.scope,f.read),/HOLD/);
  assert.deepEqual(f.calls,['scope:'+a+','+b,'isolation','xp-budget-consumption:v1:'+company+':'+a]);
 }
});
test('late read scope drift and duplicate evidence are denied; detached lock scope immutable',async()=>{
 const f=fixture(),requested=[a,b];await assert.rejects(lock(context(f.tx),requested,f.scope,async()=>{requested.pop();return {affectedProjectIds:[a],evidence:'must not escape'};}),/HOLD/);
 await assert.rejects(lock(context(f.tx),[a],f.scope,async()=>({affectedProjectIds:[a,a],evidence:'must not escape'})),/HOLD/);
 const r=await lock(context(f.tx),[a,b],f.scope,f.read);assert.ok(Object.isFrozen(r.lockedProjectIds));assert.throws(()=>r.lockedProjectIds.pop(),TypeError);
});
