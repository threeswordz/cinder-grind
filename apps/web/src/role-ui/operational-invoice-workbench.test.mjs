import assert from 'node:assert/strict';
import test from 'node:test';
import {invoiceCapabilities,pinInvoiceChoice,validateInvoicePreview,pinInvoiceValidation,validateInvoiceReceipt,pinInvoiceTax,validateInvoiceTax,createOperationalInvoicePort,GROSS_ONLY} from '../accounting/operational-invoice-workbench.ts';
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0'),pin='a'.repeat(64),digest='b'.repeat(64);
const scope={companyId:id(1),projectId:id(2),userId:id(3)},choice={invoiceId:id(4),kind:'AP',revisionId:id(5)},s=pinInvoiceChoice(scope,choice);
const p={...s,ruleRevisionId:s.revisionId,sourceEventKey:'OPERATIONAL_INVOICE:AP:'+s.invoiceId,state:'APPROVED_MAPPING_REVIEW_ONLY',currencyCode:'THB',invoiceDate:'2026-03-01',proposedPostingDate:'2026-03-01',periodId:id(6),
 sourceAuthorization:'AP_APPROVAL',sourceAuthorizationId:id(7),sourcePin:pin,reviewPin:'c'.repeat(64),ruleDigest:digest,taxPolicyReference:'Explicit rule reference',invoiceTotal:'90071992547409.93',
 totalDebit:'90071992547409.93',totalCredit:'90071992547409.93',mappingApproved:true,accountingValidated:false,taxAllocationVerified:false,postingAuthorized:false,journalPosted:false,
 items:[{id:id(8),lineNo:1,amount:'90071992547409.90',updatedAt:'2026-03-01T00:00:00.000Z'},{id:id(9),lineNo:2,amount:'0.03',updatedAt:'2026-03-01T00:00:00.000Z'}],
 lines:[{accountId:id(10),projectId:s.projectId,side:'DEBIT',amount:'90071992547409.93'},{accountId:id(11),projectId:s.projectId,side:'CREDIT',amount:'90071992547409.93'}]};
