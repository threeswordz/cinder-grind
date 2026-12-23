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
 const summary=Object.fromEntries(Object.keys(totals).map(k=>[k,{sourceCount:0,recorded:0n,base:0n,tax:0n}])) as Record<TaxTreatment,{sourceCount:number;recorded:bigint;base:bigint;tax:bigint}>;
 const rows=cmd.rows.map(r=>{
  const matches=sources.filter(s=>s.sourceId===r.sourceId&&s.sourceKind===r.sourceKind),s=matches[0];
  if(matches.length!==1||!s||s.companyId!==cmd.companyId||s.projectId!==cmd.projectId||s.currencyCode!=='THB'||
    !hex(s.sourceRevisionId)||s.recordedAmount!==r.recordedAmount||minor(r.recordedAmount)<=0n||minor(r.proposedTaxBase)<=0n)return financialHold();
  const base=minor(r.proposedTaxBase),tax=minor(r.proposedTaxAmount);
  if(r.sourceKind==='PAYMENT'){
   if(s.sourceState!=='APPROVED'||s.direction!==(r.treatment==='WHT_OUTBOUND'?'OUTBOUND':'INBOUND')||
      !s.paymentAllocationEvidence||!hex(s.paymentAllocationEvidence.pin)||s.paymentAllocationEvidence.allocationCount<1||s.paymentAllocationEvidence.recordedAllocatedAmount!==r.recordedAmount||s.paymentAllocationEvidence.recordedUnallocatedAmount!=='0.00'||tax>base)return financialHold();
  }else if(s.sourceState!==(r.sourceKind==='CLIENT_INVOICE'?'ISSUED':'APPROVED')||base+tax!==minor(r.recordedAmount))return financialHold();
  totals[r.treatment]+=tax;const group=summary[r.treatment];group.sourceCount++;group.recorded+=minor(r.recordedAmount);group.base+=base;group.tax+=tax;
  return {...r,sourceRevisionId:s.sourceRevisionId,allocationPin:s.paymentAllocationEvidence?.pin??null};
 });
 const allocationSummary=Object.fromEntries(Object.entries(summary).map(([k,v])=>[k,{sourceCount:v.sourceCount,recordedAmount:satangText(v.recorded),declaredBase:satangText(v.base),declaredTax:satangText(v.tax)}]));
 const reviewPin=financialPin(['ACC05_PROPOSED_STATUTORY_EVIDENCE_V2',cmd.companyId,cmd.projectId,rows,allocationSummary]);
 verifyFinancialPin(cmd.expectedReviewPin,reviewPin);
 return {state:'STATUTORY_DOCUMENT_REVIEW_ONLY' as const,companyId:cmd.companyId,projectId:cmd.projectId,rows,reviewPin,
  allocationSummary,proposedTotals:Object.fromEntries(Object.entries(totals).map(([k,v])=>[k,satangText(v)])),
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
 const accountMovements=[...accounts].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0).map(a=>{
  const related=lines.filter(l=>l.accountId===a.id);
  return {accountId:a.id,code:a.code,accountType:a.accountType,lineCount:related.length,debit:satangText(related.filter(l=>l.side==='DEBIT').reduce((n,l)=>n+minor(l.amount),0n)),credit:satangText(related.filter(l=>l.side==='CREDIT').reduce((n,l)=>n+minor(l.amount),0n))};
 });
 const basisTotals={recordedCost:satangText(rows.reduce((n,r)=>n+minor(r.recordedCost),0n)),proposedResidual:satangText(rows.reduce((n,r)=>n+minor(r.proposedResidual),0n)),declaredPriorDepreciation:satangText(rows.reduce((n,r)=>n+minor(r.declaredPriorDepreciation),0n)),proposedDepreciation:totals.debit,proposedRemainingBasis:satangText(rows.reduce((n,r)=>n+minor(r.proposedRemainingBasis),0n))};
 const reviewPin=financialPin(['ACC06_PROPOSED_ASSET_MOVEMENT_V2',cmd.companyId,cmd.projectId,cmd.periodId,cmd.proposedPostingDate,periodPin,rows,accounts,accountMovements,basisTotals]);
 verifyFinancialPin(cmd.expectedReviewPin,reviewPin);
 return {state:'ASSET_DEPRECIATION_PROPOSAL_ONLY' as const,companyId:cmd.companyId,projectId:cmd.projectId,periodId:cmd.periodId,rows,lines,totals,accountMovements,basisTotals,reviewPin,
  depreciationMethodApproved:false,priorDepreciationVerified:false,acquisitionInvoiceVerified:false,projectAllocationApproved:false,...financialFlags};
}
export function pinPayrollReview(raw:unknown){
 const v=exact(raw,['companyId','earnedMonth','statementReference','gross','deductions','net','employerCharges','employerCost','expectedReviewPin']);
 const earnedMonth=date(v.earnedMonth);if(!earnedMonth.endsWith('-01'))return invalid();
 return {companyId:id(v.companyId),earnedMonth,statementReference:text(v.statementReference),gross:amount(v.gross),deductions:amount(v.deductions),
  net:amount(v.net),employerCharges:amount(v.employerCharges),employerCost:amount(v.employerCost),expectedReviewPin:pinExpected(v.expectedReviewPin)};
}
type CurrentEmployment={id:string;companyId:string;employeeId:string;currentVersion:number;revision:null|{id:string;companyId:string;employmentId:string;version:number;startDate:string;endDate:string|null;projectId:string|null}};
type SelectedAllowance={employeeId:string;employmentRevisionId:string};
/** Independent current-record coverage, not an employee payroll eligibility
 * census or permission to calculate wages. Never return employee IDs, dates
 * or private salary contents; the proof binds the factual metadata only. */
