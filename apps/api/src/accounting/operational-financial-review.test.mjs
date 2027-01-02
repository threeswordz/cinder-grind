// The tax reconciliation tests run with these, because this file is already in the API test list.
import './tax-ledger-reconciliation.test.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){
 if(context.parentURL?.endsWith('/operational-financial-review.ts')&&['./operational-gl-policy','./ledger-contract'].includes(specifier))return next(specifier+'.ts',context);
 return next(specifier,context);
}});
const {pinTaxReview,reviewTaxEvidence,pinAssetReview,reviewAssetEvidence,pinPayrollReview,reviewPayrollEvidence,buildPayrollEmploymentCoverage}=await import('./operational-financial-review.ts');
hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),projectId:id(2)},sha='a'.repeat(64),hold=/HOLD|INVALID|REVIEW_CHANGED/;
const taxRow={sourceId:id(3),sourceKind:'SUPPLIER_INVOICE',treatment:'VAT_INPUT',documentReference:'External document',documentDate:'2026-01-08',
 recordedAmount:'90071992547409.93',proposedTaxBase:'90071992547409.92',proposedTaxAmount:'0.01'};
const taxSource={...scope,sourceId:id(3),sourceKind:'SUPPLIER_INVOICE',sourceRevisionId:sha,sourceState:'APPROVED',recordedAmount:taxRow.recordedAmount,currencyCode:'THB',direction:null};
const tax={...scope,rows:[taxRow],expectedReviewPin:null};
test('statutory review binds exact recorded amount, document and explicit proposal (no tax rule)',()=>{
 const r=reviewTaxEvidence(pinTaxReview(tax),[taxSource]);assert.equal(r.proposedTotals.VAT_INPUT,'0.01');assert.deepEqual(r.allocationSummary.VAT_INPUT,{sourceCount:1,recordedAmount:taxRow.recordedAmount,declaredBase:taxRow.proposedTaxBase,declaredTax:'0.01'});assert.equal(r.taxDocumentVerified,false);assert.equal(r.filingAuthorized,false);
 assert.deepEqual(reviewTaxEvidence(pinTaxReview({...tax,expectedReviewPin:r.reviewPin}),[taxSource]),r);
 assert.throws(()=>reviewTaxEvidence(pinTaxReview({...tax,expectedReviewPin:r.reviewPin}),[{...taxSource,sourceRevisionId:'b'.repeat(64)}]),/REVIEW_CHANGED/);
 assert.throws(()=>reviewTaxEvidence(pinTaxReview({...tax,rows:[{...taxRow,proposedTaxBase:'1.00'}]}),[taxSource]),hold);
 assert.throws(()=>pinTaxReview({...tax,filingAuthorized:true}),hold);
});
test('reject scope, duplicate and unsupported legacy AR; WHT requires actual allocation evidence',()=>{
 assert.throws(()=>pinTaxReview({...tax,rows:[taxRow,taxRow]}),hold);
 assert.throws(()=>reviewTaxEvidence(pinTaxReview(tax),[{...taxSource,projectId:id(8)}]),hold);
 const ar={...taxRow,sourceKind:'CLIENT_INVOICE',treatment:'VAT_OUTPUT'};
 assert.throws(()=>reviewTaxEvidence(pinTaxReview({...tax,rows:[ar]}),[{...taxSource,sourceKind:'CLIENT_INVOICE'}]),hold);
 const w={...taxRow,sourceKind:'PAYMENT',treatment:'WHT_OUTBOUND',recordedAmount:'11.01',proposedTaxBase:'21.01',proposedTaxAmount:'0.21'};
 const source={...taxSource,sourceKind:'PAYMENT',direction:'OUTBOUND',recordedAmount:'11.01'};
 assert.throws(()=>reviewTaxEvidence(pinTaxReview({...tax,rows:[w]}),[source]),hold);
 const r=reviewTaxEvidence(pinTaxReview({...tax,rows:[w]}),[{...source,paymentAllocationEvidence:{pin:sha,allocationCount:1,recordedAllocatedAmount:'11.01',recordedUnallocatedAmount:'0.00'}}]);
 assert.throws(()=>reviewTaxEvidence(pinTaxReview({...tax,rows:[w]}),[{...source,paymentAllocationEvidence:{pin:sha,allocationCount:1,recordedAllocatedAmount:'10.01',recordedUnallocatedAmount:'1.00'}}]),hold);
 assert.equal(r.proposedTotals.WHT_OUTBOUND,'0.21');assert.equal(r.settlementVerified,false);
});
const assetRow={equipmentId:id(3),registerVersionId:id(4),recordedCost:'90071992547409.93',proposedResidual:'0.01',declaredPriorDepreciation:'90071992547409.90',
 proposedDepreciation:'0.02',basisReference:'External basis proposal',debitAccountId:id(5),creditAccountId:id(6)};
