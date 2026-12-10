import test from 'node:test';
import assert from 'node:assert/strict';
import {sendInvoiceAction as send,pendingInvoiceAction as pending,canRetryInvoiceAction as retry,discardInvoiceAction as discard,subscribeInvoiceActions as subscribe} from './invoice-workflow-command.ts';
const p='a'.repeat(64),q='b'.repeat(64);
const scope=(kind='supplier')=>({kind,companyId:'C',projectId:'P',invoiceId:'I',partyId:'V'});
const context=(kind='supplier',overrides={})=>({...scope(kind),fresh:true,reviewed:true,state:'DRAFT',reviewPin:p,approvalId:null,permissions:['view','submit','approve','reject'].map(a=>'finance.'+kind+'_invoice.'+a),...overrides});
const input=(kind='supplier',overrides={})=>({...scope(kind),action:'submit',argument:'WF',expectedReviewPin:p,approvalId:null,...overrides});
const receipt=(kind='supplier',overrides={})=>({data:{id:'I',companyId:'C',projectId:'P',project:{id:'P'},state:'SUBMITTED',reviewPin:q,approvalInstanceId:'A',approvalInstance:{id:'A',approvalState:overrides.state??'SUBMITTED',workflow:{workflowCode:'WF'}},...(kind==='supplier'?{supplierId:'V',supplier:{id:'V'}}:{customerId:'V',customer:{id:'V'}}),items:[{id:'L',companyId:'C',projectId:'P',[kind==='supplier'?'supplierInvoiceId':'clientInvoiceId']:'I'}],...overrides}});
for(const kind of ['supplier','client'])test(kind+' lost submit response recovers original command after state/pin advances',async()=>{
 const owner={},draft=input(kind),sent=[];let updates=0;const off=subscribe(owner,()=>updates++);
 await assert.rejects(()=>send(owner,context(kind),draft,()=> 'original',async c=>{sent.push(c);throw Error('lost');}),/lost/);
 draft.argument='OTHER';const command=pending(owner,scope(kind)).command;assert.equal(command.argument,'WF');assert.ok(Object.isFrozen(command));
 const fresh=context(kind,{state:'APPROVED',reviewPin:q,approvalId:'A',reviewed:false});assert.equal(retry(fresh,command),true);
 await send(owner,fresh,null,()=>assert.fail('new key'),async c=>{sent.push(c);return receipt(kind,{state:'APPROVED'});});assert.equal(sent[0],sent[1]);assert.equal(pending(owner,scope(kind)),undefined);assert.equal(updates,4);off();
});
test('stale, unreviewed, wrong party and missing permissions cannot send new action',async()=>{
 for(const c of [context('supplier',{fresh:false}),context('supplier',{reviewed:false}),context('supplier',{partyId:'OTHER'}),context('supplier',{reviewPin:q}),context('supplier',{permissions:['finance.supplier_invoice.submit']})])await assert.rejects(()=>send({},c,input(),()=> 'k',async()=>assert.fail()),/review/);
});
test('outstanding command blocks a different action, scope and permission denial hide replay',async()=>{
 const owner={};await assert.rejects(()=>send(owner,context(),input(),()=> 'k',async()=>{throw Error('lost');}),/lost/);const c=pending(owner,scope()).command;
 assert.equal(pending(owner,scope('client')),undefined);assert.equal(pending({},scope()),undefined);
 for(const patch of [{fresh:false},{permissions:['finance.supplier_invoice.view']},{partyId:'OTHER'},{state:'APPROVED',approvalId:null}])assert.equal(retry(context('supplier',patch),c),false);
 await assert.rejects(()=>send(owner,context(),input('supplier',{argument:'NEW'}),()=> 'new',async()=>assert.fail()),/outstanding/);assert.equal(discard(owner,c),true);assert.equal(discard(owner,c),false);
});
test('intermediate approval can recover on same approval instance; different instance denied',async()=>{
 const owner={},c=context('client',{state:'SUBMITTED',approvalId:'A'}),i=input('client',{action:'approve',argument:'comment',approvalId:'A'});await assert.rejects(()=>send(owner,c,i,()=> 'k',async()=>{throw Error('lost');}),/lost/);const command=pending(owner,scope('client')).command;
 const advanced=context('client',{state:'SUBMITTED',approvalId:'A',reviewPin:q,reviewed:false});assert.equal(retry({...advanced,approvalId:'OTHER'},command),false);
 await send(owner,advanced,null,()=>assert.fail(),async got=>{assert.equal(got,command);return receipt('client');});assert.equal(pending(owner,scope('client')),undefined);
});
test('wrong scope, unchanged pin, wrong workflow, duplicate line, wrong state retain command',async()=>{
 const owner={};const good=receipt();for(const patch of [{id:'J'},{companyId:'D'},{projectId:'Q'},{supplierId:'X'},{reviewPin:p},{approvalInstance:{id:'A',approvalState:'SUBMITTED',workflow:{workflowCode:'OTHER'}}},{items:[good.data.items[0],good.data.items[0]]},{state:'DRAFT'}]){
 await assert.rejects(()=>send(owner,context(),pending(owner,scope())?null:input(),()=> 'k',async()=>receipt('supplier',patch)),/did not confirm/);assert.equal(pending(owner,scope()).command.actionKey,'k');}
 await send(owner,context(),null,()=>assert.fail(),async()=>good);assert.equal(pending(owner,scope()),undefined);
});
test('reject requires a rejected receipt; concurrent send and discard denied',async()=>{
 const owner={},c=context('supplier',{state:'SUBMITTED',approvalId:'A'}),i=input('supplier',{action:'reject',argument:null,approvalId:'A'});let resolve;
 const first=send(owner,c,i,()=> 'k',()=>new Promise(done=>{resolve=done;}));const command=pending(owner,scope()).command;assert.equal(discard(owner,command),false);await assert.rejects(()=>send(owner,c,null,()=> 'new',async()=>assert.fail()),/already/);resolve(receipt());await assert.rejects(first,/did not confirm/);
 await send(owner,{...c,state:'REJECTED',reviewPin:q},null,()=>assert.fail(),async()=>receipt('supplier',{state:'REJECTED'}));assert.equal(pending(owner,scope()),undefined);
});

