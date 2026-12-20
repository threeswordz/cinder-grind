// Test-only binding of explicitly selected canonical observations to synthetic tax facts.
// Recorded amount/date are independent pins, NOT tax base, tax point or settlement.
import { createHash } from 'node:crypto';
import {projectSyntheticTaxEvidence} from './tax-evidence.mjs';
const hold=()=>{throw Error('ACC05_SYNTHETIC_SOURCE_BINDING_HOLD');};
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);
const revision=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const day=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const amount=x=>typeof x==='string'&&/^(0|[1-9]\d{0,15})\.\d{2}$/.test(x)&&x!=='0.00';
const kinds={INPUT_VAT:['SUPPLIER_INVOICE',null],OUTPUT_VAT:['CLIENT_INVOICE',null],WHT_OUT:['PAYMENT','OUTBOUND'],WHT_IN:['PAYMENT','INBOUND']};
const key=x=>JSON.stringify([x.companyId,x.sourceKind,x.sourceId]);
const flags=['taxPointEstablished','taxBaseEstablished','taxDocumentVerified','settlementVerified','postingAuthorized','filingAuthorized'];
// An allocation pin documents observed membership, not a tax base or bank
// settlement. Unallocated payments are held by this selected fixture path.
function exactPaymentAllocation(s,f){
 const e=s.paymentAllocationEvidence;
 if(s.sourceKind!=='PAYMENT')return e===undefined&&f.expectedPaymentAllocationPin===undefined;
 return !!e&&revision(e.pin)&&Number.isSafeInteger(e.allocationCount)&&e.allocationCount>0&&e.allocationCount<=1000&&
  e.recordedAllocatedAmount===s.recordedAmount&&e.recordedUnallocatedAmount==='0.00'&&e.settlementVerified===false&&
  f.expectedPaymentAllocationPin===e.pin;
}
function sourceCorroborated(source){
 if(source.sourceState==='APPROVED')return source.sourceApprovalCorroborated===true&&source.sourceIssuanceCorroborated!==true;
 return source.sourceState==='ISSUED'&&source.sourceKind==='CLIENT_INVOICE'&&source.direction===null&&
  source.sourceApprovalCorroborated===false&&source.sourceIssuanceCorroborated===true;
}
export function projectBoundSyntheticTaxEvidence(scope,rules,observations,facts){
 if(process.env.NODE_ENV!=='test'||scope?.fixture!=='DISPOSABLE_TAX_EVIDENCE_ONLY'||!uuid(scope.companyId)||!Array.isArray(observations)||!Array.isArray(facts)||observations.length>1000||facts.length>1000)return hold();
 const sources=new Map(),used=new Set();
 for(const s of observations){
  if(!s||s.companyId!==scope.companyId||!uuid(s.projectId)||!uuid(s.sourceId)||!revision(s.sourceRevisionId)||s.currencyCode!=='THB'||!sourceCorroborated(s)||!flags.every(k=>s[k]===false)||!amount(s.recordedAmount)||!day(s.recordedDate)||!Object.values(kinds).some(([kind,direction])=>s.sourceKind===kind&&s.direction===direction)||sources.has(key(s)))return hold();
  sources.set(key(s),s);
 }
 for(const f of facts){
  if(!f||!Object.hasOwn(kinds,f.component))return hold();
  const s=sources.get(key(f)),[kind,direction]=kinds[f.component];
  if(!s||f.companyId!==scope.companyId||f.projectId!==s.projectId||f.sourceRevisionId!==s.sourceRevisionId||f.sourceKind!==kind||s.direction!==direction||f.sourceState!==s.sourceState||f.currencyCode!==s.currencyCode||f.expectedRecordedAmount!==s.recordedAmount||f.expectedRecordedDate!==s.recordedDate||f.expectedDirection!==s.direction||!exactPaymentAllocation(s,f))return hold();
  used.add(key(s));
 }
 if(used.size!==sources.size)return hold();
 const projected=projectSyntheticTaxEvidence(scope,rules,facts);
 return {...projected,selectedSourceCount:sources.size,selectedSourceBinding:'MATCHED_SUPPLIED_OBSERVATIONS_ONLY',databaseCompletenessProven:false,taxBaseEstablished:false,taxDocumentVerified:false,settlementVerified:false};
}

