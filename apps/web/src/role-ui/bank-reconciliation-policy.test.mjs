import assert from 'node:assert/strict';
import test from 'node:test';
import {bankActions,baht,lateChoices,pastedLines,satang,saveBody,statementCheck,statementDate} from '../finance/bank-reconciliation-policy.ts';
test('money and Thai dates are read exactly',()=>{
 assert.equal(satang('1,234.5'),123450n);assert.equal(satang('1.005'),null);assert.equal(baht(-5n),'-0.05');
 assert.equal(statementDate('31/01/2569'),'2026-01-31');assert.equal(statementDate('5/1/2026'),'2026-01-05');assert.equal(statementDate('31/02/2026'),null);assert.equal(statementDate('2026-01-05'),'2026-01-05');
});
test('pasted Excel rows become lines and bad rows are named, not guessed',()=>{
 const r=pastedLines('05/01/2026\t\t1,000.00\tREF\tSteel\n06/01/2026\t50\t\n07/01/2026\t1\t1\n01/02/2026\t1\nDate\tIn','2026-01');
 assert.deepEqual(r.lines.map(l=>[l.date,l.direction,l.amount,l.reference]),[['2026-01-05','OUTBOUND','1000.00','REF'],['2026-01-06','INBOUND','50.00','']]);assert.equal(r.errors.length,3);
});
test('a month is ready only when it adds up and every line is matched or explained',()=>{
 const [a,b]=pastedLines('05/01/2026\t\t100\n06/01/2026\t\t5','2026-01').lines,amounts=new Map([['p','60.00'],['q','40.00']]);
 assert.deepEqual(statementCheck('200','95',[a,b],amounts),{difference:0n,open:[1,2]});
 const done=[{...a,paymentIds:['p','q']},{...b,explanation:'Fee'}];assert.deepEqual(statementCheck('200','96',done,amounts),{difference:-100n,open:[]});
 assert.equal(saveBody(2,'200','95',done).lines[1].explanation,'Fee');assert.equal(saveBody(2,'x','95',done),null);
});
test('the preparer never checks the same month',()=>{
 const user=(id,...n)=>({id,permissions:n.map(x=>'finance.bank_reconciliation.'+x)}),row=state=>({state,events:[{action:'START',actor:{id:'porn'}}]});
 assert.deepEqual(bankActions(row('DRAFT'),user('porn','prepare')),['submit','cancel']);assert.deepEqual(bankActions(row('SUBMITTED'),user('porn','prepare','check')),[]);
 assert.deepEqual(bankActions(row('SUBMITTED'),user('nancy','check')),['check','return']);assert.deepEqual(bankActions(row('CHECKED'),user('nancy','check')),[]);
});
test('a later payment fits only the unexplained rest of a line in the same direction',()=>{
 const pay=(amount,paymentDirection='OUTBOUND',state='APPROVED')=>({amount,paymentDirection,state}),line={direction:'OUTBOUND',amount:'20.00',latePayments:[{payment:pay('15.00')},{payment:pay('5.00','OUTBOUND','CANCELLED')}]};
 assert.deepEqual(lateChoices(line,[pay('5'),pay('5.01'),pay('1','INBOUND')]).map(x=>x.amount),['5']);
});
