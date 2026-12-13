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
  if(!s||f.companyId!==scope.companyId||f.projectId!==s.projectId||f.sourceRevisionId!==s.sourceRevisionId||f.sourceKind!==kind||s.direction!==direction||f.sourceState!==s.sourceState||f.currencyCode!==s.currencyCode||f.expectedRecordedAmount!==s.recordedAmount||f.expectedRecordedDate!==s.recordedDate||f.expectedDirection!==s.direction)return hold();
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
  ]));
  const ruleRows = sortedEvidenceRows(rules.map(rule => [
    rule.id, rule.component, rule.sourceKind, rule.version, rule.from, rule.to,
  ]));
  const factRows = sortedEvidenceRows(facts.map(fact => [
    fact.sourceKind, fact.sourceId, fact.sourceRevisionId, fact.component, fact.ruleId,
    fact.documentEvidenceId, fact.fixtureDate, fact.base, fact.componentAmount, fact.gross, fact.net,
  ]));
  const reviewPin = createHash('sha256').update(JSON.stringify([
    'ACC05_SYNTHETIC_TAX_REVIEW_V1', scope.companyId, sourceRows, ruleRows, factRows,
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
