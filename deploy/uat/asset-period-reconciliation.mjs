import { createHash } from 'node:crypto';

// Disposable acquisition-source observation only. A cutoff is a recorded-time
// fixture input, never an accounting recognition or depreciation date.
const hold=()=>{throw Error('SYNTHETIC_ASSET_PERIOD_EVIDENCE_HOLD');};
const id=x=>typeof x==='string'&&x.length>0&&x.length<=500&&x.trim()===x;
const instant=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(x)&&Number.isFinite(Date.parse(x.slice(0,23)+'Z'))&&new Date(x.slice(0,23)+'Z').toISOString()===x.slice(0,23)+'Z';
const amount=x=>x===null||typeof x==='string'&&/^(0|[1-9]\d{0,15})\.\d{2}$/.test(x);
const day=x=>x===null||typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
export function reconcileSyntheticAssetPeriod(scope,census,snapshots){
 if(process.env.NODE_ENV!=='test'||scope?.fixture!=='DISPOSABLE_ASSET_PERIOD_ONLY'||!id(scope.companyId)||!instant(scope.cutoff)||!Array.isArray(census)||!Array.isArray(snapshots)||census.length>1000||snapshots.length!==census.length)return hold();
 const expected=new Map(),codes=new Set();
 for(const e of census){
  if(!e||e.companyId!==scope.companyId||!id(e.equipmentId)||!/^CG[0-9]{5}$/.test(e.equipmentCode)||expected.has(e.equipmentId)||codes.has(e.equipmentCode)||!(e.currentVersionId===null||id(e.currentVersionId))||!(e.cutoffVersionId===null||id(e.cutoffVersionId))||!amount(e.cutoffAmount)||!day(e.cutoffPurchaseDate)||e.cutoffVersionId===null&&(e.cutoffAmount!==null||e.cutoffPurchaseDate!==null))return hold();
  if(!Number.isSafeInteger(e.versionCount)||e.versionCount<0||e.versionCount>100||(e.versionCount===0)!==(e.currentVersionId===null)||(e.currentVersionId===null?e.currentTimestamp!==null:!instant(e.currentTimestamp))||(e.cutoffVersionId===null?e.cutoffTimestamp!==null:!instant(e.cutoffTimestamp)||e.cutoffTimestamp>scope.cutoff))return hold();
  expected.set(e.equipmentId,e);codes.add(e.equipmentCode);
 }
 const seen=new Set(),versions=new Set();let noVersion=0,missingAmount=0,zeroAmount=0,positiveAmount=0,missingPurchaseDate=0,total=0n;
 for(const s of snapshots){
  const e=expected.get(s?.equipmentId);
  if(!e||seen.has(s.equipmentId)||s.companyId!==scope.companyId||s.equipmentCode!==e.equipmentCode||s.currentVersionId!==e.currentVersionId||s.snapshotId!==s.equipmentId+'/'+(s.currentVersionId??'empty')||s.acquisitionBasis!=='OPERATOR_RECORDED_NOT_INVOICE_VERIFIED'||s.invoiceVerified!==false||s.depreciationCalculated!==false||s.journalPosted!==false||s.databaseCompletenessProven!==false||!Array.isArray(s.history)||!Array.isArray(s.sourceTimestampPins)||s.history.length!==e.versionCount||s.sourceTimestampPins.length!==s.history.length)return hold();
  seen.add(s.equipmentId);let previous=null,previousTime=null,selected=null,selectedTime=null;
  for(let i=0;i<s.history.length;i++){
   const v=s.history[i],p=s.sourceTimestampPins[i];
   if(!v||!p||!id(v.id)||versions.has(v.id)||v.version!==i+1||v.previousVersionId!==previous||p.id!==v.id||!instant(p.createdAtExact)||p.createdAtExact.slice(0,23)+'Z'!==v.createdAt||previousTime!==null&&p.createdAtExact<previousTime||!amount(v.acquisitionValueTHB)||!day(v.purchaseDate))return hold();
   versions.add(v.id);previous=v.id;previousTime=p.createdAtExact;if(p.createdAtExact<=scope.cutoff){selected=v;selectedTime=p.createdAtExact;}
  }
  const tip=s.history.at(-1)??null;
  if(previous!==s.currentVersionId||previousTime!==e.currentTimestamp||selectedTime!==e.cutoffTimestamp||JSON.stringify(tip)!==JSON.stringify(s.current)||(selected?.id??null)!==e.cutoffVersionId||(selected?.acquisitionValueTHB??null)!==e.cutoffAmount||(selected?.purchaseDate??null)!==e.cutoffPurchaseDate)return hold();
  if(!selected){noVersion++;continue;}
  if(selected.purchaseDate===null)missingPurchaseDate++;
  if(selected.acquisitionValueTHB===null){missingAmount++;continue;}
  const satang=BigInt(selected.acquisitionValueTHB.replace('.',''));total+=satang;
  if(satang===0n)zeroAmount++;else positiveAmount++;
 }
 if(seen.size!==expected.size||noVersion+missingAmount+zeroAmount+positiveAmount!==expected.size)return hold();
 return {state:'SYNTHETIC_ASSET_PERIOD_OBSERVATION_ONLY',assetCount:seen.size,noVersion,missingAmount,zeroAmount,positiveAmount,missingPurchaseDate,recordedAmountSatang:total.toString(),databaseCompletenessProven:false,recognitionAuthorized:false,depreciationCalculated:false,postingAuthorized:false,journalPosted:false};
}

