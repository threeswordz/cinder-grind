// Reporting consumer: never infer payment settlement from invoice balance.
export type SupplierEvidence = {invoiceId:string;projectId:string;currencyCode:'THB';invoiceAmount:string;approvedAllocated:string;pendingAllocated:string;outstandingAmount:string;unreservedAmount:string;rows:{allocationId:string;paymentId:string;paymentNumber:string;state:string;allocatedAmount:string}[];bankSettlementVerified:false};
const fail=():never=>{throw Error('SUPPLIER_EVIDENCE_RESPONSE_INVALID');};
const shape=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const minor=(v:unknown):bigint=>{if(typeof v!=='string'||!/^(0|[1-9]\d{0,15})\.\d{2}$/.test(v))return fail();return BigInt(v.replace('.',''));};
const text=(v:unknown):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=120;
export function parseSupplierEvidence(raw:unknown,projectId:string,invoiceId:string):{data:SupplierEvidence}{
 if(!shape(raw,['data'])||!shape(raw.data,['invoiceId','projectId','currencyCode','invoiceAmount','approvedAllocated','pendingAllocated','outstandingAmount','unreservedAmount','rows','bankSettlementVerified']))return fail();
 const d=raw.data;
 if(!projectId||!invoiceId||d.projectId!==projectId||d.invoiceId!==invoiceId||d.currencyCode!=='THB'||d.bankSettlementVerified!==false||!Array.isArray(d.rows)||d.rows.length>1000)return fail();
 const total=minor(d.invoiceAmount),approved=minor(d.approvedAllocated),pending=minor(d.pendingAllocated);
 if(total<=0n||approved+pending>total||minor(d.outstandingAmount)!==total-approved||minor(d.unreservedAmount)!==total-approved-pending)return fail();
 let actualApproved=0n,actualPending=0n;const ids=new Set<string>(),paymentFacts=new Map<string,string>();
 for(const r of d.rows){
  if(!shape(r,['allocationId','paymentId','paymentNumber','state','allocatedAmount'])||!text(r.allocationId)||ids.has(r.allocationId)||!text(r.paymentId)||!text(r.paymentNumber)||typeof r.state!=='string'||!['DRAFT','SUBMITTED','APPROVED','REJECTED','CANCELLED'].includes(r.state))return fail();
  const amount=minor(r.allocatedAmount);if(amount<=0n)return fail();ids.add(r.allocationId);
  const fact=JSON.stringify([r.paymentNumber,r.state]);if(paymentFacts.has(r.paymentId)&&paymentFacts.get(r.paymentId)!==fact)return fail();paymentFacts.set(r.paymentId,fact);
  if(r.state==='APPROVED')actualApproved+=amount;else if(r.state==='DRAFT'||r.state==='SUBMITTED')actualPending+=amount;
 }
 if(actualApproved!==approved||actualPending!==pending)return fail();
 return {data:d as unknown as SupplierEvidence};
}
