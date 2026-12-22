import assert from 'node:assert/strict';
import test from 'node:test';
import {registerHooks} from 'node:module';
const hook=registerHooks({resolve(specifier,context,next){
 if(context.parentURL?.endsWith('/operational-financial-review.ts')&&['./operational-gl-policy','./ledger-contract'].includes(specifier))return next(specifier+'.ts',context);
 return next(specifier,context);
}});
const {pinTaxReview,reviewTaxEvidence,pinAssetReview,reviewAssetEvidence,pinPayrollReview,reviewPayrollEvidence}=await import('./operational-financial-review.ts');
hook.deregister();
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const scope={companyId:id(1),projectId:id(2)},sha='a'.repeat(64),hold=/HOLD|INVALID|REVIEW_CHANGED/;
const taxRow={sourceId:id(3),sourceKind:'SUPPLIER_INVOICE',treatment:'VAT_INPUT',documentReference:'External document',documentDate:'2026-01-08',
 recordedAmount:'90071992547409.93',proposedTaxBase:'90071992547409.92',proposedTaxAmount:'0.01'};
const taxSource={...scope,sourceId:id(3),sourceKind:'SUPPLIER_INVOICE',sourceRevisionId:sha,sourceState:'APPROVED',recordedAmount:taxRow.recordedAmount,currencyCode:'THB',direction:null};
const tax={...scope,rows:[taxRow],expectedReviewPin:null};
test('statutory review binds exact recorded amount, document and explicit proposal (no tax rule)',()=>{
 const r=reviewTaxEvidence(pinTaxReview(tax),[taxSource]);assert.equal(r.proposedTotals.VAT_INPUT,'0.01');assert.equal(r.taxDocumentVerified,false);assert.equal(r.filingAuthorized,false);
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
 assert.equal(r.rows[0].proposedRemainingBasis,'0.00');assert.equal(r.totals.debit,'0.02');assert.equal(r.totals.credit,'0.02');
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
test('payroll control retains aggregate arithmetic, custody holds, and no payable or employee data',()=>{
 const r=reviewPayrollEvidence(pinPayrollReview(payroll),custody);
 assert.equal(r.allSelectedAllowanceApprovalsCorroborated,false);assert.equal(r.suppliedAmountsVerifiedAgainstPayroll,false);assert.equal(r.employeePaymentAuthorized,false);
 assert.deepEqual(reviewPayrollEvidence(pinPayrollReview({...payroll,expectedReviewPin:r.reviewPin}),custody),r);
 assert.throws(()=>reviewPayrollEvidence(pinPayrollReview({...payroll,expectedReviewPin:r.reviewPin}),{...custody,approvedCount:2,heldCount:0}),/REVIEW_CHANGED/);
 assert.throws(()=>reviewPayrollEvidence(pinPayrollReview({...payroll,net:'90071992547409.92'}),custody),hold);
 assert.throws(()=>reviewPayrollEvidence(pinPayrollReview(payroll),{...custody,heldCount:0}),hold);
 assert.throws(()=>pinPayrollReview({...payroll,employeeId:id(5)}),hold);
});
