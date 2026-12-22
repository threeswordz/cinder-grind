import test from 'node:test';
import assert from 'node:assert/strict';
import {canReviewClose,closePermissions,pinCloseCommand,validateCloseReview,createOperationalClosePort} from '../accounting/operational-close-workbench.ts';
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),userId:id(2)},cmd=pinCloseCommand(scope,id(3),null);
const census={basis:'COMPANY_CURRENT_APPROVED_AP_ISSUED_AND_LEGACY_AR',counts:{approvedAP:0,issuedAR:0,legacyAR:0,postedSelected:0,postedOther:0,unpostedAP:0,unpostedIssuedAR:0},rows:[],censusPin:'c'.repeat(64),candidateCensusComplete:true,unpostedRecognitionPeriodVerified:false};
const preview={scope:{companyId:scope.companyId,periodId:cmd.periodId,from:'2026-01-01',through:'2026-01-31',closedAt:null},basis:'PAYMENT_AND_CORROBORATED_INVOICE_MOVEMENTS_ONLY',currencyCode:'THB',
 counts:{projects:1,approvedPayments:2,postedPayments:2,unpostedPayments:0,unsupportedPayments:0,paymentJournals:2,invoiceJournals:0,otherJournals:0,unsealedJournals:0,unpostedDrafts:0,atomicBatches:1},
 paymentMovement:{inbound:'6.02',outbound:'11.01',totalDebit:'17.03',totalCredit:'17.03'},invoiceMovement:{postedAP:0,postedAR:0,ap:'0.00',ar:'0.00',totalDebit:'0.00',totalCredit:'0.00',postedVATInput:0,postedVATOutput:0,vatInput:'0.00',vatOutput:'0.00',sourceCompletenessVerified:false},invoiceCensus:census,projectReviews:[{projectId:id(4),snapshotPin:'b'.repeat(64),approvedPayments:2,postedPayments:2,atomicBatches:1}],
 blockers:['BANK_RECONCILIATION_UNVERIFIED','STATUTORY_ASSET_PAYROLL_REVIEW_UNAPPROVED','OPENING_BALANCES_UNVERIFIED','FINANCIAL_CLOSE_NOT_AUTHORIZED','INVOICE_POSTING_COMPLETENESS_UNVERIFIED'],
 reviewPin:'a'.repeat(64),bankSettlementVerified:false,fullLedgerComplete:false,periodCloseAuthorized:false};
test('close review capability requires all eight rights; never permits lock',()=>{
 assert.equal(canReviewClose(closePermissions),true);for(const p of closePermissions)assert.equal(canReviewClose(closePermissions.filter(x=>x!==p)),false);
 assert.equal(validateCloseReview(cmd,preview).paymentMovement.totalDebit,'17.03');
});
test('scope, balance, census, held flags and expected pin must survive validation',()=>{
 for(const p of [{...preview,scope:{...preview.scope,companyId:id(9)}},{...preview,periodCloseAuthorized:true},{...preview,paymentMovement:{...preview.paymentMovement,totalCredit:'17.04'}},{...preview,projectReviews:[]},{...preview,blockers:[]},{...preview,counts:{...preview.counts,postedPayments:3}}])
 assert.throws(()=>validateCloseReview(cmd,p),/HOLD/);
 assert.throws(()=>validateCloseReview({...cmd,expectedReviewPin:'b'.repeat(64)},preview),/HOLD/);
});
test('HTTP port pins current identity, exact recheck and noncacheable review-only command',async()=>{
 const calls=[];const port=createOperationalClosePort(async(path,options)=>{calls.push({path,options});return {data:preview};},scope);
 const result=await port(scope,cmd);await port(scope,pinCloseCommand(scope,cmd.periodId,result.reviewPin));
 assert.equal(calls[0].path,'/accounting/operational/close/review');assert.equal(calls[0].options.cache,'no-store');assert.deepEqual(JSON.parse(calls[0].options.body),cmd);
 assert.equal(JSON.parse(calls[1].options.body).expectedReviewPin,preview.reviewPin);
 await assert.rejects(port({...scope,userId:id(9)},cmd),/HOLD/);assert.equal(calls.length,2);
});

