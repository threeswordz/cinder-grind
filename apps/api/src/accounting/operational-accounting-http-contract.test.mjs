import {test} from 'node:test';
import assert from 'node:assert/strict';
import {operationalAccountingCommand as parse,operationalRequestAuthority as authority} from '../../dist/accounting/operational-accounting-http-contract.js';
const uuid=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const auth={companyId:uuid(1)},scope={companyId:uuid(1),projectId:uuid(2)},selection={...scope,paymentId:uuid(3),direction:'OUTBOUND'};
const reviewPin='a'.repeat(64),token='s'.repeat(43),csrf='c'.repeat(43);
const request={auth,headers:{cookie:'erp_session='+token,'x-csrf-token':csrf},rawHeaders:['Cookie','erp_session='+token,'X-CSRF-Token',csrf]};
const proposal={revisionId:uuid(4),ruleCode:'DISPOSABLE',version:1,direction:'OUTBOUND',effectiveFrom:'2026-01-01',effectiveThrough:'2026-01-31',debitAccountId:uuid(5),creditAccountId:uuid(6)};
const invoice={...scope,invoiceId:uuid(7),kind:'AP',periodId:uuid(8),proposedPostingDate:'2026-01-02',debitAccountId:uuid(5),creditAccountId:uuid(6)};
const invalid=/OPERATIONAL_ACCOUNTING_COMMAND_INVALID/,denied=/OPERATIONAL_ACCOUNTING_AUTHORITY_DENIED/;
test('real credential header extraction and no snapshot substitution',()=>{
 assert.deepEqual(authority(request),{auth,credentials:{sessionToken:token,csrfToken:csrf}});
 for(const r of [{...request,auth:undefined},{...request,headers:{...request.headers,cookie:'erp_session='+token+'; erp_session='+token},rawHeaders:undefined},
  {...request,rawHeaders:[...request.rawHeaders,'X-CSRF-Token',csrf]},{...request,headers:{...request.headers,'x-csrf-token':['x',csrf]}},
  {...request,headers:{...request.headers,'x-csrf-token':'short'},rawHeaders:undefined},
  {...request,headers:{...request.headers,cookie:undefined}}])assert.throws(()=>authority(r),denied);
});
test('prepare, list, review, approval use exact scoped commands and review pins',()=>{
 assert.deepEqual(parse(auth,'RULE_PREPARE',{scope,proposal}),{operation:'RULE_PREPARE',...scope,proposal});
 const query={state:'PREPARED',afterId:null,limit:20};
 assert.deepEqual(parse(auth,'RULE_LIST',{scope,query}).query,query);
 assert.equal(parse(auth,'RULE_REVIEW',{scope,revisionId:proposal.revisionId}).revisionId,proposal.revisionId);
 assert.equal(parse(auth,'RULE_APPROVE',{scope,revisionId:proposal.revisionId,expectedProposalPin:reviewPin,reference:'Disposable'}).expectedProposalPin,reviewPin);
 assert.throws(()=>parse(auth,'RULE_LIST',{scope,query:{...query,limit:51}}),invalid);
 assert.throws(()=>parse(auth,'RULE_PREPARE',{scope:{...scope,companyId:uuid(9)},proposal}),denied);
 assert.throws(()=>parse(auth,'RULE_PREPARE',{scope,proposal:{...proposal,approvedByUserId:uuid(9)}}),invalid);
 assert.throws(()=>parse(auth,'RULE_APPROVE',{scope,revisionId:proposal.revisionId,expectedProposalPin:'bad',reference:'Disposable'}),invalid);
});
test('single payment endpoints reject caller mapping, bank claims or foreign Company',()=>{
 assert.deepEqual(parse(auth,'PAYMENT_PREVIEW',{selection}).selection,selection);
 assert.equal(parse(auth,'PAYMENT_POST',{selection,expectedReviewPin:reviewPin}).expectedReviewPin,reviewPin);
 for(const extra of [{bankSettlementVerified:true},{actorUserId:uuid(9)},{sessionToken:token}])
 assert.throws(()=>parse(auth,'PAYMENT_POST',{selection,expectedReviewPin:reviewPin,...extra}),invalid);
 assert.throws(()=>parse(auth,'PAYMENT_PREVIEW',{selection:{...selection,debitAccountId:uuid(9)}}),invalid);
 assert.throws(()=>parse(auth,'PAYMENT_PREVIEW',{selection:{...selection,companyId:uuid(9)}}),denied);
});
test('batch canonical ordering, cross-Project and duplicate denial, exact review pin',()=>{
 const second={...selection,paymentId:uuid(4),direction:'INBOUND'};
 assert.deepEqual(parse(auth,'BATCH_PREVIEW',{selections:[second,selection]}).selections,[selection,second]);
 assert.deepEqual(parse(auth,'BATCH_POST',{selections:[selection,second],expectedBatchReviewPin:reviewPin}).selections,[selection,second]);
 for(const selections of [[selection,selection],[selection,{...second,projectId:uuid(9)}],[selection],Array.from({length:21},(_,i)=>({...selection,paymentId:uuid(i+3)}))])
 assert.throws(()=>parse(auth,'BATCH_POST',{selections,expectedBatchReviewPin:reviewPin}),invalid);
 assert.throws(()=>parse(auth,'BATCH_POST',{selections:[selection,second],expectedBatchReviewPin:'bad'}),invalid);
});
test('invoice commands are preview/recheck only; no invoice posting route contract',()=>{
 assert.deepEqual(parse(auth,'INVOICE_PREVIEW',{selection:invoice}).selection,invoice);
 assert.equal(parse(auth,'INVOICE_RECHECK',{selection:{...invoice,kind:'AR'},expectedReviewPin:reviewPin}).expectedReviewPin,reviewPin);
 assert.throws(()=>parse(auth,'INVOICE_POST',{selection:invoice,expectedReviewPin:reviewPin}),invalid);
 assert.throws(()=>parse(auth,'INVOICE_PREVIEW',{selection:{...invoice,postingAuthorized:true}}),invalid);
 assert.throws(()=>parse(auth,'INVOICE_PREVIEW',{selection:{...invoice,companyId:uuid(9)}}),denied);
});

