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
const order=(a:string,b:string)=>a<b?-1:a>b?1:0;
const unique=(v:readonly string[])=>new Set(v).size===v.length;
export function pinWhtBatch(scope:CloseScope,period:FinancialPeriod,inputs:readonly WhtInput[],pin:string|null){
 context(scope,period,pin);
 if(!Array.isArray(inputs)||!inputs.length||inputs.length>32)return hold();
 const projectId=inputs[0]!.projectId;
 const rows=(inputs as readonly WhtInput[]).map(i=>{
  if(!exact(i,['projectId','sourceId','treatment','documentReference','documentDate','recordedAmount','proposedTaxBase','proposedTaxAmount'])||!uuid(i.projectId)||i.projectId!==projectId||!uuid(i.sourceId)||!['WHT_OUTBOUND','WHT_INBOUND'].includes(i.treatment)||!label(i.documentReference)||!day(i.documentDate)||minor(i.recordedAmount)<=0n||minor(i.proposedTaxBase)<=0n||minor(i.proposedTaxAmount)>minor(i.proposedTaxBase))return hold();
  const {projectId:_,...row}=i;
  return Object.freeze({...row,sourceKind:'PAYMENT'});
 }).sort((a,b)=>order(a.sourceId,b.sourceId));
 if(!unique(rows.map(r=>r.sourceId))||!unique(rows.map(r=>r.documentReference)))return hold();
 return Object.freeze({companyId:scope.companyId,projectId,rows:Object.freeze(rows),expectedReviewPin:pin});
}
export function pinWht(scope:CloseScope,period:FinancialPeriod,i:WhtInput,pin:string|null){return pinWhtBatch(scope,period,[i],pin);}
export function pinAssetBatch(scope:CloseScope,period:FinancialPeriod,inputs:readonly AssetInput[],pin:string|null){
 context(scope,period,pin);
 if(!Array.isArray(inputs)||!inputs.length||inputs.length>100)return hold();
 const {projectId,proposedPostingDate}=inputs[0]!;
 const rows=(inputs as readonly AssetInput[]).map(i=>{
  if(!exact(i,['projectId','proposedPostingDate','equipmentId','registerVersionId','recordedCost','proposedResidual','declaredPriorDepreciation','proposedDepreciation','basisReference','debitAccountId','creditAccountId'])||
 period.closedAt!==null||i.projectId!==projectId||i.proposedPostingDate!==proposedPostingDate||![i.projectId,i.equipmentId,i.registerVersionId,i.debitAccountId,i.creditAccountId].every(uuid)||i.debitAccountId===i.creditAccountId||!day(i.proposedPostingDate)||i.proposedPostingDate<period.from||i.proposedPostingDate>period.through||
 !label(i.basisReference)||minor(i.proposedDepreciation)<=0n||minor(i.proposedResidual)+minor(i.declaredPriorDepreciation)+minor(i.proposedDepreciation)>minor(i.recordedCost))return hold();
  const {projectId:_,proposedPostingDate:__,...row}=i;return Object.freeze(row);
 }).sort((a,b)=>order(a.equipmentId,b.equipmentId));
 if(!unique(rows.map(r=>r.equipmentId))||rows.reduce((n,r)=>n+minor(r.proposedDepreciation),0n)>999999999999999999n)return hold();
 return Object.freeze({companyId:scope.companyId,projectId,periodId:period.periodId,proposedPostingDate,rows:Object.freeze(rows),expectedReviewPin:pin});
}
export function pinAsset(scope:CloseScope,period:FinancialPeriod,i:AssetInput,pin:string|null){return pinAssetBatch(scope,period,[i],pin);}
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
export function verifyWhtBatch(c:ReturnType<typeof pinWhtBatch>,raw:unknown,period?:FinancialPeriod){
 const r=checked(raw,c.companyId,c.expectedReviewPin,'STATUTORY_DOCUMENT_REVIEW_ONLY',['taxPointEstablished','taxBaseVerified','taxDocumentVerified']),rows=r.rows;
 if(r.projectId!==c.projectId||!Array.isArray(rows)||rows.length!==c.rows.length)return hold();
 let outbound=0n,inbound=0n;
 const summary={VAT_INPUT:{sourceCount:0,recorded:0n,base:0n,tax:0n},VAT_OUTPUT:{sourceCount:0,recorded:0n,base:0n,tax:0n},WHT_OUTBOUND:{sourceCount:0,recorded:0n,base:0n,tax:0n},WHT_INBOUND:{sourceCount:0,recorded:0n,base:0n,tax:0n}};
 const details=c.rows.map((row,i)=>{
  const actual=rows[i];
  if(!exact(actual,[...Object.keys(row),'sourceRevisionId','allocationPin'])||!Object.entries(row).every(([k,v])=>actual[k]===v)||!hash(actual.sourceRevisionId)||!hash(actual.allocationPin))return hold();
  if(row.treatment==='WHT_OUTBOUND')outbound+=minor(row.proposedTaxAmount);else inbound+=minor(row.proposedTaxAmount);
  const g=summary[row.treatment];g.sourceCount++;g.recorded+=minor(row.recordedAmount);g.base+=minor(row.proposedTaxBase);g.tax+=minor(row.proposedTaxAmount);
  return Object.freeze({id:row.sourceId,summary:'Declared '+row.treatment+' · THB '+row.proposedTaxAmount+' · Approved payment THB '+row.recordedAmount,sourcePin:actual.sourceRevisionId as string,allocationPin:actual.allocationPin as string});
 });
 if(!eq(r.proposedTotals,{VAT_INPUT:'0.00',VAT_OUTPUT:'0.00',WHT_OUTBOUND:money(outbound),WHT_INBOUND:money(inbound)})||!eq(r.allocationSummary,Object.fromEntries(Object.entries(summary).map(([k,g])=>[k,{sourceCount:g.sourceCount,recordedAmount:money(g.recorded),declaredBase:money(g.base),declaredTax:money(g.tax)}]))))return hold();
 return Object.freeze({reviewPin:r.reviewPin,summary:details.length===1?details[0]!.summary:'Declared WHT outbound THB '+money(outbound)+' · Inbound THB '+money(inbound)+' · Reviewed payments '+details.length,details:Object.freeze(details),allocationSummary:'Outbound recorded/base/tax THB '+money(summary.WHT_OUTBOUND.recorded)+' / '+money(summary.WHT_OUTBOUND.base)+' / '+money(outbound)+' · Inbound recorded/base/tax THB '+money(summary.WHT_INBOUND.recorded)+' / '+money(summary.WHT_INBOUND.base)+' / '+money(inbound),...(period?{documentWindowSummary:'Declared document dates within selected period: '+c.rows.filter(a=>a.documentDate>=period.from&&a.documentDate<=period.through).length+'/'+c.rows.length+' · Not a tax-point determination.'}:{})});
}
export function verifyWht(c:ReturnType<typeof pinWht>,raw:unknown){
 if(c.rows.length!==1)return hold();const r=verifyWhtBatch(c,raw),d=r.details[0]!;
 return Object.freeze({reviewPin:r.reviewPin,summary:d.summary,sourcePin:d.sourcePin,allocationPin:d.allocationPin});
}
export function verifyAssetBatch(c:ReturnType<typeof pinAssetBatch>,raw:unknown){
 const r=checked(raw,c.companyId,c.expectedReviewPin,'ASSET_DEPRECIATION_PROPOSAL_ONLY',['depreciationMethodApproved','priorDepreciationVerified','acquisitionInvoiceVerified','projectAllocationApproved']),rows=r.rows,lines=r.lines;
 if(r.projectId!==c.projectId||r.periodId!==c.periodId||!Array.isArray(rows)||rows.length!==c.rows.length||!Array.isArray(lines)||lines.length!==2*c.rows.length)return hold();
 let total=0n,cost=0n,residual=0n,previous=0n,remaining=0n;
 const detailAccounts=new Map<string,{debit:bigint;credit:bigint;lineCount:number}>();
 const details=c.rows.map(({equipmentId,...row},i)=>{
  const actual=rows[i],remainder=money(minor(row.recordedCost)-minor(row.proposedResidual)-minor(row.declaredPriorDepreciation)-minor(row.proposedDepreciation));total+=minor(row.proposedDepreciation);cost+=minor(row.recordedCost);residual+=minor(row.proposedResidual);previous+=minor(row.declaredPriorDepreciation);remaining+=minor(remainder);
  for(const [id,side] of [[row.debitAccountId,'debit'],[row.creditAccountId,'credit']] as const){const g=detailAccounts.get(id)??{debit:0n,credit:0n,lineCount:0};g[side]+=minor(row.proposedDepreciation);g.lineCount++;detailAccounts.set(id,g);}
  if(!exact(actual,[...Object.keys(row),'sourceId','sourcePin','proposedRemainingBasis'])||!Object.entries({...row,sourceId:equipmentId,proposedRemainingBasis:remainder}).every(([k,v])=>actual[k]===v)||!hash(actual.sourcePin)||
 !eq(lines[2*i],{companyId:c.companyId,projectId:c.projectId,accountId:row.debitAccountId,side:'DEBIT',amount:row.proposedDepreciation})||!eq(lines[2*i+1],{companyId:c.companyId,projectId:c.projectId,accountId:row.creditAccountId,side:'CREDIT',amount:row.proposedDepreciation}))return hold();
  return Object.freeze({id:equipmentId,summary:'Proposed depreciation THB '+row.proposedDepreciation+' · Remaining basis THB '+remainder,sourcePin:actual.sourcePin as string});
 });
 if(!eq(r.totals,{debit:money(total),credit:money(total)})||!eq(r.basisTotals,{recordedCost:money(cost),proposedResidual:money(residual),declaredPriorDepreciation:money(previous),proposedDepreciation:money(total),proposedRemainingBasis:money(remaining)})||!Array.isArray(r.accountMovements)||r.accountMovements.length!==detailAccounts.size)return hold();
 const groups=[...detailAccounts.entries()].sort(([a],[b])=>order(a,b));
 const accountSummary=r.accountMovements.map((g,i)=>{
  const [id,expected]=groups[i]!;
  if(!exact(g,['accountId','code','accountType','lineCount','debit','credit'])||g.accountId!==id||typeof g.code!=='string'||!g.code||!['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE'].includes(String(g.accountType))||g.lineCount!==expected.lineCount||g.debit!==money(expected.debit)||g.credit!==money(expected.credit))return hold();
  return String(g.code)+' · '+g.accountType+' · Proposed debit / credit THB '+g.debit+' / '+g.credit;
 });
 return Object.freeze({reviewPin:r.reviewPin,summary:details.length===1?details[0]!.summary:'Proposed total depreciation THB '+money(total)+' · Reviewed assets '+details.length,details:Object.freeze(details),basisSummary:'Declared cost THB '+money(cost)+' · Residual '+money(residual)+' · Prior depreciation '+money(previous)+' · Remaining basis '+money(remaining),accountSummary:Object.freeze(accountSummary)});
}
export function verifyAsset(c:ReturnType<typeof pinAsset>,raw:unknown){
 if(c.rows.length!==1)return hold();const r=verifyAssetBatch(c,raw),d=r.details[0]!;
 return Object.freeze({reviewPin:r.reviewPin,summary:d.summary,sourcePin:d.sourcePin});
}
export function verifyPayroll(c:ReturnType<typeof pinPayroll>,raw:unknown){
 const r=checked(raw,c.companyId,c.expectedReviewPin,'PAYROLL_STATEMENT_CONTROL_REVIEW_ONLY',['payrollPopulationComplete','suppliedAmountsVerifiedAgainstPayroll','payrollCalculated','employeePaymentAuthorized']),{expectedReviewPin,...statement}=c;
 const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=1000;
 if(r.earnedMonth!==c.earnedMonth||!eq(statement,r.statement)||!exact(r.custody,['sourcePin','sourceCount','approvedCount','heldCount','scheduledPayDate'])||!hash(r.custody.sourcePin)||!day(r.custody.scheduledPayDate)||!count(r.custody.sourceCount)||!count(r.custody.approvedCount)||!count(r.custody.heldCount)||r.custody.approvedCount+r.custody.heldCount!==r.custody.sourceCount||r.allSelectedAllowanceApprovalsCorroborated!==(r.custody.sourceCount>0&&r.custody.heldCount===0))return hold();
 const coverage=r.coverage;
 if(!exact(coverage,['basis','coveragePin','recordedEmploymentCount','fullWindowRecords','partialWindowRecords','outsideWindowRecords','missingCurrentRevisionRecords','selectedSourceCount','matchedFullWindowSources','fullWindowRecordsWithoutMatchingSource','selectedSourcesOutsideMatchingFullWindow','payrollEligibilityVerified'])||
 coverage.basis!=='CURRENT_RECORDED_EMPLOYMENT_WINDOW_ONLY'||coverage.payrollEligibilityVerified!==false||!hash(coverage.coveragePin)||!count(coverage.recordedEmploymentCount)||!count(coverage.fullWindowRecords)||!count(coverage.partialWindowRecords)||!count(coverage.outsideWindowRecords)||!count(coverage.missingCurrentRevisionRecords)||!count(coverage.selectedSourceCount)||!count(coverage.matchedFullWindowSources)||!count(coverage.fullWindowRecordsWithoutMatchingSource)||!count(coverage.selectedSourcesOutsideMatchingFullWindow)||
 coverage.fullWindowRecords+coverage.partialWindowRecords+coverage.outsideWindowRecords+coverage.missingCurrentRevisionRecords!==coverage.recordedEmploymentCount||
 coverage.selectedSourceCount!==r.custody.sourceCount||coverage.matchedFullWindowSources+coverage.fullWindowRecordsWithoutMatchingSource!==coverage.fullWindowRecords||coverage.matchedFullWindowSources+coverage.selectedSourcesOutsideMatchingFullWindow!==coverage.selectedSourceCount||coverage.selectedSourceCount>coverage.recordedEmploymentCount)return hold();
 return Object.freeze({reviewPin:r.reviewPin,summary:'Declared employer cost THB '+c.employerCost+' · Allowance approvals '+r.custody.approvedCount+'/'+r.custody.sourceCount+' · Held '+r.custody.heldCount+(r.custody.sourceCount===0?' · No selected allowance sources; approvals uncorroborated':''),sourcePin:r.custody.sourcePin as string,
 coverageSummary:'Recorded full-month employment records '+coverage.fullWindowRecords+' · Matching allowance sources '+coverage.matchedFullWindowSources+' · Without matching source '+coverage.fullWindowRecordsWithoutMatchingSource+' · Partial window '+coverage.partialWindowRecords+' · Outside window '+coverage.outsideWindowRecords+' · Missing current revision '+coverage.missingCurrentRevisionRecords+'. Payroll eligibility and amounts remain unverified.',coveragePin:coverage.coveragePin});
}
type Request=(path:string,init:RequestInit)=>Promise<unknown>;
export function createFinancialEvidencePort(request:Request,identity:CloseScope){
 const scope=Object.freeze({...identity});
 const invoke=async(s:CloseScope,route:string,body:object)=>{if(!eq(scope,s))return hold();const raw=await request('/accounting/operational/reviews/'+route,{method:'POST',cache:'no-store',body:JSON.stringify(body)});if(!exact(raw,['data']))return hold();return raw.data;};
 return Object.freeze({
  wht:async(s:CloseScope,p:FinancialPeriod,i:WhtInput,pin:string|null)=>{const c=pinWht(s,p,i,pin);return verifyWht(c,await invoke(s,'tax',c));},
  asset:async(s:CloseScope,p:FinancialPeriod,i:AssetInput,pin:string|null)=>{const c=pinAsset(s,p,i,pin);return verifyAsset(c,await invoke(s,'asset',c));},
  whtBatch:async(s:CloseScope,p:FinancialPeriod,inputs:readonly WhtInput[],pin:string|null)=>{const c=pinWhtBatch(s,p,inputs,pin);return verifyWhtBatch(c,await invoke(s,'tax',c),p);},
  assetBatch:async(s:CloseScope,p:FinancialPeriod,inputs:readonly AssetInput[],pin:string|null)=>{const c=pinAssetBatch(s,p,inputs,pin);return verifyAssetBatch(c,await invoke(s,'asset',c));},
  payroll:async(s:CloseScope,p:FinancialPeriod,i:PayrollInput,pin:string|null)=>{const c=pinPayroll(s,p,i,pin);return verifyPayroll(c,await invoke(s,'payroll',c));}
 });
}
export type FinancialEvidencePort=ReturnType<typeof createFinancialEvidencePort>;
