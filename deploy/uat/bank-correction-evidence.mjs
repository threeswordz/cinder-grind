// Synthetic comparison only. A corrected source is not a posted reconciliation.
const flags={writeCount:0,actualReconciliation:false,postingAuthorized:false,closeAuthorized:false,productionAuthorized:false};
const hold=code=>({status:'HOLD',issues:[{code}],...flags});
const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>{const d=Object.getOwnPropertyDescriptor(v,k);return d?.enumerable&&Object.hasOwn(d,'value');});
// The caller provides two independently computed reconciliation receipts and the
// original source envelopes. This seam is called only by the synthetic wrapper.
export function compareCorrectedEvidence(before, after, prior, revised, pins) {
 if(prior.status==='HOLD'||revised.status==='HOLD')return hold('SOURCE_INVALID');
 if(!shape(pins,['before','after'])||pins.before!==prior.sourceFingerprint||pins.after!==revised.sourceFingerprint)return hold('SOURCE_PIN_MISMATCH');
 for(const k of ['companyCode','accountCode','currency','fromDate','toDate'])if(before[k]!==after[k])return hold('SCOPE_CHANGED');
 // Bounded reference-only corrections: no disappearance, insertion, amount,
 // state, direction, or date change is treated as exception resolution.
 const referenceChanges=[];
 for(const side of ['bank','payments']){
  const next=new Map(after[side].map((r,i)=>[r.id,{r,i:i+1}]));
  if(next.size!==before[side].length)return hold('POPULATION_CHANGED');
  for(const [i,row] of before[side].entries()){
   const match=next.get(row.id);if(!match)return hold('POPULATION_CHANGED');
   if(Object.keys(row).some(k=>k!=='reference'&&row[k]!==match.r[k]))return hold('NON_REFERENCE_CHANGE');
   if(row.reference!==match.r.reference)referenceChanges.push({side,beforeRow:i+1,afterRow:match.i});
  }
 }
 const priorMatches=new Set(prior.matches.map(m=>JSON.stringify([before.bank[m.bankRow-1].id,before.payments[m.paymentRow-1].id])));
 const revisedMatches=new Set(revised.matches.map(m=>JSON.stringify([after.bank[m.bankRow-1].id,after.payments[m.paymentRow-1].id])));
 for(const key of priorMatches)if(!revisedMatches.has(key))return hold('PRIOR_MATCH_CHANGED');
 const candidates=revised.matches.filter(m=>!priorMatches.has(JSON.stringify([after.bank[m.bankRow-1].id,after.payments[m.paymentRow-1].id])));
 return {status:'SYNTHETIC_CORRECTION_EVIDENCE',beforeFingerprint:prior.sourceFingerprint,afterFingerprint:revised.sourceFingerprint,referenceChanges,newExactCandidates:candidates,remainingExceptions:{bank:revised.bankUnresolved,payments:revised.paymentUnresolved},remainingTotals:{bank:revised.totals.unresolvedBank,payments:revised.totals.unresolvedPayments},...flags};
}
