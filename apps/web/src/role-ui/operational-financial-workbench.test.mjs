import assert from 'node:assert/strict';
import test from 'node:test';
import {financialCapabilities,pinWht,pinAsset,pinPayroll,verifyWht,verifyAsset,verifyPayroll,createFinancialEvidencePort} from '../accounting/operational-financial-workbench.ts';
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0'),pin='a'.repeat(64),source='b'.repeat(64),scope={companyId:id(1),userId:id(2)},period={companyId:id(1),periodId:id(3),from:'2026-02-01',through:'2026-02-28',closedAt:null};
const w={projectId:id(4),sourceId:id(5),treatment:'WHT_OUTBOUND',documentReference:'Declared voucher',documentDate:'2026-02-01',recordedAmount:'100.01',proposedTaxBase:'101.01',proposedTaxAmount:'1.00'},wc=pinWht(scope,period,w,null);
const a={projectId:id(4),proposedPostingDate:'2026-02-28',equipmentId:id(5),registerVersionId:id(6),recordedCost:'90071992547409.93',proposedResidual:'0.01',declaredPriorDepreciation:'90071992547409.90',proposedDepreciation:'0.02',basisReference:'External proposed method',debitAccountId:id(7),creditAccountId:id(8)},ac=pinAsset(scope,period,a,null);
const p={earnedMonth:'2026-02-01',statementReference:'External aggregate',gross:'100.00',deductions:'0.01',net:'99.99',employerCharges:'0.02',employerCost:'100.02'},pc=pinPayroll(scope,period,p,null);
const flags={policyApproved:false,postingAuthorized:false,journalPosted:false,filingAuthorized:false,settlementVerified:false};
const wr={...flags,state:'STATUTORY_DOCUMENT_REVIEW_ONLY',companyId:scope.companyId,projectId:w.projectId,reviewPin:pin,rows:[{...wc.rows[0],sourceRevisionId:source,allocationPin:pin}],proposedTotals:{VAT_INPUT:'0.00',VAT_OUTPUT:'0.00',WHT_OUTBOUND:'1.00',WHT_INBOUND:'0.00'},taxPointEstablished:false,taxBaseVerified:false,taxDocumentVerified:false};
const {equipmentId,...row}=ac.rows[0];
const ar={...flags,state:'ASSET_DEPRECIATION_PROPOSAL_ONLY',companyId:scope.companyId,projectId:a.projectId,periodId:period.periodId,reviewPin:pin,rows:[{...row,sourceId:equipmentId,sourcePin:source,proposedRemainingBasis:'0.00'}],lines:[{companyId:scope.companyId,projectId:a.projectId,accountId:a.debitAccountId,side:'DEBIT',amount:a.proposedDepreciation},{companyId:scope.companyId,projectId:a.projectId,accountId:a.creditAccountId,side:'CREDIT',amount:a.proposedDepreciation}],totals:{debit:'0.02',credit:'0.02'},depreciationMethodApproved:false,priorDepreciationVerified:false,acquisitionInvoiceVerified:false,projectAllocationApproved:false};
const pr={...flags,state:'PAYROLL_STATEMENT_CONTROL_REVIEW_ONLY',companyId:scope.companyId,earnedMonth:p.earnedMonth,statement:{companyId:scope.companyId,...p},custody:{sourcePin:source,sourceCount:2,approvedCount:1,heldCount:1,scheduledPayDate:'2026-03-05'},reviewPin:pin,allSelectedAllowanceApprovalsCorroborated:false,payrollPopulationComplete:false,suppliedAmountsVerifiedAgainstPayroll:false,payrollCalculated:false,employeePaymentAuthorized:false};
test('current source privileges are separate from close authorization',()=>{
 assert.deepEqual(financialCapabilities(['accounting.operational.tax.review','finance.payment.view','finance.ap.view']),{outbound:true,inbound:false,asset:false,payroll:false});
 assert.equal(financialCapabilities(['accounting.operational.payroll.review','hr.employment.view']).payroll,false);
});
test('WHT corroborates exact approved allocated payment, but never verifies tax',()=>{
 assert.equal(verifyWht(wc,wr).allocationPin,pin);
 for(const raw of [{...wr,taxBaseVerified:true},{...wr,projectId:id(90)},{...wr,rows:[{...wr.rows[0],allocationPin:null}]},{...wr,proposedTotals:{...wr.proposedTotals,WHT_OUTBOUND:'1.01'}}])assert.throws(()=>verifyWht(wc,raw),/HOLD/);
 assert.throws(()=>pinWht(scope,period,{...w,proposedTaxAmount:'101.02'},null),/HOLD/);
 assert.throws(()=>verifyWht({...wc,expectedReviewPin:source},wr),/HOLD/);
});
test('asset proposal binds selected open period, high value cost, exact balanced lines',()=>{
 assert.equal(verifyAsset(ac,ar).summary,'Proposed depreciation THB 0.02 · Remaining basis THB 0.00');
 for(const patch of [{proposedPostingDate:'2026-03-01'},{proposedDepreciation:'0.03'},{creditAccountId:a.debitAccountId}])assert.throws(()=>pinAsset(scope,period,{...a,...patch},null),/HOLD/);
 assert.throws(()=>pinAsset(scope,{...period,closedAt:'2026-03-01'},a,null),/HOLD/);
 for(const raw of [{...ar,periodId:id(99)},{...ar,priorDepreciationVerified:true},{...ar,lines:[ar.lines[0],{...ar.lines[1],amount:'0.03'}]},{...ar,rows:[{...ar.rows[0],proposedRemainingBasis:'0.01'}]}])assert.throws(()=>verifyAsset(ac,raw),/HOLD/);
});
test('payroll reviews aggregate only, exact controls and custody counts, no close clearance',()=>{
 assert.equal(verifyPayroll(pc,pr).summary,'Declared employer cost THB 100.02 · Allowance approvals 1/2 · Held 1');
 for(const patch of [{earnedMonth:'2026-01-01'},{net:'100.00'},{employerCost:'100.03'}])assert.throws(()=>pinPayroll(scope,period,{...p,...patch},null),/HOLD/);
 for(const raw of [{...pr,payrollCalculated:true},{...pr,custody:{...pr.custody,employeeId:id(10)}},{...pr,custody:{...pr.custody,heldCount:0}},{...pr,allSelectedAllowanceApprovalsCorroborated:true}])assert.throws(()=>verifyPayroll(pc,raw),/HOLD/);
});
test('financial evidence rechecks exact pin over read-only endpoints and refuses foreign identity',async()=>{
 const calls=[];const port=createFinancialEvidencePort(async(path,init)=>{calls.push([path,JSON.parse(init.body)]);return {data:path.endsWith('/tax')?wr:path.endsWith('/asset')?ar:pr};},scope);
 for(const [op,input] of [['wht',w],['asset',a],['payroll',p]]){const r=await port[op](scope,period,input,null);await port[op](scope,period,input,r.reviewPin);assert.equal(calls.at(-1)[1].expectedReviewPin,pin);}
 assert.equal(calls.length,6);await assert.rejects(port.wht({...scope,userId:id(99)},period,w,null),/HOLD/);assert.equal(calls.length,6);
});