export function buildPayrollEmploymentCoverage(companyId:string,earnedMonth:string,through:string,records:readonly CurrentEmployment[],selected:readonly SelectedAllowance[]){
 if(!postingUuid(companyId)||!postingDate(earnedMonth)||!earnedMonth.endsWith('-01')||!postingDate(through)||through.slice(0,7)!==earnedMonth.slice(0,7)||through<earnedMonth||records.length>1000||selected.length>1000)return financialHold();
 const selectedByEmployee=new Map<string,string>();
 for(const a of selected){if(!postingUuid(a.employeeId)||!postingUuid(a.employmentRevisionId)||selectedByEmployee.has(a.employeeId))return financialHold();selectedByEmployee.set(a.employeeId,a.employmentRevisionId);}
 const employees=new Set<string>(),ids=new Set<string>(),seenSelected=new Set<string>(),facts:unknown[]=[];
 let fullWindowRecords=0,partialWindowRecords=0,outsideWindowRecords=0,missingCurrentRevisionRecords=0,matchedFullWindowSources=0;
 for(const e of [...records].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)){
  if(!postingUuid(e.id)||!postingUuid(e.employeeId)||e.companyId!==companyId||ids.has(e.id)||employees.has(e.employeeId)||!Number.isSafeInteger(e.currentVersion)||e.currentVersion<0)return financialHold();
  ids.add(e.id);employees.add(e.employeeId);const r=e.revision,source=selectedByEmployee.get(e.employeeId);if(source)seenSelected.add(e.employeeId);
  if(!r){if(e.currentVersion!==0||source)return financialHold();missingCurrentRevisionRecords++;facts.push([e.id,e.employeeId,0,null]);continue;}
  if(!postingUuid(r.id)||r.companyId!==companyId||r.employmentId!==e.id||r.version!==e.currentVersion||r.version<1||!postingDate(r.startDate)||(r.endDate!==null&&(!postingDate(r.endDate)||r.endDate<r.startDate))||(r.projectId!==null&&!postingUuid(r.projectId)))return financialHold();
  if(r.startDate<=earnedMonth&&(r.endDate===null||r.endDate>=through)){fullWindowRecords++;if(source===r.id)matchedFullWindowSources++;}
  else if(r.startDate<=through&&(r.endDate===null||r.endDate>=earnedMonth))partialWindowRecords++;
  else outsideWindowRecords++;
  facts.push([e.id,e.employeeId,e.currentVersion,r.id,r.startDate,r.endDate,r.projectId,source??null]);
 }
 if(seenSelected.size!==selected.length)return financialHold();
 return {basis:'CURRENT_RECORDED_EMPLOYMENT_WINDOW_ONLY' as const,coveragePin:financialPin(['ACC07_CURRENT_EMPLOYMENT_WINDOW_V1',companyId,earnedMonth,through,facts]),
  recordedEmploymentCount:records.length,fullWindowRecords,partialWindowRecords,outsideWindowRecords,missingCurrentRevisionRecords,selectedSourceCount:selected.length,
  matchedFullWindowSources,fullWindowRecordsWithoutMatchingSource:fullWindowRecords-matchedFullWindowSources,selectedSourcesOutsideMatchingFullWindow:selected.length-matchedFullWindowSources,
  payrollEligibilityVerified:false as const};
}
export function reviewPayrollEvidence(cmd:ReturnType<typeof pinPayrollReview>,custody:{sourcePin:string;sourceCount:number;approvedCount:number;heldCount:number;scheduledPayDate:string},coverage:ReturnType<typeof buildPayrollEmploymentCoverage>){

 if(!hex(custody.sourcePin)||!postingDate(custody.scheduledPayDate)||!Number.isSafeInteger(custody.sourceCount)||custody.sourceCount<0||
   !Number.isSafeInteger(custody.approvedCount)||!Number.isSafeInteger(custody.heldCount)||custody.approvedCount<0||custody.heldCount<0||
   custody.approvedCount+custody.heldCount!==custody.sourceCount||minor(cmd.gross)<=0n||
   minor(cmd.deductions)+minor(cmd.net)!==minor(cmd.gross)||minor(cmd.gross)+minor(cmd.employerCharges)!==minor(cmd.employerCost))return financialHold();
 if(!hex(coverage.coveragePin)||coverage.basis!=='CURRENT_RECORDED_EMPLOYMENT_WINDOW_ONLY'||coverage.payrollEligibilityVerified!==false||coverage.selectedSourceCount!==custody.sourceCount)return financialHold();
 const {expectedReviewPin,...statement}=cmd;
 const reviewPin=financialPin(['ACC07_AGGREGATE_PAYROLL_CONTROL_V2',statement,custody,coverage]);
 verifyFinancialPin(expectedReviewPin,reviewPin);
 return {state:'PAYROLL_STATEMENT_CONTROL_REVIEW_ONLY' as const,companyId:cmd.companyId,earnedMonth:cmd.earnedMonth,
  statement,custody,coverage,reviewPin,allSelectedAllowanceApprovalsCorroborated:custody.sourceCount>0&&custody.heldCount===0,payrollPopulationComplete:false,
  suppliedAmountsVerifiedAgainstPayroll:false,payrollCalculated:false,employeePaymentAuthorized:false,...financialFlags};
}
export function verifyFinancialPin(expected:string|null,actual:string){
 if(expected!==null&&expected!==actual)throw Error('OPERATIONAL_FINANCIAL_REVIEW_CHANGED');
}

/** Export only a pinned canonical review with a currently recorded period.
 * The report window is descriptive, not an inferred statutory tax point. */
export function pinFinancialExport(raw:unknown,report:'STATUTORY_DECLARED'|'ASSET_PROPOSAL'|'PAYROLL_AGGREGATE'){
 const v=exact(raw,['report','period','command']),p=exact(v.period,['companyId','periodId','from','through','closedAt']);
 if(v.report!==report)return invalid();
 const period={companyId:id(p.companyId),periodId:id(p.periodId),from:date(p.from),through:date(p.through),closedAt:p.closedAt};
 if(period.from>period.through||(period.closedAt!==null&&(typeof period.closedAt!=='string'||!Number.isFinite(Date.parse(period.closedAt))||new Date(period.closedAt).toISOString()!==period.closedAt)))return invalid();
 const c=v.command;
 if(!c||typeof c!=='object'||Array.isArray(c)||!Object.hasOwn(c,'expectedReviewPin')||!hex((c as Record<string,unknown>).expectedReviewPin))return invalid();
 return {period:{...period,closedAt:period.closedAt as string|null},command:c};
}
