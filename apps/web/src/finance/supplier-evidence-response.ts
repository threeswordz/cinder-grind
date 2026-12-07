// Reporting consumer: never infer payment settlement from invoice balance.
export type InvoiceAllocationEvidence = {invoiceId:string;projectId:string;currencyCode:'THB';invoiceAmount:string;approvedAllocated:string;pendingAllocated:string;outstandingAmount:string;unreservedAmount:string;rows:{allocationId:string;paymentId:string;paymentNumber:string;state:string;allocatedAmount:string}[];bankSettlementVerified:false};
const shape=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const text=(v:unknown):v is string=>typeof v==='string'&&!!v.trim()&&v.length<=120;
function parseInvoiceAllocationEvidence(raw:unknown,projectId:string,invoiceId:string,errorCode:string):{data:InvoiceAllocationEvidence}{
 const fail=():never=>{throw Error(errorCode);};
 const minor=(v:unknown):bigint=>{if(typeof v!=='string'||!/^(0|[1-9]\d{0,15})\.\d{2}$/.test(v))return fail();return BigInt(v.replace('.',''));};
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
 return {data:d as unknown as InvoiceAllocationEvidence};
}

export function parseSupplierEvidence(raw:unknown,projectId:string,invoiceId:string){
 return parseInvoiceAllocationEvidence(raw,projectId,invoiceId,'SUPPLIER_EVIDENCE_RESPONSE_INVALID');
}

export function parseReceiptEvidence(raw:unknown,projectId:string,invoiceId:string){
 return parseInvoiceAllocationEvidence(raw,projectId,invoiceId,'RECEIPT_EVIDENCE_RESPONSE_INVALID');
}

export type InvoiceBalanceRead = {id:string;currencyCode:string;totalAmount:string;allocatedAmount:string;outstandingAmount:string};
const balanceMinor=(value:string):bigint|null=>{
 if(typeof value!=='string'||!/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(value))return null;
 const [whole,fraction='']=value.split('.');
 return BigInt(whole!)*100n+BigInt(fraction.padEnd(2,'0'));
};
/** Cross-check separate current authorized snapshots, without implying bank settlement.
 * A stale or changed balance must not be presented as reconciled evidence. */
export function reconcileInvoiceAllocationBalance(projectId:string,balance:InvoiceBalanceRead,evidence:InvoiceAllocationEvidence):boolean{
 if(!projectId||balance.id!==evidence.invoiceId||projectId!==evidence.projectId||balance.currencyCode!=='THB'||evidence.currencyCode!=='THB')return false;
 const pairs=[[balance.totalAmount,evidence.invoiceAmount],[balance.allocatedAmount,evidence.approvedAllocated],[balance.outstandingAmount,evidence.outstandingAmount]] as const;
 return pairs.every(([left,right])=>{const a=balanceMinor(left),b=balanceMinor(right);return a!==null&&b!==null&&a===b;});
}
