import test from 'node:test';
import assert from 'node:assert/strict';
import {profitLossMovementExport as report,reverseJournal,trialBalanceExport} from './ledger-contract.ts';

const company='A';
const accounts=[['a','ASSET'],['l','LIABILITY'],['q','EQUITY'],['r','REVENUE'],['e','EXPENSE']].map(([id,accountType])=>({id,companyId:company,code:'SYN-'+id.toUpperCase(),name:accountType,accountType}));
const line=(accountId,side,amount)=>({companyId:company,accountId,side,amount});
const journal=(d,c,amount)=>[line(d,'DEBIT',amount),line(c,'CREDIT',amount)];
const revenue=journal('a','r','12.35'),expense=journal('e','l','4.56');

test('classifies sealed source movements, exact trial-balance partition and net income',()=>{
 const journals=[revenue,expense],result=report(company,journals,accounts);
 const trial=trialBalanceExport(company,journals,accounts);
 assert.equal(result.basis,'PERIOD_MOVEMENTS_ONLY');assert.equal(result.reportType,'PROFIT_LOSS_MOVEMENTS_ONLY');
 assert.equal(result.currencyCode,'THB');assert.equal(result.journalCount,trial.journalCount);
 assert.equal(result.sourceTotalDebit,trial.totalDebit);assert.equal(result.sourceTotalCredit,trial.totalCredit);
 assert.deepEqual(result.rows.map(r=>[r.accountType,r.debit,r.credit,r.movement]),[['EXPENSE','4.56','0.00','4.56'],['REVENUE','0.00','12.35','12.35']]);
 assert.deepEqual([result.classifiedDebit,result.classifiedCredit,result.otherDebit,result.otherCredit],['4.56','12.35','12.35','4.56']);
 assert.deepEqual([result.revenueMovement,result.expenseMovement,result.netIncomeMovement],['12.35','4.56','7.79']);
 assert.deepEqual(report(company,[expense,revenue],[...accounts].reverse()),result);
});

test('separate reversal movements retain signs and exactly offset original P&L',()=>{
 const revR=reverseJournal(company,revenue),revE=reverseJournal(company,expense);
 const offset=report(company,[revenue,expense,revR,revE],accounts);
 assert.equal(offset.sourceTotalDebit,'33.82');assert.equal(offset.sourceTotalCredit,'33.82');
 assert.deepEqual(offset.rows.map(x=>x.movement),['0.00','0.00']);assert.equal(offset.netIncomeMovement,'0.00');
 const correction=report(company,[revR,revE],accounts);
 assert.deepEqual([correction.revenueMovement,correction.expenseMovement,correction.netIncomeMovement],['-12.35','-4.56','-7.79']);
});

test('no P&L activity reports zero without dropping other source movement amounts',()=>{
 const result=report(company,[journal('a','q','1.23')],accounts);
 assert.deepEqual(result.rows,[]);assert.equal(result.sourceTotalDebit,'1.23');assert.equal(result.otherDebit,'1.23');assert.equal(result.otherCredit,'1.23');assert.equal(result.netIncomeMovement,'0.00');
 const empty=report(company,[],[]);assert.equal(empty.journalCount,0);assert.equal(empty.sourceTotalDebit,'0.00');assert.equal(empty.netIncomeMovement,'0.00');
});

test('period totals can exceed per-journal limit without number conversion',()=>{
 const big=journal('a','r','9999999999999999.99');
 const result=report(company,[big,big,expense],accounts);
 assert.equal(result.revenueMovement,'19999999999999999.98');assert.equal(result.netIncomeMovement,'19999999999999995.42');
 assert.equal(result.sourceTotalDebit,'20000000000000004.54');
});

test('missing, duplicate, cross-company or unrecognized account facts fail closed',()=>{
 for(const invalid of [accounts.filter(v=>v.id!=='r'),[...accounts,accounts[0]],accounts.map(v=>v.id==='r'?{...v,companyId:'B'}:v),accounts.map(v=>v.id==='r'?{...v,accountType:'UNKNOWN'}:v),accounts.map(v=>v.id==='r'?{...v,code:'SYN-A'}:v)]){
  assert.throws(()=>report(company,[revenue],invalid),/GL_REPORT_ACCOUNT_INVALID/);
 }
 assert.throws(()=>report(company,[[revenue[0],{...revenue[1],companyId:'B'}]],accounts),/GL_LINE_SCOPE_INVALID/);
 assert.throws(()=>report(company,[[revenue[0],{...revenue[1],amount:'12.34'}]],accounts),/GL_JOURNAL_UNBALANCED/);
 assert.throws(()=>report('',[],[]),/GL_REPORT_SCOPE_INVALID/);
 assert.throws(()=>report(company,Array(1001).fill(revenue),accounts),/GL_REPORT_SCOPE_INVALID/);
});
