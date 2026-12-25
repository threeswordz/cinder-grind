import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){return next(specifier==='./operational-invoice-workbench'&&context.parentURL?.endsWith('/operational-vat-workbench.ts')?specifier+'.ts':specifier,context);}});
const {vatCapabilities,pinVatRule,validateVatRule,pinVatEvidence,validateVatPreview,pinVatValidation,validateVatReceipt,createOperationalVatPort,VAT_DISPOSITION}=await import('../accounting/operational-vat-workbench.ts');hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0'),pin='a'.repeat(64),digest='b'.repeat(64);
const scope={companyId:id(1),projectId:id(2),userId:id(3)},choice={invoiceId:id(4),kind:'AP',revisionId:id(5)},s={companyId:scope.companyId,projectId:scope.projectId,...choice};
const input={revisionId:id(5),kind:'AP',ruleCode:'VAT',version:'1',effectiveFrom:'2026-03-01',effectiveThrough:'2026-03-31',dateBasis:'INVOICE_DATE',eventTimezone:'',debitAccountId:id(10),creditAccountId:id(11),taxAccountId:id(12),taxPolicyReference:'Explicit compliant mapping'};
const proposal=pinVatRule(input),prepared={...proposal,companyId:scope.companyId,projectId:scope.projectId,proposalPin:pin,preparedByUserId:id(20),state:'PREPARED',approvedByUserId:null,approvalReference:null,policyDigest:null};
const e={documentReference:'Declared invoice',documentDate:'2026-03-01',base:'90071992547409.90',tax:'0.03'};
const v={treatment:'VAT_INPUT',taxAccountId:id(12),debitAccountId:id(10),creditAccountId:id(11),documentReference:e.documentReference,documentDate:e.documentDate,baseSatang:'9007199254740990',taxSatang:'3'};
const p={...s,ruleRevisionId:s.revisionId,sourceEventKey:'OPERATIONAL_INVOICE:AP:'+s.invoiceId,state:'APPROVED_MAPPING_REVIEW_ONLY',currencyCode:'THB',invoiceDate:'2026-03-01',proposedPostingDate:'2026-03-01',periodId:id(6),
 sourceAuthorization:'AP_APPROVAL',sourceAuthorizationId:id(7),sourcePin:pin,reviewPin:'c'.repeat(64),ruleDigest:digest,taxPolicyReference:input.taxPolicyReference,invoiceTotal:'90071992547409.93',totalDebit:'90071992547409.93',totalCredit:'90071992547409.93',mappingApproved:true,accountingValidated:false,taxAllocationVerified:false,postingAuthorized:false,journalPosted:false,statutoryTaxCalculated:false,taxDocumentVerified:false,taxReviewPin:'d'.repeat(64),canonicalTaxReviewPin:'e'.repeat(64),vatAllocation:v,
 items:[{id:id(8),lineNo:1,amount:'90071992547409.93',updatedAt:'2026-03-01T00:00:00.000Z'}],lines:[{accountId:id(10),projectId:s.projectId,side:'DEBIT',amount:e.base},{accountId:id(11),projectId:s.projectId,side:'CREDIT',amount:'90071992547409.93'},{accountId:id(12),projectId:s.projectId,side:'DEBIT',amount:e.tax}]};
