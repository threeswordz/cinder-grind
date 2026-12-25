import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){if(specifier==='./operational-opening-reconciliation')return next(specifier+'.ts',context);return next(specifier,context);}});
const {canReviewClose,closePermissions,pinCloseCommand,validateCloseReview,createOperationalClosePort}=await import('../accounting/operational-close-workbench.ts');hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),userId:id(2)},cmd=pinCloseCommand(scope,id(3),null);
const census={basis:'COMPANY_CURRENT_APPROVED_AP_ISSUED_AND_LEGACY_AR',counts:{approvedAP:0,issuedAR:0,legacyAR:0,postedSelected:0,postedOther:0,unpostedAP:0,unpostedIssuedAR:0},rows:[],censusPin:'c'.repeat(64),candidateCensusComplete:true,unpostedRecognitionPeriodVerified:false};
const ledger=(payment,invoice,pc=2,ic=0)=>{const sum=(BigInt(payment.replace('.',''))+BigInt(invoice.replace('.',''))),total=String(sum/100n)+'.'+String(sum%100n).padStart(2,'0');
 return {basis:'SELECTED_PERIOD_RECORDED_JOURNAL_CENSUS',recordedJournalCensusReconciled:true,openingBalancesVerified:false,fullLedgerComplete:false,journalCount:pc+ic,admittedJournalCount:pc+ic,heldSealedJournalCount:0,heldUnsealedJournalCount:0,lineCount:2*(pc+ic),admittedLineCount:2*(pc+ic),heldLineCount:0,paymentDebit:payment,paymentCredit:payment,invoiceDebit:invoice,invoiceCredit:invoice,totalDebit:total,totalCredit:total,censusPin:'d'.repeat(64),rows:[{accountId:id(90),code:'A',name:'Debit',accountType:'ASSET',paymentDebit:payment,paymentCredit:'0.00',invoiceDebit:invoice,invoiceCredit:'0.00',debit:total,credit:'0.00'},{accountId:id(91),code:'B',name:'Credit',accountType:'LIABILITY',paymentDebit:'0.00',paymentCredit:payment,invoiceDebit:'0.00',invoiceCredit:invoice,debit:'0.00',credit:total}]};};
