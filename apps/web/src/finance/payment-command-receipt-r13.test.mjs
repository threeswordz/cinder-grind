import test from 'node:test';
import assert from 'node:assert/strict';
import {requirePaymentReceipt as check,requireAllocationCorrectionReceipt as correction,submitCorrection,pendingCorrectionState,discardCorrection,subscribeCorrections,readDraftAllocationCapacity,withinDraftAllocationCapacity,formatAllocationMinor} from './payment-command-receipt.ts';
const expected={projectId:'P',id:'A',companyId:'C'};
const receipt={data:{...expected,state:'SUBMITTED'}};
test('exact existing payment identity retains original result and accepts later canonical state on replay',()=>{assert.equal(check(receipt,expected),receipt);const later={data:{...receipt.data,state:'APPROVED'}};assert.equal(check(later,expected),later);});
test('substituted project, company, payment or missing identity fails before caller can clear retry key',()=>{for(const change of [{projectId:'Q'},{id:'B'},{companyId:'D'},{id:''},{companyId:''}])assert.throws(()=>check({data:{...receipt.data,...change}},expected),/PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH/);assert.throws(()=>check({},expected),/PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH/);});
test('new draft receipt is constrained by known project without inventing a preassigned id or company',()=>{assert.equal(check(receipt,{projectId:'P'}),receipt);assert.throws(()=>check(receipt,{projectId:'Q'}),/PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH/);});

test('allocation correction confirms exact target, new identity and monetary amount',()=>{
 const types=[['SUPPLIER_INVOICE','supplierAllocations','supplierInvoice'],['CLIENT_INVOICE','clientAllocations','clientInvoice'],['SUBCONTRACT_CERTIFICATION','subcontractAllocations','subcontractCertification']];
 for(const [targetType,key,target] of types){
  const command={...expected,targetType,targetId:'T',allocationId:'OLD',amount:'45'};
  const entry={id:'NEW',allocatedAmount:'45.00',[target]:{id:'T'}};
  const good={data:{...receipt.data,supplierAllocations:[],clientAllocations:[],subcontractAllocations:[],[key]:[entry]}};
  assert.equal(correction(good,command),good);
  for(const invalid of [[{...entry,id:'OLD'}],[{...entry,allocatedAmount:'44.99'}],[{...entry,[target]:{id:'WRONG'}}],[entry,{...entry,id:'OTHER'}],[],undefined]){
   assert.throws(()=>correction({data:{...good.data,[key]:invalid}},command),/PAYMENT_ALLOCATION_CORRECTION_RECEIPT_INVALID/);
  }
  assert.throws(()=>correction({data:{...good.data,companyId:'D'}},command),/PAYMENT_COMMAND_RECEIPT_SCOPE_MISMATCH/);
 }
});

const ctx=(overrides={})=>({companyId:'C',projectId:'P',paymentId:'A',fresh:true,draft:true,permissions:['finance.payment.view','finance.payment.edit'],...overrides});
const input=()=>({companyId:'C',projectId:'P',paymentId:'A',allocationId:'OLD',targetType:'CLIENT_INVOICE',targetId:'T',amount:'45'});
const pending=owner=>pendingCorrectionState(owner,'C','P','A');
const goodReceipt=()=>({data:{...expected,state:'APPROVED',supplierAllocations:[],clientAllocations:[{id:'NEW',allocatedAmount:'45.00',clientInvoice:{id:'T'}}],subcontractAllocations:[]}});
test('lost response retains detached exact command; retry after refresh and later state uses original ID and key',async()=>{
 const owner={},draft=input(),calls=[],states=[];const stop=subscribeCorrections(owner,()=>states.push(pending(owner)?.sending??null));
 await assert.rejects(submitCorrection(owner,ctx(),draft,()=> 'key-1',async c=>{calls.push(c);throw Error('lost');}),/lost/);
 draft.amount='99';draft.allocationId='OTHER';const retained=pending(owner).command;
 assert.ok(Object.isFrozen(retained));assert.equal(retained.amount,'45');assert.equal(retained.allocationId,'OLD');
 await submitCorrection(owner,ctx({draft:false}),null,()=>{throw Error('new key');},async c=>{calls.push(c);return goodReceipt();});
 assert.equal(calls[0],calls[1]);assert.equal(pending(owner),undefined);assert.deepEqual(states,[true,false,true,null]);stop();
});
test('outstanding correction rejects new command, scope and permission loss; no unauthorized send',async()=>{
 const owner={};await assert.rejects(submitCorrection(owner,ctx(),input(),()=> 'key-1',async()=>{throw Error('lost');}));
 const original=pending(owner).command;let sent=0;const send=async()=>{sent++;return goodReceipt();};
 for(const delta of [{fresh:false},{permissions:[]},{permissions:['finance.payment.view']}])
  await assert.rejects(submitCorrection(owner,ctx(delta),null,()=> 'key-2',send),/NOT_AUTHORIZED/);
 for(const delta of [{companyId:'D'},{projectId:'Q'},{paymentId:'B'}])
  await assert.rejects(submitCorrection(owner,ctx(delta),null,()=> 'key-2',send),/NO_RETRY/);
 await assert.rejects(submitCorrection(owner,ctx(),input(),()=> 'key-2',send),/OUTSTANDING/);
 assert.equal(sent,0);assert.equal(pending(owner).command,original);assert.equal(pending({}),undefined);
});
test('in-flight retry and discard rejected; wrong receipt retains command; explicit discard does not send',async()=>{
 const owner={};let resolve;
 const first=submitCorrection(owner,ctx(),input(),()=> 'key-1',()=>new Promise(r=>{resolve=r;}));
 const original=pending(owner).command;
 assert.equal(discardCorrection(owner,original),false);
 await assert.rejects(submitCorrection(owner,ctx(),null,()=> 'key-2',async()=>goodReceipt()),/IN_FLIGHT/);
 resolve({data:{...goodReceipt().data,clientAllocations:[]}});await assert.rejects(first,/RECEIPT_INVALID/);
 assert.equal(pending(owner).command,original);assert.equal(pending(owner).sending,false);
 assert.equal(discardCorrection(owner,original),true);assert.equal(pending(owner),undefined);
});
test('new correction requires a fresh Draft, exact scope and valid positive decimal',async()=>{
 let sends=0;const send=async()=>{sends++;return goodReceipt();};
 for(const [context,command] of [[ctx({draft:false}),input()],[ctx({paymentId:'B'}),input()],[ctx(),{...input(),amount:'0'}],[ctx(),{...input(),amount:'1.001'}],[ctx(),{...input(),targetType:'UNKNOWN'}]])
  await assert.rejects(submitCorrection({},context,command,()=> 'key',send),/SCOPE_OR_STATE_MISMATCH|INPUT_INVALID/);
 assert.equal(sends,0);
});

