import test from 'node:test';
import assert from 'node:assert/strict';
import {heldXpBudgetVersionStore as store} from './xp-budget-version-store.ts';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const c=id(1),p=id(2),q=id(3),pin={companyId:c,projectId:p,version:4n};
const fake=fn=>({calls:[],async $queryRaw(sql,...args){this.calls.push({sql:[...sql],args});return fn(...args);}});
test('read sorted Project pins through bound scoped primitives, detach results',async()=>{
 const db=fake((companyId,projectId)=>[{companyId,projectId,version:4n}]);
 const rows=await store.readPins(db,c,[p,q]);assert.deepEqual(rows,[pin,{...pin,projectId:q}]);
 assert.ok(Object.isFrozen(rows)&&Object.isFrozen(rows[0]));assert.deepEqual(db.calls.map(x=>x.args),[[c,p],[c,q]]);
 assert.ok(db.calls.every(x=>x.sql.join('?').includes('public.xp_project_budget_version_read(?::uuid,?::uuid)')));
});
test('invalid, duplicate and unsorted scope denied before query',async()=>{
 const db=fake(()=>[]);for(const ids of [[],[p,p],[q,p],['bad']])await assert.rejects(store.readPins(db,c,ids),/HOLD/);
 await assert.rejects(store.readPins(db,'bad',[p]),/HOLD/);assert.equal(db.calls.length,0);
});
test('missing, duplicate, foreign or malformed read rows fail closed',async()=>{
 for(const rows of [[],[pin,pin],[{...pin,companyId:q}],[{...pin,projectId:q}],[{...pin,version:'4'}],[{...pin,version:-1n}],null])await assert.rejects(store.readPins(fake(()=>rows),c,[p]),/HOLD/);
});
test('conditional advance binds exact expected bigint and validates increment',async()=>{
 const db=fake(()=>[{...pin,version:5n}]);assert.deepEqual(await store.advance(db,pin),[{...pin,version:5n}]);
 assert.deepEqual(db.calls[0].args,[c,p,4n]);assert.ok(db.calls[0].sql.join('?').includes('public.xp_project_budget_version_advance(?::uuid,?::uuid,?::bigint)'));
});
test('stale CAS returns empty, contradictory advance and overflow deny',async()=>{
 assert.deepEqual(await store.advance(fake(()=>[]),pin),[]);
 for(const rows of [[pin],[{...pin,version:6n}],[{...pin,projectId:q,version:5n}],[{...pin,version:5n},{...pin,version:5n}]])await assert.rejects(store.advance(fake(()=>rows),pin),/HOLD/);
 const db=fake(()=>[]);await assert.rejects(store.advance(db,{...pin,version:9223372036854775807n}),/HOLD/);assert.equal(db.calls.length,0);
});
test('database errors propagate, never silently retry',async()=>{
 const db=fake(()=>{throw Error('serialization');});await assert.rejects(store.advance(db,pin),/serialization/);assert.equal(db.calls.length,1);
});
