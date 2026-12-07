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
 const selected=expected.targetType==='SUPPLIER_INVOICE'?0:expected.targetType==='CLIENT_INVOICE'?1:expected.targetType==='SUBCONTRACT_CERTIFICATION'?2:-1;
 const amount=minor(expected.amount);
 if(selected<0||!expected.allocationId||!expected.targetId||amount===null||amount<=0n)return invalid();
 const seen=new Set<string>(),targets=new Set<string>();let matches=0;
 for(const [i,[key,targetKey]] of collections.entries()){
  const list=row[key];if(!Array.isArray(list)||(i!==selected&&list.length!==0))return invalid();
  for(const entry of list){
   const targetId=entry?.[targetKey]?.id,units=minor(entry?.allocatedAmount);
   if(!entry||typeof entry.id!=='string'||!entry.id||seen.has(entry.id)||entry.id===expected.allocationId||
      typeof targetId!=='string'||!targetId||targets.has(targetId)||units===null||units<=0n)return invalid();
   seen.add(entry.id);targets.add(targetId);
   if(targetId===expected.targetId){
    if(units!==amount)return invalid();
    matches++;
   }
  }
 }
 if(matches!==1)return invalid();
 return result;
}

// In-memory custody of an explicit correction command only. Never auto-send.
export type CorrectionCommand=Readonly<{companyId:string;projectId:string;paymentId:string;allocationId:string;targetType:CorrectionTarget;targetId:string;amount:string;actionKey:string}>;
export type CorrectionInput=Omit<CorrectionCommand,'actionKey'>;
type CorrectionContext={companyId:string;projectId:string;paymentId:string;fresh:boolean;draft:boolean;permissions:readonly string[]};
type CorrectionState=Readonly<{command:CorrectionCommand;sending:boolean}>;
type CorrectionStore={entries:Map<string,CorrectionState>;listeners:Set<()=>void>};
const corrections=new WeakMap<object,CorrectionStore>();
const scope=(value:Pick<CorrectionCommand,'companyId'|'projectId'|'paymentId'>)=>JSON.stringify([value.companyId,value.projectId,value.paymentId]);
function correctionStore(owner:object):CorrectionStore{
 let store=corrections.get(owner);
 if(!store){store={entries:new Map(),listeners:new Set()};corrections.set(owner,store);}
 return store;
}
function notifyCorrections(store:CorrectionStore){for(const listener of [...store.listeners])listener();}
export function subscribeCorrections(owner:object,listener:()=>void){
 const store=correctionStore(owner);store.listeners.add(listener);return ()=>{store.listeners.delete(listener);};
}
export function pendingCorrectionState(owner:object,companyId:string,projectId:string,paymentId:string){
 if(!companyId||!projectId||!paymentId)return undefined;
 return corrections.get(owner)?.entries.get(scope({companyId,projectId,paymentId}));
}
export function canRetryCorrection(context:CorrectionContext){
 return Boolean(context.companyId&&context.projectId&&context.paymentId&&context.fresh&&
  context.permissions.includes('finance.payment.view')&&context.permissions.includes('finance.payment.edit'));
}
export function discardCorrection(owner:object,command:CorrectionCommand){
 const store=correctionStore(owner),key=scope(command),state=store.entries.get(key);
 if(!state||state.command!==command||state.sending)return false;
 store.entries.delete(key);notifyCorrections(store);return true;
}
export async function submitCorrection<R extends {data:Row}>(owner:object,context:CorrectionContext,input:CorrectionInput|null,makeKey:()=>string,send:(command:CorrectionCommand)=>Promise<R>):Promise<R>{
 if(!canRetryCorrection(context))throw Error('PAYMENT_CORRECTION_NOT_AUTHORIZED');
 const store=correctionStore(owner),key=scope(context),old=store.entries.get(key);
 if(old?.sending)throw Error('PAYMENT_CORRECTION_IN_FLIGHT');
 if(input&&old)throw Error('PAYMENT_CORRECTION_OUTSTANDING');
 if(!input&&!old)throw Error('PAYMENT_CORRECTION_NO_RETRY');
 if(input&&(scope(input)!==key||!context.draft))throw Error('PAYMENT_CORRECTION_SCOPE_OR_STATE_MISMATCH');
 if(input&&(!input.allocationId||!input.targetId||!['SUPPLIER_INVOICE','CLIENT_INVOICE','SUBCONTRACT_CERTIFICATION'].includes(input.targetType)||(minor(input.amount)??0n)<=0n))throw Error('PAYMENT_CORRECTION_INPUT_INVALID');
 const command:CorrectionCommand=old?.command??Object.freeze({...input!,actionKey:makeKey()});
 if(!command.actionKey)throw Error('PAYMENT_CORRECTION_KEY_REQUIRED');
 store.entries.set(key,Object.freeze({command,sending:true}));notifyCorrections(store);
 let confirmed=false;
 try{
  const receipt=requireAllocationCorrectionReceipt(await send(command),{...command,id:command.paymentId});
  confirmed=true;return receipt;
 }finally{
  const current=store.entries.get(key);
  if(current?.command===command&&current.sending){
   if(confirmed)store.entries.delete(key);else store.entries.set(key,Object.freeze({command,sending:false}));
   notifyCorrections(store);
  }
 }
}

