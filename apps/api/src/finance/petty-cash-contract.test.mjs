import assert from 'node:assert/strict';
import test from 'node:test';
import {commandInput,fundInput,requestInput} from '../../dist/finance/petty-cash-contract.js';
const id='11111111-1111-4111-8111-111111111111',doc=kind=>({kind,documentId:id});
test('a fund starts without a caller limit or balance and only a site fund names a project',()=>{
 const main={requestKey:id,kind:'MAIN',custodianUserId:id};
 assert.equal(fundInput(main).projectId,null);assert.equal(fundInput({...main,kind:'SITE',projectId:id}).projectId,id);
 for(const change of [{limitAmount:'1'},{balance:'1'},{projectId:id},{kind:'SITE'},{kind:'OTHER'}])assert.throws(()=>fundInput({...main,...change}));
});
test('requests need a positive amount and a reason; only an expense may name a project',()=>{
 const row={requestKey:id,kind:'EXPENSE',amount:'10.50',description:'Nails',projectId:id};
 assert.equal(requestInput(row).amount.toFixed(2),'10.50');assert.equal(requestInput({...row,projectId:null}).projectId,null);
 for(const change of [{amount:'0'},{amount:'-1'},{amount:'1.001'},{amount:'Infinity'},{amount:'1e17'},{description:' '},{kind:'TOP_UP'},{state:'PAID'},{evidence:[doc('SIGNED_VOUCHER')]}])assert.throws(()=>requestInput({...row,...change}),JSON.stringify(change));
});
test('payment needs the voucher plus a receipt, or a certificate with its reason',()=>{
 const pay={requestKey:id,expectedVersion:1,amount:'5',recipientName:'Shop',date:'2026-01-05',evidence:[doc('SIGNED_VOUCHER'),doc('RECIPIENT_RECEIPT')]};
 const run=change=>commandInput('PAY',{...pay,...change},'2026-01-05');
 assert.equal(run({}).evidence.length,2);
 assert.ok(run({receiptMissingReason:'None given',evidence:[doc('SIGNED_VOUCHER'),doc('EXPENSE_CERTIFICATE')]}));
 for(const change of [{evidence:[doc('SIGNED_VOUCHER')]},{receiptMissingReason:'x'},{evidence:[doc('SIGNED_VOUCHER'),doc('EXPENSE_CERTIFICATE')]},{recipientName:''},{date:'2026-01-06'},{reason:'x'}])assert.throws(()=>run(change));
 assert.throws(()=>commandInput('REJECT',{requestKey:id,expectedVersion:1}));assert.throws(()=>commandInput('APPROVE',{requestKey:id,expectedVersion:1,amount:'5'}));
});
