import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareSyntheticDepreciationPeriod,
  prepareSyntheticDepreciationBatchReview,
  prepareSyntheticDepreciationSeriesReview,
  reconcileSyntheticAssetPeriod as run,
  reconcileSyntheticDepreciationSeries,
  reconcileSyntheticDepreciationRegisterReview,
  reconcileSyntheticDepreciationLedgerReview,
  reconcileCanonicalSyntheticDepreciationLedgerReview,
  reconcileCanonicalSyntheticDepreciationControls,
  prepareCanonicalSyntheticDepreciationJournalDraft,
  verifySyntheticDepreciationSeriesReview,
  verifySyntheticDepreciationBatchReview,
} from './asset-period-reconciliation.mjs';
const companyId='fixture-company',scope={fixture:'DISPOSABLE_ASSET_PERIOD_ONLY',companyId,cutoff:'2026-12-01T00:00:00.000001Z'};
const version=(id,version,previousVersionId,acquisitionValueTHB,purchaseDate,createdAt)=>({id,version,previousVersionId,acquisitionValueTHB,purchaseDate,createdAt:createdAt.slice(0,23)+'Z'});
function fixture(){
 const definitions=[['a','CG00001',[['a1','9999999999999999.99','2020-01-01','2026-12-01T00:00:00.000001Z'],['a2','1.00','2020-01-01','2026-12-01T00:00:00.000002Z']]],['b','CG00002',[['b1','0.00',null,'2026-11-01T00:00:00.000000Z']]],['c','CG00003',[['c1',null,'2020-01-01','2026-11-01T00:00:00.000000Z']]],['d','CG00004',[]],['e','CG00005',[['e1','0.01','2020-01-01','2026-11-01T00:00:00.000000Z']]]];
 const snapshots=definitions.map(([equipmentId,equipmentCode,rows])=>{const history=rows.map(([id,amt,date,ts],i)=>version(id,i+1,rows[i-1]?.[0]??null,amt,date,ts));const current=history.at(-1)??null;return {companyId,equipmentId,equipmentCode,snapshotId:equipmentId+'/'+(current?.id??'empty'),currentVersionId:current?.id??null,current,history,sourceTimestampPins:rows.map(r=>({id:r[0],createdAtExact:r[3]})),acquisitionBasis:'OPERATOR_RECORDED_NOT_INVOICE_VERIFIED',invoiceVerified:false,depreciationCalculated:false,journalPosted:false,databaseCompletenessProven:false};});
 const census=definitions.map(([equipmentId,equipmentCode,rows])=>({companyId,equipmentId,equipmentCode,currentVersionId:rows.at(-1)?.[0]??null,cutoffVersionId:rows[0]?.[0]??null,cutoffAmount:rows[0]?.[1]??null,cutoffPurchaseDate:rows[0]?.[2]??null,versionCount:rows.length,currentTimestamp:rows.at(-1)?.[3]??null,cutoffTimestamp:rows[0]?.[3]??null}));return {scope:{...scope},census,snapshots};
}
const execute=f=>run(f.scope,f.census,f.snapshots);
const deny=fn=>{const f=fixture();fn(f);assert.throws(()=>execute(f),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);};
test('exact microsecond cutoff, bigint totals, missing and zero are distinct; count-only receipt',()=>{const f=fixture();const receipt=execute(f);assert.deepEqual(receipt,{state:'SYNTHETIC_ASSET_PERIOD_OBSERVATION_ONLY',assetCount:5,noVersion:1,missingAmount:1,zeroAmount:1,positiveAmount:2,missingPurchaseDate:1,recordedAmountSatang:'1000000000000000000',databaseCompletenessProven:false,recognitionAuthorized:false,depreciationCalculated:false,postingAuthorized:false,journalPosted:false});assert.deepEqual(execute({...f,snapshots:f.snapshots.slice().reverse(),census:f.census.slice().reverse()}),receipt);});
test('missing, duplicated and foreign equipment evidence denied',()=>{deny(f=>f.snapshots.pop());deny(f=>f.snapshots[1]=f.snapshots[0]);deny(f=>f.snapshots[1].companyId='other');deny(f=>f.census[1].equipmentCode=f.census[0].equipmentCode);});
test('same-millisecond substitution, chronology inversion and timestamp mismatch denied',()=>{deny(f=>f.snapshots[0].sourceTimestampPins[0].createdAtExact='2026-12-01T00:00:00.000003Z');deny(f=>f.snapshots[0].sourceTimestampPins[1].createdAtExact='2026-11-01T00:00:00.000000Z');deny(f=>f.snapshots[0].sourceTimestampPins[0].id='substitute');});
test('same amount cannot substitute a distinct cutoff version; stale current denied',()=>{deny(f=>f.census[0].cutoffVersionId='a2');deny(f=>f.census[0].currentVersionId='a1');deny(f=>f.snapshots[0].current={...f.snapshots[0].current,acquisitionValueTHB:'2.00'});});
test('amount and date disagreement, malformed money and broken predecessor denied',()=>{deny(f=>f.census[0].cutoffAmount='0.00');deny(f=>f.census[0].cutoffPurchaseDate='2021-01-01');deny(f=>f.snapshots[0].history[0].acquisitionValueTHB='1e3');deny(f=>f.snapshots[0].history[1].previousVersionId=null);});
test('no inferred completeness, accounting authority or non-test access',()=>{deny(f=>f.snapshots[0].invoiceVerified=true);deny(f=>f.snapshots[0].databaseCompletenessProven=true);deny(f=>f.scope.fixture='operational');const saved=process.env.NODE_ENV;try{process.env.NODE_ENV='production';assert.throws(()=>execute(fixture()),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);}finally{process.env.NODE_ENV=saved;}});
test('independent census pins exact selected and current timestamps and history cardinality',()=>{deny(f=>f.snapshots[0].sourceTimestampPins[0].createdAtExact='2026-12-01T00:00:00.000000Z');deny(f=>f.snapshots[0].sourceTimestampPins[1].createdAtExact='2026-12-01T00:00:00.000003Z');deny(f=>f.census[0].versionCount=3);deny(f=>f.census[3].currentTimestamp='2026-12-01T00:00:00.000000Z');deny(f=>f.census[0].cutoffTimestamp=null);});