const asset={...scope,periodId:id(7),proposedPostingDate:'2026-01-15',rows:[assetRow],expectedReviewPin:null};
const assetSource={companyId:scope.companyId,equipmentId:id(3),currentVersionId:id(4),purchaseDate:'2026-01-01',acquisitionValueTHB:assetRow.recordedCost,sourcePin:sha};
const accounts=[{id:id(5),companyId:scope.companyId,code:'D',accountType:'EXPENSE',isActive:true},{id:id(6),companyId:scope.companyId,code:'C',accountType:'ASSET',isActive:true}];
test('asset proposal conserves exact declared remaining basis and balances proposed lines',()=>{
 const r=reviewAssetEvidence(pinAssetReview(asset),[assetSource],sha,accounts);
 assert.equal(r.rows[0].proposedRemainingBasis,'0.00');assert.deepEqual(r.basisTotals,{recordedCost:assetRow.recordedCost,proposedResidual:assetRow.proposedResidual,declaredPriorDepreciation:assetRow.declaredPriorDepreciation,proposedDepreciation:'0.02',proposedRemainingBasis:'0.00'});assert.equal(r.accountMovements[0].debit,'0.02');assert.equal(r.totals.debit,'0.02');assert.equal(r.totals.credit,'0.02');
 assert.equal(r.priorDepreciationVerified,false);assert.equal(r.depreciationMethodApproved,false);assert.equal(r.journalPosted,false);
 assert.deepEqual(reviewAssetEvidence(pinAssetReview({...asset,expectedReviewPin:r.reviewPin}),[assetSource],sha,accounts),r);
 assert.throws(()=>reviewAssetEvidence(pinAssetReview({...asset,rows:[{...assetRow,proposedDepreciation:'0.03'}]}),[assetSource],sha,accounts),hold);
});
test('asset changed register and inactive/foreign accounts fail closed',()=>{
 const cmd=pinAssetReview(asset);
 for(const bad of [{...assetSource,currentVersionId:id(8)},{...assetSource,acquisitionValueTHB:null},{...assetSource,purchaseDate:'2026-02-01'}])
  assert.throws(()=>reviewAssetEvidence(cmd,[bad],sha,accounts),hold);
 assert.throws(()=>reviewAssetEvidence(cmd,[assetSource],sha,[accounts[0],{...accounts[1],isActive:false}]),hold);
 assert.throws(()=>reviewAssetEvidence(cmd,[assetSource],sha,[accounts[0],{...accounts[1],companyId:id(99)}]),hold);
});
const payroll={companyId:scope.companyId,earnedMonth:'2026-01-01',statementReference:'External aggregate proposal',gross:'90071992547409.93',
 deductions:'0.02',net:'90071992547409.91',employerCharges:'0.01',employerCost:'90071992547409.94',expectedReviewPin:null};
const custody={sourcePin:sha,sourceCount:2,approvedCount:1,heldCount:1,scheduledPayDate:'2026-02-05'};
const employee=(n,start='2026-01-01',end=null)=>({id:id(n),companyId:scope.companyId,employeeId:id(n+100),currentVersion:1,revision:{id:id(n+200),companyId:scope.companyId,employmentId:id(n),version:1,startDate:start,endDate:end,projectId:scope.projectId}});
const e1=employee(10),e2=employee(11),e3=employee(12,'2026-01-15'),e4=employee(13,'2026-02-01'),e5={...employee(14),currentVersion:0,revision:null};
const selected=[{employeeId:e1.employeeId,employmentRevisionId:e1.revision.id},{employeeId:e3.employeeId,employmentRevisionId:e3.revision.id}];
const coverage=buildPayrollEmploymentCoverage(scope.companyId,payroll.earnedMonth,'2026-01-31',[e1,e2,e3,e4,e5],selected);
test('payroll control retains aggregate arithmetic, custody holds, and no payable or employee data',()=>{
 const r=reviewPayrollEvidence(pinPayrollReview(payroll),custody,coverage);
 assert.equal(r.allSelectedAllowanceApprovalsCorroborated,false);assert.equal(r.suppliedAmountsVerifiedAgainstPayroll,false);assert.equal(r.employeePaymentAuthorized,false);
 assert.deepEqual(reviewPayrollEvidence(pinPayrollReview({...payroll,expectedReviewPin:r.reviewPin}),custody,coverage),r);
 assert.throws(()=>reviewPayrollEvidence(pinPayrollReview({...payroll,expectedReviewPin:r.reviewPin}),{...custody,approvedCount:2,heldCount:0},coverage),/REVIEW_CHANGED/);
 assert.throws(()=>reviewPayrollEvidence(pinPayrollReview({...payroll,net:'90071992547409.92'}),custody,coverage),hold);
 assert.throws(()=>reviewPayrollEvidence(pinPayrollReview(payroll),{...custody,heldCount:0},coverage),hold);
 assert.throws(()=>pinPayrollReview({...payroll,employeeId:id(5)}),hold);
});

