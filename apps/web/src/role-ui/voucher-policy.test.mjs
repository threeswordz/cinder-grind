import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {baht,claimVoucher,paymentVoucher,pettyCashVoucher,voucherWords} from '../finance/voucher-policy.ts';
const person=name=>({displayName:name});
const payment=(over={})=>({state:'APPROVED',paymentNumber:'PAY-1',paymentDirection:'OUTBOUND',paymentDate:'2026-04-20T00:00:00.000Z',projectId:'p',amount:'1070.5',currencyCode:'THB',paymentMethod:'Cash',reference:null,
  supplier:{supplierName:'Seller'},customer:null,subcontractor:null,createdBy:person('Maker'),approvedBy:person('Checker'),
  supplierAllocations:[{allocatedAmount:'1000.00',supplierInvoice:{supplierInvoiceNumber:'SI-1',supplierReference:'INV-9'}}],clientAllocations:[],subcontractAllocations:[],...over});
test('a payment voucher shows recorded figures exactly, and only for an approved baht payment',()=>{
  const voucher=paymentVoucher(payment());
  assert.deepEqual([voucher.amount,voucher.date,voucher.party,voucher.lines],['1,070.50','20/04/2026',['จ่ายให้ / Pay to','Seller'],[['SI-1 · INV-9','1,000.00'],['ยังไม่จัดสรร / Not allocated','70.50']]]);
  assert.match(voucher.title,/Payment voucher/);assert.equal(voucher.note,null);
  for(const bad of [{state:'DRAFT'},{state:'SUBMITTED'},{state:'CANCELLED'},{currencyCode:'USD'},{amount:'999.99'}])assert.equal(paymentVoucher(payment(bad)),null);
  const receipt=paymentVoucher(payment({paymentDirection:'INBOUND',supplier:null,customer:{customerName:'Buyer'},supplierAllocations:[],amount:'0.05'}));
  assert.match(receipt.title,/Receipt voucher/);assert.match(receipt.note,/not a receipt or tax invoice/);assert.equal(receipt.amount,'0.05');
});
test('claim and petty cash vouchers exist from approval, and an unpaid one leaves the paid amount to be written',()=>{
  const claim={id:'abcdef12-0000',state:'APPROVED',projectId:'p',amount:'250.00',spentOn:'2026-04-02',description:'Nails',advanceReason:'Urgent',claimant:person('Worker'),reviewedBy:null,approvedBy:person('Boss'),paymentMethod:null,paidOn:null,paymentReference:null};
  assert.deepEqual([claimVoucher(claim).reference,claimVoucher(claim).date,claimVoucher(claim).approvals.length],['RB-ABCDEF12',null,1]);
  for(const state of ['SUBMITTED','REVIEWED','REJECTED','CANCELLED'])assert.equal(claimVoucher({...claim,state}),null);
  const petty={id:'12345678-0000',kind:'EXPENSE',state:'APPROVED',projectId:null,amount:'300.00',description:'Water',settledAmount:null,settledOn:null,recipientName:null,receiptMissingReason:null,requestedBy:person('Store'),reviewedBy:person('Check'),approvedBy:person('Boss')};
  const due=pettyCashVoucher(petty,'Main fund'),paid=pettyCashVoucher({...petty,state:'PAID',settledAmount:'280.25',settledOn:'2026-04-03',recipientName:'Shop'},'Main fund');
  assert.deepEqual([due.amount,due.paidAmountBlank,paid.amount,paid.paidAmountBlank,paid.date,paid.party[1]],['300.00',true,'280.25',false,'03/04/2026','Shop']);
  for(const bad of [{kind:'TOP_UP'},{kind:'LIMIT'},{kind:'RETURN'},{state:'SUBMITTED'}])assert.equal(pettyCashVoucher({...petty,...bad},'x'),null);
  assert.throws(()=>baht('1.234'));
});
test('every language has every word, and the voucher only reads',()=>{
  for(const words of Object.values(voucherWords))assert.deepEqual(Object.keys(words),Object.keys(voucherWords.en));
  assert.doesNotMatch(readFileSync(new URL('../finance/VoucherButton.tsx',import.meta.url),'utf8'),/method: '(POST|PUT|PATCH|DELETE)'|useMutation/);
});
