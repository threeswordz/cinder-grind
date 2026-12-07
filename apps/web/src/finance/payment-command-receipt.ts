// The existing API returns the canonical payment row, including on replay.
// Validate its identity before clearing retry keys or refreshing any scope.
type Identity={projectId:string;id?:string;companyId?:string};
type Row={projectId:string;id:string;companyId:string};
export function requirePaymentReceipt<T extends {data:Row}>(result:T,expected:Readonly<Identity>):T{
 const row=result?.data;
 if(!row||typeof row.id!=='string'||!row.id||typeof row.companyId!=='string'||!row.companyId||
    !expected.projectId||row.projectId!==expected.projectId||
    (expected.id!==undefined&&row.id!==expected.id)||
    (expected.companyId!==undefined&&row.companyId!==expected.companyId))throw Error('PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH');
 return result;
}

type CorrectionTarget='SUPPLIER_INVOICE'|'CLIENT_INVOICE'|'SUBCONTRACT_CERTIFICATION';
type CorrectionExpected=Readonly<Identity & {allocationId:string;targetType:CorrectionTarget;targetId:string;amount:string}>;
const minor=(value:unknown)=>typeof value==='string'&&/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(value)
 ? BigInt(value.split('.')[0]!)*100n+BigInt((value.split('.')[1]??'').padEnd(2,'0')):null;
// Confirm the corrected target and amount, not merely the payment identity.
export function requireAllocationCorrectionReceipt<T extends {data:Row}>(result:T,expected:CorrectionExpected):T{
 requirePaymentReceipt(result,expected);
 const invalid=():never=>{throw Error('PAYMENT_ALLOCATION_CORRECTION_RECEIPT_INVALID');};
 const row=result.data as Row & Record<string,unknown>;
 const collections=[['supplierAllocations','supplierInvoice'],['clientAllocations','clientInvoice'],['subcontractAllocations','subcontractCertification']] as const;
 const selected=expected.targetType==='SUPPLIER_INVOICE'?0:expected.targetType==='CLIENT_INVOICE'?1:2;
 const amount=minor(expected.amount);
 if(!expected.allocationId||!expected.targetId||amount===null||amount<=0n)return invalid();
 const seen=new Set<string>();let matches=0;
 for(const [i,[key,targetKey]] of collections.entries()){
  const list=row[key];if(!Array.isArray(list))return invalid();
  for(const entry of list){
   if(!entry||typeof entry.id!=='string'||!entry.id||seen.has(entry.id)||entry.id===expected.allocationId)return invalid();
   seen.add(entry.id);
   if(i===selected&&entry[targetKey]?.id===expected.targetId){
    if(minor(entry.allocatedAmount)!==amount)return invalid();
    matches++;
   }
  }
 }
 if(matches!==1)return invalid();
 return result;
}
