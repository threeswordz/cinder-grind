import assert from 'node:assert/strict';
import test from 'node:test';
import {financialCapabilities,pinWht,pinAsset,pinPayroll,pinWhtBatch,pinAssetBatch,verifyWhtBatch,verifyAssetBatch,verifyWht,verifyAsset,verifyPayroll,createFinancialEvidencePort} from '../accounting/operational-financial-workbench.ts';
const id=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0'),pin='a'.repeat(64),source='b'.repeat(64),scope={companyId:id(1),userId:id(2)},period={companyId:id(1),periodId:id(3),from:'2026-02-01',through:'2026-02-28',closedAt:null};
const w={projectId:id(4),sourceId:id(5),treatment:'WHT_OUTBOUND',documentReference:'Declared voucher',documentDate:'2026-02-01',recordedAmount:'100.01',proposedTaxBase:'101.01',proposedTaxAmount:'1.00'},wc=pinWht(scope,period,w,null);
const a={projectId:id(4),proposedPostingDate:'2026-02-28',equipmentId:id(5),registerVersionId:id(6),recordedCost:'90071992547409.93',proposedResidual:'0.01',declaredPriorDepreciation:'90071992547409.90',proposedDepreciation:'0.02',basisReference:'External proposed method',debitAccountId:id(7),creditAccountId:id(8)},ac=pinAsset(scope,period,a,null);
const p={earnedMonth:'2026-02-01',statementReference:'External aggregate',gross:'100.00',deductions:'0.01',net:'99.99',employerCharges:'0.02',employerCost:'100.02'},pc=pinPayroll(scope,period,p,null);
const flags={policyApproved:false,postingAuthorized:false,journalPosted:false,filingAuthorized:false,settlementVerified:false};
const empty={sourceCount:0,recordedAmount:'0.00',declaredBase:'0.00',declaredTax:'0.00'};
const wr={...flags,allocationSummary:{VAT_INPUT:empty,VAT_OUTPUT:empty,WHT_OUTBOUND:{sourceCount:1,recordedAmount:w.recordedAmount,declaredBase:w.proposedTaxBase,declaredTax:w.proposedTaxAmount},WHT_INBOUND:empty},state:'STATUTORY_DOCUMENT_REVIEW_ONLY',companyId:scope.companyId,projectId:w.projectId,reviewPin:pin,rows:[{...wc.rows[0],sourceRevisionId:source,allocationPin:pin}],proposedTotals:{VAT_INPUT:'0.00',VAT_OUTPUT:'0.00',WHT_OUTBOUND:'1.00',WHT_INBOUND:'0.00'},taxPointEstablished:false,taxBaseVerified:false,taxDocumentVerified:false};
const {equipmentId,...row}=ac.rows[0];
const ar={...flags,basisTotals:{recordedCost:a.recordedCost,proposedResidual:a.proposedResidual,declaredPriorDepreciation:a.declaredPriorDepreciation,proposedDepreciation:a.proposedDepreciation,proposedRemainingBasis:'0.00'},accountMovements:[{accountId:a.debitAccountId,code:'D',accountType:'EXPENSE',lineCount:1,debit:'0.02',credit:'0.00'},{accountId:a.creditAccountId,code:'C',accountType:'ASSET',lineCount:1,debit:'0.00',credit:'0.02'}],state:'ASSET_DEPRECIATION_PROPOSAL_ONLY',companyId:scope.companyId,projectId:a.projectId,periodId:period.periodId,reviewPin:pin,rows:[{...row,sourceId:equipmentId,sourcePin:source,proposedRemainingBasis:'0.00'}],lines:[{companyId:scope.companyId,projectId:a.projectId,accountId:a.debitAccountId,side:'DEBIT',amount:a.proposedDepreciation},{companyId:scope.companyId,projectId:a.projectId,accountId:a.creditAccountId,side:'CREDIT',amount:a.proposedDepreciation}],totals:{debit:'0.02',credit:'0.02'},depreciationMethodApproved:false,priorDepreciationVerified:false,acquisitionInvoiceVerified:false,projectAllocationApproved:false};
const coverage={basis:'CURRENT_RECORDED_EMPLOYMENT_WINDOW_ONLY',coveragePin:source,recordedEmploymentCount:3,fullWindowRecords:3,partialWindowRecords:0,outsideWindowRecords:0,missingCurrentRevisionRecords:0,selectedSourceCount:2,matchedFullWindowSources:2,fullWindowRecordsWithoutMatchingSource:1,selectedSourcesOutsideMatchingFullWindow:0,payrollEligibilityVerified:false};
const pr={...flags,coverage,state:'PAYROLL_STATEMENT_CONTROL_REVIEW_ONLY',companyId:scope.companyId,earnedMonth:p.earnedMonth,statement:{companyId:scope.companyId,...p},custody:{sourcePin:source,sourceCount:2,approvedCount:1,heldCount:1,scheduledPayDate:'2026-03-05'},reviewPin:pin,allSelectedAllowanceApprovalsCorroborated:false,payrollPopulationComplete:false,suppliedAmountsVerifiedAgainstPayroll:false,payrollCalculated:false,employeePaymentAuthorized:false};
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

