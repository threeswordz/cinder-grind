// Exact read-only evidence for the existing THB invoice allocation lifecycles.
type Amount = {toString():string};
type Target = {id:string;companyId:string;projectId:string;currencyCode:string;totalAmount:Amount};
type Payment = {id:string;companyId:string;projectId:string;paymentDirection:string;currencyCode:string;state:string;amount:Amount;paymentNumber:string;cancelledAt:Date|null};
type Allocation = {id:string;allocatedAmount:Amount};
export const approvedInvoicePaymentWhere = {payment:{state:'APPROVED',cancelledAt:null}} as const;
export type SupplierTarget = Target & {supplierId:string;state:string;approvedAllocated:Amount};
export type SupplierAllocation = Allocation & {supplierInvoiceId:string;payment:Payment & {supplierId:string|null}};
type ReceiptTarget = Target & {customerId:string;approvedAllocated:Amount};
type ReceiptAllocation = Allocation & {clientInvoiceId:string;payment:Payment & {customerId:string|null}};
type EvidenceAllocation = Allocation & {invoiceId:string;payment:Payment;counterpartyId:string|null};
const minor=(v:Amount,invalid:()=>never)=>{const text=v.toString();if(!/^(0|[1-9]\d{0,15})(\.\d{1,2})?$/.test(text))return invalid();const [w,f='']=text.split('.');return BigInt(w!)*100n+BigInt(f.padEnd(2,'0'));};
const money=(n:bigint)=>{const s=n.toString().padStart(3,'0');return s.slice(0,-2)+'.'+s.slice(-2);};
function invoiceAllocationEvidence(target:Target,counterpartyId:string,direction:'INBOUND'|'OUTBOUND',allocations:readonly EvidenceAllocation[],invalid:()=>never){
 if(!target.id||!target.companyId||!target.projectId||!counterpartyId||target.currencyCode!=='THB'||allocations.length>1000)return invalid();
 const total=minor(target.totalAmount,invalid),ids=new Set<string>(),payments=new Map<string,{amount:bigint;sum:bigint;state:string;number:string}>();
 if(total<=0n)return invalid();
 let approved=0n,pending=0n;
 const rows=allocations.map(a=>{
  const p=a.payment;
  if(!a.id||ids.has(a.id)||a.invoiceId!==target.id||!p.id||!p.paymentNumber||p.companyId!==target.companyId||p.projectId!==target.projectId||a.counterpartyId!==counterpartyId||p.currencyCode!==target.currencyCode||p.paymentDirection!==direction||!['DRAFT','SUBMITTED','APPROVED','REJECTED','CANCELLED'].includes(p.state)||(p.state==='CANCELLED')!==(p.cancelledAt!==null))return invalid();
  ids.add(a.id);const amount=minor(a.allocatedAmount,invalid),paymentAmount=minor(p.amount,invalid);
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

export function supplierPaymentEvidence(target:SupplierTarget,allocations:readonly SupplierAllocation[]){
 const invalid=():never=>{throw Error('SUPPLIER_PAYMENT_EVIDENCE_INVALID');};
 if(target.state!=='APPROVED')return invalid();
 const evidence=invoiceAllocationEvidence(target,target.supplierId,'OUTBOUND',allocations.map(row=>({
  ...row,invoiceId:row.supplierInvoiceId,counterpartyId:row.payment.supplierId,
 })),invalid);
 if(minor(evidence.approvedAllocated,invalid)!==minor(target.approvedAllocated,invalid))return invalid();
 return evidence;
}

export function clientReceiptEvidence(target:ReceiptTarget,allocations:readonly ReceiptAllocation[]){
 const invalid=():never=>{throw Error('CLIENT_RECEIPT_EVIDENCE_INVALID');};
 const evidence=invoiceAllocationEvidence(target,target.customerId,'INBOUND',allocations.map(row=>({
  ...row,invoiceId:row.clientInvoiceId,counterpartyId:row.payment.customerId,
 })),invalid);
 if(minor(evidence.approvedAllocated,invalid)!==minor(target.approvedAllocated,invalid))return invalid();
 return evidence;
}
