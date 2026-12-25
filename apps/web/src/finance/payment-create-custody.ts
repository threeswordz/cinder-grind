import {requirePaymentReceipt} from './payment-command-receipt';
// In-memory authenticated workspace custody only. No automatic send or browser storage.
export type DraftBody={direction:'OUTBOUND'|'INBOUND';paymentDate:string;amount:string;paymentMethod:string|null;reference:string|null;supplierId?:string;customerId?:string;subcontractorId?:string};
export type DraftTarget={targetType:'SUPPLIER_INVOICE'|'CLIENT_INVOICE'|'SUBCONTRACT_CERTIFICATION';targetId:string};
export type SplitDraftTarget=DraftTarget & {amount:string};
export type DraftInput={projectId:string;body:DraftBody;target?:DraftTarget;allocations?:readonly SplitDraftTarget[]};
export type PendingCreate=Readonly<{projectId:string;body:Readonly<DraftBody & {createKey:string}>;target?:Readonly<DraftTarget>;allocations?:readonly Readonly<SplitDraftTarget>[]}>;
type State=Readonly<{command:PendingCreate;sending:boolean}>;
type Store={entries:Map<string,State>;listeners:Set<()=>void>};
type Context={projectId:string;active:boolean;permissions:readonly string[]};
const stores=new WeakMap<object,Store>();
function storeFor(owner:object):Store{let store=stores.get(owner);if(!store){store={entries:new Map(),listeners:new Set()};stores.set(owner,store);}return store;}
const notify=(s:Store)=>{for(const fn of [...s.listeners])fn();};
export function subscribeCreates(owner:object,fn:()=>void){const s=storeFor(owner);s.listeners.add(fn);return ()=>{s.listeners.delete(fn);};}
export function pendingCreateState(owner:object,projectId:string){return stores.get(owner)?.entries.get(projectId);}
export function canSendCreate(context:Context,target?:Readonly<DraftTarget>|readonly Readonly<SplitDraftTarget>[]){return !!context.projectId&&context.active&&context.permissions.includes('finance.payment.view')&&context.permissions.includes('finance.payment.create')&&(!target||context.permissions.includes('finance.payment.edit'));}
export function discardCreate(owner:object,command:PendingCreate){const s=storeFor(owner),current=s.entries.get(command.projectId);if(current?.command!==command||current.sending)return false;s.entries.delete(command.projectId);notify(s);return true;}
export async function submitCreate<R extends {data:{id:string;companyId:string;projectId:string}}>(owner:object,context:Context,input:DraftInput|null,makeKey:()=>string,send:(command:PendingCreate)=>Promise<R>):Promise<R>{
 const store=storeFor(owner),old=store.entries.get(context.projectId);
 if(old?.sending)throw Error('PAYMENT_CREATE_IN_FLIGHT');
 if(input&&old)throw Error('PAYMENT_CREATE_OUTSTANDING');
 if(!input&&!old)throw Error('PAYMENT_CREATE_NO_RETRY');
 if(input&&input.projectId!==context.projectId)throw Error('PAYMENT_CREATE_SCOPE_MISMATCH');
 if(input?.target&&input.allocations)throw Error('PAYMENT_CREATE_AMBIGUOUS_ALLOCATION');
 if(!canSendCreate(context,input?.target??input?.allocations??old?.command.target??old?.command.allocations))throw Error('PAYMENT_CREATE_NOT_AUTHORIZED');
 const command:PendingCreate=old?.command??Object.freeze({projectId:context.projectId,body:Object.freeze({...input!.body,createKey:makeKey()}),...(input!.target?{target:Object.freeze({...input!.target})}:{}),...(input!.allocations?{allocations:Object.freeze(input!.allocations.map(a=>Object.freeze({...a})))}:{})});
 if(!command.body.createKey)throw Error('PAYMENT_CREATE_KEY_REQUIRED');
 store.entries.set(context.projectId,Object.freeze({command,sending:true}));notify(store);
 let confirmed=false;
 try{const receipt=requirePaymentReceipt(await send(command),{projectId:command.projectId});confirmed=true;return receipt;}
 finally{const current=store.entries.get(command.projectId);if(current?.command===command&&current.sending){if(confirmed)store.entries.delete(command.projectId);else store.entries.set(command.projectId,Object.freeze({command,sending:false}));notify(store);}}
}