const opening=l=>({basis:'CORROBORATED_RECORDED_MOVEMENTS_ONLY',cutoff:'2026-01-01',recordedHistoryReconciled:true,initialBalanceVerified:false,openingBalancesVerified:false,financialYearRolloverApplied:false,fullLedgerComplete:false,priorPeriodCount:0,priorJournalCount:0,heldJournalCount:0,unpostedPayments:0,unpostedDrafts:0,openPeriods:0,gapWindows:0,periods:[],rows:l.rows.map(a=>({accountId:a.accountId,code:a.code,name:a.name,accountType:a.accountType,priorDebit:'0.00',priorCredit:'0.00',openingDebit:'0.00',openingCredit:'0.00',periodDebit:a.debit,periodCredit:a.credit,endingDebit:a.debit,endingCredit:a.credit})),priorDebit:'0.00',priorCredit:'0.00',openingDebit:'0.00',openingCredit:'0.00',periodDebit:l.totalDebit,periodCredit:l.totalCredit,endingDebit:l.totalDebit,endingCredit:l.totalCredit,openingPin:'e'.repeat(64)});
const coverage=n=>({basis:'APPROVED_PAYMENT_DATE_PERIOD_COVERAGE',through:'2026-01-31',coveredCount:n,approvedCount:n,unassignedCount:0,unassignedInbound:'0.00',unassignedOutbound:'0.00',periodCounts:[{periodId:cmd.periodId,approvedCount:n}],rows:[],fullLedgerComplete:false,periodAssignmentAuthorized:false,coveragePin:'f'.repeat(64)});
const preview={scope:{companyId:scope.companyId,periodId:cmd.periodId,from:'2026-01-01',through:'2026-01-31',closedAt:null},basis:'PAYMENT_AND_CORROBORATED_INVOICE_MOVEMENTS_ONLY',currencyCode:'THB',
 counts:{projects:1,approvedPayments:2,postedPayments:2,unpostedPayments:0,unsupportedPayments:0,paymentJournals:2,invoiceJournals:0,otherJournals:0,unsealedJournals:0,unpostedDrafts:0,atomicBatches:1},
 draftCoverage:{basis:"SELECTED_PERIOD_RECORDED_DRAFT_HISTORY",selectedVersions:0,supersededSelected:0,latestSelected:0,latestUnlinked:0,latestUnsealed:0,latestSealed:0,unposted:0,censusPin:"d".repeat(64),fullLedgerComplete:false,postingAuthorized:false},paymentCoverage:coverage(2),ledgerMovement:ledger('17.03','0.00'),openingReconciliation:opening(ledger('17.03','0.00')),paymentMovement:{inbound:'6.02',outbound:'11.01',totalDebit:'17.03',totalCredit:'17.03'},invoiceMovement:{postedAP:0,postedAR:0,ap:'0.00',ar:'0.00',totalDebit:'0.00',totalCredit:'0.00',postedVATInput:0,postedVATOutput:0,vatInput:'0.00',vatOutput:'0.00',sourceCompletenessVerified:false},vatCoverage:{basis:'PROTECTED_POSTED_VAT_ALLOCATIONS_ONLY',rows:[],documentWindowCount:0,censusPin:'a'.repeat(64),taxPointVerified:false,filingAuthorized:false},invoiceCensus:census,projectReviews:[{projectId:id(4),snapshotPin:'b'.repeat(64),approvedPayments:2,postedPayments:2,atomicBatches:1}],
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
 const multi={...preview,paymentCoverage:coverage(3),counts:{...preview.counts,projects:2,approvedPayments:3,unpostedPayments:1},projectReviews:[...preview.projectReviews,second],blockers:[...preview.blockers,'PAYMENT_POSTING_GAPS']};
 const result=validateCloseReview(cmd,multi);
 assert.deepEqual(result.projectReviews[1],second);
 assert.equal(result.projectReviews[1].approvedPayments-result.projectReviews[1].postedPayments,1);
 assert.equal(result.paymentMovement.inbound,'6.02');assert.equal(result.paymentMovement.outbound,'11.01');
 assert.throws(()=>validateCloseReview(cmd,{...multi,projectReviews:[...preview.projectReviews,{...second,projectId:preview.projectReviews[0].projectId}]}),/HOLD/);
 assert.throws(()=>validateCloseReview(cmd,{...multi,projectReviews:[...preview.projectReviews,{...second,approvedPayments:2}]}),/HOLD/);
});

