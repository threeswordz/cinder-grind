export type InvoiceAction = 'submit' | 'approve' | 'reject';
export type InvoiceScope = {kind:'supplier'|'client';companyId:string;projectId:string;invoiceId:string;partyId:string};
export type InvoiceActionInput = InvoiceScope & {action:InvoiceAction;argument:string|null;expectedReviewPin:string;approvalId:string|null};
export type InvoiceActionCommand = Readonly<InvoiceActionInput & {actionKey:string}>;
export type InvoiceActionContext = InvoiceScope & {fresh:boolean;reviewed:boolean;state:string|undefined;reviewPin:string|undefined;approvalId:string|null;permissions:readonly string[]};
type Entry=Readonly<{command:InvoiceActionCommand;sending:boolean}>;
type Store={entries:Map<string,Entry>;listeners:Set<()=>void>};
type Row={id:string;companyId:string;projectId:string;state:string;reviewPin?:string;project:{id:string};supplierId?:string;supplier?:{id:string};customerId?:string;customer?:{id:string};approvalInstanceId:string|null;approvalInstance:{id:string;approvalState:string;workflow:{workflowCode:string}}|null;items:readonly {id:string;companyId:string;projectId:string;supplierInvoiceId?:string;clientInvoiceId?:string}[]};
const stores=new WeakMap<object,Store>();
const scopeKey=(s:InvoiceScope)=>JSON.stringify([s.kind,s.companyId,s.projectId,s.invoiceId,s.partyId]);
const pin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const valid=(s:InvoiceScope)=>!!(s.companyId&&s.projectId&&s.invoiceId&&s.partyId&&(s.kind==='supplier'||s.kind==='client'));
function store(owner:object){let s=stores.get(owner);if(!s){s={entries:new Map(),listeners:new Set()};stores.set(owner,s);}return s;}
function notify(s:Store){for(const listener of [...s.listeners])listener();}
export function subscribeInvoiceActions(owner:object,listener:()=>void){const s=store(owner);s.listeners.add(listener);return ()=>{s.listeners.delete(listener);};}
export function pendingInvoiceAction(owner:object,scope:InvoiceScope){return stores.get(owner)?.entries.get(scopeKey(scope));}
function authorized(c:InvoiceActionContext,action:InvoiceAction){return valid(c)&&c.fresh&&pin(c.reviewPin)&&c.permissions.includes('finance.'+c.kind+'_invoice.view')&&c.permissions.includes('finance.'+c.kind+'_invoice.'+action);}
export function canRetryInvoiceAction(c:InvoiceActionContext,command:InvoiceActionCommand){
 if(!authorized(c,command.action)||scopeKey(c)!==scopeKey(command))return false;
 if(command.action==='submit')return c.state==='DRAFT'?c.approvalId===null:!!c.approvalId&&['SUBMITTED','APPROVED','REJECTED'].includes(c.state??'');
 return !!command.approvalId&&c.approvalId===command.approvalId&&['SUBMITTED','APPROVED','REJECTED'].includes(c.state??'');
}
export function discardInvoiceAction(owner:object,command:InvoiceActionCommand){const s=store(owner),k=scopeKey(command),entry=s.entries.get(k);if(entry?.command!==command||entry.sending)return false;s.entries.delete(k);notify(s);return true;}
function receiptMatches(row:Row|undefined,c:InvoiceActionCommand){
 if(!row||row.id!==c.invoiceId||row.companyId!==c.companyId||row.projectId!==c.projectId||row.project?.id!==c.projectId||!pin(row.reviewPin)||row.reviewPin===c.expectedReviewPin||!row.approvalInstance?.id||row.approvalInstanceId!==row.approvalInstance.id||row.approvalInstance.approvalState!==row.state||!Array.isArray(row.items))return false;
 if(c.kind==='supplier'?(row.supplierId!==c.partyId||row.supplier?.id!==c.partyId):(row.customerId!==c.partyId||row.customer?.id!==c.partyId))return false;
 if(c.action==='submit'?row.approvalInstance.workflow?.workflowCode!==c.argument:row.approvalInstance.id!==c.approvalId)return false;
 if(c.action==='reject'?row.state!=='REJECTED':!['SUBMITTED','APPROVED','REJECTED'].includes(row.state))return false;
 const seen=new Set<string>();for(const line of row.items){if(!line||!line.id||seen.has(line.id)||line.companyId!==c.companyId||line.projectId!==c.projectId||(c.kind==='supplier'?line.supplierInvoiceId:line.clientInvoiceId)!==c.invoiceId)return false;seen.add(line.id);}
 return true;
}
export async function sendInvoiceAction<R extends {data:Row}>(owner:object,context:InvoiceActionContext,input:InvoiceActionInput|null,makeKey:()=>string,send:(command:InvoiceActionCommand)=>Promise<R>):Promise<R>{
 const s=store(owner),k=scopeKey(context),previous=s.entries.get(k);
 if(previous?.sending)throw Error('This invoice request is already being sent.');
 if(input&&previous)throw Error('Resolve the outstanding invoice request before starting another.');
 if(input&&(!authorized(context,input.action)||!context.reviewed||scopeKey(input)!==k||input.expectedReviewPin!==context.reviewPin||input.approvalId!==context.approvalId||
   (input.action==='submit'?(context.state!=='DRAFT'||input.approvalId!==null||typeof input.argument!=='string'||!input.argument.trim()):(context.state!=='SUBMITTED'||!input.approvalId||(input.argument!==null&&typeof input.argument!=='string')))))throw Error('Refresh and review the current invoice before acting.');
 const command=input?Object.freeze({...input,actionKey:makeKey()}):previous?.command;
 if(!command?.actionKey||!canRetryInvoiceAction(context,command))throw Error('The original invoice request is unavailable. Refresh and check access.');
 s.entries.set(k,Object.freeze({command,sending:true}));notify(s);
 let confirmed=false;try{const result=await send(command);if(!receiptMatches(result?.data,command))throw Error('The response did not confirm this invoice request. Refresh or retry the original request.');confirmed=true;return result;}
 finally{if(confirmed)s.entries.delete(k);else s.entries.set(k,Object.freeze({command,sending:false}));notify(s);}
}