function satang(value) {
  return typeof value === 'string' && amount(value) ? BigInt(value.replace('.', '')) : null;
}

function readDepreciationBasis(scope, census, snapshots, basis) {
  reconcileSyntheticAssetPeriod(scope, census, snapshots);
  return resolveDepreciationBasis(scope, census.find(row => row.equipmentId === basis?.equipmentId), basis);
}

function resolveDepreciationBasis(scope, expected, basis) {
  if (!expected?.cutoffVersionId || basis.companyId !== scope.companyId ||
      basis.sourceVersionId !== expected.cutoffVersionId || basis.sourceRecordedAt !== expected.cutoffTimestamp ||
      !id(basis.revisionId) || !id(basis.approvalReference) || !id(basis.methodReference) || basis.currencyCode !== 'THB' ||
      !basis.readyDate || !day(basis.readyDate) || !Number.isSafeInteger(basis.usefulLifeMonths) || basis.usefulLifeMonths < 1) return hold();
  const cost = satang(basis.costTHB);
  const residual = satang(basis.residualTHB);
  if (cost === null || residual === null || residual > cost) return hold();

  return { source: expected, depreciableSatang: cost - residual };
}

function openPeriod(companyId, period) {
  return !!period && id(period.id) && period.companyId === companyId && period.closedAt === null &&
    !!period.startDate && day(period.startDate) && !!period.endDate && day(period.endDate) &&
    period.startDate <= period.endDate;
}

function preparePeriod(context, basis, period, allocation) {
  if (!openPeriod(basis.companyId, period) || period.endDate < basis.readyDate) return hold();
  if (!allocation || allocation.basisRevisionId !== basis.revisionId || allocation.periodId !== period.id ||
      !id(allocation.approvalReference) || allocation.currencyCode !== basis.currencyCode) return hold();

  const allocated = satang(allocation.amountTHB);
  if (allocated === null || allocated > context.depreciableSatang) return hold();

  return {
    state: 'SYNTHETIC_DEPRECIATION_PERIOD_PROPOSAL_ONLY',
    sourceEventKey: JSON.stringify([basis.companyId, basis.equipmentId, basis.revisionId, period.id]),
    sourceVersionId: context.source.cutoffVersionId,
    sourceRecordedAt: context.source.cutoffTimestamp,
    basisApprovalReference: basis.approvalReference,
    allocationApprovalReference: allocation.approvalReference,
    allocatedSatang: allocated.toString(),
    recognitionAuthorized: false,
    depreciationCalculated: false,
    postingAuthorized: false,
    journalPosted: false,
  };
}