test('handoff is exclusively read and exact snapshot recheck in explicit Company/Project/period',()=>{
 const periodId=uuid(8);
 assert.deepEqual(parse(auth,'HANDOFF_PREVIEW',{scope,periodId}),{operation:'HANDOFF_PREVIEW',...scope,periodId});
 assert.equal(parse(auth,'HANDOFF_RECHECK',{scope,periodId,expectedSnapshotPin:reviewPin}).expectedSnapshotPin,reviewPin);
 assert.throws(()=>parse(auth,'HANDOFF_RECHECK',{scope,periodId,expectedSnapshotPin:'bad'}),invalid);
 assert.throws(()=>parse(auth,'HANDOFF_PREVIEW',{scope:{...scope,companyId:uuid(9)},periodId}),denied);
 assert.throws(()=>parse(auth,'HANDOFF_PREVIEW',{scope,periodId,bankSettlementVerified:true}),invalid);
 assert.throws(()=>parse(auth,'HANDOFF_POST',{scope,periodId,expectedSnapshotPin:reviewPin}),invalid);
});

test('ACC-D01 invoice rule commands bind scope, exact approval and rule selection without caller dates or accounts',()=>{
 const invoiceRule={revisionId:uuid(9),kind:'AR',ruleCode:'SYN_AR',version:1,effectiveFrom:'2026-01-01',effectiveThrough:'2026-01-31',dateBasis:'ISSUANCE_DATE',eventTimezone:'Asia/Bangkok',debitAccountId:uuid(5),creditAccountId:uuid(6),taxPolicyReference:'Synthetic accountant policy'};
 const mapped={...scope,invoiceId:invoice.invoiceId,kind:'AR',revisionId:invoiceRule.revisionId};
 assert.deepEqual(parse(auth,'INVOICE_RULE_PREPARE',{scope,proposal:invoiceRule}).proposal,invoiceRule);
 assert.deepEqual(parse(auth,'INVOICE_MAPPED_PREVIEW',{selection:mapped}).selection,mapped);
 assert.equal(parse(auth,'INVOICE_MAPPED_RECHECK',{selection:mapped,expectedReviewPin:reviewPin}).expectedReviewPin,reviewPin);
 assert.equal(parse(auth,'INVOICE_RULE_APPROVE',{scope,revisionId:invoiceRule.revisionId,expectedProposalPin:reviewPin,reference:'Independent review'}).expectedProposalPin,reviewPin);
 assert.throws(()=>parse(auth,'INVOICE_RULE_PREPARE',{scope,proposal:{...invoiceRule,dateBasis:'INVOICE_DATE',eventTimezone:null}}),invalid);
 assert.throws(()=>parse(auth,'INVOICE_MAPPED_PREVIEW',{selection:{...mapped,proposedPostingDate:'2026-01-02'}}),invalid);
 assert.throws(()=>parse(auth,'INVOICE_MAPPED_PREVIEW',{selection:{...mapped,companyId:uuid(8)}}),denied);
});

test('Accounting validation is an exact, explicitly attested gross-only command, never a caller journal',()=>{
 const mapped={...scope,invoiceId:invoice.invoiceId,kind:'AP',revisionId:uuid(9)};
 const command={selection:mapped,expectedSourcePin:reviewPin,accountingEvidenceReference:'Independent disposable document review',taxDisposition:'GROSS_ONLY_NO_SEPARATE_TAX_LINES'};
 assert.deepEqual(parse(auth,'INVOICE_VALIDATION_PREVIEW',{selection:mapped}).selection,mapped);
 assert.deepEqual(parse(auth,'INVOICE_VALIDATE_AND_POST',command).command,command);
 for(const bad of [{...command,expectedSourcePin:'bad'},{...command,accountingEvidenceReference:' '},{...command,taxDisposition:'UNKNOWN'},
  {...command,amount:'1.00'},{...command,accountingValidated:true},{...command,selection:{...mapped,debitAccountId:uuid(9)}}])
 assert.throws(()=>parse(auth,'INVOICE_VALIDATE_AND_POST',bad),invalid);
 assert.throws(()=>parse(auth,'INVOICE_VALIDATE_AND_POST',{...command,selection:{...mapped,companyId:uuid(12)}}),denied);
});

test('separate VAT command binds exact declared document and review pin, rejects arbitrary rates and foreign Company',()=>{
 const selection={...scope,invoiceId:uuid(7),kind:'AP',revisionId:uuid(9)},evidence={documentReference:'Declared document',documentDate:'2026-01-03',base:'100.01',tax:'6.02'},cmd={selection,evidence,expectedTaxReviewPin:reviewPin,accountingEvidenceReference:'Independent Accounting evidence',taxDisposition:'DECLARED_VAT_SEPARATE_LINES'};
 assert.deepEqual(parse(auth,'INVOICE_VAT_PREVIEW',{selection,evidence}).evidence,evidence);assert.deepEqual(parse(auth,'INVOICE_VAT_POST',cmd).command,cmd);
 assert.throws(()=>parse(auth,'INVOICE_VAT_POST',{...cmd,evidence:{...evidence,rate:'7'}}),invalid);
 assert.throws(()=>parse(auth,'INVOICE_VAT_POST',{...cmd,selection:{...selection,companyId:uuid(12)}}),denied);
});