const review=validateVatPreview(s,e,p),cmd=pinVatValidation(review,'Accounting evidence',true);
const receipt={sourceEventKey:p.sourceEventKey,invoiceId:s.invoiceId,kind:s.kind,projectId:s.projectId,ruleRevisionId:s.revisionId,ruleDigest:digest,sourcePin:pin,periodId:p.periodId,postingDate:p.proposedPostingDate,amountSatang:'9007199254740993',taxPolicyReference:p.taxPolicyReference,accountingEvidenceReference:cmd.accountingEvidenceReference,taxDisposition:VAT_DISPOSITION,validatedByUserId:scope.userId,journalId:id(13),state:'POSTED',accountingValidated:true,journalPosted:true,statutoryTaxCalculated:false,taxDocumentVerified:false,taxReviewPin:p.taxReviewPin,vatAllocation:v};
test('VAT requires separate tax permission, rule permission and source-specific posting rights',()=>{
 const perms=['accounting.operational.preview','accounting.operational.invoice.rule.review','finance.ap.view','finance.supplier_invoice.view','accounting.operational.post','accounting.operational.invoice.validate','accounting.operational.tax.review','accounting.operational.invoice.rule.prepare','accounting.operational.invoice.rule.approve'];
 assert.deepEqual(vatCapabilities(perms,'AP'),{preview:true,post:true,prepare:true,review:true,approve:true});assert.equal(vatCapabilities(perms,'AR').preview,false);
 assert.deepEqual(vatCapabilities(perms.filter(x=>!x.endsWith('tax.review')),'AP'),{preview:false,post:false,prepare:false,review:false,approve:false});
});
test('configuration preserves distinct account mappings and DEC-047 issuance date',()=>{
 assert.equal(proposal.vatAllocation.treatment,'VAT_INPUT');
 const ar=pinVatRule({...input,kind:'AR',dateBasis:'ISSUANCE_DATE',eventTimezone:'Asia/Bangkok'});assert.equal(ar.vatAllocation.treatment,'VAT_OUTPUT');
 for(const patch of [{taxAccountId:input.debitAccountId},{version:'01'},{kind:'AR'},{eventTimezone:'UTC'},{effectiveThrough:'2026-02-30'}])assert.throws(()=>pinVatRule({...input,...patch}),/HOLD/);
 const r=validateVatRule(scope,input.revisionId,prepared);assert.equal(r.state,'PREPARED');
 assert.throws(()=>validateVatRule(scope,input.revisionId,{...prepared,projectId:id(90)}),/HOLD/);
 assert.throws(()=>validateVatRule(scope,input.revisionId,{...prepared,state:'APPROVED',approvedByUserId:prepared.preparedByUserId,approvalReference:'No',policyDigest:digest}),/HOLD/);
});
test('exact positive declared VAT and three-line source conservation',()=>{
 assert.equal(review.invoice.total,'90071992547409.93');assert.equal(review.lines[2].amount,'0.03');
 for(const x of [{...e,tax:'0.00'},{...e,base:'1.001'},{...e,documentDate:'2026-02-30'}])assert.throws(()=>pinVatEvidence(x),/HOLD/);
 for(const raw of [{...p,taxDocumentVerified:true},{...p,taxReviewPin:'wrong'},{...p,invoiceTotal:'1.00'},{...p,vatAllocation:{...v,taxSatang:'4'}},{...p,lines:[p.lines[0],p.lines[1],{...p.lines[2],side:'CREDIT'}]}])assert.throws(()=>validateVatPreview(s,e,raw),/HOLD/);
 const ar={...s,kind:'AR'},out={...p,kind:'AR',sourceEventKey:'OPERATIONAL_INVOICE:AR:'+s.invoiceId,sourceAuthorization:'AR_CONFIRMED_ISSUANCE',vatAllocation:{...v,treatment:'VAT_OUTPUT'},lines:[{...p.lines[0],amount:p.invoiceTotal},{...p.lines[1],amount:e.base},{...p.lines[2],side:'CREDIT'}]};
 assert.equal(validateVatPreview(ar,e,out).lines[2].side,'CREDIT');
});
test('explicit validation and exact receipt/replay, rejects edited evidence or scope',()=>{
 assert.throws(()=>pinVatValidation(review,'Accounting evidence',false),/HOLD/);
 assert.equal(validateVatReceipt(scope,review,cmd,receipt).replayed,false);
 assert.equal(validateVatReceipt(scope,review,cmd,{...receipt,state:'REPLAYED'}).replayed,true);
 for(const raw of [{...receipt,vatAllocation:{...v,documentReference:'Other'}},{...receipt,amountSatang:'9007199254740992'},{...receipt,validatedByUserId:id(99)},{...receipt,statutoryTaxCalculated:true},{...receipt,taxReviewPin:digest}])assert.throws(()=>validateVatReceipt(scope,review,cmd,raw),/HOLD/);
});
test('HTTP port pins exact scope, approval identity, and replay body',async()=>{
 const requests=[];const port=createOperationalVatPort(async(path,init)=>{requests.push([path,JSON.parse(init.body)]);return {data:path.endsWith('/rules/review')?prepared:path.endsWith('/rules/approve')?{...prepared,state:'APPROVED',approvedByUserId:scope.userId,approvalReference:'Approval',policyDigest:digest}:path.endsWith('/vat/preview')?p:receipt};},scope);
 const r=await port.reviewRule(scope,input.revisionId);assert.equal((await port.approve(scope,r,'Approval')).state,'APPROVED');
 const q=await port.preview(scope,choice,e);await port.post(scope,q,cmd);await port.post(scope,q,cmd);assert.deepEqual(requests.at(-1),requests.at(-2));
 await assert.rejects(port.preview({...scope,projectId:id(99)},choice,e),/HOLD/);await assert.rejects(port.approve(scope,{...r,preparedByUserId:scope.userId},'Approval'),/HOLD/);
 await assert.rejects(port.post(scope,q,{...cmd,evidence:{...e,tax:'0.99'}}),/HOLD/);
});
