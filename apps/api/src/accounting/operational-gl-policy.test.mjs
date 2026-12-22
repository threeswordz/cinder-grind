import {test} from 'node:test';
import assert from 'node:assert/strict';
import {OperationalGlPolicyRegistry,paymentPolicyDigest,paymentPolicyEvidenceReference,operationalPostingReviewPin,pinPaymentPostingSelection} from './operational-gl-policy.ts';
import {reconcileCanonicalPaymentSettlement,previewSyntheticSettlementDraft} from './settlement-draft-preview.ts';
const uuid=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const selection={companyId:uuid(1),projectId:uuid(2),paymentId:uuid(3),direction:'OUTBOUND'};
const rule={companyId:selection.companyId,projectId:selection.projectId,direction:'OUTBOUND',revisionId:uuid(4),ruleCode:'TEST_EXPLICIT',version:1,sourceEvent:'APPROVED_PAYMENT',dateBasis:'PAYMENT_DATE',effectiveFrom:'2026-01-01',effectiveThrough:'2026-01-31',debitAccountId:uuid(5),creditAccountId:uuid(6),preparedByUserId:uuid(7),approvedByUserId:uuid(8),approvalReference:'isolated fixture approval',approvedAt:'2025-12-31T00:00:00.000Z'};
const date='2026-01-02',now=new Date('2026-01-03'),hold=/OPERATIONAL_GL_POLICY_HOLD/;
test('missing rule, wrong company/project/date/direction, and future approval fail closed',()=>{
  assert.throws(()=>new OperationalGlPolicyRegistry().resolve(selection,date,now),hold);
  const registry=new OperationalGlPolicyRegistry([rule]);
  for(const s of [{...selection,companyId:uuid(9)},{...selection,projectId:uuid(9)},{...selection,direction:'INBOUND'}])assert.throws(()=>registry.resolve(s,date,now),hold);
  assert.throws(()=>registry.resolve(selection,'2026-02-01',now),hold);
  assert.throws(()=>registry.resolve(selection,date,new Date('2025-12-30')),hold);
  assert.deepEqual(registry.resolve(selection,date,now),rule);
});
test('reject ambiguous, invalid or caller-supplied mapping and self-approved config',()=>{
  for(const patch of [{approvedByUserId:rule.preparedByUserId},{creditAccountId:rule.debitAccountId},{effectiveFrom:'2026-02-30'},{effectiveFrom:'2026-02-01'},{version:0},{dateBasis:'APPROVAL_DATE'},{approvalReference:''},{sourceEvent:'BANK_EXECUTED'},{unexpected:true}]){
    assert.throws(()=>new OperationalGlPolicyRegistry([{...rule,...patch}]),hold);
  }
  assert.throws(()=>new OperationalGlPolicyRegistry([rule,{...rule,revisionId:uuid(9),version:2}]),hold);
  assert.throws(()=>pinPaymentPostingSelection({...selection,debitAccountId:uuid(10)}),hold);
});
test('immutable policy revisions bind exact approval, account configuration, date and evidence',()=>{
  const mutable={...rule},registry=new OperationalGlPolicyRegistry([mutable]);
  mutable.debitAccountId=uuid(20);
  assert.equal(registry.resolve(selection,date,now).debitAccountId,rule.debitAccountId);
  assert.ok(Object.isFrozen(registry.resolve(selection,date,now)));
  assert.equal(paymentPolicyDigest(rule),paymentPolicyDigest(Object.fromEntries(Object.entries(rule).reverse())));
  assert.equal(paymentPolicyEvidenceReference(rule),'OPERATIONAL_GL_POLICY_V1:'+paymentPolicyDigest(rule));
  for(const patch of [{approvalReference:'changed'},{creditAccountId:uuid(11)},{version:2},{effectiveThrough:'2026-02-01'},{approvedByUserId:uuid(12)}]){
    assert.notEqual(paymentPolicyDigest({...rule,...patch}),paymentPolicyDigest(rule));
  }
});
test('review pin binds source evidence, direction, posting date and period; separate inbound policy',()=>{
  const inbound={...rule,revisionId:uuid(10),direction:'INBOUND',debitAccountId:rule.creditAccountId,creditAccountId:rule.debitAccountId};
  const registry=new OperationalGlPolicyRegistry([rule,inbound]);
  assert.equal(registry.resolve({...selection,direction:'INBOUND'},date,now).revisionId,inbound.revisionId);
  const pin=operationalPostingReviewPin(rule,selection,uuid(11),date,['90.01','source-A']);
  assert.notEqual(pin,operationalPostingReviewPin(rule,selection,uuid(11),date,['90.01','source-B']));
  assert.notEqual(pin,operationalPostingReviewPin(rule,selection,uuid(12),date,['90.01','source-A']));
  assert.notEqual(pin,operationalPostingReviewPin(rule,selection,uuid(11),'2026-01-03',['90.01','source-A']));
  assert.notEqual(pin,operationalPostingReviewPin(inbound,{...selection,direction:'INBOUND'},uuid(11),date,['90.01','source-A']));
});
test('shared canonical source reconciliation preserves exact satang and does not unlock disposable wrapper',()=>{
  const scope={companyId:selection.companyId,projectId:selection.projectId,counterpartyId:uuid(12),currencyCode:'THB'};
  const payment={...scope,id:selection.paymentId,direction:'OUTBOUND',state:'APPROVED',cancelledAt:null,amount:'90071992547409.91',approvalId:uuid(13),approvalActionId:uuid(14),approvalWorkflowId:uuid(15),approvalStepNo:1,approvedAt:'2026-01-02T01:00:00.000Z',approvalCompletedAt:'2026-01-02T01:00:00.000Z',makerId:uuid(16),checkerId:uuid(17)};
  const allocation={...scope,id:uuid(18),paymentId:payment.id,invoiceId:uuid(19),kind:'AP',amount:payment.amount};
  const invoice={...scope,id:allocation.invoiceId,kind:'AP',basis:'APPROVED',basisEvidence:{type:'APPROVAL_REFERENCE',approvalInstanceId:uuid(20)},amount:payment.amount,approvedAllocated:payment.amount};
  const prior=process.env.NODE_ENV;
  try{
    process.env.NODE_ENV='production';
    assert.equal(reconcileCanonicalPaymentSettlement(payment,[allocation],[allocation],[invoice]).total,payment.amount);
    assert.throws(()=>reconcileCanonicalPaymentSettlement(payment,[allocation],[allocation],[{...invoice,approvedAllocated:'90071992547409.90'}]),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
    assert.throws(()=>previewSyntheticSettlementDraft(payment,[allocation],[allocation],[invoice],{...rule,fixtureOnly:true}),/SYNTHETIC_SETTLEMENT_DRAFT_HOLD/);
  }finally{if(prior===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=prior;}
});

test('batch pin is order independent, scopes all members and binds the entire set and period',async()=>{
  const {pinPaymentPostingBatch,operationalPostingBatchPin}=await import('./operational-gl-policy.ts');
  const second={...selection,paymentId:uuid(31),direction:'INBOUND'};
  const a={selection,reviewPin:'a'.repeat(64),periodId:uuid(32)},b={selection:second,reviewPin:'b'.repeat(64),periodId:a.periodId};
  const pin=operationalPostingBatchPin([a,b]);
  assert.equal(pin,operationalPostingBatchPin([b,a]));
  assert.notEqual(pin,operationalPostingBatchPin([a,{...b,reviewPin:'c'.repeat(64)}]));
  assert.notEqual(pin,operationalPostingBatchPin([a,{...b,selection:{...second,paymentId:uuid(33)}}]));
  assert.throws(()=>operationalPostingBatchPin([a,{...b,periodId:uuid(33)}]),hold);
  assert.throws(()=>pinPaymentPostingBatch([selection,{...selection,direction:'INBOUND'}]),hold);
  assert.throws(()=>pinPaymentPostingBatch([selection,{...second,projectId:uuid(33)}]),hold);
  assert.throws(()=>pinPaymentPostingBatch([selection,{...second,companyId:uuid(33)}]),hold);
  assert.throws(()=>pinPaymentPostingBatch([selection]),hold);
});

test('persistent rule preparation accepts only configuration fields, never forged approver or revision state',async()=>{
  const {pinGlRuleProposal,pinGlWriterCredentials}=await import('./operational-gl-policy.ts');
  const proposal={revisionId:rule.revisionId,ruleCode:rule.ruleCode,version:rule.version,direction:rule.direction,effectiveFrom:rule.effectiveFrom,effectiveThrough:rule.effectiveThrough,debitAccountId:rule.debitAccountId,creditAccountId:rule.creditAccountId};
  assert.deepEqual(pinGlRuleProposal(proposal),proposal);
  assert.ok(Object.isFrozen(pinGlRuleProposal(proposal)));
  for(const patch of [{approvedByUserId:rule.approvedByUserId},{approvalReference:'not admitted'},{companyId:rule.companyId},{version:'1'},{version:1.5},{creditAccountId:proposal.debitAccountId},{effectiveThrough:'2026-02-30'}])assert.throws(()=>pinGlRuleProposal({...proposal,...patch}),hold);
  const creds={sessionToken:'a'.repeat(43),csrfToken:'b'.repeat(43)};
  assert.ok(Object.isFrozen(pinGlWriterCredentials(creds)));
  for(const raw of [{sessionId:uuid(1),csrfTokenHash:'a'.repeat(64)},{...creds,sessionToken:'a'.repeat(64)},{...creds,actorId:uuid(2)}])assert.throws(()=>pinGlWriterCredentials(raw),hold);
});
