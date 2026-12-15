import test from 'node:test';
import assert from 'node:assert/strict';
import {previewSyntheticSettlementDraft as preview,verifySyntheticSettlementDraftReview as verify,reconcileSyntheticSettlementBatchInvoices as batchInvoices,reconcileSyntheticSettlementBatchAccounts as batchAccounts} from './settlement-draft-preview.ts';
const scope={companyId:'C',projectId:'P',counterpartyId:'S',currencyCode:'THB'};
const payment={...scope,id:'PAY',direction:'OUTBOUND',state:'APPROVED',cancelledAt:null,amount:'100.01',approvalId:'A',approvalActionId:'ACT',approvalWorkflowId:'WF',approvalStepNo:1,approvedAt:'2026-12-09T00:00:00.000Z',approvalCompletedAt:'2026-12-09T00:00:00.000Z',makerId:'M',checkerId:'N'};
const mapping={companyId:'C',revisionId:'R',fixtureOnly:true,debitAccountId:'D',creditAccountId:'K',direction:'OUTBOUND'};
const a={...scope,id:'A1',paymentId:'PAY',invoiceId:'I1',kind:'AP',amount:'60.01'};
const b={...scope,id:'A2',paymentId:'PAY',invoiceId:'I2',kind:'AP',amount:'40'};
const prior={...a,id:'A0',paymentId:'OTHER',amount:'5'};
const legacy={type:'APPROVAL_REFERENCE',approvalInstanceId:null};
const issued={type:'CONFIRMED_ISSUED',issuanceId:'ISS',confirmationId:'CONF',confirmedByUserId:'BILL-M',issuedByUserId:'BILL-N',snapshotHash:'a'.repeat(64)};
const invoices=[{...scope,id:'I1',kind:'AP',basis:'APPROVED',basisEvidence:legacy,amount:'80',approvedAllocated:'65.01'},{...scope,id:'I2',kind:'AP',basis:'APPROVED',basisEvidence:legacy,amount:'40',approvedAllocated:'40'}];
function run(fn){const old=process.env.NODE_ENV;process.env.NODE_ENV='test';try{return fn();}finally{if(old===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=old;}}
const call=(p=payment,rows=[a,b],back=[a,b,prior],inv=invoices,m=mapping)=>preview(p,rows,back,inv,m);
test('fully allocated AP draft ties both source populations and uses explicit fixture rule only',()=>run(()=>{const out=call();assert.equal(out.totalDebit,'100.01');assert.equal(out.totalCredit,'100.01');assert.deepEqual(out.lines.map(x=>[x.side,x.accountId,x.amount]),[['DEBIT','D','100.01'],['CREDIT','K','100.01']]);assert.deepEqual(out.source.allocationPins.map(x=>x.allocationId),['A1','A2']);assert.deepEqual(call(payment,[b,a],[prior,b,a]),out);assert.equal(out.postingAuthorized,false);assert.equal(out.journalPosted,false);assert.equal(out.bankSettlementVerified,false);}));
test('AR requires explicit inbound mapping and admitted invoice basis',()=>run(()=>{const rows=[a,b,prior].map(x=>({...x,kind:'AR'}));const targets=invoices.map((x,i)=>({...x,kind:'AR',basis:i?'CONFIRMED_ISSUED':'LEGACY_APPROVED',basisEvidence:i?issued:legacy}));const p={...payment,direction:'INBOUND'},m={...mapping,direction:'INBOUND'};assert.equal(call(p,rows.slice(0,2),rows,targets,m).source.direction,'INBOUND');assert.throws(()=>call(p,rows.slice(0,2),rows,targets,mapping),/HOLD/);assert.throws(()=>call(p,rows.slice(0,2),rows,targets.map(x=>({...x,basis:'APPROVED'})),m),/HOLD/);}));
test('AP and AR reconcile the selected payment, other approved allocations and remaining balance per invoice', () => run(() => {
 const expected = [
  {invoiceId: 'I1', invoiceAmount: '80.00', selectedPaymentAllocated: '60.01', otherApprovedAllocated: '5.00', approvedAllocated: '65.01', outstandingAmount: '14.99'},
  {invoiceId: 'I2', invoiceAmount: '40.00', selectedPaymentAllocated: '40.00', otherApprovedAllocated: '0.00', approvedAllocated: '40.00', outstandingAmount: '0.00'},
 ];
 const ap = call(payment, [b, a], [prior, b, a], [...invoices].reverse());
 assert.deepEqual(ap.invoiceBalances, expected);
 const receipts = [a, b, prior].map(row => ({...row, kind: 'AR'}));
 const receivables = invoices.map(row => ({...row, kind: 'AR', basis: 'CONFIRMED_ISSUED', basisEvidence: issued}));
 const ar = call({...payment, direction: 'INBOUND'}, receipts.slice(0, 2), receipts, receivables, {...mapping, direction: 'INBOUND'});
 assert.deepEqual(ar.invoiceBalances, expected);
 assert.equal(ar.bankSettlementVerified, false);
 const corrected = call(payment, [a, b], [a, b, {...prior, amount: '5.01'}], [
  {...invoices[0], approvedAllocated: '65.02'}, invoices[1],
 ]);
 assert.equal(corrected.invoiceBalances[0].outstandingAmount, '14.98');
 assert.equal(corrected.totalDebit, ap.totalDebit);
 assert.throws(() => verify(ap.source.reviewPin, corrected), /HOLD/);
}));
test('stale, omitted, duplicate and inconsistent source populations hold',()=>run(()=>{for(const [rows,back] of [[[a],[a,b,prior]],[[a,b],[a,b]],[[a,b],[a,b,prior,prior]],[[a,b],[{...a,amount:'60.02'},b,prior]],[[a,{...b,projectId:'Q'}],[a,b,prior]],[[a,b],[a,b,prior,{...a,id:'UNSEEN',amount:'0.01'}]]])assert.throws(()=>call(payment,rows,back),/HOLD/);}));
test('unapproved, cancelled, maker-checker overlap, wrong scope and nonfixture mapping hold',()=>run(()=>{for(const p of [{...payment,state:'DRAFT'},{...payment,cancelledAt:new Date()},{...payment,checkerId:'M'},{...payment,currencyCode:'USD'},{...payment,amount:'100.02'},{...payment,amount:'100.001'}])assert.throws(()=>call(p),/HOLD/);for(const m of [{...mapping,fixtureOnly:false},{...mapping,companyId:'X'},{...mapping,creditAccountId:'D'}])assert.throws(()=>call(payment,[a,b],[a,b,prior],invoices,m),/HOLD/);}));
test('non-test activation is denied',()=>{const old=process.env.NODE_ENV;process.env.NODE_ENV='production';try{assert.throws(()=>call(),/HOLD/);}finally{if(old===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=old;}});

test('equal totals cannot conceal duplicate payment/invoice allocation pairs',()=>run(()=>{
 const split={...a,id:'A3',amount:'20.01'},first={...a,amount:'40'};
 assert.throws(()=>call(payment,[first,split,b],[first,split,b,prior]),/HOLD/);
 const other={...prior,id:'A4',amount:'2'},priorSplit={...prior,amount:'3'};
 assert.throws(()=>call(payment,[a,b],[a,b,other,priorSplit]),/HOLD/);
}));
test('review identity binds canonical sources and mapping, not just unchanged journal amounts',()=>run(()=>{
 const original=call(),pin=original.source.reviewPin;
 assert.match(pin,/^[a-f0-9]{64}$/);
 assert.equal(verify(pin,call(payment,[b,a],[prior,b,a],[...invoices].reverse())).state,'SYNTHETIC_SETTLEMENT_REVIEW_VERIFIED');
 const normalized={...b,amount:'40.00'};
 assert.equal(call(payment,[a,normalized],[a,normalized,prior]).source.reviewPin,pin);
 for(const changed of [call({...payment,approvalId:'A-NEW'}),call({...payment,checkerId:'NEW'}),call(payment,[a,b],[a,b,{...prior,id:'A-NEW'}]),call(payment,[a,b],[a,b,prior],invoices.map((i,n)=>n===0?{...i,amount:'90'}:i)),call(payment,[a,b],[a,b,prior],invoices,{...mapping,revisionId:'R-NEW'}),call(payment,[a,b],[a,b,prior],invoices,{...mapping,debitAccountId:'D-NEW'})]){
  assert.equal(changed.totalDebit,original.totalDebit);assert.notEqual(changed.source.reviewPin,pin);assert.throws(()=>verify(pin,changed),/HOLD/);
 }
 assert.throws(()=>verify('bad',original),/HOLD/);
 assert.throws(()=>verify(pin,{...original,postingAuthorized:true}),/HOLD/);
}));

test('retained approval action and workflow identity changes invalidate the previous review even at equal totals',()=>run(()=>{
 const original=call();assert.equal(original.source.approvalActionId,'ACT');
 for(const patch of [{approvalActionId:'ACT-2'},{approvalWorkflowId:'WF-2'},{approvalStepNo:2},{approvedAt:'2026-12-09T00:00:01.000Z'},{approvalCompletedAt:'2026-12-09T00:00:01.000Z'}]){const fresh=call({...payment,...patch});assert.equal(fresh.totalDebit,original.totalDebit);assert.throws(()=>verify(original.source.reviewPin,fresh),/HOLD/);}
 for(const patch of [{approvalActionId:''},{approvalWorkflowId:''},{approvalStepNo:0},{approvedAt:'2026-12-09'},{approvalCompletedAt:'invalid'}])assert.throws(()=>call({...payment,...patch}),/HOLD/);
}));

test('review pins retain exact invoice basis evidence even when financial amounts are unchanged',()=>run(()=>{
 const initial=call(),changed=call(payment,[a,b],[a,b,prior],invoices.map((x,i)=>i?x:{...x,basisEvidence:{...legacy,approvalInstanceId:'OBSERVED-AP'}}));
 assert.equal(initial.totalDebit,changed.totalDebit);assert.throws(()=>verify(initial.source.reviewPin,changed),/HOLD/);
 const rows=[a,b,prior].map(x=>({...x,kind:'AR'})),p={...payment,direction:'INBOUND'},m={...mapping,direction:'INBOUND'};
 const targets=invoices.map((x,i)=>({...x,kind:'AR',basis:i?'CONFIRMED_ISSUED':'LEGACY_APPROVED',basisEvidence:i?issued:legacy}));
 const original=call(p,rows.slice(0,2),rows,targets,m);
 for(const patch of [{issuanceId:'ISS2'},{confirmationId:'CONF2'},{confirmedByUserId:'BILL-M2'},{issuedByUserId:'BILL-N2'},{snapshotHash:'b'.repeat(64)}]){
  const fresh=call(p,rows.slice(0,2),rows,[targets[0],{...targets[1],basisEvidence:{...issued,...patch}}],m);
  assert.equal(fresh.totalDebit,original.totalDebit);assert.throws(()=>verify(original.source.reviewPin,fresh),/HOLD/);
 }
 for(const e of [legacy,{...issued,snapshotHash:'bad'},{...issued,issuedByUserId:issued.confirmedByUserId},undefined])assert.throws(()=>call(p,rows.slice(0,2),rows,[targets[0],{...targets[1],basisEvidence:e}],m),/HOLD/);
}));

test('batch reconciliation counts a shared invoice once and separates selected and other approved allocations',()=>run(()=>{
 const first=call();
 const second=call({...payment,id:'OTHER',amount:'5'},[prior],[a,prior],[invoices[0]]);
 const expected=[
  {kind:'AP',invoiceId:'I1',invoiceAmount:'80.00',selectedBatchAllocated:'65.01',otherApprovedAllocated:'0.00',approvedAllocated:'65.01',outstandingAmount:'14.99'},
  {kind:'AP',invoiceId:'I2',invoiceAmount:'40.00',selectedBatchAllocated:'40.00',otherApprovedAllocated:'0.00',approvedAllocated:'40.00',outstandingAmount:'0.00'},
 ];
 assert.deepEqual(batchInvoices([first,second]),expected);
 assert.deepEqual(batchInvoices([second,first]),expected);
 assert.equal(batchInvoices([first])[0].otherApprovedAllocated,'5.00');
 const inconsistent=call({...payment,id:'OTHER',amount:'5'},[prior],[{...a,amount:'60.02'},prior],[{...invoices[0],approvedAllocated:'65.02'}]);
 assert.throws(()=>batchInvoices([first,inconsistent]),/HOLD/);
 assert.throws(()=>batchInvoices([first,first]),/HOLD/);
 const distinctOverallocated={...second,source:{...second.source,paymentId:'DIFFERENT'},invoiceBalances:[{...second.invoiceBalances[0],selectedPaymentAllocated:'6.00',otherApprovedAllocated:'59.01'}],totalDebit:'6.00',totalCredit:'6.00'};
 assert.throws(()=>batchInvoices([first,distinctOverallocated]),/HOLD/);
 const arRows=[a,b,prior].map(row=>({...row,kind:'AR'}));
 const ar=call({...payment,id:'AR-PAY',direction:'INBOUND'},arRows.slice(0,2).map(row=>({...row,paymentId:'AR-PAY'})),arRows.map(row=>row.paymentId==='PAY'?{...row,paymentId:'AR-PAY'}:row),invoices.map(row=>({...row,kind:'AR',basis:'LEGACY_APPROVED'})),{...mapping,direction:'INBOUND'});
 const mixed=batchInvoices([first,ar]);
 assert.equal(mixed.length,4);
 assert.deepEqual(mixed.map(row=>row.kind),['AP','AP','AR','AR']);
}));

test('batch account movements preserve gross debit and credit instead of netting shared cash',()=>run(()=>{
 const ap=call(payment,[a,b],[a,b,prior],invoices,{...mapping,debitAccountId:'AP',creditAccountId:'CASH'});
 const rows=[a,b,prior].map(row=>({...row,kind:'AR',paymentId:row.paymentId==='PAY'?'RECEIPT':row.paymentId}));
 const ar=call({...payment,id:'RECEIPT',direction:'INBOUND'},rows.slice(0,2),rows,invoices.map(row=>({...row,kind:'AR',basis:'LEGACY_APPROVED'})),{...mapping,direction:'INBOUND',debitAccountId:'CASH',creditAccountId:'AR'});
 const actual=batchAccounts([ap,ar]);
 assert.deepEqual(actual.accountMovements,[
  {accountId:'AP',debit:'100.01',credit:'0.00'},
  {accountId:'AR',debit:'0.00',credit:'100.01'},
  {accountId:'CASH',debit:'100.01',credit:'100.01'},
 ]);
 assert.equal(actual.outboundTotal,'100.01');
 assert.equal(actual.inboundTotal,'100.01');
 assert.equal(actual.totalDebit,'200.02');
 assert.equal(actual.totalCredit,'200.02');
 assert.deepEqual(batchAccounts([ar,ap]),actual);
 for(const lines of [[{...ap.lines[0],amount:'100.00'},ap.lines[1]],[ap.lines[0],{...ap.lines[1],accountId:'AP'}],[...ap.lines,ap.lines[0]]]){
  assert.throws(()=>batchAccounts([{...ap,lines},ar]),/HOLD/);
 }
}));
