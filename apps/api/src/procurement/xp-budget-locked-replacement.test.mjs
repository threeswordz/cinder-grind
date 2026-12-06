import assert from 'node:assert/strict';
import test from 'node:test';
import {withXpBudgetConsumptionLocks as lock} from '../../dist/procurement/xp-budget-consumption-lock.js';
import {readXpBudgetSources as read} from '../../dist/procurement/xp-budget-source-reader.js';
import {buildXpBudgetCandidate as build} from '../../dist/procurement/xp-budget-candidate.js';
import {projectXpBudgetReplacement as project} from '../../dist/procurement/xp-budget-replacement.js';
const id=n=>String(n).repeat(8)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(4)+'-'+String(n).repeat(12);
const company=id(1),a=id(2),b=id(3),c=id(4);
function fixture(){
 const at=new Date('2026-12-03T00:00:00Z');
 const approval=(id,entityType)=>({id:'approval-'+id,companyId:company,entityType,entityId:id,approvalState:'APPROVED',completedAt:at.toISOString()});
 const budget=projectId=>({id:'budget-'+projectId,companyId:company,projectId,revisionNo:0,currencyCode:'THB',approvalInstanceId:'approval-budget-'+projectId,approvalInstance:approval('budget-'+projectId,'BUDGET_REVISION'),lines:[{id:'budget-line-'+projectId,amount:'100.0000',wbsId:null,costCodeId:'cost'}]});
 const line=(id,projectId,award,amount)=>({id,allocationCompanyId:company,allocationProjectId:projectId,quotationAwardId:award,amount,wbsId:null,costCodeId:'cost'});
 const po=(id,revisionNo,lines,poNumber='PO-X')=>({id,companyId:company,poNumber,revisionNo,projectId:null,scopeKind:'CONSOLIDATED',currencyCode:'THB',supplierId:'supplier',cancelledAt:null,approvalInstanceId:'approval-'+id,approvalInstance:approval(id,'PURCHASE_ORDER'),lines});
 const approved=po('approved',0,[line('a0',a,'x','10'),line('b0',b,'y','2')]);
 const unrelated=po('unrelated',0,[line('a1',a,'z','5'),line('c1',c,'w','7')],'PO-Y');
 const orders=[approved,unrelated],budgets=[budget(a),budget(b),budget(c)];
 const proposed=po('candidate',1,[line('b1',b,'y','1.00000001'),line('c2',c,'x','3')]);
 proposed.approvalInstance.approvalState='SUBMITTED';
 const family=[approved,proposed].map((row,i)=>({...row,previousRevisionId:i===0?null:'approved',submittedAt:at,submittedByUserId:'maker',lines:row.lines.map(l=>({...l,amount:{toFixed:()=>l.amount}}))}));
 const calls=[];const tx={$queryRaw:async(strings,...values)=>{
  const sql=strings.join('?');
  if(sql.includes('current_setting')){calls.push('isolation');return [{transaction_isolation:'serializable'}];}
  if(sql.includes('pg_try_advisory_xact_lock')){calls.push(values[0]);return [{acquired:true}];}
  assert.equal(values[0],company);
  if(sql.includes('WITH families')){calls.push('orders');return orders;}
  assert.match(sql,/budget_revisions/);calls.push('budgets');return budgets.filter(row=>values[1].split(',').includes(row.projectId));
 }};
 const context={tx,auth:{companyId:company,permissions:['budget.cost.full_view']},epoch:1n};
 const scope=async(client,ids)=>{assert.equal(client,tx);return ids.every(id=>[a,b,c].includes(id));};
 const run=(ids=[c,b,a])=>lock(context,ids,scope,async(client,locked)=>{
  assert.equal(client,tx);
  const candidate=build(company,'candidate',family,locked);
  const snapshot=await read(context,locked,scope);
  return {affectedProjectIds:snapshot.affectedProjectIds,evidence:project(snapshot,candidate)};
 });
 return {orders,family,calls,run};
}
test('actual compiled source reader, selector, locking and candidate projection reconcile exact family replacement',async()=>{
 const f=fixture(),result=await f.run();
 assert.deepEqual(result.evidence.projects.map(x=>[x.projectId,x.beforeRaw,x.afterRaw,x.deltaRaw]),[
  [a,'15.00000000','5.00000000','-10.00000000'],[b,'2.00000000','1.00000001','-0.99999999'],[c,'7.00000000','10.00000000','3.00000000']]);
 assert.deepEqual(f.calls,['isolation',...([a,b,c].map(id=>'xp-budget-consumption:v1:'+company+':'+id)),'budgets','orders']);
 assert.equal(result.runtimeAdmission,false);
});
test('cancelled or superseded canonical head cannot be replaced behind the actual persisted candidate',async()=>{
 const f=fixture();f.orders[0].cancelledAt=new Date();await assert.rejects(f.run(),/HOLD/);
 const g=fixture();g.orders[0].approvalInstance.entityId='foreign';await assert.rejects(g.run(),/HOLD/);
 const h=fixture();await assert.rejects(h.run([a,b]),/HOLD/);assert.ok(!h.calls.includes('budgets'));
});
