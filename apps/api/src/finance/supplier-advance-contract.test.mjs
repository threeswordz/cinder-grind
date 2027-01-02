import assert from 'node:assert/strict';
import test from 'node:test';
import {advanceActions,advanceCommand,advanceInput} from '../../dist/finance/supplier-advance-contract.js';
const id='11111111-1111-4111-8111-111111111111',docs=(...k)=>k.map(kind=>({kind,documentId:id}));
const row={requestKey:id,supplierId:id,amount:'10',reason:'Piles',recovery:'INSTALMENTS',recoveryTerms:'10% per bill',evidence:docs('AGREEMENT','QUOTATION','DEPOSIT_REQUEST')};
test('a deposit without a purchase order needs all three documents, a reason and its agreement terms',()=>{
 assert.deepEqual(advanceInput(row).evidence.map(e=>e.kind),['QUOTATION','DEPOSIT_REQUEST','AGREEMENT']);
 assert.equal(advanceInput({...row,purchaseOrderId:id,evidence:docs('DEPOSIT_REQUEST')}).purchaseOrderId,id);
 for(const change of [{evidence:docs('QUOTATION','DEPOSIT_REQUEST')},{evidence:docs('QUOTATION','QUOTATION','AGREEMENT')},{purchaseOrderId:id},{reason:' '},{recoveryTerms:''},{recovery:'SMALL'},{amount:'0'},{state:'CONFIRMED'}])assert.throws(()=>advanceInput({...row,...change}),JSON.stringify(change));
});
test('each step takes only its own facts',()=>{
 const base={requestKey:id,expectedVersion:1},good={CONFIRM:{},CANCEL:{reason:'r'},PAY:{date:'2026-01-05',paymentMethod:'Cheque'},APPLY:{invoiceId:id},REFUND_DUE:{reason:'r'},REFUND:{amount:'1',date:'2026-01-05',evidence:docs('REFUND_PROOF')}};
 assert.deepEqual(Object.keys(good).sort(),Object.keys(advanceActions).sort());
 for(const [action,extra] of Object.entries(good)){assert.ok(advanceCommand(action,{...base,...extra},'2026-01-05'));assert.throws(()=>advanceCommand(action,{...base,...extra,supplierId:id}));if(Object.keys(extra).length)assert.throws(()=>advanceCommand(action,base),action);}
 assert.throws(()=>advanceCommand('REFUND',{...base,...good.REFUND,date:'2026-01-06'},'2026-01-05'));
});
