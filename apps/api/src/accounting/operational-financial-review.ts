import {createHash} from 'node:crypto';
import {postingUuid,postingDate} from './operational-gl-policy';
import {satangText,thbSatang,validateJournal} from './ledger-contract';

export const financialHold=():never=>{throw Error('OPERATIONAL_FINANCIAL_REVIEW_HOLD');};
const invalid=():never=>{throw Error('OPERATIONAL_FINANCIAL_COMMAND_INVALID');};
export const financialPin=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
function exact(v:unknown,keys:readonly string[]):Record<string,unknown>{
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==keys.length||
    !keys.every(k=>Object.hasOwn(v,k)&&Object.hasOwn(Object.getOwnPropertyDescriptor(v,k)!,'value')))return invalid();
 return v as Record<string,unknown>;
}
const id=(v:unknown)=>postingUuid(v)?v:invalid();
const date=(v:unknown)=>postingDate(v)?v:invalid();
const text=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=200&&v.trim()===v&&!/[\u0000-\u001f]/.test(v)?v:invalid();
const amount=(v:unknown)=>typeof v==='string'&&/^(0|[1-9]\d{0,15})\.\d{2}$/.test(v)?v:invalid();
const minor=(v:string)=>v==='0.00'?0n:thbSatang(v);
const list=(v:unknown,max:number)=>Array.isArray(v)&&v.length>0&&v.length<=max?Array.from(v):invalid();
const pinExpected=(v:unknown)=>v===null||hex(v)?v:invalid();
const unique=(items:readonly string[])=>{if(new Set(items).size!==items.length)return invalid();};
const order=<T extends {sourceId:string}>(rows:T[])=>rows.sort((a,b)=>a.sourceId<b.sourceId?-1:a.sourceId>b.sourceId?1:0);
export const financialFlags={policyApproved:false,postingAuthorized:false,journalPosted:false,filingAuthorized:false,settlementVerified:false} as const;
type Kind='SUPPLIER_INVOICE'|'CLIENT_INVOICE'|'PAYMENT';
type TaxTreatment='VAT_INPUT'|'VAT_OUTPUT'|'WHT_OUTBOUND'|'WHT_INBOUND';
export function pinTaxReview(raw:unknown){
 const v=exact(raw,['companyId','projectId','rows','expectedReviewPin']);
 const rows=order(list(v.rows,32).map(row=>{
  const r=exact(row,['sourceKind','sourceId','treatment','documentReference','documentDate','recordedAmount','proposedTaxBase','proposedTaxAmount']);
  const sourceKind=r.sourceKind as Kind,treatment=r.treatment as TaxTreatment;
  if(!((sourceKind==='SUPPLIER_INVOICE'&&treatment==='VAT_INPUT')||(sourceKind==='CLIENT_INVOICE'&&treatment==='VAT_OUTPUT')||
    (sourceKind==='PAYMENT'&&['WHT_OUTBOUND','WHT_INBOUND'].includes(treatment))))return invalid();
  return {sourceKind,sourceId:id(r.sourceId),treatment,documentReference:text(r.documentReference),documentDate:date(r.documentDate),
   recordedAmount:amount(r.recordedAmount),proposedTaxBase:amount(r.proposedTaxBase),proposedTaxAmount:amount(r.proposedTaxAmount)};
 }));
 unique(rows.map(r=>r.sourceId));unique(rows.map(r=>r.documentReference));
 return {companyId:id(v.companyId),projectId:id(v.projectId),rows,expectedReviewPin:pinExpected(v.expectedReviewPin)};
}
type TaxSource={companyId:string;projectId:string;sourceId:string;sourceKind:Kind;sourceRevisionId:string;sourceState:string;recordedAmount:string;direction:string|null;
 currencyCode:string;paymentAllocationEvidence?:{pin:string;allocationCount:number;recordedAllocatedAmount:string;recordedUnallocatedAmount:string};};
