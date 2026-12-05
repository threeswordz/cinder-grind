import assert from 'node:assert/strict';
import test from 'node:test';
import {XpCommandAttempt} from '../xp/xp-command-attempt.ts';
const noop=()=>{};
const ok=async()=>{};
const fail=async()=>{throw new Error('synthetic failure');};
test('acknowledged write is never replayed after refresh fails; saved result survives',async()=>{
 const attempt=new XpCommandAttempt();let writes=0,saved=[];
 await attempt.send(async()=>++writes,true,x=>saved.push(x),fail,noop);
 assert.deepEqual(attempt.status,{busy:false,uncertain:true,canRetry:false,locked:true});
 await attempt.retry(ok,noop);await attempt.send(async()=>++writes,true,noop,ok,noop);
 assert.equal(writes,1);assert.deepEqual(saved,[]);
 await attempt.refresh(fail,noop);assert.equal(attempt.status.locked,true);
 await attempt.refresh(ok,noop);assert.equal(attempt.status.locked,false);
 assert.equal(writes,1);assert.deepEqual(saved,[1]);
});
test('uncertain replay-safe write retries the original request only',async()=>{
 const attempt=new XpCommandAttempt();let writes=0,saved=[];
 const work=async()=>{if(++writes===1)throw new Error('lost response');return 'original';};
 await attempt.send(work,true,x=>saved.push(x),ok,noop);
 assert.equal(attempt.status.canRetry,true);
 await attempt.retry(ok,noop);assert.equal(writes,2);assert.deepEqual(saved,['original']);
 assert.equal(attempt.status.locked,false);
});
test('non-replay-safe write never retries and failed reconciliation stays locked',async()=>{
 const attempt=new XpCommandAttempt();let writes=0;
 await attempt.send(async()=>{writes++;throw new Error('lost response');},false,noop,ok,noop);
 assert.equal(attempt.status.canRetry,false);await attempt.retry(ok,noop);
 await attempt.refresh(fail,noop);assert.equal(attempt.status.locked,true);
 await attempt.refresh(ok,noop);assert.equal(attempt.status.locked,false);assert.equal(writes,1);
});
test('refresh explicitly abandons an uncertain write and excludes concurrent sends',async()=>{
 const attempt=new XpCommandAttempt();let writes=0,release;
 await attempt.send(async()=>{writes++;throw new Error('lost response');},true,noop,ok,noop);
 const refreshing=attempt.refresh(()=>new Promise(resolve=>{release=resolve;}),noop);
 assert.deepEqual(attempt.status,{busy:true,uncertain:true,canRetry:false,locked:true});
 await attempt.send(async()=>++writes,true,noop,ok,noop);await attempt.retry(ok,noop);
 release();await refreshing;assert.equal(writes,1);assert.equal(attempt.status.locked,false);
});
test('a second send cannot enter while a write is in flight',async()=>{
 const attempt=new XpCommandAttempt();let writes=0,release;
 const writing=attempt.send(()=>{writes++;return new Promise(resolve=>{release=resolve;});},true,noop,ok,noop);
 await attempt.send(async()=>++writes,true,noop,ok,noop);await attempt.refresh(ok,noop);
 assert.equal(attempt.status.busy,true);release('done');await writing;
 assert.equal(writes,1);assert.equal(attempt.status.locked,false);
});
test('a throwing saved callback cannot make an acknowledged write replayable',async()=>{
 const attempt=new XpCommandAttempt();let writes=0,notifications=0;
 await attempt.send(async()=>++writes,true,()=>{notifications++;throw new Error('UI callback');},ok,noop);
 assert.equal(attempt.status.canRetry,false);await attempt.retry(ok,noop);await attempt.refresh(ok,noop);
 assert.equal(writes,1);assert.equal(notifications,1);assert.equal(attempt.status.locked,false);
});
