import assert from 'node:assert/strict';
import test from 'node:test';
import {Prisma} from '@prisma/client';
import {bankCommand,bankProblems,bankStart,monthEnd,nextMonth} from '../../dist/finance/bank-reconciliation-contract.js';
const id='11111111-1111-4111-8111-111111111111',base={requestKey:id,expectedVersion:1},d=v=>new Prisma.Decimal(v);
const start={requestKey:id,bankName:'Bank',accountNumber:'123-4-56789-0',month:'2026-02',openingBalance:'-5.50',closingBalance:'0'};
test('a month starts with a plain account number and exact balances',()=>{
 const row=bankStart(start);assert.equal(row.accountNumber,'1234567890');assert.equal(row.openingBalance.toFixed(2),'-5.50');
 assert.equal(monthEnd(row.month).toISOString().slice(0,10),'2026-02-28');assert.equal(nextMonth(row.month,-2).toISOString().slice(0,10),'2025-12-01');
 for(const c of [{month:'2026-2'},{accountNumber:'12'},{openingBalance:'1.001'},{openingBalance:1},{state:'CHECKED'}])assert.throws(()=>bankStart({...start,...c}),JSON.stringify(c));
});
test('a line stays inside its month and is matched or explained, never both',()=>{
 const line={date:'2026-02-28',direction:'OUTBOUND',amount:'5',paymentIds:[id]},month={from:'2026-02-01',to:'2026-02-28'},save=l=>bankCommand('SAVE',{...base,openingBalance:'0',closingBalance:'0',lines:l},month);
 assert.equal(save([line]).statement.lines.length,1);
 for(const c of [{date:'2026-03-01'},{explanation:'x'},{amount:'0'},{direction:'OUT'}])assert.throws(()=>save([{...line,...c}]),JSON.stringify(c));
 assert.throws(()=>save([line,line]));assert.throws(()=>bankCommand('RETURN',base));assert.throws(()=>bankCommand('CHECK',{...base,reason:'x'}));
});
test('problems name the difference and unfinished lines',()=>{
 const pay=(amount,state='APPROVED')=>({payment:{state,amount:d(amount)}}),line=(lineNumber,amount,matches,explanation=null)=>({lineNumber,direction:'OUTBOUND',amount:d(amount),matches,explanation});
 const r=bankProblems({openingBalance:d(10),closingBalance:d(1),lines:[line(1,3,[pay(1),pay(2)]),line(2,3,[pay(3,'CANCELLED')]),line(3,2,[],'fee'),line(4,1,[pay('0.99')])]});
 assert.deepEqual([r.difference.toFixed(2),r.unresolvedLines],['0.00',[2,4]]);
});
