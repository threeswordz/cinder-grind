import assert from 'node:assert/strict';
import test from 'node:test';
import {discoverXpBudgetScope as discover} from './xp-budget-scope.ts';
const id=n=>n.toString(16).padStart(8,'0')+'-0000-0000-0000-000000000000';
const co=id(1),a=id(2),b=id(3),c=id(4),d=id(5),anchor=id(6);
function fixture(){
 const row=(orderId,poNumber,lineId,allocationProjectId)=>({orderId,companyId:co,poNumber,scopeKind:'CONSOLIDATED',projectId:null,lineId,allocationCompanyId:co,allocationProjectId});
 const families=[[row(anchor,'X',id(10),a),row(id(7),'X',id(11),b)],[row(id(8),'Y',id(12),b),row(id(8),'Y',id(13),c)],[row(id(9),'Z',id(14),d)]];
 const calls=[];
 const tx={$queryRaw:async(sql,...values)=>{
  assert.match(sql.join('?'),/LEFT JOIN public.purchase_order_lines/);assert.equal(values[0],co);assert.equal(values[1],anchor);assert.equal(values[4],co);assert.equal(values[2],values[3]);
  const ids=values[2].split(',');calls.push(ids.filter(Boolean));return families.filter(f=>f.some(r=>r.orderId===anchor||ids.includes(r.allocationProjectId)||ids.includes(r.projectId))).flat();
 }};
 const context={tx,auth:{companyId:co,permissions:['budget.cost.full_view','procurement.po.view']},epoch:1n};
 const scopes=[];const run=(allowed=[a,b,c])=>discover(context,anchor,async(client,ids)=>{assert.equal(client,tx);scopes.push(ids);return ids.every(p=>allowed.includes(p));});
 return {families,calls,scopes,run,context};
}
test('historical family and transitive connected Projects are discovered before locks; disconnected excluded',async()=>{
 const f=fixture();assert.deepEqual(await f.run(),[a,b,c]);assert.deepEqual(f.calls,[[],[a,b],[a,b,c]]);assert.deepEqual(f.scopes,[[a,b],[a,b,c],[a,b,c]]);
});
test('scope denial stops expansion before any further SQL or monetary read',async()=>{
 const f=fixture();await assert.rejects(f.run([a,b]),/HOLD/);assert.deepEqual(f.calls,[[],[a,b]]);
 const g=fixture();await assert.rejects(g.run([a]),/HOLD/);assert.deepEqual(g.calls,[[]]);
});
test('missing anchor, malformed allocation or foreign Company fails closed',async()=>{
 for(const mutate of [f=>f.families.shift(),f=>f.families[0][0].allocationCompanyId=id(99),f=>f.families[0][0].companyId=id(99),f=>f.families[0][0].lineId=null,f=>f.families[0][1].lineId=f.families[0][0].lineId,f=>f.families[0][0].projectId=a]){const f=fixture();mutate(f);await assert.rejects(f.run(),/HOLD/);}
});
test('invalid permissions, epoch and order pin deny before query',async()=>{
 const f=fixture();f.context.auth.permissions=[];await assert.rejects(f.run(),/HOLD/);assert.deepEqual(f.calls,[]);
 const g=fixture();g.context.epoch=-1n;await assert.rejects(g.run(),/HOLD/);assert.deepEqual(g.calls,[]);
});