test('same-project multi-source WHT batches bind both directions, reject duplicates, and exact recheck',()=>{
 const second={...w,sourceId:id(8),treatment:'WHT_INBOUND',documentReference:'Second voucher',proposedTaxAmount:'0.02'};
 const c=pinWhtBatch(scope,period,[second,w],null),r={...wr,rows:c.rows.map(x=>({...x,sourceRevisionId:source,allocationPin:pin})),proposedTotals:{...wr.proposedTotals,WHT_INBOUND:'0.02'},allocationSummary:{...wr.allocationSummary,WHT_INBOUND:{sourceCount:1,recordedAmount:second.recordedAmount,declaredBase:second.proposedTaxBase,declaredTax:second.proposedTaxAmount}}};
 assert.equal(verifyWhtBatch(c,r).details.length,2);assert.equal(verifyWhtBatch(c,r).summary,'Declared WHT outbound THB 1.00 · Inbound THB 0.02 · Reviewed payments 2');
 assert.deepEqual(pinWhtBatch(scope,period,[w,second],null),c);assert.throws(()=>pinWhtBatch(scope,period,[w,w],null),/HOLD/);assert.throws(()=>pinWhtBatch(scope,period,[w,{...second,projectId:id(9)}],null),/HOLD/);
 for(const invalid of [{...r,rows:r.rows.slice(1)},{...r,rows:[...r.rows].reverse()},{...r,proposedTotals:{...r.proposedTotals,WHT_INBOUND:'0.03'}}])assert.throws(()=>verifyWhtBatch(c,invalid),/HOLD/);
});
test('same-project multi-asset proposal reconciles each version, paired lines and aggregate balance',()=>{
 const second={...a,equipmentId:id(9),registerVersionId:id(10),recordedCost:'10.00',proposedResidual:'0.01',declaredPriorDepreciation:'0.00',proposedDepreciation:'0.03'};
 const c=pinAssetBatch(scope,period,[second,a],null),{equipmentId,...v}=c.rows[1];
 const r={...ar,basisTotals:{recordedCost:'90071992547419.93',proposedResidual:'0.02',declaredPriorDepreciation:a.declaredPriorDepreciation,proposedDepreciation:'0.05',proposedRemainingBasis:'9.96'},accountMovements:ar.accountMovements.map(g=>({...g,lineCount:2,debit:g.debit==='0.00'?'0.00':'0.05',credit:g.credit==='0.00'?'0.00':'0.05'})),rows:[ar.rows[0],{...v,sourceId:equipmentId,sourcePin:source,proposedRemainingBasis:'9.96'}],lines:[...ar.lines,{...ar.lines[0],amount:'0.03'},{...ar.lines[1],amount:'0.03'}],totals:{debit:'0.05',credit:'0.05'}};
 assert.equal(verifyAssetBatch(c,r).summary,'Proposed total depreciation THB 0.05 · Reviewed assets 2');
 assert.throws(()=>pinAssetBatch(scope,period,[a,a],null),/HOLD/);assert.throws(()=>pinAssetBatch(scope,period,[a,{...second,proposedPostingDate:'2026-02-27'}],null),/HOLD/);
 assert.throws(()=>verifyAssetBatch(c,{...r,lines:r.lines.slice(0,2)}),/HOLD/);assert.throws(()=>verifyAssetBatch(c,{...r,totals:{debit:'0.06',credit:'0.06'}}),/HOLD/);
});
test('payroll coverage is factual record reconciliation, never payroll eligibility or a private data response',()=>{
 assert.match(verifyPayroll(pc,pr).coverageSummary,/Without matching source 1/);
 for(const bad of [{...coverage,payrollEligibilityVerified:true},{...coverage,fullWindowRecordsWithoutMatchingSource:0},{...coverage,employeeId:id(90)},{...coverage,selectedSourceCount:4}])assert.throws(()=>verifyPayroll(pc,{...pr,coverage:bad}),/HOLD/);
});

test('statutory grouping and asset account totals reject mismatched aggregates',()=>{
 assert.match(verifyWhtBatch(wc,wr,period).allocationSummary,/100.01 \/ 101.01 \/ 1.00/);
 assert.match(verifyWhtBatch(wc,wr,period).documentWindowSummary,/1\/1/);
 assert.throws(()=>verifyWhtBatch(wc,{...wr,allocationSummary:{...wr.allocationSummary,WHT_OUTBOUND:{...wr.allocationSummary.WHT_OUTBOUND,declaredBase:'1.01'}}}),/HOLD/);
 assert.match(verifyAssetBatch(ac,ar).basisSummary,/90071992547409.93/);
 assert.throws(()=>verifyAssetBatch(ac,{...ar,accountMovements:ar.accountMovements.map(x=>({...x,lineCount:2}))}),/HOLD/);
 assert.throws(()=>verifyAssetBatch(ac,{...ar,basisTotals:{...ar.basisTotals,proposedRemainingBasis:'1.00'}}),/HOLD/);
});
test('empty payroll allowance custody is explicitly uncorroborated and cannot clear payroll holds',()=>{
 const zero={...pr,custody:{...pr.custody,sourceCount:0,approvedCount:0,heldCount:0},coverage:{...coverage,selectedSourceCount:0,matchedFullWindowSources:0,fullWindowRecordsWithoutMatchingSource:3}};
 assert.match(verifyPayroll(pc,zero).summary,/No selected allowance sources/);
 assert.throws(()=>verifyPayroll(pc,{...zero,allSelectedAllowanceApprovalsCorroborated:true}),/HOLD/);
});