function proposalFixture() {
  const data = fixture();
  return {
    ...data,
    basis: {
      companyId, equipmentId: 'a', sourceVersionId: 'a1', sourceRecordedAt: scope.cutoff,
      revisionId: 'fixture-basis', approvalReference: 'fixture-basis-approval', methodReference: 'fixture-method',
      currencyCode: 'THB', readyDate: '2026-12-01', usefulLifeMonths: 12, costTHB: '120.00', residualTHB: '20.00',
    },
    period: { id: 'fixture-period', companyId, startDate: '2026-12-01', endDate: '2026-12-31', closedAt: null },
    allocation: { basisRevisionId: 'fixture-basis', periodId: 'fixture-period', approvalReference: 'fixture-allocation-approval', currencyCode: 'THB', amountTHB: '12.00' },
  };
}

const prepare = ({scope, census, snapshots, basis, period, allocation}) =>
  prepareSyntheticDepreciationPeriod(scope, census, snapshots, basis, period, allocation);

test('supplied basis and allocation create a stable proposal from the exact cutoff version', () => {
  const data = proposalFixture();
  const proposal = prepare(data);
  assert.deepEqual(proposal, {
    state: 'SYNTHETIC_DEPRECIATION_PERIOD_PROPOSAL_ONLY',
    sourceEventKey: JSON.stringify([companyId, 'a', 'fixture-basis', 'fixture-period']),
    sourceVersionId: 'a1', sourceRecordedAt: scope.cutoff,
    basisApprovalReference: 'fixture-basis-approval', allocationApprovalReference: 'fixture-allocation-approval',
    allocatedSatang: '1200', recognitionAuthorized: false, depreciationCalculated: false,
    postingAuthorized: false, journalPosted: false,
  });
  assert.deepEqual(prepare(data), proposal);
  assert.equal(prepare({...data, allocation: {...data.allocation, amountTHB: '0.00'}}).allocatedSatang, '0');
});

