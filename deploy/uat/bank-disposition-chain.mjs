// Technical ordering of immutable synthetic correction receipts. No actual bank
// disposition, reconciliation acceptance, posting or close authorization.
const sha=/^[a-f0-9]{64}$/;
const validPin=v=>typeof v==='string'&&sha.test(v);
const fail=()=>{throw Error('BANK_DISPOSITION_CHAIN_INVALID');};
// A mapped receipt must preserve original statement pins, not merely normalized rows.
export function dispositionIdentity(r, mode='normalized'){
 if(mode!=='normalized'&&mode!=='mapped')return fail();
 if(r?.actualReconciliation!==false||r.postingAuthorized!==false||r.closeAuthorized!==false||r.productionAuthorized!==false||r.writeCount!==0)return fail();
 const correction=mode==='mapped'?r.correction:r;
 if(correction?.status!=='SYNTHETIC_CORRECTION_EVIDENCE'||!Array.isArray(correction.newExactCandidates)||!correction.newExactCandidates.length||!validPin(correction.beforeFingerprint)||!validPin(correction.afterFingerprint)||correction.beforeFingerprint===correction.afterFingerprint)return fail();
 if(mode==='normalized')return {beforePin:correction.beforeFingerprint,afterPin:correction.afterFingerprint,correction};
 const beforePin=r.statementEvidence?.before?.statementFingerprint,afterPin=r.statementEvidence?.after?.statementFingerprint;
 if(r.status!=='SYNTHETIC_MAPPED_CORRECTION_EVIDENCE'||!validPin(r.evidenceFingerprint)||!validPin(beforePin)||!validPin(afterPin)||beforePin===afterPin||!validPin(r.statementEvidence?.before?.csvFingerprint)||!validPin(r.statementEvidence?.after?.csvFingerprint)||correction.actualReconciliation!==false||correction.postingAuthorized!==false||correction.closeAuthorized!==false||correction.productionAuthorized!==false||correction.writeCount!==0)return fail();
 return {beforePin,afterPin,correction};
}
export function projectDispositionChains(receipts,mode='normalized'){
 if(mode!=='normalized'&&mode!=='mapped')return fail();
 if(!Array.isArray(receipts)||receipts.length>10000)return fail();
 const byBefore=new Map(),byAfter=new Map(),ids=new Set(),mappedBySource=new Map();
 for(const row of receipts){
  const r=row?.evidence, identity=dispositionIdentity(r,mode);
  if(!row||typeof row.operationId!=='string'||!row.operationId||ids.has(row.operationId)||typeof row.beforePin!=='string'||typeof row.afterPin!=='string'||row.beforePin!==identity.beforePin||row.afterPin!==identity.afterPin||byBefore.has(row.beforePin)||byAfter.has(row.afterPin))return fail();
  if(mode==='mapped'){
   // Same normalized observation with different exact CSV/balance custody cannot
   // silently become a separate root and double-count the unresolved position.
   for(const [source,pin] of [[identity.correction.beforeFingerprint,row.beforePin],[identity.correction.afterFingerprint,row.afterPin]]){
    if(mappedBySource.has(source)&&mappedBySource.get(source)!==pin)return fail();
    mappedBySource.set(source,pin);
   }
  }
  ids.add(row.operationId);byBefore.set(row.beforePin,row);byAfter.set(row.afterPin,row);
 }
 const chains=[],seen=new Set();
 for(const root of [...byBefore.keys()].filter(k=>!byAfter.has(k)).sort()){
  const steps=[];let tip=root;
  while(byBefore.has(tip)){
   const row=byBefore.get(tip);
   if(seen.has(row.operationId))return fail();
   seen.add(row.operationId);
   steps.push({operationId:row.operationId,beforePin:row.beforePin,afterPin:row.afterPin});
   tip=row.afterPin;
  }
  chains.push({rootPin:root,tipPin:tip,steps});
 }
 // With unique predecessor/successor edges, every unvisited row lies in a cycle.
 if(seen.size!==receipts.length)return fail();
 return {chains,receiptCount:seen.size,syntheticOnly:true,actualReconciliation:false,closeAuthorized:false};
}
