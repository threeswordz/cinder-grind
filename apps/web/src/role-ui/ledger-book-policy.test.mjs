import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {blockLabel,calendarMonths,canDecideBooks,canPrepareBooks,money,monthAfter,noteLabel,readAccounts,readOpening,typeLabel} from '../accounting/ledger-book-policy.ts';
test('every reason and account type the server can send has plain wording',()=>{
 const source=readFileSync(new URL('../../../api/src/accounting/ledger-book-contract.ts',import.meta.url),'utf8'),codes=name=>[...source.match(new RegExp('type '+name+' = ([^;]+);'))[1].matchAll(/'([A-Z_]+)'/g)].map(m=>m[1]).sort();
 assert.deepEqual(Object.keys(blockLabel).sort(),codes('CloseBlock'));assert.deepEqual(Object.keys(noteLabel).sort(),codes('CloseNote'));assert.deepEqual(Object.keys(typeLabel),source.match(/accountTypes = \[([^\]]+)/)[1].match(/[A-Z]+/g));
});
test('pasted accounts are read exactly and every problem names its line',()=>{
 assert.deepEqual(readAccounts('1000\tBank, main\tAsset\r\n\n2000;Payable;liability',[]),{rows:[{code:'1000',name:'Bank, main',accountType:'ASSET'},{code:'2000',name:'Payable',accountType:'LIABILITY'}],problems:[]});
 const bad=readAccounts('1000\tBank\tAsset\n1000\tAgain\tAsset\n3000\t\tEquity\n4000\tSales\tIncome\n5000\tCost\tconstructor',['1000']);assert.equal(bad.rows.length,0);assert.deepEqual(bad.problems.map(p=>p.slice(0,6)),['Line 1','Line 2','Line 3','Line 4','Line 5']);
});
test('pasted balances stay exact, and a difference is reported rather than adjusted',()=>{
 const accounts=[['a','1000',true],['b','2000',true],['c','3000',false]].map(([id,code,isActive])=>({id,code,isActive})),ok=readOpening('1000\t1,234,567.10\t\n2000\t\t1234567.1',accounts);
 assert.deepEqual(ok,{rows:[{accountId:'a',side:'DEBIT',amount:'1234567.10'},{accountId:'b',side:'CREDIT',amount:'1234567.10'}],problems:[],debit:'1234567.10',credit:'1234567.10'});
 assert.match(readOpening('1000\t1\t\n2000\t\t1.01',accounts).problems[0],/1\.00 and credit 1\.01/);
 for(const line of ['3000\t1\t','9999\t1\t','1000\t1\t1','1000\t\t','1000\t-1\t','1000\t1,23\t','1000\t0\t','1000\t1.001\t','1000'])assert.equal(readOpening(line,accounts).problems.length,1,line);assert.match(readOpening('1000\t1\t\n1000\t\t1',accounts).problems[0],/twice/);
});
test('periods are whole calendar months that continue from the last one',()=>{
 assert.deepEqual(calendarMonths('2027-12',3),[{startDate:'2027-12-01',endDate:'2027-12-31'},{startDate:'2028-01-01',endDate:'2028-01-31'},{startDate:'2028-02-01',endDate:'2028-02-29'}]);
 for(const [first,count] of [['',1],['2026-13',1],['2026-01',0],['2026-01',25],['2026-01',1.5],['2026-01',NaN]])assert.deepEqual(calendarMonths(first,count),[]);
 assert.equal(monthAfter([]),'');assert.equal(monthAfter([{endDate:'2026-12-31T00:00:00Z'},{endDate:'2026-11-30'}]),'2027-01');assert.equal(monthAfter([{endDate:'2026-12-25'}]),'');
});
test('amounts keep every satang and credit balances are in brackets',()=>{assert.deepEqual(['90071992547409.93','-1234.5','0','x'].map(money),['90,071,992,547,409.93','(1,234.50)','0.00','Amount unavailable']);});
test('a different person with every right decides',()=>{
 const all=['accounting.entry.view','projects.access_all','accounting.books.prepare','accounting.books.approve'],me={id:'u1',permissions:all},row=(id,state='PREPARED')=>({state,preparedBy:{id}});
 assert.equal(canDecideBooks(me,row('u2')),true);assert.equal(canDecideBooks(me,row('u1')),false);assert.equal(canDecideBooks(me,row('u2','APPROVED')),false);assert.equal(canPrepareBooks({...me,permissions:all.slice(0,2)}),false);assert.equal(canDecideBooks({...me,permissions:all.filter(p=>p!=='projects.access_all')},row('u2')),false);
});
