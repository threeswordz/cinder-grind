import test from 'node:test';
import assert from 'node:assert/strict';
import {previewSyntheticSettlementDraft as preview} from './settlement-draft-preview.ts';
import {
  reconcileSyntheticSettlementJournalDraft as reconcileJournal,
  reconcileSyntheticSettlementLedgerBoundary as reconcile,
} from './settlement-ledger-boundary.ts';
const scope={companyId:'C',projectId:'P',counterpartyId:'S',currencyCode:'THB'};
const payment={...scope,id:'PAY',direction:'OUTBOUND',state:'APPROVED',cancelledAt:null,amount:'60',approvalId:'A',approvalActionId:'ACT',approvalWorkflowId:'WF',approvalStepNo:1,approvedAt:'2026-12-09T00:00:00.000Z',approvalCompletedAt:'2026-12-09T00:00:00.000Z',makerId:'M',checkerId:'N'};
const mapping={companyId:'C',revisionId:'R',fixtureOnly:true,debitAccountId:'D',creditAccountId:'K',direction:'OUTBOUND'};
const a={...scope,id:'A1',paymentId:'PAY',invoiceId:'I1',kind:'AP',amount:'60'};
const invoice={...scope,id:'I1',kind:'AP',basis:'APPROVED',basisEvidence:{type:'APPROVAL_REFERENCE',approvalInstanceId:null},amount:'100',approvedAllocated:'60'};
const date=s=>new Date(s+'T00:00:00Z');
const period={id:'PER',companyId:'C',startDate:date('2026-12-01'),endDate:date('2026-12-31'),closedAt:null};
const rule={id:'R',companyId:'C',ruleCode:'SYNTHETIC-TEST',version:1,sourceType:'SYNTHETIC_GENERAL',evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY',syntheticMapping:{debitAccountIds:['D'],creditAccountIds:['K']}};
const accounts=[{id:'D',companyId:'C',code:'SYN-D',accountType:'LIABILITY',isActive:true},{id:'K',companyId:'C',code:'SYN-K',accountType:'ASSET',isActive:true}];
function run(fn){const old=process.env.NODE_ENV;process.env.NODE_ENV='test';try{return fn();}finally{if(old===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=old;}}
const draft=()=>preview(payment,[a],[a],[invoice],mapping);
const call=(p=period,r=rule,acc=accounts,day='2026-12-09',d=draft())=>reconcile(d,'C','P','PER',day,p,r,acc);
test('fixture-only boundary ties exact settlement to open period, mapping and active accounts',()=>run(()=>{const out=call();assert.equal(out.state,'SYNTHETIC_SETTLEMENT_LEDGER_BOUNDARY_ONLY');assert.equal(out.sourcePaymentId,'PAY');assert.equal(out.totalDebit,'60.00');assert.equal(out.totalCredit,'60.00');assert.equal(out.postingAuthorized,false);assert.equal(out.journalPosted,false);assert.equal(out.bankSettlementVerified,false);assert.deepEqual(call(period,rule,[...accounts].reverse()),out);}));
test('closed, foreign, wrong and out-of-period records fail closed',()=>run(()=>{for(const p of [{...period,closedAt:new Date()},{...period,companyId:'OTHER'},{...period,id:'X'}])assert.throws(()=>call(p),/BOUNDARY_HOLD/);for(const day of ['2026-11-30','2027-01-01','2026-12-32'])assert.throws(()=>call(period,rule,accounts,day),/BOUNDARY_HOLD/);}));
test('unapproved rule, reversed direction mapping and inactive or foreign accounts hold',()=>run(()=>{for(const r of [{...rule,sourceType:'PAYMENT'},{...rule,evidenceReference:'LIVE'},{...rule,syntheticMapping:{debitAccountIds:['K'],creditAccountIds:['D']}},{...rule,syntheticMapping:{debitAccountIds:['D','K'],creditAccountIds:['K']}}])assert.throws(()=>call(period,r),/BOUNDARY_HOLD/);for(const patch of [{isActive:false},{companyId:'OTHER'},{code:'REAL'}])assert.throws(()=>call(period,rule,[{...accounts[0],...patch},accounts[1]]),/BOUNDARY_HOLD/);assert.throws(()=>call(period,rule,[accounts[0],accounts[0]]),/BOUNDARY_HOLD/);}));
test('same totals cannot conceal changed period or rule identity, date or account metadata',()=>run(()=>{const pin=call().reviewPin;for(const changed of [call({...period,startDate:date('2026-12-02')}),call(period,{...rule,version:2}),call(period,rule,[{...accounts[0],code:'SYN-D2'},accounts[1]]),call(period,rule,accounts,'2026-12-10')]){assert.equal(changed.totalDebit,'60.00');assert.notEqual(changed.reviewPin,pin);}assert.throws(()=>call(period,rule,accounts,'2026-12-09',{...draft(),postingAuthorized:true}),/BOUNDARY_HOLD/);}));
test('production activation denied',()=>run(()=>{const d=draft();process.env.NODE_ENV='production';assert.throws(()=>call(period,rule,accounts,'2026-12-09',d),/BOUNDARY_HOLD/);}));

function proposedJournal(boundary) {
  return {
    fixture: 'DISPOSABLE_SETTLEMENT_JOURNAL_DRAFT_ONLY',
    draftId: 'JOURNAL-1',
    paymentId: 'PAY',
    periodId: 'PER',
    fixturePostingDate: '2026-12-09',
    ruleRevisionId: 'R',
    currencyCode: 'THB',
    boundaryReviewPin: boundary.reviewPin,
    lines: [
      {lineId: 'DEBIT-1', companyId: 'C', projectId: 'P', accountId: 'D', side: 'DEBIT', amount: '60.00'},
      {lineId: 'CREDIT-1', companyId: 'C', projectId: 'P', accountId: 'K', side: 'CREDIT', amount: '60.00'},
    ],
  };
}

test('independent settlement journal lines tie to the approved payment and replay in either order', () => run(() => {
  const current = draft(), boundary = call();
  const proposed = proposedJournal(boundary);
  const review = reconcileJournal(current, boundary, proposed);
  assert.deepEqual(review, {
    state: 'SYNTHETIC_SETTLEMENT_JOURNAL_DRAFT_RECONCILED', reviewPin: review.reviewPin,
    lineCount: 2, totalDebit: '60.00', totalCredit: '60.00',
    bankSettlementVerified: false, postingAuthorized: false, journalPosted: false,
  });
  assert.match(review.reviewPin, /^[a-f0-9]{64}$/);
  assert.deepEqual(reconcileJournal(current, boundary, {...proposed, lines: proposed.lines.toReversed()}, review.reviewPin), review);
}));

test('same totals hold on account, Project, source or line substitutions and stale GL evidence', () => run(() => {
  const current = draft(), boundary = call(), proposed = proposedJournal(boundary);
  const {reviewPin} = reconcileJournal(current, boundary, proposed);
  const [debit, credit] = proposed.lines;
  const changes = [
    {paymentId: 'OTHER'}, {periodId: 'OTHER'}, {ruleRevisionId: 'OTHER'}, {draftId: 'JOURNAL-2'},
    {lines: [{...debit, accountId: 'K'}, {...credit, accountId: 'D'}]},
    {lines: [{...debit, projectId: 'OTHER'}, credit]},
    {lines: [{...debit, companyId: 'OTHER'}, credit]},
    {lines: [{...debit, lineId: credit.lineId}, credit]},
    {lines: [{...debit, lineId: 'DEBIT-2'}, credit]},
    {lines: [debit, {...credit, side: 'DEBIT'}]},
  ];
  for (const change of changes) {
    assert.throws(() => reconcileJournal(current, boundary, {...proposed, ...change}, reviewPin), /JOURNAL_DRAFT_HOLD/);
  }
  const newBoundary = call(period, {...rule, version: 2});
  assert.throws(() => reconcileJournal(current, newBoundary, proposed), /JOURNAL_DRAFT_HOLD/);
  process.env.NODE_ENV = 'production';
  assert.throws(() => reconcileJournal(current, boundary, proposed), /JOURNAL_DRAFT_HOLD/);
}));
