import assert from 'node:assert/strict';
import test from 'node:test';
import {borrowingCommand,borrowingInput,borrowingProof,lenderKinds} from '../../dist/finance/company-borrowing-contract.js';
import {debtSide,ledgerKinds} from '../../dist/accounting/ledger-entry-contract.js';
const id=n=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0'),papers=(...kinds)=>kinds.map((kind,n)=>({kind,documentId:id(n+1)})),today='2026-12-27';
const base={requestKey:id(9),lenderKind:'DIRECTOR',lenderName:' Synthetic lender ',agreementReference:'A-1',agreedOn:'2026-12-01',purpose:'Working capital',principal:'100.00',interestBearing:false,evidence:papers('AGREEMENT')};
test('an agreement needs a listed lender, a signed paper, an amount and an answer about interest',()=>{
 const row=borrowingInput(base,today);assert.deepEqual([row.lenderName,row.principal.toFixed(2),row.interestTerms],['Synthetic lender','100.00',null]);
 assert.equal(borrowingInput({...base,interestBearing:true,interestTerms:'5% a year'},today).interestTerms,'5% a year');
 for(const bad of [{lenderKind:'EMPLOYEE'},{lenderKind:undefined},{lenderName:' '},{agreementReference:''},{purpose:''},{principal:'0'},{principal:'1.001'},{principal:'-1'},{agreedOn:'2026-12-28'},{interestBearing:undefined},{interestBearing:'no'},{interestBearing:true},{interestTerms:'5%'},{evidence:[]},{rate:'5'},{direction:'LEND'}])assert.throws(()=>borrowingInput({...base,...bad},today),JSON.stringify(bad));
});
const step={requestKey:id(9),expectedVersion:2},receive={...step,amount:'50',method:'TRANSFER',date:'2026-12-10',reference:'R1',evidence:papers('TRANSFER_SLIP')};
test('each way of receiving money asks for its own papers',()=>{
 assert.equal(borrowingCommand('RECEIVE',receive,today).money.amount.toFixed(2),'50.00');assert.equal(borrowingCommand('RECEIVE',{...receive,method:'CASH',reference:undefined,evidence:papers('COMPANY_RECEIPT')},today).money.reference,null);
 for(const bad of [{amount:'0'},{amount:undefined},{method:'OTHER'},{reference:' '},{date:'2026-12-28'},{evidence:papers('COMPANY_RECEIPT')},{method:'CHEQUE',evidence:papers('CHEQUE_COPY')},{receiptId:id(1)},{reason:'x'}])assert.throws(()=>borrowingCommand('RECEIVE',{...receive,...bad},today),JSON.stringify(bad));
 assert.deepEqual(['TRANSFER','CHEQUE','CASH'].map(borrowingProof),['TRANSFER_SLIP','CHEQUE_COPY','COMPANY_RECEIPT']);
});
test('a step on money names the receipt, and every refusal or withdrawal says why',()=>{
 assert.equal(borrowingCommand('CONFIRM',{...step,receiptId:id(3)},today).receiptId,id(3));assert.throws(()=>borrowingCommand('CONFIRM',step,today));assert.throws(()=>borrowingCommand('APPROVE',{...step,receiptId:id(3)},today));
 for(const action of ['REJECT','CANCEL']){assert.equal(borrowingCommand(action,{...step,reason:' No '},today).reason,'No');assert.throws(()=>borrowingCommand(action,step,today));}
 for(const action of ['REFUSE','WITHDRAW'])assert.throws(()=>borrowingCommand(action,{...step,receiptId:id(3)},today));
 assert.throws(()=>borrowingCommand('RETURN',{...step,receiptId:id(3),reason:'x'},today));assert.equal(borrowingCommand('RETURN',{...step,receiptId:id(3),reason:'x',evidence:papers('RETURN_PROOF')},today).evidence.length,1);
});
test('every kind of lender has its own ledger movements, always with a debt side',()=>{
 for(const kind of lenderKinds)for(const [part,side] of [['BANK','creditAccountId'],['CASH','creditAccountId'],['BANK_BACK','debitAccountId']]){const name='BORROWING_'+kind+'_'+part;assert.ok(ledgerKinds.includes(name)&&name.length<=30);assert.equal(debtSide(name),side);}
 assert.equal(debtSide('INCOME_SCRAP_BANK'),null);
});
