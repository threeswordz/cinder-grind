import assert from 'node:assert/strict';
import test from 'node:test';
import {ledgerStatements,statementSheets} from '../../dist/accounting/ledger-book-report.js';
import {trialBalanceView} from '../../dist/accounting/ledger-book-contract.js';
const row=(n,accountType,opening,debit,credit,isActive=true)=>({accountId:'a'+n,code:String(n),name:accountType+' '+n,accountType,isActive,opening,debit,credit});
// Opening: bank 1000.10, capital -600.05, payable -400.05, earlier profit -50.00 held in revenue with its bank side.
const trial=()=>trialBalanceView([
  row(1000,'ASSET',105010n,20000n,7500n),row(2000,'LIABILITY',-40005n,0n,0n),row(3000,'EQUITY',-60005n,0n,0n),
  row(4000,'REVENUE',-5000n,1000n,20000n),row(5000,'EXPENSE',0n,7500n,1000n,false)]);
const sources=[{sourceType:'A',journals:2,debit:27500n,credit:27500n},{sourceType:'B',journals:1,debit:1000n,credit:1000n}];
test('profit and loss is the period movement, net of reversals, and the schedules tie to the satang',()=>{
  const report=ledgerStatements(trial(),sources,false),pl=report.profitAndLoss,at=report.position;
  assert.deepEqual([pl.revenueTotal,pl.expenseTotal,pl.result],['190.00','65.00','125.00']);
  assert.deepEqual(pl.revenue.map(x=>[x.debit,x.credit,x.amount]),[['10.00','200.00','190.00']]);
  assert.equal(pl.expense[0].isActive,false);
  assert.deepEqual([at.assetTotal,at.liabilityTotal,at.equityTotal,at.broughtForward,at.periodResult,at.notTransferred,at.otherSideTotal,at.difference,at.tied],
    ['1175.10','400.05','600.05','50.00','125.00','175.00','1175.10','0.00',true]);
  assert.deepEqual(report.limitations,['NOT_OFFICIAL','PERIOD_OPEN','RESULT_NOT_TRANSFERRED','NO_DEPRECIATION','SALARIES_WHEN_PAID']);
  assert.ok(!ledgerStatements(trial(),sources,true).limitations.includes('PERIOD_OPEN'));
});
test('a loss, a reversal larger than the period and very large amounts keep their sign and every satang',()=>{
  const big=900719925474099312n,view=trialBalanceView([row(1,'ASSET',big,0n,big+5n),row(4,'REVENUE',0n,big,0n),row(5,'EXPENSE',0n,5n,0n),row(3,'EQUITY',-big,0n,0n)]);
  const report=ledgerStatements(view,[{sourceType:'A',journals:1,debit:big+5n,credit:big+5n}],false);
  assert.deepEqual([report.profitAndLoss.revenueTotal,report.profitAndLoss.result,report.position.assetTotal],['-9007199254740993.12','-9007199254740993.17','-0.05']);
  assert.equal(report.position.tied,true);
});
test('books that do not balance are shown as not tied, and figures that disagree with each other are refused',()=>{
  const view=trialBalanceView([row(1,'ASSET',0n,100n,0n),row(4,'REVENUE',0n,0n,99n)]),report=ledgerStatements(view,[{sourceType:'A',journals:1,debit:100n,credit:99n}],false);
  assert.deepEqual([report.position.tied,report.position.difference],[false,'0.01']);
  for(const [view2,from] of [[trial(),sources.slice(1)],[{...trial(),totalDebit:'0.00'},sources],[{...trial(),rows:trial().rows.map((x,i)=>i?x:{...x,closing:'1.00'})},sources],
    [{...trial(),rows:[...trial().rows,trial().rows[0]]},sources],[{...trial(),rows:trial().rows.map((x,i)=>i?x:{...x,accountType:'OTHER'})},sources]])
    assert.throws(()=>ledgerStatements(view2,from,false),/LEDGER_REPORT_INCONSISTENT/);
});
test('the Excel sheets carry identity, limits and every line, and refuse an amount Excel would round',()=>{
  const view=trial(),input={...ledgerStatements(view,sources,false),company:'=Co',from:'2026-01-01',to:'2026-01-31',closed:false,review:'a'.repeat(64),blocks:['DRAFTS_NOT_POSTED'],notes:[],trial:view,
    journal:[{date:'2026-01-02',journalId:'j',sourceType:'A',sourceKey:'A:1',reverses:null,line:1,code:'1000',name:'Bank',project:null,side:'DEBIT',amount:20000n}]};
  const sheets=statementSheets(input);
  assert.deepEqual(sheets.map(x=>x.key),['about','trial','result','position','sources','journal']);
  for(const sheet of sheets){assert.ok((sheet.th+' '+sheet.en).length<=31,sheet.key);for(const cells of sheet.rows)assert.equal(cells.length,sheet.columns.length,sheet.key);}
  assert.ok(sheets[0].rows.some(x=>x[1]==='DRAFTS_NOT_POSTED')&&sheets[0].rows.some(x=>x[1]==='a'.repeat(64)));
  assert.deepEqual(sheets[5].rows[0].slice(6,8),['200.00',null]);
  assert.throws(()=>statementSheets({...input,journal:[{...input.journal[0],amount:10n**15n}]}),/LEDGER_REPORT_AMOUNT_TOO_LARGE/);
});
