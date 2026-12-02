import assert from 'node:assert/strict';
import test from 'node:test';
import {readXpBudgetSources as read} from '../../dist/procurement/xp-budget-source-reader.js';
const id=n=>String(n).repeat(8)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(12);
const co=id(1),a=id(2),b=id(3);
const approval=(id,type)=>({id:'approval-'+id,companyId:co,entityType:type,entityId:id,approvalState:'APPROVED',completedAt:'2026-01-01T00:00:00Z'});
const l=(id,project)=>({id,amount:'10.00000000',wbsId:null,costCodeId:'code',allocationCompanyId:co,allocationProjectId:project,quotationAwardId:'award-'+id});
function fixture(){
 const calls=[],budget={id:'budget',companyId:co,projectId:a,revisionNo:1,currencyCode:'THB',approvalInstanceId:'approval-budget',approvalInstance:approval('budget','BUDGET_REVISION'),lines:[{id:'budget-line',amount:'10.0000',wbsId:null,costCodeId:'code'}]};
 const po={id:'po',companyId:co,poNumber:'PO',revisionNo:0,projectId:null,scopeKind:'CONSOLIDATED',currencyCode:'THB',cancelledAt:null,approvalInstanceId:'approval-po',approvalInstance:approval('po','PURCHASE_ORDER'),lines:[l('a-line',a),l('b-line',b)]};
 let allowed=[a,b];const tx={$queryRaw:async(strings,...values)=>{const sql=strings.join('?');calls.push({sql,values});return sql.includes('WITH families')?[po]:[budget];}};
 const context={tx,auth:{companyId:co,permissions:['budget.cost.full_view']},epoch:0n};
 const scope=async(actual,ids)=>{assert.equal(actual,tx);calls.push([...ids]);return ids.every(x=>allowed.includes(x));};
 return {context,scope,calls,po,budget,setAllowed:ids=>{allowed=ids;},run:(ids=[a])=>read(context,ids,scope)};
}
test('same transaction, explicit full-cost permission, approved-only complete family and raw decimal projection',async()=>{const f=fixture(),out=await f.run();assert.equal(out.commitments.length,1);assert.equal(out.commitments[0].line.amount,'10.00000000');assert.equal(out.completeBudgetAvailability,false);assert.deepEqual(f.calls[0],[a]);assert.deepEqual(f.calls[3],[a,b]);assert.deepEqual(f.calls[1].values,[co,a]);assert.deepEqual(f.calls[2].values,[co,a,a,co]);assert.match(f.calls[2].sql,/WITH families/);assert.match(f.calls[2].sql,/JOIN families/);assert.doesNotMatch(f.calls[2].sql,/cancelled_at IS NULL/i);assert.match(f.calls[1].sql,/a\.approval_state='APPROVED'/);});
test('no lookup without exact current scope and full cost authority',async()=>{const f=fixture();f.context.auth.permissions=[];await assert.rejects(f.run(),/HOLD/);assert.equal(f.calls.length,0);const g=fixture();g.setAllowed([b]);await assert.rejects(g.run(),/HOLD/);assert.deepEqual(g.calls,[[a]]);});
test('historical family Project scope must be authorized before returning any result',async()=>{const f=fixture();f.setAllowed([a]);await assert.rejects(f.run(),/HOLD/);assert.deepEqual(f.calls.at(-1),[a,b]);});
test('invalid ids, duplicate selection, epoch and mismatched approved ancestry fail closed',async()=>{for(const ids of [[],[a,a],['not-id']]){const f=fixture();await assert.rejects(f.run(ids),/HOLD/);assert.equal(f.calls.length,0);}const f=fixture();f.context.epoch=-1n;await assert.rejects(f.run(),/HOLD/);const g=fixture();g.po.approvalInstance.entityId='other';await assert.rejects(g.run(),/HOLD/);});
