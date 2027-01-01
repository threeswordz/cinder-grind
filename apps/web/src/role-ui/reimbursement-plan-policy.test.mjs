import assert from 'node:assert/strict';
import test from 'node:test';
import {claimActions,claimStatus,claimStepBody,emptyClaimStep} from '../finance/reimbursement-policy.ts';
import {canPay,instalmentStatus,partsProblem,planActions,satang} from '../finance/payment-plan-policy.ts';
const who=(id,prefix,...n)=>({id,permissions:n.map(x=>x.includes('.')?x:'finance.'+prefix+'.'+x)}),r=(id,...n)=>who(id,'reimbursement',...n),p=(id,...n)=>who(id,'payment_plan',...n);
const claim=(c={})=>({state:'SUBMITTED',needsReview:true,claimant:{id:'store'},reviewedBy:null,paymentMethod:null,...c});
test('a site claim is checked, approved, paid and confirmed by the right people',()=>{
 const manager=r('m','review'),nancy=r('n','approve'),porn=r('p','pay'),store=r('store');
 assert.deepEqual(claimActions(claim(),manager),['review','reject']);assert.deepEqual(claimActions(claim(),nancy),[]);assert.deepEqual(claimActions(claim(),store),['cancel']);
 assert.deepEqual(claimActions(claim({needsReview:false}),nancy),['approve','reject']);assert.deepEqual(claimActions(claim({needsReview:false,claimant:{id:'n'}}),nancy),['cancel']);
 assert.deepEqual(claimActions(claim({state:'REVIEWED',reviewedBy:{id:'n'}}),nancy),['reject']);assert.deepEqual(claimActions(claim({state:'APPROVED'}),porn),['pay']);
 assert.deepEqual(claimActions(claim({state:'APPROVED',claimant:{id:'p'}}),porn),['cancel']);
 const sent=claim({state:'PAID',paymentMethod:'TRANSFER'});assert.deepEqual(claimActions(sent,store),['receive']);assert.deepEqual(claimActions(sent,porn),['fail']);assert.deepEqual(claimActions(claim({state:'PAID',paymentMethod:'CASH'}),porn),[]);
 assert.equal(claimStatus(claim()),'Waiting for site check');
});
test('a payment needs its own evidence and a transfer reference',()=>{
 const form={...emptyClaimStep,method:'TRANSFER',date:'2026-01-05',files:{TRANSFER_SLIP:'d'}};
 assert.equal(claimStepBody('pay',2,form),null);assert.equal(claimStepBody('pay',2,{...form,reference:'R'}).evidence.length,1);assert.equal(claimStepBody('pay',2,{...form,method:'CASH'}),null);assert.equal(claimStepBody('reject',2,form),null);
});
const plan=(c={})=>({state:'PREPARED',preparedBy:{id:'porn'},confirmedBy:null,recordedBy:null,instalments:[{payment:null}],...c});
test('a plan passes through three people and pays only when approved',()=>{
 const porn=p('porn','manage','finance.payment.view','finance.payment.create'),ben=p('ben','confirm','manage'),nancy=p('nancy','approve');
 assert.deepEqual(planActions(plan(),porn),['cancel']);assert.deepEqual(planActions(plan(),ben),['confirm','cancel']);assert.deepEqual(planActions(plan({state:'CONFIRMED',confirmedBy:{id:'ben'}}),ben),['cancel']);
 assert.deepEqual(planActions(plan({state:'RECORDED',confirmedBy:{id:'ben'},recordedBy:{id:'porn'}}),nancy),['approve','cancel']);
 const live=plan({state:'APPROVED',instalments:[{payment:{state:'DRAFT'}}]});assert.deepEqual(planActions(live,nancy),[]);assert.equal(canPay(live,live.instalments[0],porn),false);assert.equal(canPay(live,{payment:{state:'REJECTED'}},porn),true);assert.equal(canPay(plan(),{payment:null},porn),false);
 assert.equal(instalmentStatus({dueDate:'2026-01-01',payment:null},'2026-01-02'),'Overdue');
});
test('instalments must add up exactly, in date order',()=>{
 const parts=(...a)=>a.map((amount,i)=>({amount,dueDate:'2026-0'+(i+1)+'-15'}));
 assert.equal(partsProblem(parts('0.10','0.20'),'0.3'),null);assert.match(partsProblem(parts('0.10','0.19'),'0.30'),/THB 0.01 less/);assert.match(partsProblem(parts('1','1'),'1.50'),/THB 0.50 more/);
 assert.ok(partsProblem([...parts('1'),...parts('1')],'2'));assert.ok(partsProblem(parts('1'),'1'));assert.equal(satang('1.234'),null);
});
