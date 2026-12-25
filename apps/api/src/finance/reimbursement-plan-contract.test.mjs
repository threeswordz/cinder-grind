import assert from 'node:assert/strict';
import test from 'node:test';
import {reimbursementActions,reimbursementCommand,reimbursementInput} from '../../dist/finance/reimbursement-contract.js';
import {paymentPlanActions,paymentPlanCommand,paymentPlanInput} from '../../dist/finance/payment-plan-contract.js';
const id='11111111-1111-4111-8111-111111111111',docs=(...k)=>k.map(kind=>({kind,documentId:id})),base={requestKey:id,expectedVersion:1};
const each=(good,actions,command)=>{assert.deepEqual(Object.keys(good).sort(),Object.keys(actions).sort());for(const [action,extra] of Object.entries(good)){assert.ok(command(action,{...base,...extra},'2026-01-05'),action);assert.throws(()=>command(action,{...base,...extra,state:'PAID'},'2026-01-05'));if(Object.keys(extra).length)assert.throws(()=>command(action,base,'2026-01-05'),action);}};
test('a claim needs its receipt, proof of payment and reason, and cannot name its own route',()=>{
 const row={requestKey:id,amount:'10',spentOn:'2026-01-05',description:'Fuel',advanceReason:'Cash only',evidence:docs('PAYMENT_PROOF','RECEIPT')};
 assert.deepEqual(reimbursementInput(row,'2026-01-05').evidence.map(e=>e.kind),['RECEIPT','PAYMENT_PROOF']);assert.equal(reimbursementInput({...row,evidence:docs('PRIOR_APPROVAL','PAYMENT_PROOF','RECEIPT')},'2026-01-05').evidence.length,3);
 for(const c of [{evidence:docs('RECEIPT')},{evidence:docs('RECEIPT','RECEIPT')},{amount:'0'},{spentOn:'2026-01-06'},{advanceReason:''},{needsReview:false},{claimantUserId:id}])assert.throws(()=>reimbursementInput({...row,...c},'2026-01-05'),JSON.stringify(c));
 each({REVIEW:{},APPROVE:{},RECEIVE:{},REJECT:{reason:'r'},CANCEL:{reason:'r'},FAIL:{reason:'r',evidence:docs('FAILURE_PROOF')},PAY:{method:'TRANSFER',date:'2026-01-05',reference:'R',evidence:docs('TRANSFER_SLIP')}},reimbursementActions,reimbursementCommand);
 assert.throws(()=>reimbursementCommand('PAY',{...base,method:'CASH',date:'2026-01-05',evidence:docs('SIGNED_VOUCHER')},'2026-01-05'));
});
test('a plan has at least two dated instalments and both documents',()=>{
 const row={requestKey:id,supplierInvoiceId:id,conditions:'c',instalments:[{amount:'1',dueDate:'2026-02-15'},{amount:'2',dueDate:'2026-03-15'}],evidence:docs('CREDITOR_CONFIRMATION','CONTRACT')};
 assert.equal(paymentPlanInput(row).instalments.length,2);
 for(const c of [{instalments:row.instalments.slice(1)},{instalments:[...row.instalments].reverse()},{instalments:[row.instalments[0],row.instalments[0]]},{evidence:docs('CONTRACT')},{conditions:' '},{amount:'3'}])assert.throws(()=>paymentPlanInput({...row,...c}),JSON.stringify(c));
 each({CONFIRM:{},RECORD:{},APPROVE:{},CANCEL:{reason:'r'},PAY:{instalmentId:id,date:'2026-02-15',paymentMethod:'Transfer'}},paymentPlanActions,paymentPlanCommand);
});
