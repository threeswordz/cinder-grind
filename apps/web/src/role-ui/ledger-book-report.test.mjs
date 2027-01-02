import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {checkStatements,limitationLabel,statementsCsv} from '../accounting/ledger-book-policy.ts';

const line=(accountId,code,name,amount,isActive=true)=>({accountId,code,name,isActive,debit:'0.00',credit:'0.00',amount});
const reading=()=>({companyId:'company-a',currency:'THB',official:false,review:'a'.repeat(64),blocks:['DRAFTS_NOT_POSTED'],notes:['NO_BANK_MONTH_CHECKED'],limitations:['NOT_OFFICIAL','PERIOD_OPEN'],
  period:{id:'period-a',startDate:'2026-01-01T00:00:00.000Z',endDate:'2026-01-31T00:00:00.000Z',closedAt:null},
  profitAndLoss:{revenue:[line('r','4000','=Sales','90071992547409.93',false)],revenueTotal:'90071992547409.93',expense:[line('e','5000','ค่าใช้จ่าย, "อื่น"','0.01')],expenseTotal:'0.01',result:'90071992547409.92'},
  position:{assets:[line('a','1000','Bank','90071992547509.92')],assetTotal:'90071992547509.92',liabilities:[],liabilityTotal:'0.00',equity:[line('q','3000','Capital','100.00')],equityTotal:'100.00',
    broughtForward:'0.00',periodResult:'90071992547409.92',notTransferred:'90071992547409.92',otherSideTotal:'90071992547509.92',difference:'0.00',tied:true},
  sources:[]});
const csv=(view=reading(),company='company-a',period='period-a',review='a'.repeat(64))=>statementsCsv(view,company,period,review);

test('every limitation the server can send has plain wording',()=>{
  const source=readFileSync(new URL('../../../api/src/accounting/ledger-book-report.ts',import.meta.url),'utf8');
  assert.deepEqual(Object.keys(limitationLabel).sort(),[...source.match(/type Limitation = ([^;]+);/)[1].matchAll(/'([A-Z_]+)'/g)].map(m=>m[1]).sort());
});
test('CSV carries identity, exact amounts, status and limits, and no text can run as a formula',()=>{
  const file=csv();
  assert.ok(file.startsWith('\uFEFF'));
  assert.match(file,/"ACCOUNT","company-a","period-a","2026-01-01","2026-01-31","OPEN","THB","a{64}","REVENUE","4000","'=Sales","INACTIVE","0.00","0.00","90071992547409.93"/);
  assert.match(file,/"ค่าใช้จ่าย, ""อื่น"""/);
  assert.match(file,/"RESULT".*"90071992547409.92"/);
  assert.match(file,/"DIFFERENCE".*"0.00"/);
  for(const row of ['INCOMPLETE','FOR_ACCOUNTANT','LIMITATION'])assert.ok(file.includes('"'+row+'"'),row);
});
test('another Company or period, a changed reading and totals that do not follow from their lines are refused',()=>{
  assert.throws(()=>csv(reading(),'company-b'),/do not belong/);assert.throws(()=>csv(reading(),'company-a','period-b'),/do not belong/);assert.throws(()=>csv(reading(),'company-a','period-a','b'.repeat(64)),/changed/);
  for(const change of [v=>v.profitAndLoss.revenueTotal='1.00',v=>v.profitAndLoss.result='0.00',v=>v.position.assets[0].amount='1.00',v=>v.position.broughtForward='0.01',v=>v.position.difference='0.01',v=>v.position.tied=false,
    v=>v.official=true,v=>v.currency='SGD',v=>v.limitations=[],v=>v.blocks=['UNKNOWN'],v=>v.profitAndLoss.expense[0].amount='=1'])
    {const view=reading();change(view);assert.throws(()=>checkStatements(view,'company-a','period-a'),/do not belong/,change.toString());}
});
