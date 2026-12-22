import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){
 if(context.parentURL?.endsWith('/operational-invoice-rule.ts')&&specifier==='./operational-gl-policy')return next(specifier+'.ts',context);
 return next(specifier,context);
}});
const {pinInvoiceRuleProposal,pinInvoiceRuleReview,pinInvoiceRuleSelection,invoiceRuleDate}=await import('./operational-invoice-rule.ts');
hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const proposal={revisionId:id(3),kind:'AP',ruleCode:'SYN_INVOICE',version:1,effectiveFrom:'2026-12-01',effectiveThrough:'2026-12-31',dateBasis:'INVOICE_DATE',eventTimezone:null,debitAccountId:id(4),creditAccountId:id(5),taxPolicyReference:'Synthetic accountant evidence'};
const review={...proposal,companyId:id(1),projectId:id(2),proposalPin:'a'.repeat(64),preparedByUserId:id(6),state:'PREPARED',approvedByUserId:null,approvalReference:null,policyDigest:null};
const approved={...review,state:'APPROVED',approvedByUserId:id(7),approvalReference:'Synthetic independent review',policyDigest:'b'.repeat(64)};
const source={kind:'AP',invoiceDate:'2026-12-04',authorization:{type:'AP_APPROVAL',observedAt:'2026-12-05T18:00:00.000Z'}};
const hold=/OPERATIONAL_INVOICE_RULE_HOLD/;
test('invoice rule proposals require explicit date basis, tax reference and different accounts',()=>{
 assert.deepEqual(pinInvoiceRuleProposal(proposal),proposal);assert.ok(Object.isFrozen(pinInvoiceRuleProposal(proposal)));
 for(const p of [{...proposal,dateBasis:'PAYMENT_DATE'},{...proposal,taxPolicyReference:''},{...proposal,creditAccountId:proposal.debitAccountId},{...proposal,approvedByUserId:id(7)},{...proposal,version:0},{...proposal,eventTimezone:'Asia/Bangkok'},{...proposal,kind:'AR'}])assert.throws(()=>pinInvoiceRuleProposal(p),hold);
});
test('rules and selections bind exact company/project/revision; prepared and self-approved records cannot resolve',()=>{
 const selection={companyId:id(1),projectId:id(2),invoiceId:id(8),kind:'AP',revisionId:id(3)};
 assert.deepEqual(pinInvoiceRuleSelection(selection),selection);
 assert.throws(()=>pinInvoiceRuleSelection({...selection,debitAccountId:id(4)}),hold);
 assert.deepEqual(pinInvoiceRuleReview(review,id(1),id(2),id(3)),review);
 assert.throws(()=>pinInvoiceRuleReview({...approved,companyId:id(9)},id(1),id(2),id(3)),hold);
 assert.throws(()=>pinInvoiceRuleReview({...approved,approvedByUserId:review.preparedByUserId},id(1),id(2),id(3)),hold);
 assert.throws(()=>invoiceRuleDate(review,source),hold);
});
test('AP date comes from explicit approved invoice date or approval date policy',()=>{
 assert.equal(invoiceRuleDate(approved,source),'2026-12-04');
 assert.equal(invoiceRuleDate({...approved,dateBasis:'APPROVAL_DATE',eventTimezone:'Asia/Bangkok'},source),'2026-12-06');
 assert.throws(()=>invoiceRuleDate({...approved,effectiveThrough:'2026-12-03'},source),hold);
 assert.throws(()=>invoiceRuleDate({...approved,dateBasis:'APPROVAL_DATE',eventTimezone:'not-a-zone'},source),hold);
});
test('DEC-047 AR uses confirmed issuance day in the explicitly configured time zone, not invoice or approval day',()=>{
 const ar={...approved,kind:'AR',dateBasis:'ISSUANCE_DATE',eventTimezone:'Asia/Bangkok'};
 const issued={...source,kind:'AR',authorization:{...source.authorization,type:'AR_CONFIRMED_ISSUANCE'}};
 assert.equal(invoiceRuleDate(ar,issued),'2026-12-06');
 assert.throws(()=>invoiceRuleDate({...ar,dateBasis:'INVOICE_DATE',eventTimezone:null},issued),hold);
 assert.throws(()=>invoiceRuleDate(ar,{...issued,authorization:source.authorization}),hold);
 assert.throws(()=>invoiceRuleDate(ar,{...issued,authorization:{...issued.authorization,observedAt:'invalid'}}),hold);
});

test('explicit VAT account and treatment are immutable proposal facts, no inferred or duplicate mapping',()=>{
 const vat={...proposal,vatAllocation:{treatment:'VAT_INPUT',accountId:id(99)}};
 const pinned=pinInvoiceRuleProposal(vat);assert.deepEqual(pinned.vatAllocation,vat.vatAllocation);assert.ok(Object.isFrozen(pinned.vatAllocation));
 for(const v of [{treatment:'VAT_OUTPUT',accountId:id(99)},{treatment:'VAT_INPUT',accountId:vat.debitAccountId},{treatment:'VAT_INPUT',accountId:id(99),rate:'7'}])assert.throws(()=>pinInvoiceRuleProposal({...vat,vatAllocation:v}),/HOLD/);
});
