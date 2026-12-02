import assert from 'node:assert/strict';
import test from 'node:test';
import {readXpBudgetSources} from '../../dist/procurement/xp-budget-source-reader.js';
import {summarizeXpBudgetSources} from '../../dist/procurement/xp-budget-source-totals.js';
const id=n=>String(n).repeat(8)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(12);
const co=id(1),a=id(2),b=id(3),c=id(4);
const approval=(id,type)=>({id:'approval-'+id,companyId:co,entityType:type,entityId:id,approvalState:'APPROVED',completedAt:'2026-01-01T00:00:00Z'});
const budget=(key,projectId,revisionNo,amount)=>({id:key,companyId:co,projectId,revisionNo,currencyCode:'THB',approvalInstanceId:'approval-'+key,approvalInstance:approval(key,'BUDGET_REVISION'),lines:[{id:'budget-line-'+key,amount,wbsId:null,costCodeId:'code'}]});
const line=(key,projectId,amount,award)=>({id:key,amount,wbsId:null,costCodeId:'code',allocationCompanyId:co,allocationProjectId:projectId,quotationAwardId:award});
const po=(key,poNumber,revisionNo,lines,cancelledAt=null)=>({id:key,companyId:co,poNumber,revisionNo,projectId:null,scopeKind:'CONSOLIDATED',currencyCode:'THB',cancelledAt,approvalInstanceId:'approval-'+key,approvalInstance:approval(key,'PURCHASE_ORDER'),lines});
function fixture(){
 const budgets=[budget('a0',a,0,'1.0000'),budget('a1',a,1,'9007199254740993.0001'),budget('b0',b,0,'12.0000')];
 const orders=[po('old','X',0,[line('old-a',a,'1','award-a'),line('old-b',b,'1','award-b')]),po('new','X',1,[line('new-b',b,'2.00000001','award-b'),line('new-c',c,'3','award-a')]),po('live','Y',0,[line('live-a',a,'0.00000001','award-y-a'),line('live-b',b,'1.99999999','award-y-b')]),po('cancelled','Z',0,[line('z-a',a,'100','award-z-a'),line('z-b',b,'100','award-z-b')],new Date())];
 const calls=[];const tx={$queryRaw:async(strings,...values)=>{calls.push(strings.join('?'));return strings.join('?').includes('WITH families')?orders:budgets;}};
 const context={tx,auth:{companyId:co,permissions:['budget.cost.full_view']},epoch:1n};
 const read=async(allowed)=>readXpBudgetSources(context,[b,a],async(actual,ids)=>{assert.equal(actual,tx);calls.push([...ids]);return ids.every(x=>allowed.includes(x));});
 return {read,calls,orders};
}
test('combined transaction reader selects current source lines, ignores cancelled family, preserves exact per-project amounts',async()=>{
 const f=fixture(),snapshot=await f.read([a,b,c]),result=summarizeXpBudgetSources(snapshot);
 assert.deepEqual(snapshot.affectedProjectIds,[a,b,c]);
 assert.deepEqual(snapshot.commitments.map(x=>x.line.id),['live-a','live-b','new-b']);
 assert.deepEqual(result.projects,[{projectId:a,currencyCode:'THB',approvedBudgetLineTotal:'9007199254740993.00010000',approvedPoLineTotal:'0.00000001'},{projectId:b,currencyCode:'THB',approvedBudgetLineTotal:'12.00000000',approvedPoLineTotal:'4.00000000'}]);
 assert.equal(result.completeBudgetAvailability,false);assert.equal(f.calls.length,4);
});
test('combined path cannot expose totals when a successor touches an unauthorized historical-family Project',async()=>{
 const f=fixture();await assert.rejects(f.read([a,b]),/HOLD/);assert.deepEqual(f.calls.at(-1),[a,b,c]);
});