for(const kind of ['supplier','client'])for(const action of ['submit','approve','reject'])test(`${kind} ${action}: contradictory approval instance receipt cannot release custody`,async()=>{
 const owner={},scope={kind,companyId:'C',projectId:'P',invoiceId:'I',partyId:'V'};
 const context={...scope,fresh:true,reviewed:true,state:action==='submit'?'DRAFT':'SUBMITTED',reviewPin:p,approvalId:action==='submit'?null:'A',permissions:['finance.'+kind+'_invoice.view','finance.'+kind+'_invoice.'+action]};
 const input={...scope,action,argument:action==='submit'?'WF':null,expectedReviewPin:p,approvalId:context.approvalId};
 const row={id:'I',companyId:'C',projectId:'P',project:{id:'P'},state:action==='reject'?'REJECTED':'SUBMITTED',reviewPin:q,approvalInstanceId:'WRONG',approvalInstance:{id:'A',approvalState:action==='reject'?'REJECTED':'SUBMITTED',workflow:{workflowCode:'WF'}},...(kind==='supplier'?{supplierId:'V',supplier:{id:'V'}}:{customerId:'V',customer:{id:'V'}}),items:[]};
 await assert.rejects(()=>send(owner,context,input,()=> 'original',async()=>({data:row})),/did not confirm/);
 const command=pending(owner,scope).command;
 for(const bad of [null,undefined])await assert.rejects(()=>send(owner,context,null,()=>assert.fail('new key'),async()=>({data:{...row,approvalInstanceId:bad}})),/did not confirm/);
 await send(owner,context,null,()=>assert.fail('new key'),async c=>{assert.equal(c,command);return {data:{...row,approvalInstanceId:'A'}};});
 assert.equal(pending(owner,scope),undefined);
});

for(const kind of ['supplier','client'])for(const action of ['submit','approve','reject'])test(`${kind} ${action}: approval state must match invoice state`,async()=>{
 const owner={},scope={kind,companyId:'C',projectId:'P',invoiceId:'I',partyId:'V'},context={...scope,fresh:true,reviewed:true,state:action==='submit'?'DRAFT':'SUBMITTED',reviewPin:p,approvalId:action==='submit'?null:'A',permissions:['finance.'+kind+'_invoice.view','finance.'+kind+'_invoice.'+action]};
 const input={...scope,action,argument:action==='submit'?'WF':null,expectedReviewPin:p,approvalId:context.approvalId};
 const state=action==='reject'?'REJECTED':'APPROVED';
 const row={id:'I',companyId:'C',projectId:'P',project:{id:'P'},state,reviewPin:q,approvalInstanceId:'A',approvalInstance:{id:'A',approvalState:'SUBMITTED',workflow:{workflowCode:'WF'}},...(kind==='supplier'?{supplierId:'V',supplier:{id:'V'}}:{customerId:'V',customer:{id:'V'}}),items:[]};
 await assert.rejects(()=>send(owner,context,input,()=> 'original',async()=>({data:row})),/did not confirm/);
 const command=pending(owner,scope).command;
 await assert.rejects(()=>send(owner,context,null,()=>assert.fail('new key'),async()=>({data:{...row,approvalInstance:{...row.approvalInstance,approvalState:undefined}}})),/did not confirm/);
 await send(owner,context,null,()=>assert.fail('new key'),async c=>{assert.equal(c,command);return {data:{...row,approvalInstance:{...row.approvalInstance,approvalState:state}}};});
 assert.equal(pending(owner,scope),undefined);
});