test('multi-project close breakdown retains exact movement and outstanding member evidence',()=>{
 const second={projectId:id(5),snapshotPin:'c'.repeat(64),approvedPayments:1,postedPayments:0,atomicBatches:0};
 const multi={...preview,counts:{...preview.counts,projects:2,approvedPayments:3,unpostedPayments:1},projectReviews:[...preview.projectReviews,second],blockers:[...preview.blockers,'PAYMENT_POSTING_GAPS']};
 const result=validateCloseReview(cmd,multi);
 assert.deepEqual(result.projectReviews[1],second);
 assert.equal(result.projectReviews[1].approvedPayments-result.projectReviews[1].postedPayments,1);
 assert.equal(result.paymentMovement.inbound,'6.02');assert.equal(result.paymentMovement.outbound,'11.01');
 assert.throws(()=>validateCloseReview(cmd,{...multi,projectReviews:[...preview.projectReviews,{...second,projectId:preview.projectReviews[0].projectId}]}),/HOLD/);
 assert.throws(()=>validateCloseReview(cmd,{...multi,projectReviews:[...preview.projectReviews,{...second,approvedPayments:2}]}),/HOLD/);
});

test('invoice movement is separate from payment and never certifies full invoice population',()=>{
 const posted=(kind,n,gross)=>({invoiceId:id(n),projectId:id(4),kind,invoiceDate:'2026-01-01',gross,status:'POSTED_SELECTED_PERIOD',journalId:id(n+10),journalPeriodId:cmd.periodId});
 const r={...preview,invoiceCensus:{...census,counts:{...census.counts,approvedAP:1,issuedAR:1,postedSelected:2},rows:[posted('AP',11,'37.93'),posted('AR',12,'68.07')]},counts:{...preview.counts,invoiceJournals:2},invoiceMovement:{postedAP:1,postedAR:1,ap:'37.93',ar:'68.07',totalDebit:'106.00',totalCredit:'106.00',postedVATInput:0,postedVATOutput:0,vatInput:'0.00',vatOutput:'0.00',sourceCompletenessVerified:false}};
 assert.equal(validateCloseReview(cmd,r).invoiceMovement.totalDebit,'106.00');
 for(const i of [{...r.invoiceMovement,sourceCompletenessVerified:true},{...r.invoiceMovement,postedAP:2},{...r.invoiceMovement,totalCredit:'106.01'}])
 assert.throws(()=>validateCloseReview(cmd,{...r,invoiceMovement:i}),/HOLD/);
});

test('candidate census rejects omitted rows, false period assignment and legacy posting, preserves explicit gaps',()=>{
 const row={invoiceId:id(11),projectId:id(4),kind:'AP',invoiceDate:'2026-01-04',gross:'11.01',status:'UNPOSTED_CANDIDATE',journalId:null,journalPeriodId:null};
 const r={...preview,invoiceCensus:{...census,counts:{...census.counts,approvedAP:1,unpostedAP:1},rows:[row]},blockers:[...preview.blockers,'INVOICE_CANDIDATE_POSTING_GAPS']};
 assert.deepEqual(validateCloseReview(cmd,r).invoiceCensus.rows,[row]);
 for(const changed of [{...r.invoiceCensus,rows:[]},{...r.invoiceCensus,unpostedRecognitionPeriodVerified:true},{...r.invoiceCensus,rows:[{...row,journalPeriodId:cmd.periodId}]},{...r.invoiceCensus,rows:[{...row,status:'LEGACY_AR_HELD'}]}])assert.throws(()=>validateCloseReview(cmd,{...r,invoiceCensus:changed}),/HOLD/);
 assert.throws(()=>validateCloseReview(cmd,{...r,blockers:preview.blockers}),/HOLD/);
});
