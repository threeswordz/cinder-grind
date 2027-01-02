import assert from 'node:assert/strict';
import test from 'node:test';
import {certificateSection,incomeSection,vatAccounts,vatIssues,vatSection} from '../../dist/accounting/tax-ledger-reconciliation.js';
const source=(id,over={})=>({id,number:'N'+id,party:'P',projectCode:'A',date:'2026-04-01',amount:10700n,approved:true,...over});
const record=(tax,over={})=>({applies:true,reportMonth:'2026-04',documentNumber:'D',documentDate:'2026-04-01',base:10000n,tax,untaxed:700n-tax,papersSound:true,...over});
const posted=(tax,over={},date='2026-04-02')=>({journalId:'j',postingDate:date,vat:tax===null?null:{base:10700n-tax,tax,documentReference:'D',documentDate:'2026-04-01',...over}});

test('every difference between record, ledger and paper is named; agreement is silent',()=>{
  assert.deepEqual(vatIssues(source('1'),record(700n),posted(700n)),[]);
  assert.deepEqual(vatIssues(source('1'),record(699n,{untaxed:1n}),posted(700n)),['TAX_DIFFERS','BASE_DIFFERS']);
  assert.deepEqual(vatIssues(source('1'),record(700n),posted(700n,{documentReference:'Other'})),['DOCUMENT_DIFFERS']);
  assert.deepEqual(vatIssues(source('1'),record(700n),posted(null)),['POSTED_WITHOUT_VAT']);
  assert.deepEqual(vatIssues(source('1'),record(0n,{applies:false}),posted(700n)),['VAT_POSTED_RECORDED_AS_NONE']);
  assert.deepEqual(vatIssues(source('1'),record(0n,{applies:false}),posted(null)),[]);
  assert.deepEqual(vatIssues(source('1'),record(700n),posted(700n),true),['DUPLICATE_DOCUMENT']);
  assert.deepEqual(vatIssues(source('1'),null,null),['NO_TAX_RECORD','NOT_POSTED']);
  assert.deepEqual(vatIssues(source('1',{approved:false}),record(700n,{papersSound:false}),posted(700n)),['SOURCE_NOT_APPROVED','PAPER_CHANGED']);
});
test('the month bridge explains the whole difference between register and ledger to the satang',()=>{
  const items=[
    {source:source('a'),record:record(700n),posted:posted(700n)},
    {source:source('b'),record:record(699n),posted:posted(700n)},                               // amount -1
    {source:source('c'),record:record(500n),posted:null},                                       // not posted
    {source:source('d'),record:record(300n),posted:posted(300n,{},'2026-05-01')},               // posted elsewhere
    {source:source('e'),record:record(200n,{reportMonth:'2026-05'}),posted:posted(200n)},       // recorded elsewhere
    {source:source('f'),record:null,posted:posted(111n)},                                       // not recorded
    {source:source('g',{approved:false}),record:record(900n),posted:posted(900n)},              // cancelled: not in the register
    {source:source('h'),record:record(50n),posted:posted(null)}];                               // posted without VAT
  const {bridge,rows}=vatSection('VAT_INPUT','2026-04',items);
  assert.deepEqual(bridge,{register:'22.49',ledger:'26.11',difference:'-3.62',notPosted:'5.50',postedInAnotherMonth:'3.00',recordedInAnotherMonth:'2.00',notRecorded:'10.11',amountDifference:'-0.01'});
  assert.equal(rows.length,8);
});
test('a VAT account splits into invoice VAT and every other entry',()=>{
  const line=(accountId,side,amount,fromInvoiceVat,journalId)=>({accountId,journalId,date:'2026-04-02',sourceType:'X',side,amount,fromInvoiceVat});
  const [account]=vatAccounts([{id:'v',code:'1150',name:'Input VAT'}],[line('v','DEBIT',700n,true,'a'),line('v','CREDIT',100n,false,'b'),line('other','DEBIT',9n,false,'c')]);
  assert.deepEqual([account.debit,account.credit,account.invoiceDebit,account.otherCredit,account.other.map(x=>x.journalId)],['7.00','1.00','7.00','1.00',['b']]);
});
test('certificates are checked against the payment, and other income tax against its ledger entry',()=>{
  const wht=certificateSection('2026-04',[{source:source('a'),record:record(300n),posted:true},{source:source('b'),record:null,posted:false},{source:source('c',{approved:false}),record:record(100n),posted:false}]);
  assert.equal(wht.recordedTax,'3.00');
  assert.deepEqual(wht.rows.map(x=>x.issues),[[],['NO_TAX_RECORD','PAYMENT_NOT_POSTED'],['SOURCE_NOT_APPROVED']]);
  const income=(id,withheld,postedNet,certificate=true)=>({source:source(id),withheld,postedNet,certificate,papersSound:true});
  const section=incomeSection([income('a',300n,300n),income('b',200n,0n,false),income('c',200n,150n),income('d',0n,50n)]);
  assert.deepEqual(section.rows.map(x=>x.issues),[[],['NO_CERTIFICATE','WHT_NOT_POSTED'],['WHT_POSTED_DIFFERS'],['WHT_POSTED_DIFFERS']]);
  assert.deepEqual([section.withheld,section.posted,section.difference],['7.00','5.00','2.00']);
});
