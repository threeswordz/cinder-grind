// Technical ordering of immutable synthetic correction receipts. No actual bank
// disposition, reconciliation acceptance, posting or close authorization.
const sha=/^[a-f0-9]{64}$/;
const fail=()=>{throw Error('BANK_DISPOSITION_CHAIN_INVALID');};
export function projectDispositionChains(receipts){
 if(!Array.isArray(receipts)||receipts.length>10000)return fail();
 const byBefore=new Map(),byAfter=new Map(),ids=new Set();
 for(const row of receipts){
  const r=row?.evidence;
  if(!row||typeof row.operationId!=='string'||!row.operationId||ids.has(row.operationId)||typeof row.beforePin!=='string'||typeof row.afterPin!=='string'||!sha.test(row.beforePin)||!sha.test(row.afterPin)||row.beforePin===row.afterPin||byBefore.has(row.beforePin)||byAfter.has(row.afterPin)||r?.status!=='SYNTHETIC_CORRECTION_EVIDENCE'||r.beforeFingerprint!==row.beforePin||r.afterFingerprint!==row.afterPin||r.actualReconciliation!==false||r.postingAuthorized!==false||r.closeAuthorized!==false||r.productionAuthorized!==false||r.writeCount!==0||!Array.isArray(r.newExactCandidates)||!r.newExactCandidates.length)return fail();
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
