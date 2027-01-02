import assert from 'node:assert/strict';
import test from 'node:test';
// The statement tests run with these, because this file is already in the API test list.
import './ledger-book-report.test.mjs';
import {bookDigest,bookInput,closeChecks,nextDay,trialBalanceView} from '../../dist/accounting/ledger-book-contract.js';
const id=n=>'11111111-1111-4111-8111-'+String(n).padStart(12,'0'),base={id:id(1),reference:' Accountant letter '};
const accounts=(over={})=>({...base,kind:'ACCOUNTS',add:[{code:'1000',name:'Bank',accountType:'ASSET'}],stop:[],resume:[],...over});
const opening=(lines)=>({...base,kind:'OPENING',periodId:id(9),lines}),line=(n,side,amount)=>({accountId:id(n),side,amount});
const refuse=body=>assert.throws(()=>bookInput(body));
test('accounts need a code, name and listed type; nothing is filled in and nothing repeats',()=>{
 const row=bookInput(accounts());assert.equal(row.reference,'Accountant letter');assert.deepEqual(row.content,{add:[{code:'1000',name:'Bank',accountType:'ASSET'}],stop:[],resume:[]});
 refuse(accounts({add:[]}));refuse(accounts({add:[...row.content.add,...row.content.add]}));refuse(accounts({stop:[id(2)],resume:[id(2)]}));refuse(accounts({extra:1}));refuse(accounts({add:Array(501).fill(row.content.add[0])}));
 for(const bad of [{code:' '},{name:''},{accountType:'CASH'},{surprise:1}])refuse(accounts({add:[{...row.content.add[0],...bad}]}));refuse({...accounts(),reference:' '});refuse({...accounts(),kind:'OTHER'});refuse({...accounts(),kind:'constructor'});
});
test('periods follow each other without a gap or an overlap, also over a leap day',()=>{
 assert.equal(nextDay('2028-02-28'),'2028-02-29');const send=periods=>({...base,kind:'PERIODS',periods}),jan={startDate:'2026-01-01',endDate:'2026-01-31'};
 assert.equal(bookInput(send([jan,{startDate:'2026-02-01',endDate:'2026-02-28'}])).content.periods.length,2);
 for(const next of [{startDate:'2026-02-02',endDate:'2026-02-28'},{startDate:'2026-01-31',endDate:'2026-02-28'},{startDate:'2026-02-01',endDate:'2026-01-15'},{startDate:'2026-02-01',endDate:'2026-02-30'}])refuse(send([jan,next]));refuse(send([]));
});
test('opening balances are exact, balanced and list each account once',()=>{
 const row=bookInput(opening([line(1,'DEBIT','0.1'),line(2,'DEBIT','0.2'),line(3,'CREDIT','0.30')]));assert.deepEqual(row.content.lines.map(l=>l.amount),['0.10','0.20','0.30']);
 refuse(opening([line(1,'DEBIT','1.00'),line(2,'CREDIT','1.01')]));refuse(opening([line(1,'DEBIT','1.00'),line(1,'CREDIT','1.00')]));refuse(opening([]));
 for(const bad of ['0','-1','1.001','1,000','x',1e21])refuse(opening([line(1,'DEBIT',bad),line(2,'CREDIT',bad)]));refuse(opening([line(1,'LEFT','1.00'),line(2,'CREDIT','1.00')]));
});
test('the digest changes with every part a person approves',()=>{
 const seen=new Set([accounts(),accounts({stop:[id(4)]}),accounts({resume:[id(4)]}),{...accounts(),reference:'Other'},opening([line(1,'DEBIT','1'),line(2,'CREDIT','1')]),opening([line(1,'CREDIT','1'),line(2,'DEBIT','1')]),
  {...base,kind:'CLOSE',periodId:id(9),review:'a'.repeat(64)},{...base,kind:'CLOSE',periodId:id(8),review:'a'.repeat(64)}].map(row=>bookDigest(bookInput(row))));assert.equal(seen.size,8);
 assert.equal(bookDigest(bookInput(accounts())),bookDigest(bookInput(accounts())));
});
test('anything known to be missing stops the close; questions for the accountant are only shown',()=>{
 const ready={periodOver:true,earlierOpen:0,movementsWaiting:0,movementsHeld:0,paymentsUnposted:0,invoicesUnposted:0,draftsUnposted:0,balanced:true,openingMissing:false,bankMonthsChecked:1,bankMonthsUnchecked:0};
 assert.deepEqual(closeChecks(ready),{blocks:[],notes:[]});
 for(const [change,code] of [[{periodOver:false},'PERIOD_NOT_OVER'],[{earlierOpen:1},'EARLIER_PERIOD_OPEN'],[{movementsWaiting:1},'MOVEMENTS_NOT_POSTED'],[{movementsHeld:1},'MOVEMENTS_NOT_POSTED'],[{paymentsUnposted:1},'PAYMENTS_NOT_POSTED'],[{invoicesUnposted:1},'INVOICES_NOT_POSTED'],[{draftsUnposted:1},'DRAFTS_NOT_POSTED'],[{balanced:false},'NOT_BALANCED']])assert.deepEqual(closeChecks({...ready,...change}),{blocks:[code],notes:[]});
 assert.deepEqual(closeChecks({...ready,openingMissing:true,bankMonthsChecked:0,bankMonthsUnchecked:2}),{blocks:[],notes:['NO_OPENING_BALANCE','NO_BANK_MONTH_CHECKED','BANK_MONTH_UNCHECKED']});
});
test('the trial balance carries balances forward to the satang and says when it does not balance',()=>{
 const row=(code,opening,debit,credit)=>({accountId:id(1),code,name:code,accountType:'ASSET',isActive:true,opening,debit,credit}),view=trialBalanceView([row('1',9007199254740993n,5n,0n),row('2',-9007199254740993n,0n,5n)]);
 assert.deepEqual(view.rows.map(r=>r.closing),['90071992547409.98','-90071992547409.98']);assert.equal(view.balanced,true);assert.equal(view.totalDebit,'0.05');assert.equal(trialBalanceView([row('1',0n,1n,0n)]).balanced,false);assert.equal(trialBalanceView([row('1',1n,0n,0n)]).balanced,false);
});