// Both entry points use supplied accounting evidence and the same recorded
// asset version. They never calculate individual depreciation amounts.
export function prepareSyntheticDepreciationPeriod(scope, census, snapshots, basis, period, allocation) {
  const context = readDepreciationBasis(scope, census, snapshots, basis);
  return preparePeriod(context, basis, period, allocation);
}

export function reconcileSyntheticDepreciationSeries(scope, census, snapshots, basis, entries) {
  const context = readDepreciationBasis(scope, census, snapshots, basis);
  if (!Array.isArray(entries) || entries.length === 0) return hold();

  const periodIds = new Set();
  const periods = [];
  let allocatedSatang = 0n;
  for (const entry of entries) {
    const proposal = preparePeriod(context, basis, entry?.period, entry?.allocation);
    const { id: periodId, startDate, endDate } = entry.period;
    if (periodIds.has(periodId)) return hold();
    periodIds.add(periodId);
    allocatedSatang += BigInt(proposal.allocatedSatang);
    if (allocatedSatang > context.depreciableSatang) return hold();
    periods.push({ periodId, startDate, endDate, proposal });
  }

  periods.sort((left, right) => left.startDate.localeCompare(right.startDate));
  for (let i = 1; i < periods.length; i++) {
    if (periods[i].startDate <= periods[i - 1].endDate) return hold();
  }

  return {
    state: 'SYNTHETIC_DEPRECIATION_SERIES_RECONCILED',
    periods,
    allocatedSatang: allocatedSatang.toString(),
    unallocatedSatang: (context.depreciableSatang - allocatedSatang).toString(),
    recognitionAuthorized: false,
    depreciationCalculated: false,
    postingAuthorized: false,
    journalPosted: false,
  };
}

// The caller supplies allocations only. Period state and dates come from
// the same canonical observation as the asset history.
export function prepareSyntheticDepreciationSeriesReview(evidence, basis, allocations) {
  if (!Array.isArray(evidence?.periods) || !Array.isArray(allocations) ||
      allocations.length !== evidence.periods.length || allocations.length > 100) return hold();
  const periodsById = new Map(evidence.periods.map(period => [period?.id, period]));
  const entries = allocations.map(allocation => ({ allocation, period: periodsById.get(allocation?.periodId) }));
  const series = reconcileSyntheticDepreciationSeries(evidence.scope, evidence.census, evidence.snapshots, basis, entries);
  const source = evidence.census.find(row => row.equipmentId === basis.equipmentId);
  const reviewPin = createHash('sha256').update(JSON.stringify([
    'ACC06_SYNTHETIC_DEPRECIATION_SERIES_REVIEW_V1', evidence.scope.cutoff,
    source.equipmentCode, source.cutoffAmount, source.cutoffPurchaseDate,
    basis.methodReference, basis.readyDate, basis.usefulLifeMonths, basis.costTHB, basis.residualTHB,
    series,
  ])).digest('hex');
  return { ...series, reviewPin };
}

export function verifySyntheticDepreciationSeriesReview(currentEvidence, basis, allocations, expectedReviewPin) {
  if (typeof expectedReviewPin !== 'string' || !/^[0-9a-f]{64}$/.test(expectedReviewPin)) return hold();
  const current = prepareSyntheticDepreciationSeriesReview(currentEvidence, basis, allocations);
  if (current.reviewPin !== expectedReviewPin) return hold();
  return {
    state: 'SYNTHETIC_DEPRECIATION_SERIES_REVIEW_VERIFIED',
    reviewPin: current.reviewPin,
    postingAuthorized: false,
    journalPosted: false,
  };
}