// Exact local payment ceiling only, never a claim about target capacity.
type AllocationRecord={id:string;allocatedAmount:string};
type DraftAllocationRead={state:string;amount:string;currencyCode:string;paymentDirection:string;
 supplierId:string|null;customerId:string|null;subcontractorId:string|null;
 supplierAllocations:readonly (AllocationRecord&{supplierInvoice:{id:string}})[];
 clientAllocations:readonly (AllocationRecord&{clientInvoice:{id:string}})[];
 subcontractAllocations:readonly (AllocationRecord&{subcontractCertification:{id:string}})[]};
export function readDraftAllocationCapacity(row:DraftAllocationRead){
 const amount=minor(row.amount);
 if(row.state!=='DRAFT'||amount===null||amount<=0n||!row.currencyCode)return null;
 const selected=row.paymentDirection==='INBOUND'&&row.customerId&&!row.supplierId&&!row.subcontractorId?'CLIENT_INVOICE':
  row.paymentDirection==='OUTBOUND'&&!row.customerId&&row.supplierId&&!row.subcontractorId?'SUPPLIER_INVOICE':
  row.paymentDirection==='OUTBOUND'&&!row.customerId&&!row.supplierId&&row.subcontractorId?'SUBCONTRACT_CERTIFICATION':null;
 if(!selected||!Array.isArray(row.supplierAllocations)||!Array.isArray(row.clientAllocations)||!Array.isArray(row.subcontractAllocations))return null;
 const amounts=new Map<string,bigint>(),targets=new Set<string>();
 const rows=[
  ...row.supplierAllocations.map(a=>({id:a?.id,amount:a?.allocatedAmount,type:'SUPPLIER_INVOICE',targetId:a?.supplierInvoice?.id})),
  ...row.clientAllocations.map(a=>({id:a?.id,amount:a?.allocatedAmount,type:'CLIENT_INVOICE',targetId:a?.clientInvoice?.id})),
  ...row.subcontractAllocations.map(a=>({id:a?.id,amount:a?.allocatedAmount,type:'SUBCONTRACT_CERTIFICATION',targetId:a?.subcontractCertification?.id})),
 ];
 let total=0n;
 for(const entry of rows){
  const units=minor(entry.amount),target=entry.type+':'+entry.targetId;
  if(!entry.id||!entry.targetId||entry.type!==selected||units===null||units<=0n||amounts.has(entry.id)||targets.has(target))return null;
  amounts.set(entry.id,units);targets.add(target);total+=units;
 }
 if(total>amount)return null;
 return {remaining:amount-total,allocated:total,amounts,targets};
}
export function withinDraftAllocationCapacity(capacity:ReturnType<typeof readDraftAllocationCapacity>,value:string,replaceId?:string){
 const amount=minor(value);
 if(!capacity||amount===null||amount<=0n)return false;
 if(replaceId!==undefined){
  const previous=capacity.amounts.get(replaceId);
  return previous!==undefined&&amount!==previous&&amount<=capacity.remaining+previous;
 }
 return amount<=capacity.remaining;
}
export function formatAllocationMinor(value:bigint){return (value/100n).toString()+'.'+(value%100n).toString().padStart(2,'0');}
