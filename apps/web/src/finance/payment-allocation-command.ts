type Target='SUPPLIER_INVOICE'|'CLIENT_INVOICE'|'SUBCONTRACT_CERTIFICATION';
type Scope={companyId:string;projectId:string;paymentId:string};
export type AllocationInput=Scope & {targetType:Target} & ({kind:'ADD';targetId:string;amount:string}|{kind:'REMOVE';allocationId:string});
export type AllocationCommand=Readonly<AllocationInput & {actionKey:string}>;
type Context=Scope & {fresh:boolean;draft:boolean;permissions:readonly string[]};
type Entry=Readonly<{command:AllocationCommand;sending:boolean}>;
type Store={entries:Map<string,Entry>;listeners:Set<()=>void>};
type Receipt={data:{id:string;companyId:string;projectId:string}};
const stores=new WeakMap<object,Store>();
const scope=(x:Scope)=>JSON.stringify([x.companyId,x.projectId,x.paymentId]);
const validId=(x:unknown):x is string=>typeof x==='string'&&x.length>0;
const minor=(x:unknown)=>typeof x==='string'&&/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(x)?BigInt(x.split('.')[0]!)*100n+BigInt((x.split('.')[1]??'').padEnd(2,'0')):null;
const collections=[['SUPPLIER_INVOICE','supplierAllocations','supplierInvoice'],['CLIENT_INVOICE','clientAllocations','clientInvoice'],['SUBCONTRACT_CERTIFICATION','subcontractAllocations','subcontractCertification']] as const;
const invalid=():never=>{throw Error('PAYMENT_ALLOCATION_COMMAND_RECEIPT_INVALID');};
export function requireAllocationCommandReceipt<T extends Receipt>(result:T,command:AllocationCommand):T {
 const row=result?.data as (Receipt['data'] & Record<string,unknown>)|undefined;
 if(!row||row.id!==command.paymentId||row.companyId!==command.companyId||row.projectId!==command.projectId)return invalid();
 const selected=collections.findIndex(([type])=>type===command.targetType);
 if(selected<0)return invalid();
 const ids=new Set<string>(),targets=new Set<string>();let matches=0;
 for(const [i,[,field,targetField]] of collections.entries()){
  const items=row[field];if(!Array.isArray(items)||(i!==selected&&items.length))return invalid();
  for(const item of items){
   const targetId=item?.[targetField]?.id,amount=minor(item?.allocatedAmount);
   if(!validId(item?.id)||!validId(targetId)||amount===null||amount<=0n||ids.has(item.id)||targets.has(targetId))return invalid();
   ids.add(item.id);targets.add(targetId);
   if(command.kind==='REMOVE'&&item.id===command.allocationId)return invalid();
   if(command.kind==='ADD'&&i===selected&&targetId===command.targetId){if(amount!==minor(command.amount))return invalid();matches++;}
  }
 }
 if(command.kind==='ADD'&&matches!==1)return invalid();
 return result;
}
function store(owner:object){let s=stores.get(owner);if(!s){s={entries:new Map(),listeners:new Set()};stores.set(owner,s);}return s;}
function notify(s:Store){for(const listener of [...s.listeners])listener();}
export function subscribeAllocationCommands(owner:object,listener:()=>void){const s=store(owner);s.listeners.add(listener);return ()=>{s.listeners.delete(listener);};}
export function pendingAllocationCommand(owner:object,companyId:string,projectId:string,paymentId:string){return stores.get(owner)?.entries.get(scope({companyId,projectId,paymentId}));}
export function canRetryAllocationCommand(c:Context){return !!(c.companyId&&c.projectId&&c.paymentId&&c.fresh&&c.permissions.includes('finance.payment.view')&&c.permissions.includes('finance.payment.edit'));}
export function discardAllocationCommand(owner:object,command:AllocationCommand){const s=store(owner),k=scope(command),entry=s.entries.get(k);if(!entry||entry.sending||entry.command!==command)return false;s.entries.delete(k);notify(s);return true;}
export async function sendAllocationCommand<R extends Receipt>(owner:object,context:Context,input:AllocationInput|null,makeKey:()=>string,send:(c:AllocationCommand)=>Promise<R>){
 if(!canRetryAllocationCommand(context))throw Error('PAYMENT_ALLOCATION_COMMAND_NOT_AUTHORIZED');
 const s=store(owner),k=scope(context),prior=s.entries.get(k);
 if(prior?.sending)throw Error('PAYMENT_ALLOCATION_COMMAND_IN_FLIGHT');
 if(input&&prior)throw Error('PAYMENT_ALLOCATION_COMMAND_OUTSTANDING');
 if(!input&&!prior)throw Error('PAYMENT_ALLOCATION_COMMAND_NO_RETRY');
 if(input&&(scope(input)!==k||!context.draft||!collections.some(([type])=>type===input.targetType)||!(input.kind==='ADD'?validId(input.targetId)&&(minor(input.amount)??0n)>0n:input.kind==='REMOVE'&&validId(input.allocationId))))throw Error('PAYMENT_ALLOCATION_COMMAND_INVALID');
 const command:AllocationCommand=prior?.command??Object.freeze({...input!,actionKey:makeKey()});
 if(!validId(command.actionKey))throw Error('PAYMENT_ALLOCATION_COMMAND_KEY_REQUIRED');
 s.entries.set(k,Object.freeze({command,sending:true}));notify(s);
 let confirmed=false;
 try{const result=requireAllocationCommandReceipt(await send(command),command);confirmed=true;return result;}
 finally{if(s.entries.get(k)?.command===command){if(confirmed)s.entries.delete(k);else s.entries.set(k,Object.freeze({command,sending:false}));notify(s);}}
}