// Verify one supplied proposal or hold per asset observed in this Company
// and period. A held asset never receives an inferred zero allocation.
export function prepareSyntheticDepreciationBatchReview(evidence, decisions) {
  const censusReceipt = reconcileSyntheticAssetPeriod(evidence?.scope, evidence?.census, evidence?.snapshots);
  const selectedPeriod = evidence.periods?.[0];
  if (!Array.isArray(evidence.periods) || evidence.periods.length !== 1 ||
      !openPeriod(evidence.scope.companyId, selectedPeriod) ||
      !Array.isArray(decisions) || decisions.length !== censusReceipt.assetCount ||
      decisions.length === 0 || decisions.length > 100) return hold();

  const remaining = new Map(evidence.census.map(source => [source.equipmentId, source]));
  const reviewRows = [];
  let heldCount = 0;
  let allocatedSatang = 0n;
  for (const decision of decisions) {
    const source = remaining.get(decision?.equipmentId);
    if (!source || decision.sourceVersionId !== source.cutoffVersionId ||
        decision.sourceRecordedAt !== source.cutoffTimestamp) return hold();
    remaining.delete(source.equipmentId);

    const sourcePin = [source.equipmentId, source.equipmentCode, source.cutoffVersionId,
      source.cutoffTimestamp, source.cutoffAmount, source.cutoffPurchaseDate];
    if (decision.kind === 'HOLD') {
      if (!id(decision.reviewReference) || decision.basis !== undefined || decision.allocation !== undefined) return hold();
      heldCount++;
      reviewRows.push([sourcePin, decision.kind, decision.reviewReference]);
    } else {
      const { basis, allocation } = decision;
      if (decision.kind !== 'PROPOSE' || basis?.equipmentId !== source.equipmentId) return hold();
      const proposal = preparePeriod(resolveDepreciationBasis(evidence.scope, source, basis), basis, selectedPeriod, allocation);
      allocatedSatang += BigInt(proposal.allocatedSatang);
      reviewRows.push([sourcePin, decision.kind, proposal, basis.methodReference, basis.readyDate,
        basis.usefulLifeMonths, basis.costTHB, basis.residualTHB]);
    }
  }

  reviewRows.sort(([left], [right]) => left[0].localeCompare(right[0]));
  const reviewPin = createHash('sha256').update(JSON.stringify([
    'ACC06_SYNTHETIC_DEPRECIATION_BATCH_REVIEW_V1', evidence.scope.companyId, evidence.scope.cutoff,
    selectedPeriod.id, selectedPeriod.startDate, selectedPeriod.endDate, reviewRows,
  ])).digest('hex');
  return {
    state: 'SYNTHETIC_DEPRECIATION_BATCH_REVIEW_ONLY',
    assetCount: censusReceipt.assetCount,
    proposalCount: censusReceipt.assetCount - heldCount,
    heldCount,
    allocatedSatang: allocatedSatang.toString(),
    reviewPin,
    recognitionAuthorized: false,
    depreciationCalculated: false,
    postingAuthorized: false,
    journalPosted: false,
  };
}

export function verifySyntheticDepreciationBatchReview(currentEvidence, decisions, expectedReviewPin) {
  if (typeof expectedReviewPin !== 'string' || !/^[0-9a-f]{64}$/.test(expectedReviewPin)) return hold();
  const current = prepareSyntheticDepreciationBatchReview(currentEvidence, decisions);
  if (current.reviewPin !== expectedReviewPin) return hold();
  return current;
}

// Cross-check multiple already reconciled period batches against one supplied
// basis per asset. Independent period totals cannot spend that basis twice.
export function reconcileSyntheticDepreciationRegisterReview(evidence, periodDecisions, expectedPin) {
  return depreciationRegisterReview(evidence, periodDecisions, expectedPin, 2);
}