test('independent current employment coverage identifies unmatched and partial records without inferring payroll eligibility',()=>{
 assert.equal(coverage.recordedEmploymentCount,5);assert.equal(coverage.fullWindowRecords,2);assert.equal(coverage.fullWindowRecordsWithoutMatchingSource,1);assert.equal(coverage.partialWindowRecords,1);assert.equal(coverage.outsideWindowRecords,1);assert.equal(coverage.missingCurrentRevisionRecords,1);assert.equal(coverage.selectedSourcesOutsideMatchingFullWindow,1);assert.equal(coverage.payrollEligibilityVerified,false);
 assert.ok(!JSON.stringify(coverage).includes(e1.employeeId));
 const r=reviewPayrollEvidence(pinPayrollReview(payroll),custody,coverage);
 const fresh=buildPayrollEmploymentCoverage(scope.companyId,payroll.earnedMonth,'2026-01-31',[e1,e3,e4,e5],selected);
 assert.throws(()=>reviewPayrollEvidence(pinPayrollReview({...payroll,expectedReviewPin:r.reviewPin}),custody,fresh),/REVIEW_CHANGED/);
 for(const records of [[e1,e1,e3],[e1,{...e3,companyId:id(99)}],[e1,{...e3,currentVersion:2}],[e1]])assert.throws(()=>buildPayrollEmploymentCoverage(scope.companyId,payroll.earnedMonth,'2026-01-31',records,selected),hold);
});

test('empty allowance source census returns factual employment gaps without vacuous approval',()=>{
 const zero=buildPayrollEmploymentCoverage(scope.companyId,payroll.earnedMonth,'2026-01-31',[e1,e2,e3],[]);
 const empty={...custody,sourceCount:0,approvedCount:0,heldCount:0};
 const result=reviewPayrollEvidence(pinPayrollReview(payroll),empty,zero);
 assert.equal(result.allSelectedAllowanceApprovalsCorroborated,false);assert.equal(result.coverage.fullWindowRecordsWithoutMatchingSource,2);
 assert.equal(result.payrollPopulationComplete,false);assert.equal(result.employeePaymentAuthorized,false);
 assert.deepEqual(reviewPayrollEvidence(pinPayrollReview({...payroll,expectedReviewPin:result.reviewPin}),empty,zero),result);
 assert.throws(()=>reviewPayrollEvidence(pinPayrollReview({...payroll,expectedReviewPin:result.reviewPin}),custody,coverage),/REVIEW_CHANGED/);
});

const {pinFinancialExport}=await import('./operational-financial-review.ts');
const {financialReport}=await import('./operational-accounting-report.ts');
const reportWindow={companyId:scope.companyId,periodId:asset.periodId,from:'2026-01-01',through:'2026-01-31',closedAt:null};
test('pinned financial export rejects unpinned, malformed, extra authority and mismatched report commands',()=>{
 const r=reviewTaxEvidence(pinTaxReview(tax),[taxSource]),request={report:'STATUTORY_DECLARED',period:reportWindow,command:{...tax,expectedReviewPin:r.reviewPin}};
 assert.deepEqual(pinFinancialExport(request,'STATUTORY_DECLARED').period,reportWindow);
 for(const invalid of [{...request,command:tax},{...request,report:'PAYROLL_AGGREGATE'},{...request,period:{...reportWindow,closedAt:'2026-01-01'}},{...request,period:{...reportWindow,through:'2025-12-31'}},{...request,postingAuthorized:true}])assert.throws(()=>pinFinancialExport(invalid,'STATUTORY_DECLARED'),hold);
});
test('financial evidence exports preserve exact cents, held flags, privacy and report window',()=>{
 const t=reviewTaxEvidence(pinTaxReview(tax),[taxSource]);
 const a=reviewAssetEvidence(pinAssetReview(asset),[assetSource],sha,accounts);
 const p=reviewPayrollEvidence(pinPayrollReview(payroll),custody,coverage);
 const reports=[financialReport(reportWindow,t),financialReport(reportWindow,a,asset.proposedPostingDate),financialReport(reportWindow,p)];
 assert.deepEqual(reports.map(r=>r.rowCount),[5,4,17]);
 for(const r of reports){assert.match(r.csv,/"90071992547409\.93"/);assert.match(r.csv,/"false"/);assert.ok(!r.csv.includes('External'));assert.ok(!r.csv.includes(e1.employeeId));assert.equal(r.csv.split('\r\n').length,r.rowCount+2);}
 assert.throws(()=>financialReport({...reportWindow,companyId:id(99)},p),hold);
 assert.throws(()=>financialReport({...reportWindow,periodId:id(99)},a,asset.proposedPostingDate),hold);
 assert.throws(()=>financialReport({...reportWindow,from:'2026-01-02'},p),hold);
 assert.match(financialReport({...reportWindow,from:'2026-01-09'},t).csv,/"2026-01-08","false"/);
});