export function reviewTaxEvidence(cmd:ReturnType<typeof pinTaxReview>,sources:readonly TaxSource[]){
 if(sources.length!==cmd.rows.length)return financialHold();
 const totals={VAT_INPUT:0n,VAT_OUTPUT:0n,WHT_OUTBOUND:0n,WHT_INBOUND:0n};
 const rows=cmd.rows.map(r=>{
  const matches=sources.filter(s=>s.sourceId===r.sourceId&&s.sourceKind===r.sourceKind),s=matches[0];
  if(matches.length!==1||!s||s.companyId!==cmd.companyId||s.projectId!==cmd.projectId||s.currencyCode!=='THB'||
    !hex(s.sourceRevisionId)||s.recordedAmount!==r.recordedAmount||minor(r.recordedAmount)<=0n||minor(r.proposedTaxBase)<=0n)return financialHold();
  const base=minor(r.proposedTaxBase),tax=minor(r.proposedTaxAmount);
  if(r.sourceKind==='PAYMENT'){
   if(s.sourceState!=='APPROVED'||s.direction!==(r.treatment==='WHT_OUTBOUND'?'OUTBOUND':'INBOUND')||
      !s.paymentAllocationEvidence||!hex(s.paymentAllocationEvidence.pin)||s.paymentAllocationEvidence.allocationCount<1||s.paymentAllocationEvidence.recordedAllocatedAmount!==r.recordedAmount||s.paymentAllocationEvidence.recordedUnallocatedAmount!=='0.00'||tax>base)return financialHold();
  }else if(s.sourceState!==(r.sourceKind==='CLIENT_INVOICE'?'ISSUED':'APPROVED')||base+tax!==minor(r.recordedAmount))return financialHold();
  totals[r.treatment]+=tax;
  return {...r,sourceRevisionId:s.sourceRevisionId,allocationPin:s.paymentAllocationEvidence?.pin??null};
 });
 const reviewPin=financialPin(['ACC05_PROPOSED_STATUTORY_EVIDENCE_V1',cmd.companyId,cmd.projectId,rows]);
 verifyFinancialPin(cmd.expectedReviewPin,reviewPin);
 return {state:'STATUTORY_DOCUMENT_REVIEW_ONLY' as const,companyId:cmd.companyId,projectId:cmd.projectId,rows,reviewPin,
  proposedTotals:Object.fromEntries(Object.entries(totals).map(([k,v])=>[k,satangText(v)])),
  taxPointEstablished:false,taxBaseVerified:false,taxDocumentVerified:false,...financialFlags};
}
export function pinAssetReview(raw:unknown){
 const v=exact(raw,['companyId','projectId','periodId','proposedPostingDate','rows','expectedReviewPin']);
 const rows=order(list(v.rows,100).map(row=>{
  const r=exact(row,['equipmentId','registerVersionId','recordedCost','proposedResidual','declaredPriorDepreciation','proposedDepreciation','basisReference','debitAccountId','creditAccountId']);
  return {sourceId:id(r.equipmentId),registerVersionId:id(r.registerVersionId),recordedCost:amount(r.recordedCost),
   proposedResidual:amount(r.proposedResidual),declaredPriorDepreciation:amount(r.declaredPriorDepreciation),
   proposedDepreciation:amount(r.proposedDepreciation),basisReference:text(r.basisReference),debitAccountId:id(r.debitAccountId),creditAccountId:id(r.creditAccountId)};
 }));
 unique(rows.map(r=>r.sourceId));
 return {companyId:id(v.companyId),projectId:id(v.projectId),periodId:id(v.periodId),proposedPostingDate:date(v.proposedPostingDate),rows,expectedReviewPin:pinExpected(v.expectedReviewPin)};
}
type AssetSource={equipmentId:string;currentVersionId:string|null;purchaseDate:string|null;acquisitionValueTHB:string|null;sourcePin:string;companyId:string};
export function reviewAssetEvidence(cmd:ReturnType<typeof pinAssetReview>,sources:readonly AssetSource[],periodPin:string,accounts:readonly {id:string;companyId:string;isActive:boolean;code:string;accountType:string}[]){
 if(!hex(periodPin)||sources.length!==cmd.rows.length)return financialHold();
 const ids=new Set(cmd.rows.flatMap(r=>[r.debitAccountId,r.creditAccountId]));
 if(accounts.length!==ids.size||accounts.some(a=>!ids.delete(a.id)||a.companyId!==cmd.companyId||!a.isActive))return financialHold();
 const rows=cmd.rows.map(r=>{
  const s=sources.find(x=>x.equipmentId===r.sourceId);
  if(!s||s.companyId!==cmd.companyId||s.currentVersionId!==r.registerVersionId||s.acquisitionValueTHB!==r.recordedCost||
    !s.purchaseDate||s.purchaseDate>cmd.proposedPostingDate||!hex(s.sourcePin)||r.debitAccountId===r.creditAccountId||
    minor(r.proposedDepreciation)<=0n||minor(r.proposedResidual)+minor(r.declaredPriorDepreciation)+minor(r.proposedDepreciation)>minor(r.recordedCost))return financialHold();
  return {...r,sourcePin:s.sourcePin,proposedRemainingBasis:satangText(minor(r.recordedCost)-minor(r.proposedResidual)-minor(r.declaredPriorDepreciation)-minor(r.proposedDepreciation))};
 });
 const lines=rows.flatMap(r=>[{companyId:cmd.companyId,projectId:cmd.projectId,accountId:r.debitAccountId,side:'DEBIT' as const,amount:r.proposedDepreciation},
  {companyId:cmd.companyId,projectId:cmd.projectId,accountId:r.creditAccountId,side:'CREDIT' as const,amount:r.proposedDepreciation}]);
 const totals=validateJournal(cmd.companyId,lines);
 const reviewPin=financialPin(['ACC06_PROPOSED_ASSET_MOVEMENT_V1',cmd.companyId,cmd.projectId,cmd.periodId,cmd.proposedPostingDate,periodPin,rows,accounts]);
 verifyFinancialPin(cmd.expectedReviewPin,reviewPin);
 return {state:'ASSET_DEPRECIATION_PROPOSAL_ONLY' as const,companyId:cmd.companyId,projectId:cmd.projectId,periodId:cmd.periodId,rows,lines,totals,reviewPin,
  depreciationMethodApproved:false,priorDepreciationVerified:false,acquisitionInvoiceVerified:false,projectAllocationApproved:false,...financialFlags};
}
export function pinPayrollReview(raw:unknown){
 const v=exact(raw,['companyId','earnedMonth','statementReference','gross','deductions','net','employerCharges','employerCost','expectedReviewPin']);
 const earnedMonth=date(v.earnedMonth);if(!earnedMonth.endsWith('-01'))return invalid();
 return {companyId:id(v.companyId),earnedMonth,statementReference:text(v.statementReference),gross:amount(v.gross),deductions:amount(v.deductions),
  net:amount(v.net),employerCharges:amount(v.employerCharges),employerCost:amount(v.employerCost),expectedReviewPin:pinExpected(v.expectedReviewPin)};
}
export function reviewPayrollEvidence(cmd:ReturnType<typeof pinPayrollReview>,custody:{sourcePin:string;sourceCount:number;approvedCount:number;heldCount:number;scheduledPayDate:string}){
 if(!hex(custody.sourcePin)||!postingDate(custody.scheduledPayDate)||!Number.isSafeInteger(custody.sourceCount)||custody.sourceCount<1||
   !Number.isSafeInteger(custody.approvedCount)||!Number.isSafeInteger(custody.heldCount)||custody.approvedCount<0||custody.heldCount<0||
   custody.approvedCount+custody.heldCount!==custody.sourceCount||minor(cmd.gross)<=0n||
   minor(cmd.deductions)+minor(cmd.net)!==minor(cmd.gross)||minor(cmd.gross)+minor(cmd.employerCharges)!==minor(cmd.employerCost))return financialHold();
 const {expectedReviewPin,...statement}=cmd;
 const reviewPin=financialPin(['ACC07_AGGREGATE_PAYROLL_CONTROL_V1',statement,custody]);
 verifyFinancialPin(expectedReviewPin,reviewPin);
 return {state:'PAYROLL_STATEMENT_CONTROL_REVIEW_ONLY' as const,companyId:cmd.companyId,earnedMonth:cmd.earnedMonth,
  statement,custody,reviewPin,allSelectedAllowanceApprovalsCorroborated:custody.heldCount===0,payrollPopulationComplete:false,
  suppliedAmountsVerifiedAgainstPayroll:false,payrollCalculated:false,employeePaymentAuthorized:false,...financialFlags};
}
export function verifyFinancialPin(expected:string|null,actual:string){
 if(expected!==null&&expected!==actual)throw Error('OPERATIONAL_FINANCIAL_REVIEW_CHANGED');
}
