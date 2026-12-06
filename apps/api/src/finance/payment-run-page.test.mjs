import test from 'node:test';
import assert from 'node:assert/strict';
import {paymentRunCursor as cursor,paymentRunPage as page,readRunPage as read} from './payment-run-page.ts';
const id=n=>`00000000-0000-4000-8000-${n.toString(16).padStart(12,'0')}`;
const rows=Array.from({length:45},(_,i)=>({id:id(45-i)}));
test('strict cursor input rejects arrays, empty, malformed and noncanonical UUID',()=>{assert.equal(cursor(undefined),undefined);assert.equal(cursor(id(12)),id(12));for(const v of [null,[],[id(1)],'',123,'x',id(12).toUpperCase()])assert.throws(()=>cursor(v),/INVALID/);});
test('bounded pages use lookahead, no duplicate anchor or skipped tail',async()=>{const ops={anchor:async id=>rows.some(r=>r.id===id),read:async (after,take)=>rows.slice(after?rows.findIndex(r=>r.id===after)+1:0,(after?rows.findIndex(r=>r.id===after)+1:0)+take)};const a=await read(undefined,ops),b=await read(a.page.at(-1).id,ops),c=await read(b.page.at(-1).id,ops);assert.deepEqual([a.page.length,b.page.length,c.page.length],[20,20,5]);assert.deepEqual([a.hasMore,b.hasMore,c.hasMore],[true,true,false]);assert.deepEqual([...a.page,...b.page,...c.page],rows);});
test('foreign or unavailable anchor is rejected before reading any data',async()=>{let called=0;await assert.rejects(()=>read(id(9),{anchor:async()=>false,read:async()=>{called++;return rows;}}),/UNAVAILABLE/);assert.equal(called,0);});
test('malformed, oversized, repeated or inclusive pages fail closed',()=>{for(const r of [rows,[rows[0],rows[0]],[{id:'bad'}]])assert.throws(()=>page(r,undefined),/INVALID/);assert.throws(()=>page([rows[0]],rows[0].id),/INVALID/);assert.deepEqual(page([],undefined),{page:[],hasMore:false});});
