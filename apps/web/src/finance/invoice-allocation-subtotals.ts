export const allocationStates = ['APPROVED','SUBMITTED','DRAFT','REJECTED','CANCELLED'] as const;
type AllocationState = typeof allocationStates[number];
type AllocationRow = {allocationId:string;paymentId:string;paymentNumber:string;state:string;allocatedAmount:string};
/** Summarize the selected allocation evidence, never combine pending or historical with approved amounts. */
export function summarizeAllocationEvidence(rows:readonly AllocationRow[]) {
 const seen=new Set<string>(),payments=new Map<string,string>();
 const totals=new Map<AllocationState,{amount:bigint;count:number;paymentIds:Set<string>}>();
 for(const row of rows){
  const state=allocationStates.find(value=>value===row.state);
  if(!state||!row.allocationId||seen.has(row.allocationId)||!row.paymentId||!row.paymentNumber||typeof row.allocatedAmount!=='string'||!/^(0|[1-9]\d{0,15})\.\d{2}$/.test(row.allocatedAmount))return null;
  const amount=BigInt(row.allocatedAmount.replace('.',''));
  if(amount<=0n)return null;
  const identity=JSON.stringify([row.paymentNumber,state]);
  if(payments.has(row.paymentId)&&payments.get(row.paymentId)!==identity)return null;
  seen.add(row.allocationId);payments.set(row.paymentId,identity);
  const current=totals.get(state)??{amount:0n,count:0,paymentIds:new Set<string>()};
  current.amount+=amount;current.count++;current.paymentIds.add(row.paymentId);totals.set(state,current);
 }
 return allocationStates.flatMap(state=>{
  const t=totals.get(state);if(!t)return [];
  return [{state,allocationCount:t.count,paymentCount:t.paymentIds.size,amount:`${t.amount/100n}.${(t.amount%100n).toString().padStart(2,'0')}`}];
 });
}