const review=validateInvoicePreview(s,p),command=pinInvoiceValidation(review,'Independent accounting evidence',true);
const receipt={sourceEventKey:p.sourceEventKey,invoiceId:s.invoiceId,kind:s.kind,projectId:s.projectId,ruleRevisionId:s.revisionId,ruleDigest:digest,sourcePin:pin,periodId:p.periodId,postingDate:p.proposedPostingDate,amountSatang:'9007199254740993',taxPolicyReference:p.taxPolicyReference,accountingEvidenceReference:command.accountingEvidenceReference,taxDisposition:GROSS_ONLY,validatedByUserId:scope.userId,journalId:id(12),state:'POSTED',accountingValidated:true,journalPosted:true,statutoryTaxCalculated:false};
test('capabilities require scoped current-source rights and separate validation/post permission',()=>{
 const base=['accounting.operational.preview','accounting.operational.invoice.rule.review','finance.ap.view','finance.supplier_invoice.view'];
 assert.deepEqual(invoiceCapabilities(base,'AP'),{preview:true,validate:false,tax:false});
 assert.equal(invoiceCapabilities(base,'AR').preview,false);
 const full=[...base,'accounting.operational.post','accounting.operational.invoice.validate','accounting.operational.tax.review'];
 assert.deepEqual(invoiceCapabilities(full,'AP'),{preview:true,validate:true,tax:true});
 for(const code of base)assert.equal(invoiceCapabilities(full.filter(x=>x!==code),'AP').validate,false);
});
test('exact high-value source/item conservation, dates, approval and scope held flags',()=>{
 assert.equal(review.total,'90071992547409.93');assert.equal(review.items.length,2);
 for(const raw of [{...p,kind:'AR'},{...p,sourcePin:'x'},{...p,projectId:id(90)},{...p,sourceAuthorization:'AR_CONFIRMED_ISSUANCE'},{...p,accountingValidated:true},
  {...p,lines:[p.lines[0],{...p.lines[1],amount:'0.01'}]},{...p,items:[p.items[0],{...p.items[1],amount:'0.02'}]},{...p,items:[p.items[0],p.items[0]]},{...p,proposedPostingDate:'2026-02-30'}])
 assert.throws(()=>validateInvoicePreview(s,raw),/HOLD/);
});
test('explicit gross attestation and immutable receipt match exact reviewed invoice, actor, date and amount',()=>{
 assert.throws(()=>pinInvoiceValidation(review,'Evidence',false),/HOLD/);
 assert.throws(()=>pinInvoiceValidation(review,' ',true),/HOLD/);
 assert.equal(validateInvoiceReceipt(scope,review,command,receipt).journalId,id(12));
 assert.equal(validateInvoiceReceipt(scope,review,command,{...receipt,state:'REPLAYED'}).replayed,true);
 for(const r of [{...receipt,amountSatang:'9007199254740992'},{...receipt,validatedByUserId:id(90)},{...receipt,sourcePin:digest},{...receipt,ruleDigest:pin},{...receipt,postingDate:'2026-03-02'}, {...receipt,taxDisposition:'UNKNOWN'},{...receipt,statutoryTaxCalculated:true},{...receipt,accountingEvidenceReference:'Changed'}])
 assert.throws(()=>validateInvoiceReceipt(scope,review,command,r),/HOLD/);
});
test('declared separate tax allocation review conserves exact satang and never posts or files',()=>{
 const input={documentReference:'Declared invoice document',documentDate:'2026-03-01',proposedTaxBase:'90071992547409.90',proposedTaxAmount:'0.03'};
 const c=pinInvoiceTax(review,input,null),r={...c,rows:[{...c.rows[0],sourceRevisionId:digest,allocationPin:null}],state:'STATUTORY_DOCUMENT_REVIEW_ONLY',reviewPin:pin,
 proposedTotals:{VAT_INPUT:'0.03',VAT_OUTPUT:'0.00',WHT_OUTBOUND:'0.00',WHT_INBOUND:'0.00'},
 taxPointEstablished:false,taxBaseVerified:false,taxDocumentVerified:false,policyApproved:false,postingAuthorized:false,journalPosted:false,filingAuthorized:false,settlementVerified:false};
 assert.equal(validateInvoiceTax(c,r).tax,'0.03');
 assert.throws(()=>pinInvoiceTax(review,{...input,proposedTaxAmount:'0.02'},null),/HOLD/);
 assert.throws(()=>pinInvoiceTax(review,{...input,sourceId:id(90)},null),/HOLD/);
 assert.throws(()=>validateInvoiceTax(c,{...r,postingAuthorized:true}),/HOLD/);
 assert.throws(()=>validateInvoiceTax(c,{...r,proposedTotals:{...r.proposedTotals,VAT_INPUT:'0.04'}}),/HOLD/);
 assert.throws(()=>validateInvoiceTax({...c,expectedReviewPin:digest},r),/HOLD/);
});
test('HTTP sends only exact retained command and same identity, replays without new preview',async()=>{
 const calls=[];const port=createOperationalInvoicePort(async(path,options)=>{calls.push({path,body:JSON.parse(options.body),cache:options.cache});return {data:path.endsWith('/preview')?p:{...receipt,state:'REPLAYED'}};},scope);
 const r=await port.preview(scope,choice),c=pinInvoiceValidation(r,'Independent accounting evidence',true);
 await port.validate(scope,r,c);await port.validate(scope,r,c);
 assert.deepEqual(calls[1],calls[2]);assert.equal(calls[1].path,'/accounting/operational/invoices/validate-and-post');
 assert.equal(calls[1].cache,'no-store');assert.deepEqual(calls[1].body,command);
 await assert.rejects(port.validate({...scope,userId:id(90)},r,c),/HOLD/);assert.equal(calls.length,3);
});
