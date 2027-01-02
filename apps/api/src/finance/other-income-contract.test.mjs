import assert from 'node:assert/strict';
import test from 'node:test';
import {incomeCommand,incomeInput,incomeKinds,proofKind} from '../../dist/finance/other-income-contract.js';
import {ledgerKinds} from '../../dist/accounting/ledger-entry-contract.js';
const id=n=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0'),papers=(...kinds)=>kinds.map((kind,n)=>({kind,documentId:id(n+1)})),today='2026-12-27';
const base={requestKey:id(9),kind:'SCRAP',payerName:' Synthetic buyer ',description:'Steel offcuts',amount:'100.00',agreedOn:'2026-12-01',evidence:papers('AGREEMENT')};
test('a record needs a listed kind, a payer, an agreement and an amount',()=>{
 const row=incomeInput(base,today);assert.deepEqual([row.payerName,row.amount.toFixed(2),row.dueOn,row.rentalFrom,row.payerTaxId],['Synthetic buyer','100.00',null,null,null]);
 for(const bad of [{kind:'LOAN'},{kind:undefined},{payerName:' '},{description:''},{amount:'0'},{amount:'1.001'},{amount:'-1'},{agreedOn:'2026-12-28'},{evidence:[]},{evidence:papers('OTHER')},{account:'x'},{rentalFrom:'2026-12-01'}])assert.throws(()=>incomeInput({...base,...bad},today),JSON.stringify(bad));
});
test('only a rental has a period, and it must have one',()=>{
 const rental={...base,kind:'RENTAL',rentalFrom:'2026-12-01',rentalThrough:'2027-01-31'};assert.equal(incomeInput(rental,today).rentalThrough.toISOString().slice(0,10),'2027-01-31');
 for(const bad of [{rentalFrom:undefined},{rentalThrough:undefined},{rentalThrough:'2026-11-30'}])assert.throws(()=>incomeInput({...rental,...bad},today));
});
const step={requestKey:id(9),expectedVersion:2},receive={...step,method:'TRANSFER',date:'2026-12-10',reference:'R1',withheld:'0',evidence:papers('TRANSFER_SLIP')};
test('each way of receiving money asks for its own papers, and withheld tax is always stated',()=>{
 assert.equal(incomeCommand('RECEIVE',receive,today).receipt.withheld.toFixed(2),'0.00');
 assert.equal(incomeCommand('RECEIVE',{...receive,method:'CHEQUE',evidence:papers('CHEQUE_COPY','CHEQUE_CLEARANCE','WHT_CERTIFICATE')},today).evidence.length,3);
 assert.equal(incomeCommand('RECEIVE',{...receive,method:'CASH',reference:undefined,evidence:papers('COMPANY_RECEIPT')},today).receipt.reference,null);
 for(const bad of [{method:'OTHER'},{withheld:undefined},{withheld:''},{withheld:0},{withheld:'-1'},{withheld:'1.001'},{reference:' '},{date:'2026-12-28'},{evidence:papers('COMPANY_RECEIPT')},{method:'CHEQUE',evidence:papers('CHEQUE_COPY')},{method:'CASH'},{reason:'x'}])assert.throws(()=>incomeCommand('RECEIVE',{...receive,...bad},today),JSON.stringify(bad));
 assert.deepEqual(['TRANSFER','CHEQUE','CASH'].map(proofKind),['TRANSFER_SLIP','CHEQUE_COPY','COMPANY_RECEIPT']);
});
test('refusal, withdrawal and money back need a reason; later papers need a paper',()=>{
 for(const action of ['REJECT','CANCEL']){assert.equal(incomeCommand(action,{...step,reason:' No '},today).reason,'No');assert.throws(()=>incomeCommand(action,step,today));}
 assert.throws(()=>incomeCommand('RETURN',{...step,reason:'x'},today));assert.equal(incomeCommand('RETURN',{...step,reason:'x',evidence:papers('RETURN_PROOF')},today).evidence.length,1);
 assert.throws(()=>incomeCommand('PAPERS',{...step,evidence:[]},today));assert.throws(()=>incomeCommand('PAPERS',{...step,evidence:papers('TRANSFER_SLIP')},today));assert.equal(incomeCommand('PAPERS',{...step,evidence:papers('WHT_CERTIFICATE')},today).evidence.length,1);
 assert.throws(()=>incomeCommand('APPROVE',{...step,expectedVersion:0},today));
});
test('every kind of income has its own ledger movements',()=>{
 for(const kind of incomeKinds)for(const part of ['BANK','CASH','TAX','BANK_BACK','TAX_BACK'])assert.ok(ledgerKinds.includes('INCOME_'+kind+'_'+part));assert.ok(ledgerKinds.every(kind=>kind.length<=30));
});
