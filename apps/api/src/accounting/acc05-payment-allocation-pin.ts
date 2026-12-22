import {createHash} from 'node:crypto';

// Recorded allocation provenance only. Neither this pin nor a fully allocated
// ERP Payment proves bank settlement, tax point, tax base or a tax document.
type Scope=Readonly<{companyId:string;projectId:string;paymentId:string;direction:'OUTBOUND'|'INBOUND';counterpartyId:string;amount:string}>;
export type TaxPaymentAllocation=Readonly<{id:string;paymentId:string;kind:'SUPPLIER'|'CLIENT';invoiceId:string;companyId:string;projectId:string;counterpartyId:string;currencyCode:string;amount:string;invoiceAmount:string;invoiceState:string;invoiceSourceRevision:string}>;
const hold=():never=>{throw Error('ACC05_SYNTHETIC_TAX_SOURCE_HOLD');};
const uuid=(x:unknown):x is string=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);
const minor=(x:unknown)=>{if(typeof x!=='string'||!/^(0|[1-9]\d{0,15})\.\d{2}$/.test(x))return hold();return BigInt(x.replace('.',''));};
const money=(n:bigint)=>{const s=n.toString().padStart(3,'0');return s.slice(0,-2)+'.'+s.slice(-2);};
export function taxPaymentAllocationPin(scope:Scope,rows:readonly TaxPaymentAllocation[]){
 if(!scope||![scope.companyId,scope.projectId,scope.paymentId,scope.counterpartyId].every(uuid)||
    !['OUTBOUND','INBOUND'].includes(scope.direction)||!Array.isArray(rows)||rows.length>1000)return hold();
 const total=minor(scope.amount);if(total<=0n)return hold();
 const outgoing=scope.direction==='OUTBOUND',ids=new Set<string>(),invoices=new Set<string>();let allocated=0n;
 // A sparse collection is missing selected allocation evidence; Array.from
 // visits every element instead of silently dropping holes during map.
 const facts=Array.from(rows,row=>{
  if(!row||!uuid(row.id)||!uuid(row.invoiceId)||typeof row.invoiceSourceRevision!=='string'||!/^[0-9a-f]{64}$/.test(row.invoiceSourceRevision)||ids.has(row.id)||invoices.has(row.invoiceId)||
     row.paymentId!==scope.paymentId||row.companyId!==scope.companyId||row.projectId!==scope.projectId||
     row.counterpartyId!==scope.counterpartyId||row.currencyCode!=='THB'||row.kind!==(outgoing?'SUPPLIER':'CLIENT')||
     !(outgoing?row.invoiceState==='APPROVED':['APPROVED','ISSUED'].includes(row.invoiceState)))return hold();
  const amount=minor(row.amount),invoiceAmount=minor(row.invoiceAmount);
  if(amount<=0n||invoiceAmount<=0n||amount>invoiceAmount)return hold();
  ids.add(row.id);invoices.add(row.invoiceId);allocated+=amount;
  return [row.id,row.invoiceId,row.kind,row.amount,row.invoiceAmount,row.invoiceState,row.invoiceSourceRevision];
 }).sort((a,b)=>a[0]!<b[0]!?-1:a[0]!>b[0]!?1:0);
 if(allocated>total)return hold();
 const pin=createHash('sha256').update(JSON.stringify(['ACC05_PAYMENT_ALLOCATIONS_V2',scope.companyId,scope.projectId,scope.paymentId,scope.direction,scope.counterpartyId,scope.amount,facts])).digest('hex');
 return {pin,allocationCount:facts.length,recordedAllocatedAmount:money(allocated),recordedUnallocatedAmount:money(total-allocated),settlementVerified:false as const};
}