function depreciationRegisterReview(evidence, periodDecisions, expectedPin, minimumPeriods) {
  if (!Array.isArray(evidence?.periods) || evidence.periods.length < minimumPeriods || evidence.periods.length > 100 ||
      !Array.isArray(periodDecisions) || periodDecisions.length !== evidence.periods.length ||
      (expectedPin !== undefined && (typeof expectedPin !== 'string' || !/^[a-f0-9]{64}$/.test(expectedPin)))) return hold();
  if (evidence.periods.some(period => !openPeriod(evidence.scope?.companyId, period))) return hold();
  const periods = evidence.periods.toSorted((left, right) => left.startDate.localeCompare(right.startDate));
  if (periods.some((period, index) => index > 0 && period.startDate <= periods[index - 1].endDate)) return hold();
  const decisionsByPeriod = new Map(periodDecisions.map(item => [item?.periodId, item?.decisions]));
  if (decisionsByPeriod.size !== periods.length) return hold();

  const assetBalances = new Map();
  const batchPins = [];
  let proposals = 0;
  let holds = 0;
  let allocatedSatang = 0n;
  for (const period of periods) {
    const decisions = decisionsByPeriod.get(period.id);
    const batch = prepareSyntheticDepreciationBatchReview({ ...evidence, periods: [period] }, decisions);
    decisionsByPeriod.delete(period.id);
    batchPins.push(batch.reviewPin);
    proposals += batch.proposalCount;
    holds += batch.heldCount;
    allocatedSatang += BigInt(batch.allocatedSatang);

    for (const decision of decisions) {
      if (decision.kind === 'HOLD') continue;
      const { basis, allocation } = decision;
      const basisPin = JSON.stringify([basis.sourceVersionId, basis.sourceRecordedAt, basis.revisionId,
        basis.approvalReference, basis.methodReference, basis.readyDate, basis.usefulLifeMonths,
        basis.costTHB, basis.residualTHB]);
      const balance = assetBalances.get(basis.equipmentId) ?? {
        basisPin, remaining: satang(basis.costTHB) - satang(basis.residualTHB),
      };
      if (balance.basisPin !== basisPin) return hold();
      balance.remaining -= satang(allocation.amountTHB);
      if (balance.remaining < 0n) return hold();
      assetBalances.set(basis.equipmentId, balance);
    }
  }

  const reviewPin = createHash('sha256').update(JSON.stringify([
    'ACC06_SYNTHETIC_DEPRECIATION_REGISTER_REVIEW_V1', batchPins,
  ])).digest('hex');
  if (expectedPin !== undefined && expectedPin !== reviewPin) return hold();
  return {
    state: 'SYNTHETIC_DEPRECIATION_REGISTER_REVIEW_ONLY', periodCount: periods.length, assetCount: evidence.census.length,
    proposalCount: proposals, heldCount: holds, allocatedSatang: allocatedSatang.toString(), reviewPin,
    recognitionAuthorized: false, depreciationCalculated: false, postingAuthorized: false, journalPosted: false,
  };
}

function prepareAssetLedgerLines(companyId, periodDecisions, fixture, register) {
  if (!fixture || fixture.fixture !== 'DISPOSABLE_ASSET_LEDGER_REVIEW_ONLY' ||
      fixture.companyId !== companyId || !id(fixture.reviewReference) ||
      !Array.isArray(fixture.mappings) || fixture.mappings.length > 100) return hold();

  const mappings = new Map();
  for (const mapping of fixture.mappings) {
    if (!mapping || !id(mapping.equipmentId) || mappings.has(mapping.equipmentId) ||
        !id(mapping.revisionId) || !id(mapping.approvalReference) ||
        !id(mapping.expenseAccountId) || !id(mapping.accumulatedAccountId) ||
        mapping.expenseAccountId === mapping.accumulatedAccountId) return hold();
    mappings.set(mapping.equipmentId, mapping);
  }

  const usedMappings = new Set();
  const expected = new Map();
  let allocated = 0n;
  for (const { periodId, decisions } of periodDecisions) {
    for (const decision of decisions) {
      if (decision.kind === 'HOLD') continue;
      const mapping = mappings.get(decision.equipmentId);
      if (!mapping) return hold();
      usedMappings.add(decision.equipmentId);
      const amount = satang(decision.allocation.amountTHB);
      if (amount === null) return hold();
      allocated += amount;
      if (amount === 0n) continue;
      for (const [side, accountId] of [
        ['DEBIT', mapping.expenseAccountId], ['CREDIT', mapping.accumulatedAccountId],
      ]) {
        const key = JSON.stringify([periodId, decision.equipmentId, side]);
        if (expected.has(key)) return hold();
        expected.set(key, {
          periodId, equipmentId: decision.equipmentId, side, accountId,
          amountTHB: decision.allocation.amountTHB, basisRevisionId: decision.basis.revisionId,
          allocationApprovalReference: decision.allocation.approvalReference,
          mappingRevisionId: mapping.revisionId,
        });
      }
    }
  }
  if (usedMappings.size !== mappings.size || allocated.toString() !== register.allocatedSatang) return hold();
  const mappingPins = [...mappings.values()].map(mapping => [
    mapping.equipmentId, mapping.revisionId, mapping.approvalReference,
    mapping.expenseAccountId, mapping.accumulatedAccountId,
  ]).sort((a, b) => a[0].localeCompare(b[0]));
  return { expected, mappingPins, allocated };
}

