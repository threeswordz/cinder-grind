import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateXpBudgetEvidence as budget, evaluateXpBudgetChangeEvidence as change, evaluateXpEmergencyEvidence as emergency } from './xp-budget-evidence.ts';
const scope={companyId:'co',projectId:'p1'}, basis={basisId:'resolved-policy',currencyCode:'THB'};
const hold='HOLD_INVALID_EVIDENCE', within='WITHIN_SUPPLIED_LIMITS', over='OVER_SUPPLIED_LIMITS';
const big=900719925474099300n;
const demand=(id,amount,projectId='p1',mappedBucketIds=['item','category'])=>({...scope,...basis,projectId,sourceId:id,amountMinor:amount,mappedBucketIds});
const bucket=(kind,bucketId,approvedMinor,consumedMinor=0n,projectId='p1',revisionId='r1')=>({...scope,...basis,projectId,kind,bucketId,approvedMinor,consumedMinor,revisionId});
const input=()=>({...basis,companyId:'co',revisions:[{projectId:'p1',revisionId:'r1'}],demands:[demand('a',big),demand('b',1n)],buckets:[bucket('PROJECT','p1',big+1n),bucket('MAPPED','item',big+1n),bucket('MAPPED','category',big+1n)]});
test('project and mapped buckets reconcile exact integers and aggregate each source once',()=>{
  assert.equal(budget(input()),within);
  for(const index of [0,1,2]){const i=input();i.buckets[index].approvedMinor-=1n;assert.equal(budget(i),over);}
  const i=input();i.buckets[1].consumedMinor=1n;assert.equal(budget(i),over);
});
test('multi-project buckets stay independent',()=>{
  const i=input();i.revisions.push({projectId:'p2',revisionId:'r2'});i.demands.push(demand('c',3n,'p2',['item']));
  i.buckets.push(bucket('PROJECT','p2',3n,0n,'p2','r2'),bucket('MAPPED','item',3n,0n,'p2','r2'));
  assert.equal(budget(i),within);i.buckets.at(-1).approvedMinor=2n;assert.equal(budget(i),over);
});
test('missing mapping, duplicate sources/buckets, stale revision, foreign scope or basis hold',()=>{
  for(const mutate of [i=>i.demands[0].mappedBucketIds=[],i=>i.demands[0].mappedBucketIds=['item','item'],i=>i.demands.push(i.demands[0]),i=>i.buckets.push(i.buckets[0]),i=>i.buckets.pop(),i=>i.buckets[0].revisionId='stale',i=>i.buckets[0].companyId='foreign',i=>i.buckets[0].currencyCode='USD',i=>i.demands[0].basisId='unknown',i=>i.demands[0].amountMinor=-1n,i=>i.buckets[0].consumedMinor=-1n,i=>i.buckets[0].approvedMinor=Number(big),i=>i.revisions.push({projectId:'p1',revisionId:'r1'})]){
    const i=input();mutate(i);assert.equal(budget(i),hold);
  }
});
const at=n=>new Date(Date.UTC(2026,11,3,0,n));
const event=(eventId,actorUserId,n)=>({...scope,eventId,actorUserId,at:at(n),revisionId:'r2'});
const review=()=>({...scope,revisionId:'r2',commitmentAt:at(4),khaimookUserId:'pm',benUserId:'ben',nancyUserId:'nancy',reason:{...event('reason','pm',1),reason:'excess'},proposal:event('proposal','ben',2),approval:{...event('approval','nancy',3),approvalState:'APPROVED'}});
test('PM03 exact named sequence before commitment; no self or wrong revision',()=>{
  assert.equal(change(review()),'REVIEW_CHAIN_PRESENT');
  for(const mutate of [i=>i.reason.reason=' ',i=>i.proposal.actorUserId='pm',i=>i.approval.actorUserId='ben',i=>i.approval.revisionId='r1',i=>i.approval.approvalState='SUBMITTED',i=>i.approval.at=i.commitmentAt,i=>i.proposal.at=i.reason.at,i=>i.approval.eventId=i.proposal.eventId,i=>i.reason.projectId='p2']){
    const i=review();mutate(i);assert.equal(change(i),hold);
  }
});
const inc=(id,actor,n)=>({...event(id,actor,n),incidentId:'incident'});
const expense=(id,amount,n)=>({...scope,...basis,incidentId:'incident',expenseId:id,amountMinor:amount,at:at(n),evidenceIds:['doc-'+id]});
const incident=()=>({...scope,...basis,incidentId:'incident',category:'SAFETY',reason:'incident reason',evidenceIds:['incident-doc'],benUserId:'ben',nancyUserId:'nancy',authorization:{...inc('auth','ben',1),...basis,limitMinor:big+1n},expenses:[expense('a',big,2),expense('b',1n,3)],benReview:inc('work','ben',4),nancyReview:inc('financial','nancy',5)});
test('incident-specific cumulative limit is exact; retrospective review cannot cure excess',()=>{
  assert.equal(emergency(incident()),'REVIEW_CHAIN_PRESENT');
  const i=incident();i.expenses[1].amountMinor=2n;assert.equal(emergency(i),'OVER_INCIDENT_LIMIT');
  i.authorization.limitMinor=0n;assert.equal(emergency(i),'OVER_INCIDENT_LIMIT');
});
test('retrospective reviews stay pending and ordered',()=>{
  const i=incident();i.nancyReview=null;assert.equal(emergency(i),'NANCY_REVIEW_PENDING');i.benReview=null;assert.equal(emergency(i),'BEN_REVIEW_PENDING');
  i.expenses=[];assert.equal(emergency(i),'NO_EXPENDITURE');
  const j=incident();j.benReview=null;assert.equal(emergency(j),hold);
});
test('no blanket emergency, retroactive cap, wrong actor/scope/incident or reused evidence event',()=>{
  for(const mutate of [i=>i.category='OTHER',i=>i.authorization.actorUserId='other',i=>i.authorization.at=i.expenses[0].at,i=>i.expenses[1].incidentId='other',i=>i.expenses[0].projectId='other',i=>i.expenses.push(i.expenses[0]),i=>i.expenses[0].evidenceIds=[],i=>i.authorization.basisId='other',i=>i.benReview.at=i.expenses[1].at,i=>i.nancyReview.actorUserId='ben',i=>i.nancyReview.at=i.benReview.at,i=>i.nancyReview.eventId=i.benReview.eventId]){
    const i=incident();mutate(i);assert.equal(emergency(i),hold);
  }
});
