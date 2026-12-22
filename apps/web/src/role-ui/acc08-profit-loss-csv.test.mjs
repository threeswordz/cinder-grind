import assert from 'node:assert/strict';
import test from 'node:test';
import {profitLossCsv} from '../accounting/acc08-profit-loss-csv.mjs';
import {trialBalanceExport,profitLossMovementExport,reverseJournal} from '../../../api/src/accounting/ledger-contract.ts';
const id=n=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const company=id('1'),period=id('2');
const accounts=['ASSET','REVENUE','EXPENSE','LIABILITY'].map((accountType,i)=>({id:id(String(i+3)),companyId:company,accountType,code:'SYN-'+accountType,name:i===1?' =SUM(1,2)':'Name "'+i+'"'}));
const line=(index,side,amount)=>({companyId:company,accountId:accounts[index].id,side,amount});
const journal=(d,c,v)=>[line(d,'DEBIT',v),line(c,'CREDIT',v)];
const income=journal(0,1,'90.05'),expense=journal(2,3,'31.02');
const fixture=(journals=[income,expense])=>{
 const meta={periodId:period,startDate:'2026-11-01',endDate:'2026-11-30',locked:false,syntheticOnly:true};
 return {balance:{...meta,...trialBalanceExport(company,journals,accounts)},profitLoss:{...meta,...profitLossMovementExport(company,journals,accounts)}};
};
test('server reports reconcile per account and export exact P&L without identifiers or formula execution',()=>{
 const pair=fixture(),csv=profitLossCsv(pair,period);
 assert.equal(pair.profitLoss.netIncomeMovement,'59.03');
 assert.ok(csv.includes('"NET_INCOME",,,,,,59.03'));
 assert.ok(csv.includes('"ACCOUNT","SYN-REVENUE","\' =SUM(1,2)","REVENUE",0.00,90.05,90.05'));
 assert.ok(csv.includes('"Name ""2"""'));
 for(const key of [company,period,...accounts.map(a=>a.id)])assert.ok(!csv.includes(key));
 assert.equal(csv.trim().split('\r\n').length,9);
});
test('reversal and contra movements retain signed cents; no income clamping',()=>{
 const pair=fixture([income,reverseJournal(company,income),expense]);
 assert.equal(pair.profitLoss.netIncomeMovement,'-31.02');
 assert.ok(profitLossCsv(pair,period).includes('"NET_INCOME",,,,,,-31.02'));
 const contra=fixture([reverseJournal(company,income),reverseJournal(company,expense)]);
 assert.deepEqual([contra.profitLoss.revenueMovement,contra.profitLoss.expenseMovement,contra.profitLoss.netIncomeMovement],['-90.05','-31.02','-59.03']);
 assert.doesNotThrow(()=>profitLossCsv(contra,period));
});
test('empty report, balance-sheet-only activity and aggregate values above safe integer are exact',()=>{
 for(const pair of [fixture([]),fixture([journal(0,3,'2.72')])]){
  assert.ok(profitLossCsv(pair,period).includes('"NET_INCOME",,,,,,0.00'));
 }
 const huge=journal(0,1,'9999999999999999.99'),pair=fixture([huge,huge]);
 assert.equal(pair.profitLoss.netIncomeMovement,'19999999999999999.98');
 assert.ok(profitLossCsv(pair,period).includes('19999999999999999.98'));
});
test('cross-period, concurrent snapshot mismatch, missing/duplicate rows, and forged aggregates fail closed',()=>{
 for(const tamper of [
  x=>x.profitLoss.periodId=id('8'),x=>x.profitLoss.locked=true,x=>x.profitLoss.journalCount++,
  x=>x.profitLoss.rows.pop(),x=>x.profitLoss.rows.push({...x.profitLoss.rows[0]}),
  x=>x.profitLoss.rows[0].accountId=id('9'),x=>x.profitLoss.rows[0].accountType='ASSET',
  x=>x.profitLoss.rows[0].accountName='Other Company',x=>x.profitLoss.rows[0].movement='0.00',
  x=>x.profitLoss.otherDebit='0.00',x=>x.profitLoss.netIncomeMovement='0.00',
  x=>x.profitLoss.rows[0].movement='-0.00',x=>x.profitLoss.secret='private',
  x=>x.balance.totalDebit='0.00',x=>x.profitLoss=fixture([income]).profitLoss
 ]){
  const pair=fixture();tamper(pair);assert.throws(()=>profitLossCsv(pair,period),/ACC08_/);
 }
 assert.throws(()=>profitLossCsv(fixture(),id('9')),/ACC08_/);
});

test('identical reviewed account membership produces byte-identical CSV despite row delivery order',()=>{
 const pair=fixture(),original=profitLossCsv(pair,period);
 pair.balance.rows.reverse();pair.profitLoss.rows.reverse();
 assert.equal(profitLossCsv(pair,period),original);
});