function reconcileAssetLedgerLines(expected, allocated, suppliedLines) {
  if (!Array.isArray(suppliedLines) || suppliedLines.length !== expected.size) return hold();
  const lines = [];
  let debit = 0n;
  let credit = 0n;
  for (const line of suppliedLines) {
    if (!line) return hold();
    const key = JSON.stringify([line.periodId, line.equipmentId, line.side]);
    const want = expected.get(key);
    if (!want || line.amountTHB !== want.amountTHB || line.accountId !== want.accountId ||
        line.basisRevisionId !== want.basisRevisionId ||
        line.allocationApprovalReference !== want.allocationApprovalReference ||
        line.mappingRevisionId !== want.mappingRevisionId) return hold();
    expected.delete(key);
    const amount = satang(want.amountTHB);
    if (line.side === 'DEBIT') debit += amount;
    else credit += amount;
    lines.push([key, line.accountId, amount.toString(), line.basisRevisionId,
      line.allocationApprovalReference, line.mappingRevisionId]);
  }
  if (expected.size !== 0 || debit !== allocated || credit !== allocated) return hold();

  lines.sort((a, b) => a[0].localeCompare(b[0]));
  return { lines, debitSatang: debit.toString(), creditSatang: credit.toString() };
}

/** Fixture-only independent ledger evidence; no account inference or posting. */
export function reconcileSyntheticDepreciationLedgerReview(evidence, periodDecisions, fixture, expectedPin) {
  return syntheticDepreciationLedgerReview(evidence, periodDecisions, fixture, expectedPin, false);
}

function syntheticDepreciationLedgerReview(evidence, periodDecisions, fixture, expectedPin, prepareDraft, minimumPeriods = 2) {
  if (expectedPin !== undefined && (typeof expectedPin !== 'string' || !/^[a-f0-9]{64}$/.test(expectedPin))) return hold();
  const register = depreciationRegisterReview(evidence, periodDecisions, undefined, minimumPeriods);
  const { expected, mappingPins, allocated } = prepareAssetLedgerLines(evidence.scope.companyId, periodDecisions, fixture, register);
  const suppliedLines = prepareDraft
    ? [...expected.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, line]) => line)
    : fixture.lines;
  const result = reconcileAssetLedgerLines(expected, allocated, suppliedLines);
  const reviewPin = createHash('sha256').update(JSON.stringify([
    'ACC06_SYNTHETIC_DEPRECIATION_LEDGER_REVIEW_V1', register.reviewPin,
    fixture.reviewReference, mappingPins, result.lines,
  ])).digest('hex');
  if (expectedPin !== undefined && reviewPin !== expectedPin) return hold();
  return {
    state: 'SYNTHETIC_DEPRECIATION_LEDGER_REVIEW_ONLY',
    periodCount: register.periodCount, assetCount: register.assetCount,
    lineCount: result.lines.length, debitSatang: result.debitSatang,
    creditSatang: result.creditSatang, reviewPin,
    recognitionAuthorized: false, depreciationCalculated: false,
    postingAuthorized: false, journalPosted: false,
    ...(prepareDraft ? { lines: suppliedLines } : {}),
  };
}