function sortedEvidenceRows(rows) {
  return [...new Set(rows.map(row => JSON.stringify(row)))].sort();
}

export function prepareSyntheticTaxEvidenceReview(scope, rules, observations, facts) {
  const projection = projectBoundSyntheticTaxEvidence(scope, rules, observations, facts);
  if (projection.selectedSourceCount === 0) return hold();
  const sourceRows = sortedEvidenceRows(observations.map(source => [
    source.projectId, source.sourceKind, source.sourceId, source.sourceRevisionId,
    source.recordedDate, source.recordedAmount, source.direction,
    ...(source.sourceState==='ISSUED'?['ISSUED']:[]),
    ...(source.sourceKind==='PAYMENT'?[source.paymentAllocationEvidence.pin,source.paymentAllocationEvidence.allocationCount]:[]),
  ]));
  const ruleRows = sortedEvidenceRows(rules.map(rule => [
    rule.id, rule.component, rule.sourceKind, rule.version, rule.from, rule.to,
  ]));
  const factRows = sortedEvidenceRows(facts.map(fact => [
    fact.sourceKind, fact.sourceId, fact.sourceRevisionId, fact.component, fact.ruleId,
    fact.documentEvidenceId, fact.fixtureDate, fact.base, fact.componentAmount, fact.gross, fact.net,
    ...(fact.sourceKind==='PAYMENT'?[fact.expectedPaymentAllocationPin]:[]),
  ]));
  const reviewPin = createHash('sha256').update(JSON.stringify([
    'ACC05_SYNTHETIC_TAX_REVIEW_V2', scope.companyId, sourceRows, ruleRows, factRows,
  ])).digest('hex');
  return { ...projection, reviewPin };
}

// Callers must supply a fresh canonical source set under current authority.
export function verifySyntheticTaxEvidenceReview(scope, rules, currentObservations, facts, expectedReviewPin) {
  if (!revision(expectedReviewPin)) return hold();
  const current = prepareSyntheticTaxEvidenceReview(scope, rules, currentObservations, facts);
  if (current.reviewPin !== expectedReviewPin) return hold();
  return {
    state: 'SYNTHETIC_TAX_EVIDENCE_REVIEW_VERIFIED',
    reviewPin: current.reviewPin,
    selectedSourceCount: current.selectedSourceCount,
    postingAuthorized: false,
    filingAuthorized: false,
    certificateIssued: false,
  };
}

/** Match an independently supplied disposable ledger extract to the reviewed tax facts. */
export function reconcileSyntheticTaxLedgerEvidence(scope, rules, observations, facts, ledger, expectedPin) {
  const review = prepareSyntheticTaxEvidenceReview(scope, rules, observations, facts);
  if (ledger?.fixture !== 'DISPOSABLE_TAX_LEDGER_ONLY' || ledger.companyId !== scope.companyId ||
      !Array.isArray(ledger.lines) || ledger.lines.length !== review.uniqueCount ||
      (expectedPin !== undefined && !revision(expectedPin))) return hold();

  const lineKey = row => JSON.stringify([row.sourceKind, row.sourceId, row.component]);
  // The tax projection rejects conflicting versions and considers exact repeats once.
  const remaining = new Map(facts.map(fact => [lineKey(fact), fact]));
  const entryIds = new Set();
  const matchedLines = [];
  for (const line of ledger.lines) {
    if (!line || line.companyId !== scope.companyId || !uuid(line.entryId) || entryIds.has(line.entryId)) return hold();
    const identity = lineKey(line);
    const fact = remaining.get(identity);
    if (!fact || line.projectId !== fact.projectId || line.sourceRevisionId !== fact.sourceRevisionId ||
        line.ruleId !== fact.ruleId || line.documentEvidenceId !== fact.documentEvidenceId ||
        line.currencyCode !== fact.currencyCode || line.componentAmount !== fact.componentAmount) return hold();
    entryIds.add(line.entryId);
    remaining.delete(identity);
    matchedLines.push([identity, line.entryId, line.projectId, line.sourceRevisionId,
      line.ruleId, line.documentEvidenceId, line.componentAmount]);
  }
  if (remaining.size !== 0) return hold();

  const reviewPin = createHash('sha256').update(JSON.stringify([
    'ACC05_SYNTHETIC_TAX_LEDGER_REVIEW_V1', review.reviewPin, sortedEvidenceRows(matchedLines),
  ])).digest('hex');
  if (expectedPin !== undefined && reviewPin !== expectedPin) return hold();
  return {
    ...review,
    state: 'SYNTHETIC_TAX_LEDGER_EVIDENCE_MATCHED',
    matchedLineCount: matchedLines.length,
    taxEvidenceReviewPin: review.reviewPin,
    reviewPin,
  };
}