test('holds stale, foreign, closed or incomplete proposal evidence without inferring a basis or amount', () => {
  const data = proposalFixture();
  for (const change of [
    {basis: {...data.basis, sourceVersionId: 'a2'}},
    {basis: {...data.basis, sourceRecordedAt: '2026-12-01T00:00:00.000000Z'}},
    {basis: {...data.basis, readyDate: '2027-01-01'}},
    {basis: {...data.basis, costTHB: null}},
    {basis: {...data.basis, approvalReference: ''}},
    {basis: {...data.basis, usefulLifeMonths: 0}},
    {period: {...data.period, companyId: 'other'}},
    {period: {...data.period, closedAt: '2026-12-31T00:00:00Z'}},
    {allocation: {...data.allocation, basisRevisionId: 'other'}},
    {allocation: {...data.allocation, periodId: 'other'}},
    {allocation: {...data.allocation, amountTHB: '100.01'}},
    {allocation: {...data.allocation, amountTHB: null}},
  ]) assert.throws(() => prepare({...data, ...change}), /SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
});

function seriesFixture() {
  const data = proposalFixture();
  const initial = { period: data.period, allocation: { ...data.allocation, amountTHB: '60.01' } };
  const next = {
    period: { ...data.period, id: 'second', startDate: '2027-01-01', endDate: '2027-01-31' },
    allocation: { ...data.allocation, periodId: 'second', amountTHB: '39.98' },
  };
  return { ...data, entries: [next, initial] };
}

const reconcileSeries = ({ scope, census, snapshots, basis, entries }) =>
  reconcileSyntheticDepreciationSeries(scope, census, snapshots, basis, entries);

test('reconciles supplied periods chronologically with exact allocations and independent source events', () => {
  const data = seriesFixture();
  const receipt = reconcileSeries(data);
  assert.deepEqual(receipt, {
    state: 'SYNTHETIC_DEPRECIATION_SERIES_RECONCILED',
    periods: data.entries.slice().reverse().map(({ period, allocation }) => ({
      periodId: period.id,
      startDate: period.startDate,
      endDate: period.endDate,
      proposal: prepare({ ...data, period, allocation }),
    })),
    allocatedSatang: '9999',
    unallocatedSatang: '1',
    recognitionAuthorized: false,
    depreciationCalculated: false,
    postingAuthorized: false,
    journalPosted: false,
  });
  assert.deepEqual(reconcileSeries({ ...data, entries: data.entries.slice().reverse() }), receipt);
  data.entries[0].allocation.amountTHB = '39.99';
  assert.equal(reconcileSeries(data).unallocatedSatang, '0');
});

test('holds a series with overlap, duplicate period identity or an exhausted basis', () => {
  const denySeries = (change) => {
    const data = seriesFixture();
    change(data, data.entries[0], data.entries[1]);
    assert.throws(() => reconcileSeries(data), /SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
  };
  denySeries((_, next, initial) => { next.period.startDate = initial.period.endDate; });
  denySeries((_, next, initial) => {
    next.period.id = initial.period.id;
    next.allocation.periodId = initial.period.id;
  });
  denySeries((_, next) => { next.allocation.amountTHB = '40.00'; });
  denySeries((_, next) => { next.allocation.basisRevisionId = 'stale-basis'; });
  denySeries((_, next) => { next.period.closedAt = '2027-01-31T00:00:00Z'; });
  denySeries(data => { data.entries = [undefined]; });
  denySeries(data => { data.entries = []; });
});

test('verifies exact period, allocation and basis evidence even when totals stay the same', () => {
  const data = seriesFixture();
  const evidence = { ...data, periods: data.entries.map(entry => entry.period) };
  const allocations = data.entries.map(entry => entry.allocation);
  const { reviewPin } = prepareSyntheticDepreciationSeriesReview(evidence, data.basis, allocations);
  const verify = (current, basis, amounts) =>
    verifySyntheticDepreciationSeriesReview(current, basis, amounts, reviewPin);

  assert.deepEqual(verify({ ...evidence, periods: evidence.periods.toReversed() }, data.basis, allocations.toReversed()), {
    state: 'SYNTHETIC_DEPRECIATION_SERIES_REVIEW_VERIFIED', reviewPin,
    postingAuthorized: false, journalPosted: false,
  });
  const changedDates = [{ ...evidence.periods[0], endDate: '2027-01-30' }, evidence.periods[1]];
  const changedAllocations = [
    { ...allocations[0], amountTHB: '40.00' },
    { ...allocations[1], amountTHB: '59.99' },
  ];
  const held = /SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/;
  assert.throws(() => verify({ ...evidence, periods: changedDates }, data.basis, allocations), held);
  assert.throws(() => verify(evidence, { ...data.basis, costTHB: '130.00', residualTHB: '30.00' }, allocations), held);
  assert.throws(() => verify(evidence, data.basis, changedAllocations), held);
  assert.throws(() => verify(evidence, data.basis, allocations.slice(1)), held);
});

test('reconciles explicit proposals and holds for every observed asset in one open period', () => {
  const data = proposalFixture();
  const evidence = { ...data, periods: [data.period] };
  const scopePin = source => ({
    equipmentId: source.equipmentId, sourceVersionId: source.cutoffVersionId, sourceRecordedAt: source.cutoffTimestamp,
  });
  const decisions = data.census.map(source => {
    if (source.equipmentId !== 'a' && source.equipmentId !== 'e') {
      return { ...scopePin(source), kind: 'HOLD', reviewReference: 'fixture-hold' };
    }
    return {
      ...scopePin(source), kind: 'PROPOSE',
      basis: { ...data.basis, ...scopePin(source), revisionId: 'basis-' + source.equipmentId },
      allocation: { ...data.allocation, basisRevisionId: 'basis-' + source.equipmentId },
    };
  });
  const receipt = prepareSyntheticDepreciationBatchReview(evidence, decisions);
  assert.deepEqual(receipt, {
    state: 'SYNTHETIC_DEPRECIATION_BATCH_REVIEW_ONLY', assetCount: 5, proposalCount: 2, heldCount: 3,
    allocatedSatang: '2400', reviewPin: receipt.reviewPin, recognitionAuthorized: false,
    depreciationCalculated: false, postingAuthorized: false, journalPosted: false,
  });
  assert.deepEqual(verifySyntheticDepreciationBatchReview(evidence, decisions.toReversed(), receipt.reviewPin), receipt);
  const held = /SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/;
  assert.throws(() => prepareSyntheticDepreciationBatchReview(evidence, decisions.slice(1)), held);
  assert.throws(() => prepareSyntheticDepreciationBatchReview(evidence, [...decisions.slice(1), decisions[1]]), held);
  assert.throws(() => prepareSyntheticDepreciationBatchReview(evidence, [
    { ...decisions[0], sourceVersionId: 'stale' }, ...decisions.slice(1),
  ]), held);
  assert.throws(() => prepareSyntheticDepreciationBatchReview(evidence, decisions.map(decision =>
    decision.kind === 'HOLD' ? { ...decision, allocation: data.allocation } : decision)), held);
  const changed = decisions.map(decision => decision.kind === 'PROPOSE' ? {
    ...decision, allocation: { ...decision.allocation, amountTHB: decision.equipmentId === 'a' ? '13.00' : '11.00' },
  } : decision);
  assert.throws(() => verifySyntheticDepreciationBatchReview(evidence, changed, receipt.reviewPin), held);
  const afterClose = { ...evidence, periods: [{ ...data.period, closedAt: '2027-01-01T00:00:00Z' }] };
  assert.throws(() => verifySyntheticDepreciationBatchReview(afterClose, decisions, receipt.reviewPin), held);
});

test('holds cross-period spend above one asset basis even with unchanged register totals', () => {
  const data = proposalFixture();
  const next = { ...data.period, id: 'next', startDate: '2027-01-01', endDate: '2027-01-31' };
  const evidence = { ...data, periods: [next, data.period] };
  const batch = (period, a, e) => ({
    periodId: period.id,
    decisions: data.census.map(source => {
      const pin = {
        equipmentId: source.equipmentId, sourceVersionId: source.cutoffVersionId, sourceRecordedAt: source.cutoffTimestamp,
      };
      if (source.equipmentId !== 'a' && source.equipmentId !== 'e') return { ...pin, kind: 'HOLD', reviewReference: 'fixture-hold' };
      const revisionId = 'basis-' + source.equipmentId;
      return {
        ...pin, kind: 'PROPOSE', basis: { ...data.basis, ...pin, revisionId },
        allocation: { ...data.allocation, periodId: period.id, basisRevisionId: revisionId, amountTHB: source.equipmentId === 'a' ? a : e },
      };
    }),
  });
  const entries = [batch(data.period, '60.00', '10.00'), batch(next, '40.00', '30.00')];
  const receipt = reconcileSyntheticDepreciationRegisterReview(evidence, entries);
  assert.deepEqual(receipt, {
    state: 'SYNTHETIC_DEPRECIATION_REGISTER_REVIEW_ONLY', periodCount: 2, assetCount: 5,
    proposalCount: 4, heldCount: 6, allocatedSatang: '14000', reviewPin: receipt.reviewPin,
    recognitionAuthorized: false, depreciationCalculated: false, postingAuthorized: false, journalPosted: false,
  });
  assert.deepEqual(reconcileSyntheticDepreciationRegisterReview(
    { ...evidence, periods: evidence.periods.toReversed() }, entries.toReversed(), receipt.reviewPin,
  ), receipt);
  const held = /SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/;
  assert.throws(() => reconcileSyntheticDepreciationRegisterReview(evidence, [entries[0], batch(next, '41.00', '29.00')]), held);
  const changedBasis = structuredClone(entries);
  const revised = changedBasis[1].decisions.find(row => row.equipmentId === 'a');
  revised.basis.costTHB = '121.00';
  revised.basis.residualTHB = '21.00';
  assert.throws(() => reconcileSyntheticDepreciationRegisterReview(evidence, changedBasis), held);
  assert.throws(() => reconcileSyntheticDepreciationRegisterReview(evidence, entries.slice(1)), held);
  assert.throws(() => reconcileSyntheticDepreciationRegisterReview(
    { ...evidence, periods: [{ ...next, startDate: data.period.endDate }, data.period] }, entries,
  ), held);
});


function ledgerFixture() {
  const data = proposalFixture();
  const next = { ...data.period, id: 'next', startDate: '2027-01-01', endDate: '2027-01-31' };
  const evidence = { ...data, periods: [next, data.period] };
  const periodDecisions = [data.period, next].map(period => ({
    periodId: period.id,
    decisions: data.census.map(source => {
      const pin = { equipmentId: source.equipmentId, sourceVersionId: source.cutoffVersionId,
        sourceRecordedAt: source.cutoffTimestamp };
      if (!['a', 'e'].includes(source.equipmentId)) return { ...pin, kind: 'HOLD', reviewReference: 'fixture-hold' };
      const revisionId = 'basis-' + source.equipmentId;
      return { ...pin, kind: 'PROPOSE', basis: { ...data.basis, ...pin, revisionId },
        allocation: { ...data.allocation, basisRevisionId: revisionId, periodId: period.id,
          approvalReference: 'allocation-' + period.id + '-' + source.equipmentId,
          amountTHB: period.id === 'next' ? (source.equipmentId === 'a' ? '10.00' : '0.00') :
            (source.equipmentId === 'a' ? '12.00' : '13.00') } };
    }),
  }));
  const mappings = ['a', 'e'].map(equipmentId => ({
    equipmentId, revisionId: 'mapping-' + equipmentId, approvalReference: 'fixture-approval-' + equipmentId,
    expenseAccountId: 'fixture-expense-' + equipmentId, accumulatedAccountId: 'fixture-accumulated-' + equipmentId,
  }));
  const lines = periodDecisions.flatMap(({ periodId, decisions }) => decisions
    .filter(decision => decision.kind === 'PROPOSE' && decision.allocation.amountTHB !== '0.00')
    .flatMap(decision => {
      const mapping = mappings.find(row => row.equipmentId === decision.equipmentId);
      return ['DEBIT', 'CREDIT'].map(side => ({
        periodId, equipmentId: decision.equipmentId, side,
        accountId: side === 'DEBIT' ? mapping.expenseAccountId : mapping.accumulatedAccountId,
        amountTHB: decision.allocation.amountTHB, basisRevisionId: decision.basis.revisionId,
        allocationApprovalReference: decision.allocation.approvalReference, mappingRevisionId: mapping.revisionId,
      }));
    }));
  return { evidence, periodDecisions, fixture: { fixture: 'DISPOSABLE_ASSET_LEDGER_REVIEW_ONLY',
    companyId, reviewReference: 'fixture-ledger-review', mappings, lines } };
}

test('reconciles independent depreciation ledger lines by period, asset, basis and mapping; no lines for zero or holds', () => {
  const { evidence, periodDecisions, fixture: review } = ledgerFixture();
  const receipt = reconcileSyntheticDepreciationLedgerReview(evidence, periodDecisions, review);
  assert.deepEqual(receipt, {
    state: 'SYNTHETIC_DEPRECIATION_LEDGER_REVIEW_ONLY', periodCount: 2, assetCount: 5,
    lineCount: 6, debitSatang: '3500', creditSatang: '3500', reviewPin: receipt.reviewPin,
    recognitionAuthorized: false, depreciationCalculated: false, postingAuthorized: false, journalPosted: false,
  });
  assert.match(receipt.reviewPin, /^[a-f0-9]{64}$/);
  assert.deepEqual(reconcileSyntheticDepreciationLedgerReview(
    { ...evidence, periods: evidence.periods.toReversed() }, periodDecisions.toReversed(),
    { ...review, mappings: review.mappings.toReversed(), lines: review.lines.toReversed() }, receipt.reviewPin), receipt);
});

test('holds depreciation ledger substitutions, missing or duplicate lines, held assets, wrong account and foreign mapping', () => {
  const { evidence, periodDecisions, fixture: review } = ledgerFixture();
  const held = /SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/;
  const changes = [
    value => { value.companyId = 'other'; },
    value => { value.lines.pop(); },
    value => { value.lines[1] = structuredClone(value.lines[0]); },
    value => { value.lines[0].accountId = 'wrong'; },
    value => { value.lines[0].equipmentId = 'd'; },
    value => { value.lines[0].periodId = 'next'; },
    value => { value.lines[0].basisRevisionId = 'other'; },
    value => { value.lines[0].allocationApprovalReference = 'other'; },
    value => { value.lines[0].mappingRevisionId = 'other'; },
    value => { value.mappings[0].accumulatedAccountId = value.mappings[0].expenseAccountId; },
    value => { value.mappings.push({ ...value.mappings[0], equipmentId: 'd' }); },
    value => {
      // Swap both debit/credit amounts across two assets: the total stays the same.
      for (const line of value.lines.filter(row => row.periodId === 'fixture-period')) {
        line.amountTHB = line.equipmentId === 'a' ? '13.00' : '12.00';
      }
    },
  ];
  for (const change of changes) {
    const modified = structuredClone(review);
    change(modified);
    assert.throws(() => reconcileSyntheticDepreciationLedgerReview(evidence, periodDecisions, modified), held);
  }
});

test('ledger review replay requires exact register, approval references, mappings and current open periods', () => {
  const { evidence, periodDecisions, fixture: review } = ledgerFixture();
  const { reviewPin } = reconcileSyntheticDepreciationLedgerReview(evidence, periodDecisions, review);
  const held = /SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/;
  const changed = structuredClone(review);
  changed.mappings[0].approvalReference = 'revised-approval';
  assert.throws(() => reconcileSyntheticDepreciationLedgerReview(evidence, periodDecisions, changed, reviewPin), held);
  assert.throws(() => reconcileSyntheticDepreciationLedgerReview(evidence, periodDecisions,
    { ...review, reviewReference: 'new-review' }, reviewPin), held);
  assert.throws(() => reconcileSyntheticDepreciationLedgerReview(
    { ...evidence, periods: evidence.periods.map(period => ({ ...period, closedAt: '2027-02-01T00:00:00Z' })) },
    periodDecisions, review, reviewPin), held);
});

function canonicalLedgerFixture() {
  const { evidence, periodDecisions, fixture } = ledgerFixture();
  const ledgerSource = {
    companyId,
    rules: fixture.mappings.map(mapping => ({
      id: mapping.revisionId, ruleCode: 'SYNTHETIC-DEPRECIATION', version: 1,
      expenseAccountId: mapping.expenseAccountId, accumulatedAccountId: mapping.accumulatedAccountId,
    })),
    accounts: fixture.mappings.flatMap((mapping, index) => [
      { id: mapping.expenseAccountId, code: 'SYN-EXPENSE-' + index, accountType: 'EXPENSE' },
      { id: mapping.accumulatedAccountId, code: 'SYN-ACCUMULATED-' + index, accountType: 'ASSET' },
    ]),
  };
  return { evidence: { ...evidence, ledgerSource }, periodDecisions, fixture };
}

test('canonical depreciation ledger review binds observed rule and account identity and is order independent', () => {
  const { evidence, periodDecisions, fixture: review } = canonicalLedgerFixture();
  const result = reconcileCanonicalSyntheticDepreciationLedgerReview(evidence, periodDecisions, review);
  assert.equal(result.state, 'SYNTHETIC_DEPRECIATION_LEDGER_CANONICAL_REVIEW_ONLY');
  assert.equal(result.debitSatang, '3500');
  assert.equal(result.creditSatang, '3500');
  assert.equal(result.postingAuthorized, false);
  assert.equal(result.journalPosted, false);
  const ledgerSource = { ...evidence.ledgerSource, rules: evidence.ledgerSource.rules.toReversed(), accounts: evidence.ledgerSource.accounts.toReversed() };
  assert.deepEqual(reconcileCanonicalSyntheticDepreciationLedgerReview({ ...evidence, ledgerSource }, periodDecisions.toReversed(), {
    ...review, mappings: review.mappings.toReversed(), lines: review.lines.toReversed(),
  }, result.reviewPin), result);
});

test('canonical ledger source must be complete, company scoped, synthetic, and agree with fixture mapping', () => {
  const { evidence, periodDecisions, fixture: review } = canonicalLedgerFixture();
  const held = /SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/;
  for (const change of [
    value => { value.ledgerSource = undefined; },
    value => { value.ledgerSource.companyId = 'foreign'; },
    value => { value.ledgerSource.rules.pop(); },
    value => { value.ledgerSource.accounts.pop(); },
    value => { value.ledgerSource.accounts.push({ id: 'unexpected', code: 'SYN-EXTRA', accountType: 'EXPENSE' }); },
    value => { value.ledgerSource.accounts[0].code = 'REAL-EXPENSE'; },
    value => { value.ledgerSource.rules[0].ruleCode = 'OPERATIONAL'; },
    value => { value.ledgerSource.rules[0].version = 0; },
    value => { value.ledgerSource.rules[0].expenseAccountId = value.ledgerSource.rules[1].expenseAccountId; },
  ]) {
    const changed = structuredClone(evidence);
    change(changed);
    assert.throws(() => reconcileCanonicalSyntheticDepreciationLedgerReview(changed, periodDecisions, review), held);
  }
});

test('canonical ledger replay pins rule version and account classification, not just total amounts', () => {
  const { evidence, periodDecisions, fixture: review } = canonicalLedgerFixture();
  const { reviewPin } = reconcileCanonicalSyntheticDepreciationLedgerReview(evidence, periodDecisions, review);
  const held = /SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/;
  for (const change of [
    value => { value.ledgerSource.rules[0].version++; },
    value => { value.ledgerSource.accounts[0].code = 'SYN-REVISED-EXPENSE'; },
    value => { value.ledgerSource.accounts[0].accountType = 'ASSET'; },
  ]) {
    const changed = structuredClone(evidence);
    change(changed);
    assert.throws(() => reconcileCanonicalSyntheticDepreciationLedgerReview(changed, periodDecisions, review, reviewPin), held);
  }
});

test('prepares balanced, deterministic journal lines for positive allocations and binds independent review', () => {
  const { evidence, periodDecisions, fixture: { lines, ...draftInput } } = canonicalLedgerFixture();
  const draft = prepareCanonicalSyntheticDepreciationJournalDraft(evidence, periodDecisions, draftInput);
  assert.equal(draft.state, 'SYNTHETIC_DEPRECIATION_JOURNAL_DRAFT_ONLY');
  assert.equal(draft.debitSatang, '3500');
  assert.equal(draft.creditSatang, '3500');
  assert.equal(draft.postingAuthorized, false);
  assert.equal(draft.journalPosted, false);
  assert.equal(draft.depreciationCalculated, false);
  assert.equal(draft.lineCount, 6);
  assert.deepEqual(new Set(draft.lines.map(JSON.stringify)), new Set(lines.map(JSON.stringify)));
  const reordered = periodDecisions.toReversed().map(entry => ({ ...entry, decisions: entry.decisions.toReversed() }));
  assert.deepEqual(prepareCanonicalSyntheticDepreciationJournalDraft(evidence, reordered,
    { ...draftInput, mappings: draftInput.mappings.toReversed() }), draft);
  const review = reconcileCanonicalSyntheticDepreciationLedgerReview(
    evidence, periodDecisions, { ...draftInput, lines }, draft.reviewPin);
  assert.equal(review.reviewPin, draft.reviewPin);
});

test('holds draft preparation on conflicting mapping or closed period', () => {
  const { evidence, periodDecisions, fixture: { lines, ...draftInput } } = canonicalLedgerFixture();
  const held = /SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/;
  assert.throws(() => prepareCanonicalSyntheticDepreciationJournalDraft(
    evidence, periodDecisions, { ...draftInput, lines }), held);
  const mappings = draftInput.mappings.map(mapping => ({ ...mapping, expenseAccountId: 'wrong' }));
  assert.throws(() => prepareCanonicalSyntheticDepreciationJournalDraft(
    evidence, periodDecisions, { ...draftInput, mappings }), held);
  const periods = evidence.periods.map(period => ({ ...period, closedAt: '2027-02-01T00:00:00Z' }));
  assert.throws(() => prepareCanonicalSyntheticDepreciationJournalDraft(
    { ...evidence, periods }, periodDecisions, draftInput), held);
});

test('prepares and independently reviews a journal draft for one open period', () => {
  const { evidence, periodDecisions, fixture: { lines, ...draftInput } } = canonicalLedgerFixture();
  const period = evidence.periods.find(item => item.id === 'fixture-period');
  const singlePeriodEvidence = { ...evidence, periods: [period] };
  const decisions = periodDecisions.filter(item => item.periodId === period.id);
  const draft = prepareCanonicalSyntheticDepreciationJournalDraft(singlePeriodEvidence, decisions, draftInput);
  assert.equal(draft.periodCount, 1);
  assert.equal(draft.debitSatang, '2500');
  assert.equal(draft.creditSatang, '2500');
  assert.equal(draft.lineCount, 4);
  assert.equal(reconcileCanonicalSyntheticDepreciationLedgerReview(singlePeriodEvidence, decisions,
    { ...draftInput, lines: lines.filter(line => line.periodId === period.id) }, draft.reviewPin).reviewPin, draft.reviewPin);
});

test('independent period/account gross controls and asset basis balances match the canonical journal evidence', () => {
 const {evidence,periodDecisions,fixture:ledger}=canonicalLedgerFixture();
 const control={fixture:'DISPOSABLE_DEPRECIATION_CONTROL_ONLY',companyId,
  accountRows:[
   {periodId:'fixture-period',accountId:'fixture-expense-a',lineCount:1,debitSatang:'1200',creditSatang:'0'},
   {periodId:'fixture-period',accountId:'fixture-accumulated-a',lineCount:1,debitSatang:'0',creditSatang:'1200'},
   {periodId:'fixture-period',accountId:'fixture-expense-e',lineCount:1,debitSatang:'1300',creditSatang:'0'},
   {periodId:'fixture-period',accountId:'fixture-accumulated-e',lineCount:1,debitSatang:'0',creditSatang:'1300'},
   {periodId:'next',accountId:'fixture-expense-a',lineCount:1,debitSatang:'1000',creditSatang:'0'},
   {periodId:'next',accountId:'fixture-accumulated-a',lineCount:1,debitSatang:'0',creditSatang:'1000'},
  ],
  assetRows:[
   {equipmentId:'a',basisRevisionId:'basis-a',basisSatang:'10000',allocatedSatang:'2200',remainingSatang:'7800'},
   {equipmentId:'e',basisRevisionId:'basis-e',basisSatang:'10000',allocatedSatang:'1300',remainingSatang:'8700'},
  ],
 };
 const check=(c=control,pin)=>reconcileCanonicalSyntheticDepreciationControls(evidence,periodDecisions,ledger,c,pin);
 const receipt=check();
 assert.equal(receipt.state,'SYNTHETIC_DEPRECIATION_CONTROLS_MATCHED');
 assert.equal(receipt.accountControlCount,6);assert.equal(receipt.assetControlCount,2);
 assert.equal(receipt.postingAuthorized,false);assert.equal(receipt.depreciationCalculated,false);
 assert.deepEqual(reconcileCanonicalSyntheticDepreciationControls(evidence,periodDecisions.toReversed(),
  {...ledger,lines:ledger.lines.toReversed()}, {...control,accountRows:control.accountRows.toReversed(),assetRows:control.assetRows.toReversed()},
  receipt.reviewPin),receipt);
 for(const mutate of [
  c=>{c.companyId='foreign';},c=>{c.accountRows.pop();},c=>{c.accountRows[1]=c.accountRows[0];},
  c=>{c.accountRows[0].debitSatang='1300';c.accountRows[2].debitSatang='1200';},
  c=>{c.accountRows[0].lineCount=2;},c=>{c.assetRows.pop();},c=>{c.assetRows[1]=c.assetRows[0];},
  c=>{c.assetRows[0].remainingSatang='7801';},c=>{c.assetRows[0].basisRevisionId='stale';},
  c=>{c.assetRows.push({...c.assetRows[0],equipmentId:'d'});},
 ]){const changed=structuredClone(control);mutate(changed);assert.throws(()=>check(changed),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);}
 assert.throws(()=>check(control,'f'.repeat(64)),/SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD/);
});
