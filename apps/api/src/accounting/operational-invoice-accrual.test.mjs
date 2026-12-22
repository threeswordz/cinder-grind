import assert from 'node:assert/strict';
import {test} from 'node:test';
import {registerHooks} from 'node:module';
// Compiled API imports are extensionless. Resolve only the two local
// dependencies from the source module during this focused source test.
const hook=registerHooks({resolve(specifier,context,next){
 if(context.parentURL?.endsWith('/operational-invoice-accrual.ts')&&['./operational-gl-policy','./ledger-contract'].includes(specifier))return next(specifier+'.ts',context);
 return next(specifier,context);
}});
const {pinInvoiceAccrualCommand,projectInvoiceAccrualReview,verifyInvoiceAccrualReview}=await import('./operational-invoice-accrual.ts');
hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const cmd={companyId:id(1),projectId:id(2),invoiceId:id(3),kind:'AP',periodId:id(4),proposedPostingDate:'2026-12-22',debitAccountId:id(5),creditAccountId:id(6)};
const at='2026-12-22T01:00:00.000Z',hold=/HOLD|GL_AMOUNT_INVALID/;
const authorization={type:'AP_APPROVAL',sourceId:id(7),actionId:id(8),makerId:id(9),checkerId:id(10),observedAt:at,sourceDigest:'a'.repeat(64)};
const item=(n,amount,lineNo)=>({id:id(n),companyId:cmd.companyId,projectId:cmd.projectId,invoiceId:cmd.invoiceId,lineNo,amount,updatedAt:at});
const source={companyId:cmd.companyId,projectId:cmd.projectId,invoiceId:cmd.invoiceId,kind:'AP',counterpartyId:id(11),currencyCode:'THB',invoiceDate:'2026-12-21',updatedAt:at,amount:'90071992547409.93',authorization,items:[item(12,'90071992547409.90',1),item(13,'0.03',2)]};
const account=(n,accountType)=>({id:id(n),companyId:cmd.companyId,isActive:true,code:'A'+n,name:'Fixture '+n,accountType});
const facts={period:{id:cmd.periodId,companyId:cmd.companyId,startDate:'2026-12-01',endDate:'2026-12-31',closed:false},accounts:[account(5,'EXPENSE'),account(6,'LIABILITY')],existingEvent:false};
const preview=(c=cmd,s=source,f=facts)=>projectInvoiceAccrualReview(c,s,f);
test('approved AP gross accrual candidate reconciles exact amounts above safe JS integer and has no posting authority',()=>{
 const r=preview();
 assert.equal(r.invoiceTotal,'90071992547409.93');assert.equal(r.totalDebit,r.totalCredit);
 assert.deepEqual(r.lines,[{accountId:cmd.debitAccountId,projectId:cmd.projectId,side:'DEBIT',amount:r.invoiceTotal},{accountId:cmd.creditAccountId,projectId:cmd.projectId,side:'CREDIT',amount:r.invoiceTotal}]);
 assert.equal(r.mappingApproved,false);assert.equal(r.taxAllocationVerified,false);assert.equal(r.postingAuthorized,false);assert.equal(r.journalPosted,false);
 assert.equal(r.sourceEventKey,'OPERATIONAL_INVOICE:AP:'+cmd.invoiceId);
});
test('AR confirmed issuance uses distinct source event and explicit proposed mapping, never legacy approval',()=>{
 const c={...cmd,kind:'AR'},s={...source,kind:'AR',authorization:{...authorization,type:'AR_CONFIRMED_ISSUANCE'}};
 const f={...facts,accounts:[account(5,'ASSET'),account(6,'REVENUE')]};
 assert.equal(preview(c,s,f).sourceEventKey,'OPERATIONAL_INVOICE:AR:'+cmd.invoiceId);
 assert.throws(()=>preview(c,{...s,authorization},f),hold);
});
test('gross amount, line completeness, independent actor and identity scope fail closed',()=>{
 for(const s of [
  {...source,amount:'90071992547409.94'},{...source,amount:'90071992547409.931'},
  {...source,items:[source.items[0],source.items[0]]},{...source,items:[source.items[0],{...source.items[1],lineNo:1}]},
  {...source,items:[source.items[0],{...source.items[1],projectId:id(99)}]},
  {...source,companyId:id(99)},{...source,projectId:id(99)},{...source,currencyCode:'USD'},
  {...source,authorization:{...authorization,checkerId:authorization.makerId}},
  {...source,authorization:{...authorization,sourceDigest:'not evidence'}},
 ])assert.throws(()=>preview(cmd,s),hold);
});
test('no duplicate economic event, foreign/closed period, inactive or duplicate chart account',()=>{
 for(const f of [
  {...facts,existingEvent:true},{...facts,period:{...facts.period,closed:true}},
  {...facts,period:{...facts.period,companyId:id(99)}},{...facts,period:{...facts.period,endDate:'2026-12-21'}},
  {...facts,accounts:[facts.accounts[0],{...facts.accounts[1],companyId:id(99)}]},
  {...facts,accounts:[facts.accounts[0],{...facts.accounts[1],isActive:false}]},
  {...facts,accounts:[facts.accounts[0],facts.accounts[0]]},
 ])assert.throws(()=>preview(cmd,source,f),hold);
 for(const c of [{...cmd,creditAccountId:cmd.debitAccountId},{...cmd,postingAuthorized:true},{...cmd,proposedPostingDate:'2026-12-32'}])
  assert.throws(()=>pinInvoiceAccrualCommand(c),hold);
});
test('exact review reconciles unchanged source; amount, lineage, period, date and mapping drift invalidate pin',()=>{
 const a=preview();
 assert.equal(verifyInvoiceAccrualReview(a.reviewPin,preview(cmd,{...source,items:[...source.items].reverse()})).reviewPin,a.reviewPin);
 for(const r of [
  preview({...cmd,proposedPostingDate:'2026-12-23'}),
  preview(cmd,{...source,authorization:{...authorization,sourceDigest:'b'.repeat(64)}}),
  preview(cmd,{...source,amount:'90071992547409.94',items:[source.items[0],{...source.items[1],amount:'0.04'}]}),
  preview(cmd,source,{...facts,accounts:[{...facts.accounts[0],name:'Changed chart'},facts.accounts[1]]}),
 ])assert.throws(()=>verifyInvoiceAccrualReview(a.reviewPin,r),/REVIEW_CHANGED/);
 assert.throws(()=>verifyInvoiceAccrualReview(a.reviewPin,{...a,postingAuthorized:true}),/REVIEW_CHANGED/);
});