/** Reconcile an independent, disposable control extract for the explicitly
 * selected ledger. The fixture month is not a statutory tax or filing period. */
export function reconcileSyntheticTaxPeriodControls(scope, rules, observations, facts, ledger, control, expectedPin) {
  const matched = reconcileSyntheticTaxLedgerEvidence(scope, rules, observations, facts, ledger);
  if (control?.fixture !== 'DISPOSABLE_TAX_PERIOD_CONTROL_ONLY' || control.companyId !== scope.companyId ||
      !Array.isArray(control.rows) || control.rows.length > matched.uniqueCount ||
      (expectedPin !== undefined && !revision(expectedPin))) return hold();

  const groupKey = row => JSON.stringify([row.fixtureMonth, row.projectId, row.component]);
  const groups = new Map();
  // Upstream reconciliation has already denied conflicting revisions and
  // checked the exact amounts. Only the identical replay is deduplicated.
  const unique = new Map(facts.map(f => [JSON.stringify([f.sourceKind, f.sourceId, f.component]), f]));
  if (unique.size !== matched.uniqueCount) return hold();
  for (const fact of unique.values()) {
    const identity = groupKey({ fixtureMonth: fact.fixtureDate.slice(0, 7), projectId: fact.projectId, component: fact.component });
    const group = groups.get(identity) ?? { count: 0, base: 0n, component: 0n, gross: 0n };
    group.count++;
    group.base += BigInt(fact.base.replace('.', ''));
    group.component += BigInt(fact.componentAmount.replace('.', ''));
    group.gross += BigInt(fact.gross.replace('.', ''));
    groups.set(identity, group);
  }
  if (control.rows.length !== groups.size) return hold();
  const controlPins = [];
  for (const row of control.rows) {
    if (!row) return hold();
    const identity = groupKey(row);
    const group = groups.get(identity);
    if (!group || row.count !== group.count || row.baseSatang !== group.base.toString() ||
        row.componentSatang !== group.component.toString() || row.grossSatang !== group.gross.toString()) return hold();
    groups.delete(identity);
    controlPins.push([identity, row.count, row.baseSatang, row.componentSatang, row.grossSatang]);
  }
  if (groups.size !== 0) return hold();
  const reviewPin = createHash('sha256').update(JSON.stringify([
    'ACC05_SYNTHETIC_TAX_PERIOD_CONTROL_V1', matched.reviewPin, sortedEvidenceRows(controlPins),
  ])).digest('hex');
  if (expectedPin !== undefined && expectedPin !== reviewPin) return hold();
  return {
    ...matched,
    state: 'SYNTHETIC_TAX_PERIOD_CONTROLS_MATCHED',
    controlCount: controlPins.length,
    ledgerReviewPin: matched.reviewPin,
    reviewPin,
  };
}
