import type {CloseScope} from './operational-close-workbench';
const hold=():never=>{throw Error('OPERATIONAL_FINANCIAL_WORKBENCH_HOLD');};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const label=(v:unknown)=>typeof v==='string'&&v.length>0&&v.length<=200&&v.trim()===v&&!/[\u0000-\u001f]/.test(v);
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const eq=(a:unknown,b:unknown):boolean=>record(a)&&record(b)?Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&eq(a[k],b[k])):a===b;
const minor=(v:unknown)=>{if(typeof v!=='string'||!/^(0|[1-9]\d{0,15})\.\d{2}$/.test(v))return hold();return BigInt(v.replace('.',''));};
const money=(v:bigint)=>String(v/100n)+'.'+String(v%100n).padStart(2,'0');
const flags=['policyApproved','postingAuthorized','journalPosted','filingAuthorized','settlementVerified'];
export type FinancialPeriod=Readonly<{companyId:string;periodId:string;from:string;through:string;closedAt:string|null}>;
export type WhtInput=Readonly<{projectId:string;sourceId:string;treatment:'WHT_OUTBOUND'|'WHT_INBOUND';documentReference:string;documentDate:string;recordedAmount:string;proposedTaxBase:string;proposedTaxAmount:string}>;
export type AssetInput=Readonly<{projectId:string;proposedPostingDate:string;equipmentId:string;registerVersionId:string;recordedCost:string;proposedResidual:string;declaredPriorDepreciation:string;proposedDepreciation:string;basisReference:string;debitAccountId:string;creditAccountId:string}>;
export type PayrollInput=Readonly<{earnedMonth:string;statementReference:string;gross:string;deductions:string;net:string;employerCharges:string;employerCost:string}>;
export function financialCapabilities(p:readonly string[]){
 const has=(...keys:string[])=>keys.every(k=>p.includes(k));
 return {outbound:has('accounting.operational.tax.review','finance.payment.view','finance.ap.view'),inbound:has('accounting.operational.tax.review','finance.payment.view','finance.ar.view'),asset:has('accounting.operational.asset.review','equipment.equipment.view'),payroll:has('accounting.operational.payroll.review','hr.employment.view','projects.access_all')};
}
function context(scope:CloseScope,period:FinancialPeriod,pin:string|null){
 if(![scope.companyId,scope.userId,period.periodId].every(uuid)||period.companyId!==scope.companyId||!day(period.from)||!day(period.through)||period.from>period.through||(pin!==null&&!hash(pin)))return hold();
}
export function pinWht(scope:CloseScope,period:FinancialPeriod,i:WhtInput,pin:string|null){
 context(scope,period,pin);
 if(!uuid(i.projectId)||!uuid(i.sourceId)||!['WHT_OUTBOUND','WHT_INBOUND'].includes(i.treatment)||!label(i.documentReference)||!day(i.documentDate)||minor(i.recordedAmount)<=0n||minor(i.proposedTaxBase)<=0n||minor(i.proposedTaxAmount)>minor(i.proposedTaxBase))return hold();
 const {projectId,...row}=i;
 return Object.freeze({companyId:scope.companyId,projectId,rows:Object.freeze([Object.freeze({...row,sourceKind:'PAYMENT'})]),expectedReviewPin:pin});
}
export function pinAsset(scope:CloseScope,period:FinancialPeriod,i:AssetInput,pin:string|null){
 context(scope,period,pin);
 if(period.closedAt!==null||![i.projectId,i.equipmentId,i.registerVersionId,i.debitAccountId,i.creditAccountId].every(uuid)||i.debitAccountId===i.creditAccountId||!day(i.proposedPostingDate)||i.proposedPostingDate<period.from||i.proposedPostingDate>period.through||
 !label(i.basisReference)||minor(i.proposedDepreciation)<=0n||minor(i.proposedResidual)+minor(i.declaredPriorDepreciation)+minor(i.proposedDepreciation)>minor(i.recordedCost))return hold();
 const {projectId,proposedPostingDate,...row}=i;
 return Object.freeze({companyId:scope.companyId,projectId,periodId:period.periodId,proposedPostingDate,rows:Object.freeze([Object.freeze(row)]),expectedReviewPin:pin});
}
export function pinPayroll(scope:CloseScope,period:FinancialPeriod,i:PayrollInput,pin:string|null){
 context(scope,period,pin);
 // Context only, not GL recognition; require the earned month to be selected within the reviewed window.
 if(!day(i.earnedMonth)||!i.earnedMonth.endsWith('-01')||i.earnedMonth<period.from||i.earnedMonth>period.through||!label(i.statementReference)||minor(i.gross)<=0n||minor(i.deductions)+minor(i.net)!==minor(i.gross)||minor(i.gross)+minor(i.employerCharges)!==minor(i.employerCost))return hold();
 return Object.freeze({companyId:scope.companyId,...i,expectedReviewPin:pin});
}
function checked(raw:unknown,companyId:string,expected:string|null,state:string,otherFlags:string[]){
 if(!record(raw)||raw.companyId!==companyId||raw.state!==state||!hash(raw.reviewPin)||(expected!==null&&raw.reviewPin!==expected)||![...flags,...otherFlags].every(k=>raw[k]===false))return hold();
 return raw as Record<string,unknown>&{reviewPin:string};
}
export function verifyWht(c:ReturnType<typeof pinWht>,raw:unknown){
 const r=checked(raw,c.companyId,c.expectedReviewPin,'STATUTORY_DOCUMENT_REVIEW_ONLY',['taxPointEstablished','taxBaseVerified','taxDocumentVerified']),row=c.rows[0]!;
 const rows=r.rows;
 if(r.projectId!==c.projectId||!Array.isArray(rows)||rows.length!==1||!exact(rows[0],[...Object.keys(row),'sourceRevisionId','allocationPin'])||!Object.entries(row).every(([k,v])=>rows[0][k]===v)||!hash(rows[0].sourceRevisionId)||!hash(rows[0].allocationPin)||
 !exact(r.proposedTotals,['VAT_INPUT','VAT_OUTPUT','WHT_OUTBOUND','WHT_INBOUND'])||!Object.entries(r.proposedTotals).every(([k,v])=>v===(k===row.treatment?row.proposedTaxAmount:'0.00')))return hold();
 return Object.freeze({reviewPin:r.reviewPin,summary:'Declared '+row.treatment+' · THB '+row.proposedTaxAmount+' · Approved payment THB '+row.recordedAmount,sourcePin:rows[0].sourceRevisionId as string,allocationPin:rows[0].allocationPin as string});
}
export function verifyAsset(c:ReturnType<typeof pinAsset>,raw:unknown){
 const r=checked(raw,c.companyId,c.expectedReviewPin,'ASSET_DEPRECIATION_PROPOSAL_ONLY',['depreciationMethodApproved','priorDepreciationVerified','acquisitionInvoiceVerified','projectAllocationApproved']),{equipmentId,...row}=c.rows[0]!;
 const remainder=money(minor(row.recordedCost)-minor(row.proposedResidual)-minor(row.declaredPriorDepreciation)-minor(row.proposedDepreciation));
 const rows=r.rows;
 if(r.projectId!==c.projectId||r.periodId!==c.periodId||!Array.isArray(rows)||rows.length!==1||!exact(rows[0],[...Object.keys(row),'sourceId','sourcePin','proposedRemainingBasis'])||!Object.entries({...row,sourceId:equipmentId,proposedRemainingBasis:remainder}).every(([k,v])=>rows[0][k]===v)||!hash(rows[0].sourcePin)||
 !Array.isArray(r.lines)||r.lines.length!==2||!eq(r.lines[0],{companyId:c.companyId,projectId:c.projectId,accountId:row.debitAccountId,side:'DEBIT',amount:row.proposedDepreciation})||!eq(r.lines[1],{companyId:c.companyId,projectId:c.projectId,accountId:row.creditAccountId,side:'CREDIT',amount:row.proposedDepreciation})||
 !record(r.totals)||r.totals.debit!==row.proposedDepreciation||r.totals.credit!==row.proposedDepreciation)return hold();
 return Object.freeze({reviewPin:r.reviewPin,summary:'Proposed depreciation THB '+row.proposedDepreciation+' · Remaining basis THB '+remainder,sourcePin:rows[0].sourcePin as string});
}
export function verifyPayroll(c:ReturnType<typeof pinPayroll>,raw:unknown){
 const r=checked(raw,c.companyId,c.expectedReviewPin,'PAYROLL_STATEMENT_CONTROL_REVIEW_ONLY',['payrollPopulationComplete','suppliedAmountsVerifiedAgainstPayroll','payrollCalculated','employeePaymentAuthorized']),{expectedReviewPin,...statement}=c;
 const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=1000;
 if(r.earnedMonth!==c.earnedMonth||!eq(statement,r.statement)||!exact(r.custody,['sourcePin','sourceCount','approvedCount','heldCount','scheduledPayDate'])||!hash(r.custody.sourcePin)||!day(r.custody.scheduledPayDate)||!count(r.custody.sourceCount)||r.custody.sourceCount===0||!count(r.custody.approvedCount)||!count(r.custody.heldCount)||r.custody.approvedCount+r.custody.heldCount!==r.custody.sourceCount||r.allSelectedAllowanceApprovalsCorroborated!==(r.custody.heldCount===0))return hold();
 return Object.freeze({reviewPin:r.reviewPin,summary:'Declared employer cost THB '+c.employerCost+' · Allowance approvals '+r.custody.approvedCount+'/'+r.custody.sourceCount+' · Held '+r.custody.heldCount,sourcePin:r.custody.sourcePin as string});
}
type Request=(path:string,init:RequestInit)=>Promise<unknown>;
export function createFinancialEvidencePort(request:Request,identity:CloseScope){
 const scope=Object.freeze({...identity});
 const invoke=async(s:CloseScope,route:string,body:object)=>{if(!eq(scope,s))return hold();const raw=await request('/accounting/operational/reviews/'+route,{method:'POST',cache:'no-store',body:JSON.stringify(body)});if(!exact(raw,['data']))return hold();return raw.data;};
 return Object.freeze({
  wht:async(s:CloseScope,p:FinancialPeriod,i:WhtInput,pin:string|null)=>{const c=pinWht(s,p,i,pin);return verifyWht(c,await invoke(s,'tax',c));},
  asset:async(s:CloseScope,p:FinancialPeriod,i:AssetInput,pin:string|null)=>{const c=pinAsset(s,p,i,pin);return verifyAsset(c,await invoke(s,'asset',c));},
  payroll:async(s:CloseScope,p:FinancialPeriod,i:PayrollInput,pin:string|null)=>{const c=pinPayroll(s,p,i,pin);return verifyPayroll(c,await invoke(s,'payroll',c));}
 });
}
export type FinancialEvidencePort=ReturnType<typeof createFinancialEvidencePort>;
