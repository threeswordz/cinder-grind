// Bind displayed report metadata to the same existing Payment register source.
// Arithmetic and eligible population remain the existing reconciliation's job.
type Party={type:string;id:string;code:string;name:string};
type DisplayRow={id:string;paymentMethod:string|null;reference:string|null;counterparty:Party|null;allocations:readonly {targetType:string;targetId:string;targetNumber:string;targetReference:string|null}[]};
type SourceRow={id:string;paymentMethod:string|null;reference:string|null;
 supplier:{id:string;supplierCode:string;supplierName:string}|null;
 customer:{id:string;customerCode:string;customerName:string}|null;
 subcontractor:{id:string;subcontractorCode:string;subcontractorName:string}|null;
 supplierAllocations:readonly {supplierInvoice:{id:string;supplierInvoiceNumber:string;supplierReference:string}}[];
 clientAllocations:readonly {clientInvoice:{id:string;clientInvoiceNumber:string}}[];
 subcontractAllocations:readonly {subcontractCertification:{id:string;certificationNumber:string}}[]};
const nullableText=(v:unknown)=>v===null||typeof v==='string';
const equalParty=(a:Party|null,b:Party|null)=>a===null?b===null:!!b&&a.type===b.type&&a.id===b.id&&a.code===b.code&&a.name===b.name;
export function reconcileCashFlowDisplay(report:readonly DisplayRow[],register:readonly SourceRow[]|undefined):boolean{
 if(!register)return false;
 try{
  const indexed=new Map(register.map(p=>[p.id,p]));
  if(indexed.size!==register.length)return false;
  const seen=new Set<string>();
  for(const r of report){
   const p=indexed.get(r.id);
   if(!p||seen.has(r.id)||!nullableText(p.reference)||!nullableText(p.paymentMethod)||p.reference!==r.reference||p.paymentMethod!==r.paymentMethod)return false;
   seen.add(r.id);
   // Same source priority and projection as deriveProjectCashFlow.
   const party=p.supplier?{type:'SUPPLIER',id:p.supplier.id,code:p.supplier.supplierCode,name:p.supplier.supplierName}:p.customer?{type:'CUSTOMER',id:p.customer.id,code:p.customer.customerCode,name:p.customer.customerName}:p.subcontractor?{type:'SUBCONTRACTOR',id:p.subcontractor.id,code:p.subcontractor.subcontractorCode,name:p.subcontractor.subcontractorName}:null;
   if(party&&(!party.id||typeof party.code!=='string'||typeof party.name!=='string'))return false;
   if(!equalParty(party,r.counterparty))return false;
   const labels=new Map<string,readonly [string,string|null]>();
   for(const [type,id,number,reference] of [
    ...p.supplierAllocations.map(a=>['SUPPLIER_INVOICE',a.supplierInvoice.id,a.supplierInvoice.supplierInvoiceNumber,a.supplierInvoice.supplierReference] as const),
    ...p.clientAllocations.map(a=>['CLIENT_INVOICE',a.clientInvoice.id,a.clientInvoice.clientInvoiceNumber,null] as const),
    ...p.subcontractAllocations.map(a=>['SUBCONTRACT_CERTIFICATION',a.subcontractCertification.id,a.subcontractCertification.certificationNumber,null] as const),
   ]){
    const key=JSON.stringify([type,id]);if(!id||typeof number!=='string'||!nullableText(reference)||labels.has(key))return false;
    labels.set(key,[number,reference]);
   }
   if(labels.size!==r.allocations.length)return false;
   for(const a of r.allocations){const key=JSON.stringify([a.targetType,a.targetId]),expected=labels.get(key);if(!expected||expected[0]!==a.targetNumber||expected[1]!==a.targetReference)return false;labels.delete(key);}
   if(labels.size)return false;
  }
  return true;
 }catch{return false;}
}