test('invoice movement is separate from payment and never certifies full invoice population',()=>{
 const posted=(kind,n,gross)=>({invoiceId:id(n),projectId:id(4),kind,invoiceDate:'2026-01-01',gross,status:'POSTED_SELECTED_PERIOD',journalId:id(n+10),journalPeriodId:cmd.periodId});
 const r={...preview,ledgerMovement:ledger('17.03','106.00',2,2),openingReconciliation:opening(ledger('17.03','106.00',2,2)),invoiceCensus:{...census,counts:{...census.counts,approvedAP:1,issuedAR:1,postedSelected:2},rows:[posted('AP',11,'37.93'),posted('AR',12,'68.07')]},counts:{...preview.counts,invoiceJournals:2},invoiceMovement:{postedAP:1,postedAR:1,ap:'37.93',ar:'68.07',totalDebit:'106.00',totalCredit:'106.00',postedVATInput:0,postedVATOutput:0,vatInput:'0.00',vatOutput:'0.00',sourceCompletenessVerified:false}};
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

test('recorded census and account/source movement totals must conserve every admitted row',()=>{ const l=preview.ledgerMovement;assert.equal(validateCloseReview(cmd,preview).ledgerMovement.totalDebit,'17.03');for(const bad of [{...l,rows:l.rows.slice(1)},{...l,rows:[...l.rows,l.rows[0]]},{...l,heldLineCount:1},{...l,openingBalancesVerified:true},{...l,rows:l.rows.map(r=>({...r,paymentDebit:'0.00'}))},{...l,heldSealedJournalCount:1}])assert.throws(()=>validateCloseReview(cmd,{...preview,ledgerMovement:bad}),/HOLD/);});

test('recorded opening response conserves current account movement and cannot claim verified balances',()=>{
 const o=preview.openingReconciliation;
 assert.equal(validateCloseReview(cmd,preview).openingReconciliation.endingDebit,'17.03');
 for(const bad of [{...o,openingBalancesVerified:true},{...o,financialYearRolloverApplied:true},{...o,priorJournalCount:1},{...o,gapWindows:1},{...o,rows:o.rows.slice(1)},{...o,rows:o.rows.map(r=>({...r,endingCredit:'0.00'}))},{...o,periodDebit:'17.02'}])assert.throws(()=>validateCloseReview(cmd,{...preview,openingReconciliation:bad}),/HOLD/);
});

test('payment coverage cannot conceal an approved payment outside the recorded period',()=>{
 const gap={...coverage(2),approvedCount:3,unassignedCount:1,unassignedOutbound:'0.01',rows:[{paymentId:id(79),projectId:id(4),date:'2025-12-31',direction:'OUTBOUND',amount:'0.01'}]};
 const r={...preview,paymentCoverage:gap,blockers:[...preview.blockers,'PAYMENT_DATES_OUTSIDE_RECORDED_PERIODS']};
 assert.equal(validateCloseReview(cmd,r).paymentCoverage.unassignedCount,1);
 for(const x of [{...gap,unassignedOutbound:'0.02'},{...gap,rows:[{...gap.rows[0],date:'2026-01-02'}]},{...gap,periodAssignmentAuthorized:true},{...gap,approvedCount:2}])assert.throws(()=>validateCloseReview(cmd,{...r,paymentCoverage:x}),/HOLD/);
 assert.throws(()=>validateCloseReview(cmd,{...r,blockers:preview.blockers}),/HOLD/);
});

test('recorded draft coverage conserves selected versions and outstanding counts, never admits posting',()=>{
 const draftCoverage={...preview.draftCoverage,selectedVersions:3,supersededSelected:1,latestSelected:2,latestUnlinked:2,unposted:2};
 const r={...preview,draftCoverage,counts:{...preview.counts,unpostedDrafts:2},blockers:[...preview.blockers,'UNPOSTED_DRAFTS']};
 assert.equal(validateCloseReview(cmd,r).draftCoverage.latestUnlinked,2);
 for(const bad of [{...draftCoverage,selectedVersions:2},{...draftCoverage,latestSelected:3},{...draftCoverage,unposted:1},{...draftCoverage,postingAuthorized:true},{...draftCoverage,fullLedgerComplete:true},{...draftCoverage,latestSealed:1}]){
  assert.throws(()=>validateCloseReview(cmd,{...r,draftCoverage:bad}),/HOLD/);
 }
});

test('posted VAT details reconcile invoice census, exact base/tax, account side and document window without authorizing filing',()=>{
 const posted={invoiceId:id(11),projectId:id(4),kind:'AP',invoiceDate:'2026-01-01',gross:'6.02',status:'POSTED_SELECTED_PERIOD',journalId:id(21),journalPeriodId:cmd.periodId};
 const l=ledger('17.03','6.02',2,1),r={...preview,ledgerMovement:l,openingReconciliation:opening(l),invoiceCensus:{...census,counts:{...census.counts,approvedAP:1,postedSelected:1},rows:[posted]},counts:{...preview.counts,invoiceJournals:1},invoiceMovement:{...preview.invoiceMovement,postedAP:1,ap:'6.02',totalDebit:'6.02',totalCredit:'6.02',postedVATInput:1,vatInput:'0.02'}};
 const row={journalId:posted.journalId,invoiceId:posted.invoiceId,kind:'AP',projectId:posted.projectId,gross:'6.02',invoiceEvidencePin:'b'.repeat(64),treatment:'VAT_INPUT',amount:'0.02',base:'6.00',taxAccountId:id(90),documentDate:'2025-12-31',postingDate:'2026-01-01',taxReviewPin:'c'.repeat(64)};
 const vatCoverage={...preview.vatCoverage,rows:[row]};
 assert.equal(validateCloseReview(cmd,{...r,vatCoverage}).vatCoverage.documentWindowCount,0);
 for(const bad of [{...vatCoverage,filingAuthorized:true},{...vatCoverage,documentWindowCount:1},{...vatCoverage,rows:[{...row,base:'6.01'}]},{...vatCoverage,rows:[{...row,taxAccountId:id(91)}]},{...vatCoverage,rows:[{...row,projectId:id(99)}]},{...vatCoverage,rows:[]}])assert.throws(()=>validateCloseReview(cmd,{...r,vatCoverage:bad}),/HOLD/);
});
