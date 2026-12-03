// Exact read-only evidence for the existing THB supplier allocation lifecycle.
type Amount = {toString():string};
export type SupplierTarget = {id:string;companyId:string;projectId:string;supplierId:string;currencyCode:string;state:string;totalAmount:Amount};
export type SupplierAllocation = {id:string;supplierInvoiceId:string;allocatedAmount:Amount;payment:{id:string;companyId:string;projectId:string;supplierId:string|null;paymentDirection:string;currencyCode:string;state:string;amount:Amount;paymentNumber:string;cancelledAt:Date|null}};
const invalid=():never=>{throw Error('SUPPLIER_PAYMENT_EVIDENCE_INVALID');};
const minor=(v:Amount)=>{const text=v.toString();if(!/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(text))return invalid();const [w,f='']=text.split('.');return BigInt(w!)*100n+BigInt(f.padEnd(2,'0'));};
const money=(n:bigint)=>{const s=n.toString().padStart(3,'0');return s.slice(0,-2)+'.'+s.slice(-2);};
export function supplierPaymentEvidence(target:SupplierTarget,allocations:readonly SupplierAllocation[]){
 if(!target.id||!target.companyId||!target.projectId||!target.supplierId||target.state!=='APPROVED'||target.currencyCode!=='THB'||allocations.length>1000)return invalid();
 const total=minor(target.totalAmount),ids=new Set<string>(),payments=new Map<string,{amount:bigint;sum:bigint;state:string;number:string}>();
 if(total<=0n)return invalid();
 let approved=0n,pending=0n;
 const rows=allocations.map(a=>{
  const p=a.payment;
  if(!a.id||ids.has(a.id)||a.supplierInvoiceId!==target.id||!p.id||!p.paymentNumber||p.companyId!==target.companyId||p.projectId!==target.projectId||p.supplierId!==target.supplierId||p.currencyCode!==target.currencyCode||p.paymentDirection!=='OUTBOUND'||!['DRAFT','SUBMITTED','APPROVED','REJECTED','CANCELLED'].includes(p.state)||(p.state==='CANCELLED')!==(p.cancelledAt!==null))return invalid();
  ids.add(a.id);const amount=minor(a.allocatedAmount),paymentAmount=minor(p.amount);
  if(amount<=0n||paymentAmount<=0n)return invalid();
  const old=payments.get(p.id)??{amount:paymentAmount,sum:0n,state:p.state,number:p.paymentNumber};
  if(old.amount!==paymentAmount||old.state!==p.state||old.number!==p.paymentNumber)return invalid();
  old.sum+=amount;if(old.sum>paymentAmount)return invalid();payments.set(p.id,old);
  if(p.state==='APPROVED')approved+=amount;else if(p.state==='DRAFT'||p.state==='SUBMITTED')pending+=amount;
  return {allocationId:a.id,paymentId:p.id,paymentNumber:p.paymentNumber,state:p.state,allocatedAmount:money(amount)};
 });
 if(approved+pending>total)return invalid();
 return {invoiceId:target.id,projectId:target.projectId,currencyCode:'THB' as const,invoiceAmount:money(total),approvedAllocated:money(approved),pendingAllocated:money(pending),outstandingAmount:money(total-approved),unreservedAmount:money(total-approved-pending),rows,bankSettlementVerified:false as const};
}