test('draft allocation ceiling uses exact satang and restores only original row capacity when correcting',()=>{
 const row={state:'DRAFT',amount:'9007199254740993.01',currencyCode:'THB',paymentDirection:'OUTBOUND',
 supplierId:'S',customerId:null,subcontractorId:null,supplierAllocations:[{id:'OLD',allocatedAmount:'9007199254740992.99',supplierInvoice:{id:'T'}}],clientAllocations:[],subcontractAllocations:[]};
 const cap=readDraftAllocationCapacity(row);
 assert.equal(formatAllocationMinor(cap.remaining),'0.02');assert.equal(formatAllocationMinor(cap.allocated),'9007199254740992.99');
 assert.ok(cap.targets.has('SUPPLIER_INVOICE:T'));
 assert.equal(withinDraftAllocationCapacity(cap,'0.02'),true);
 assert.equal(withinDraftAllocationCapacity(cap,'0.03'),false);
 assert.equal(withinDraftAllocationCapacity(cap,'9007199254740993.01','OLD'),true);
 assert.equal(withinDraftAllocationCapacity(cap,'9007199254740993.02','OLD'),false);
 assert.equal(withinDraftAllocationCapacity(cap,'9007199254740992.99','OLD'),false);
 assert.equal(withinDraftAllocationCapacity(cap,'1','UNKNOWN'),false);
 for(const invalid of ['0','-1','1.001','1e0',''])assert.equal(withinDraftAllocationCapacity(cap,invalid),false);
 for(const bad of [{...row,state:'APPROVED'},{...row,amount:'1'},{...row,supplierAllocations:[...row.supplierAllocations,...row.supplierAllocations]},
  {...row,supplierAllocations:[...row.supplierAllocations,{...row.supplierAllocations[0],id:'OTHER'}]},
  {...row,paymentDirection:'INBOUND',customerId:'C'},{...row,supplierAllocations:[{...row.supplierAllocations[0],allocatedAmount:'-1'}]}])
  assert.equal(readDraftAllocationCapacity(bad),null);
});

test('correction receipt rejects unrelated invalid allocations and retains exact command for retry',async()=>{
 const command={...expected,targetType:'CLIENT_INVOICE',targetId:'T',allocationId:'OLD',amount:'45'};
 const good=goodReceipt(),other={id:'OTHER',allocatedAmount:'1.00',clientInvoice:{id:'U'}};
 const valid={data:{...good.data,clientAllocations:[...good.data.clientAllocations,other]}};
 assert.equal(correction(valid,command),valid);
 for(const bad of [{...other,allocatedAmount:'0'},{...other,allocatedAmount:'1.001'},{...other,clientInvoice:{id:''}},
   {...other,clientInvoice:{id:'T'}},{...other,id:'NEW'},{...other,id:'OLD'}]){
  assert.throws(()=>correction({data:{...good.data,clientAllocations:[...good.data.clientAllocations,bad]}},command),/RECEIPT_INVALID/);
 }
 const mixed={data:{...good.data,supplierAllocations:[{id:'S',allocatedAmount:'1',supplierInvoice:{id:'X'}}]}};
 assert.throws(()=>correction(mixed,command),/RECEIPT_INVALID/);
 assert.throws(()=>correction(good,{...command,targetType:'UNKNOWN'}),/RECEIPT_INVALID/);
 const owner={};
 await assert.rejects(submitCorrection(owner,ctx(),input(),()=> 'key-1',async()=>mixed),/RECEIPT_INVALID/);
 assert.equal(pending(owner).command.actionKey,'key-1');
 await submitCorrection(owner,ctx(),null,()=>{throw Error('new key');},async()=>valid);
 assert.equal(pending(owner),undefined);
});
