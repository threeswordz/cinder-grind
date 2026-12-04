// Custody belongs to the authenticated workspace's QueryClient identity, not
// a route component. No localStorage, sessionStorage, credentials or auto-send.
export type CustodyMember={projectId:string;paymentId:string;expectedReviewPin:string;paymentNumber:string;amount:string;revision:string};
export type PendingRun=Readonly<{projectId:string;companyId:string;workflowCode:string;signature:string;actionKey:string;members:readonly Readonly<CustodyMember>[]}>;
type RunState=Readonly<{command:PendingRun;sending:boolean}>;
type Store={entries:Map<string,RunState>;listeners:Set<()=>void>};
const stores=new WeakMap<object,Store>();
function storeFor(owner:object):Store{
 let store=stores.get(owner);if(!store){store={entries:new Map(),listeners:new Set()};stores.set(owner,store);}return store;
}
const notify=(store:Store)=>{for(const listener of [...store.listeners])listener();};
export function subscribeRuns(owner:object,listener:()=>void):()=>void{
 const store=storeFor(owner);store.listeners.add(listener);return ()=>{store.listeners.delete(listener);};
}
export function pendingRunState(owner:object,projectId:string):RunState|undefined{
 return stores.get(owner)?.entries.get(projectId);
}
export function pendingRun(owner:object,projectId:string):PendingRun|undefined{
 return pendingRunState(owner,projectId)?.command;
}
export function retainRun(owner:object,command:Omit<PendingRun,'actionKey'>,makeKey:()=>string):PendingRun{
 const old=pendingRun(owner,command.projectId);
 if(old){if(old.signature!==command.signature||old.companyId!==command.companyId||old.workflowCode!==command.workflowCode)throw Error('PAYMENT_RUN_OUTSTANDING');return old;}
 if(!command.projectId||!command.companyId||!command.signature||!command.workflowCode||!command.members.length||command.members.length>25||command.members.some(m=>m.projectId!==command.projectId))throw Error('PAYMENT_RUN_CUSTODY_INVALID');
 const value=Object.freeze({...command,actionKey:makeKey(),members:Object.freeze(command.members.map(m=>Object.freeze({...m})))});
 if(!value.actionKey)throw Error('PAYMENT_RUN_CUSTODY_INVALID');
 const store=storeFor(owner);store.entries.set(command.projectId,Object.freeze({command:value,sending:false}));notify(store);return value;
}
// Compare identity rather than just Project: late responses cannot clear a
// replacement command. Explicit abandonment uses this same exact guard.
export function beginRunSend(owner:object,expected:PendingRun):boolean{
 const store=storeFor(owner),entry=store.entries.get(expected.projectId);
 if(entry?.command!==expected||entry.sending)return false;
 store.entries.set(expected.projectId,Object.freeze({command:expected,sending:true}));notify(store);return true;
}
export function finishRunSend(owner:object,expected:PendingRun,confirmed:boolean):boolean{
 const store=storeFor(owner),entry=store.entries.get(expected.projectId);
 if(entry?.command!==expected||!entry.sending)return false;
 if(confirmed)store.entries.delete(expected.projectId);else store.entries.set(expected.projectId,Object.freeze({command:expected,sending:false}));
 notify(store);return true;
}
export function releaseRun(owner:object,expected:PendingRun):boolean{
 const store=storeFor(owner),entry=store.entries.get(expected.projectId);
 if(entry?.command!==expected||entry.sending)return false;
 store.entries.delete(expected.projectId);notify(store);return true;
}
// Never show retained member facts just because a different payment in the
// Project is readable. Each original member must be in the current scoped list.
export function canReadPendingRun(command:PendingRun,projectId:string,rows:readonly {id:string;projectId:string;companyId:string}[]|undefined):boolean{
 if(!rows||command.projectId!==projectId||!rows.length)return false;
 const ids=new Set<string>();
 for(const row of rows){if(!row.id||row.projectId!==projectId||row.companyId!==command.companyId||ids.has(row.id))return false;ids.add(row.id);}
 return command.members.every(m=>ids.has(m.paymentId));
}