/** Bind the disposable ledger review to selected rule revisions and active accounts
 * read by the guarded native adapter in the same transaction as asset evidence.
 * The supplied mapping approval remains fixture evidence, not an authority grant.
 */
export function reconcileCanonicalSyntheticDepreciationLedgerReview(evidence, periodDecisions, fixture, expectedPin) {
  return canonicalSyntheticDepreciationLedger(evidence, periodDecisions, fixture, expectedPin, false);
}

/** Prepare an unposted journal draft from the selected disposable rules and allocations. */
export function prepareCanonicalSyntheticDepreciationJournalDraft(evidence, periodDecisions, fixture) {
  if (!fixture || Object.hasOwn(fixture, 'lines')) return hold();
  return canonicalSyntheticDepreciationLedger(evidence, periodDecisions, fixture, undefined, true);
}

function canonicalSyntheticDepreciationLedger(evidence, periodDecisions, fixture, expectedPin, prepareDraft) {
  const source = evidence?.ledgerSource;
  if (!source || source.companyId !== evidence.scope?.companyId ||
      !Array.isArray(source.rules) || source.rules.length < 1 || source.rules.length > 100 ||
      !Array.isArray(source.accounts) || source.accounts.length < 2 || source.accounts.length > 200 ||
      !Array.isArray(fixture?.mappings) ||
      (expectedPin !== undefined && (typeof expectedPin !== 'string' || !/^[a-f0-9]{64}$/.test(expectedPin)))) return hold();
  const rules = new Map();
  const accounts = new Map();
  for (const account of source.accounts) {
    if (!account || !id(account.id) || accounts.has(account.id) ||
        !/^SYN-[A-Z0-9-]+$/.test(account.code) || !id(account.accountType)) return hold();
    accounts.set(account.id, account);
  }
  const requiredAccounts = new Set();
  for (const rule of source.rules) {
    if (!rule || !id(rule.id) || rules.has(rule.id) ||
        !/^SYNTHETIC(?:-[A-Z0-9-]+)?$/.test(rule.ruleCode) ||
        !Number.isSafeInteger(rule.version) || rule.version < 1 ||
        !accounts.has(rule.expenseAccountId) || !accounts.has(rule.accumulatedAccountId) ||
        rule.expenseAccountId === rule.accumulatedAccountId) return hold();
    rules.set(rule.id, rule);
    requiredAccounts.add(rule.expenseAccountId);
    requiredAccounts.add(rule.accumulatedAccountId);
  }
  if (requiredAccounts.size !== accounts.size) return hold();
  const usedRules = new Set();
  for (const mapping of fixture.mappings) {
    const rule = rules.get(mapping?.revisionId);
    if (!rule || mapping.expenseAccountId !== rule.expenseAccountId ||
        mapping.accumulatedAccountId !== rule.accumulatedAccountId) return hold();
    usedRules.add(rule.id);
  }
  if (usedRules.size !== rules.size) return hold();
  const ledger = syntheticDepreciationLedgerReview(evidence, periodDecisions, fixture, undefined, prepareDraft, 1);
  const rulePins = [...rules.values()].map(rule => [
    rule.id, rule.ruleCode, rule.version, rule.expenseAccountId, rule.accumulatedAccountId,
  ]).sort((a,b) => a[0].localeCompare(b[0]));
  const accountPins = [...accounts.values()].map(account => [
    account.id, account.code, account.accountType,
  ]).sort((a,b) => a[0].localeCompare(b[0]));
  const reviewPin = createHash('sha256').update(JSON.stringify([
    'ACC06_CANONICAL_SYNTHETIC_DEPRECIATION_LEDGER_REVIEW_V1', source.companyId,
    ledger.reviewPin, rulePins, accountPins,
  ])).digest('hex');
  if (expectedPin !== undefined && expectedPin !== reviewPin) return hold();
  const state = prepareDraft
    ? 'SYNTHETIC_DEPRECIATION_JOURNAL_DRAFT_ONLY'
    : 'SYNTHETIC_DEPRECIATION_LEDGER_CANONICAL_REVIEW_ONLY';
  return { ...ledger, state, reviewPin };
}

