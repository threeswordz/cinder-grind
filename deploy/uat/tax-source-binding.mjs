// Test-only binding of explicitly selected canonical observations to synthetic tax facts.
// Recorded amount/date are independent pins, NOT tax base, tax point or settlement.
import {projectSyntheticTaxEvidence} from './tax-evidence.mjs';
const hold=()=>{throw Error('ACC05_SYNTHETIC_SOURCE_BINDING_HOLD');};
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);
const revision=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const day=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const amount=x=>typeof x==='string'&&/^(0|[1-9]\d{0,15})\.\d{2}$/.test(x)&&x!=='0.00';
const kinds={INPUT_VAT:['SUPPLIER_INVOICE',null],OUTPUT_VAT:['CLIENT_INVOICE',null],WHT_OUT:['PAYMENT','OUTBOUND'],WHT_IN:['PAYMENT','INBOUND']};
const key=x=>JSON.stringify([x.companyId,x.sourceKind,x.sourceId]);
const flags=['taxPointEstablished','taxBaseEstablished','taxDocumentVerified','settlementVerified','postingAuthorized','filingAuthorized'];
export function projectBoundSyntheticTaxEvidence(scope,rules,observations,facts){
 if(process.env.NODE_ENV!=='test'||scope?.fixture!=='DISPOSABLE_TAX_EVIDENCE_ONLY'||!uuid(scope.companyId)||!Array.isArray(observations)||!Array.isArray(facts)||observations.length>1000||facts.length>1000)return hold();
 const sources=new Map(),used=new Set();
 for(const s of observations){
  if(!s||s.companyId!==scope.companyId||!uuid(s.projectId)||!uuid(s.sourceId)||!revision(s.sourceRevisionId)||s.sourceState!=='APPROVED'||s.currencyCode!=='THB'||s.sourceApprovalCorroborated!==true||!flags.every(k=>s[k]===false)||!amount(s.recordedAmount)||!day(s.recordedDate)||!Object.values(kinds).some(([kind,direction])=>s.sourceKind===kind&&s.direction===direction)||sources.has(key(s)))return hold();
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