/** Independently supplied gross account movements and remaining supplied asset
 * basis. This reconciles a selected, unposted fixture only, not a trial balance
 * or a depreciation calculation. Held assets acquire no inferred basis. */
export function reconcileCanonicalSyntheticDepreciationControls(evidence, periodDecisions, fixture, control, expectedPin) {
  const review = reconcileCanonicalSyntheticDepreciationLedgerReview(evidence, periodDecisions, fixture);
  if (control?.fixture !== 'DISPOSABLE_DEPRECIATION_CONTROL_ONLY' ||
      control.companyId !== evidence.scope.companyId || !Array.isArray(control.accountRows) ||
      control.accountRows.length > review.lineCount || !Array.isArray(control.assetRows) ||
      control.assetRows.length > review.assetCount ||
      (expectedPin !== undefined && (typeof expectedPin !== 'string' || !/^[a-f0-9]{64}$/.test(expectedPin)))) return hold();

  const accounts = new Map();
  const accountKey = row => JSON.stringify([row.periodId, row.accountId]);
  for (const line of fixture.lines) {
    const identity = accountKey(line);
    const group = accounts.get(identity) ?? { lineCount: 0, debit: 0n, credit: 0n };
    group.lineCount++;
    if (line.side === 'DEBIT') group.debit += satang(line.amountTHB);
    else group.credit += satang(line.amountTHB);
    accounts.set(identity, group);
  }
  const assets = new Map();
  for (const entry of periodDecisions) {
    for (const decision of entry.decisions) {
      if (decision.kind === 'HOLD') continue;
      const basis = satang(decision.basis.costTHB) - satang(decision.basis.residualTHB);
      const group = assets.get(decision.equipmentId) ?? { basisRevisionId: decision.basis.revisionId, basis, allocated: 0n };
      // The register review has proved a consistent basis across periods.
      group.allocated += satang(decision.allocation.amountTHB);
      assets.set(decision.equipmentId, group);
    }
  }
  if (control.accountRows.length !== accounts.size || control.assetRows.length !== assets.size) return hold();
  const accountPins = [], assetPins = [];
  for (const row of control.accountRows) {
    if (!row) return hold();
    const identity = accountKey(row);
    const group = accounts.get(identity);
    if (!group || row.lineCount !== group.lineCount || row.debitSatang !== group.debit.toString() ||
        row.creditSatang !== group.credit.toString()) return hold();
    accounts.delete(identity);
    accountPins.push([identity, row.lineCount, row.debitSatang, row.creditSatang]);
  }
  for (const row of control.assetRows) {
    const group = assets.get(row?.equipmentId);
    if (!group || row.basisRevisionId !== group.basisRevisionId || row.basisSatang !== group.basis.toString() ||
        row.allocatedSatang !== group.allocated.toString() ||
        row.remainingSatang !== (group.basis - group.allocated).toString()) return hold();
    assets.delete(row.equipmentId);
    assetPins.push([row.equipmentId, row.basisRevisionId, row.basisSatang, row.allocatedSatang, row.remainingSatang]);
  }
  if (accounts.size !== 0 || assets.size !== 0) return hold();
  accountPins.sort((a,b) => a[0].localeCompare(b[0]));
  assetPins.sort((a,b) => a[0].localeCompare(b[0]));
  const reviewPin = createHash('sha256').update(JSON.stringify([
    'ACC06_SYNTHETIC_DEPRECIATION_CONTROL_V1', review.reviewPin, accountPins, assetPins,
  ])).digest('hex');
  if (expectedPin !== undefined && expectedPin !== reviewPin) return hold();
  return {
    ...review,
    state: 'SYNTHETIC_DEPRECIATION_CONTROLS_MATCHED',
    accountControlCount: accountPins.length,
    assetControlCount: assetPins.length,
    ledgerReviewPin: review.reviewPin,
    reviewPin,
  };
}
