import {validateOpeningReconciliation} from './operational-opening-reconciliation';
export type CloseScope=Readonly<{companyId:string;userId:string}>;
export type CloseCommand=Readonly<{companyId:string;periodId:string;expectedReviewPin:string|null}>;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const hold=():never=>{throw Error('OPERATIONAL_CLOSE_WORKBENCH_HOLD');};
const shape=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=1000;
const amount=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9]\d{0,19})\.\d{2}$/.test(v);
const satang=(v:string)=>BigInt(v.replace('.',''));
const day=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
export const closePermissions=['accounting.operational.close.review','accounting.operational.handoff.view','projects.access_all','finance.payment.view','finance.ap.view','finance.ar.view','finance.supplier_invoice.view','finance.client_invoice.view'];
export function canReviewClose(permissions:readonly string[]){return closePermissions.every(p=>permissions.includes(p));}
export function pinCloseCommand(scope:CloseScope,periodId:string,expectedReviewPin:string|null):CloseCommand{
 if(![scope.companyId,scope.userId,periodId].every(uuid)||(expectedReviewPin!==null&&!hash(expectedReviewPin)))return hold();
 return Object.freeze({companyId:scope.companyId,periodId,expectedReviewPin});
}
const mandatory=['BANK_RECONCILIATION_UNVERIFIED','STATUTORY_ASSET_PAYROLL_REVIEW_UNAPPROVED','OPENING_BALANCES_UNVERIFIED','FINANCIAL_CLOSE_NOT_AUTHORIZED','INVOICE_POSTING_COMPLETENESS_UNVERIFIED'];
const countKeys=['projects','approvedPayments','postedPayments','unpostedPayments','unsupportedPayments','paymentJournals','invoiceJournals','otherJournals','unsealedJournals','unpostedDrafts','atomicBatches'] as const;
const censusCountKeys=['approvedAP','issuedAR','legacyAR','postedSelected','postedOther','unpostedAP','unpostedIssuedAR'] as const;
function validateInvoiceCensus(raw:unknown,periodId:string,postedAP:number,postedAR:number,ap:string,ar:string){
 if(!shape(raw,['basis','counts','rows','censusPin','candidateCensusComplete','unpostedRecognitionPeriodVerified'])||raw.basis!=='COMPANY_CURRENT_APPROVED_AP_ISSUED_AND_LEGACY_AR'||raw.candidateCensusComplete!==true||raw.unpostedRecognitionPeriodVerified!==false||!hash(raw.censusPin)||!shape(raw.counts,censusCountKeys)||!censusCountKeys.every(k=>count((raw.counts as Record<string,unknown>)[k]))||!Array.isArray(raw.rows)||raw.rows.length>1000)return hold();
 const declared=raw.counts as Record<typeof censusCountKeys[number],number>;
 const counts={approvedAP:0,issuedAR:0,legacyAR:0,postedSelected:0,postedOther:0,unpostedAP:0,unpostedIssuedAR:0};
 const ids=new Set<string>(),journals=new Set<string>();let apCount=0,arCount=0,apAmount=0n,arAmount=0n;
 const rows=raw.rows.map(r=>{
  if(!shape(r,['invoiceId','projectId','kind','invoiceDate','gross','status','journalId','journalPeriodId'])||!uuid(r.invoiceId)||!uuid(r.projectId)||!(r.kind==='AP'||r.kind==='AR')||!day(r.invoiceDate)||!amount(r.gross)||satang(r.gross)<=0n||! /^(0|[1-9]\d{0,15})\.\d{2}$/.test(r.gross)||ids.has(r.kind+':'+r.invoiceId))return hold();
  ids.add(r.kind+':'+r.invoiceId);
  const status=r.status;
  if(status==='LEGACY_AR_HELD'){
   if(r.kind!=='AR'||r.journalId!==null||r.journalPeriodId!==null)return hold();counts.legacyAR++;
  }else{
   if(r.kind==='AP')counts.approvedAP++;else counts.issuedAR++;
   if(status==='UNPOSTED_CANDIDATE'){
    if(r.journalId!==null||r.journalPeriodId!==null)return hold();if(r.kind==='AP')counts.unpostedAP++;else counts.unpostedIssuedAR++;
   }else if(status==='POSTED_SELECTED_PERIOD'||status==='POSTED_OTHER_PERIOD'){
    if(!uuid(r.journalId)||!uuid(r.journalPeriodId)||journals.has(r.journalId)||(status==='POSTED_SELECTED_PERIOD')!==(r.journalPeriodId===periodId))return hold();journals.add(r.journalId);
    if(status==='POSTED_SELECTED_PERIOD'){counts.postedSelected++;if(r.kind==='AP'){apCount++;apAmount+=satang(r.gross);}else{arCount++;arAmount+=satang(r.gross);}}else counts.postedOther++;
   }else return hold();
  }
  return {invoiceId:r.invoiceId,projectId:r.projectId,kind:r.kind,invoiceDate:r.invoiceDate,gross:r.gross,status,journalId:r.journalId as string|null,journalPeriodId:r.journalPeriodId as string|null};
 });
 if(censusCountKeys.some(k=>counts[k]!==declared[k])||apCount!==postedAP||arCount!==postedAR||apAmount!==satang(ap)||arAmount!==satang(ar))return hold();
 return {basis:'COMPANY_CURRENT_APPROVED_AP_ISSUED_AND_LEGACY_AR' as const,counts,rows,censusPin:raw.censusPin,candidateCensusComplete:true as const,unpostedRecognitionPeriodVerified:false as const};
}
/** Account-level reconciliation is admitted-payment/invoice movement only;
 * recorded unknown journals count as held and must not leak their amounts. */
function validateLedgerMovement(raw:unknown,c:Record<typeof countKeys[number],number>,payment:string,invoice:string){
 const lines=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=1000000;
 const keys=['basis','recordedJournalCensusReconciled','openingBalancesVerified','fullLedgerComplete','journalCount','admittedJournalCount','heldSealedJournalCount','heldUnsealedJournalCount','lineCount','admittedLineCount','heldLineCount','paymentDebit','paymentCredit','invoiceDebit','invoiceCredit','totalDebit','totalCredit','rows','censusPin'];
 if(!shape(raw,keys)||raw.basis!=='SELECTED_PERIOD_RECORDED_JOURNAL_CENSUS'||raw.recordedJournalCensusReconciled!==true||raw.openingBalancesVerified!==false||raw.fullLedgerComplete!==false||!hash(raw.censusPin)||
 !count(raw.journalCount)||!count(raw.admittedJournalCount)||!count(raw.heldSealedJournalCount)||!count(raw.heldUnsealedJournalCount)||raw.journalCount!==c.paymentJournals+c.invoiceJournals+c.otherJournals||
 raw.admittedJournalCount!==c.paymentJournals+c.invoiceJournals||raw.heldUnsealedJournalCount!==c.unsealedJournals||raw.heldSealedJournalCount+raw.heldUnsealedJournalCount!==c.otherJournals||
 !lines(raw.lineCount)||!lines(raw.admittedLineCount)||!lines(raw.heldLineCount)||raw.lineCount!==raw.admittedLineCount+raw.heldLineCount||raw.admittedLineCount<2*raw.admittedJournalCount||
 raw.paymentDebit!==payment||raw.paymentCredit!==payment||raw.invoiceDebit!==invoice||raw.invoiceCredit!==invoice||!amount(raw.totalDebit)||raw.totalDebit!==raw.totalCredit||satang(raw.totalDebit)!==satang(payment)+satang(invoice)||
 !Array.isArray(raw.rows)||raw.rows.length>1000)return hold();
 const ids=new Set<string>();let pd=0n,pc=0n,id=0n,ic=0n,previous:{code:string;accountId:string}|null=null;
 const rows=raw.rows.map(r=>{
  if(!shape(r,['accountId','code','name','accountType','paymentDebit','paymentCredit','invoiceDebit','invoiceCredit','debit','credit'])||!uuid(r.accountId)||ids.has(r.accountId)||typeof r.code!=='string'||!r.code||typeof r.name!=='string'||!r.name||!['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE'].includes(String(r.accountType))||
 !amount(r.paymentDebit)||!amount(r.paymentCredit)||!amount(r.invoiceDebit)||!amount(r.invoiceCredit)||!amount(r.debit)||!amount(r.credit)||
 satang(r.debit)!==satang(r.paymentDebit)+satang(r.invoiceDebit)||satang(r.credit)!==satang(r.paymentCredit)+satang(r.invoiceCredit)||satang(r.debit)+satang(r.credit)<=0n||
 previous&&(previous.code>r.code||previous.code===r.code&&previous.accountId>=r.accountId))return hold();
  previous={code:r.code,accountId:r.accountId};ids.add(r.accountId);pd+=satang(r.paymentDebit);pc+=satang(r.paymentCredit);id+=satang(r.invoiceDebit);ic+=satang(r.invoiceCredit);
  return {accountId:r.accountId,code:r.code,name:r.name,accountType:String(r.accountType),paymentDebit:r.paymentDebit,paymentCredit:r.paymentCredit,invoiceDebit:r.invoiceDebit,invoiceCredit:r.invoiceCredit,debit:r.debit,credit:r.credit};
 });
 if(pd!==satang(payment)||pc!==pd||id!==satang(invoice)||ic!==id)return hold();
 return {basis:raw.basis,recordedJournalCensusReconciled:true as const,openingBalancesVerified:false as const,fullLedgerComplete:false as const,journalCount:raw.journalCount,admittedJournalCount:raw.admittedJournalCount,heldSealedJournalCount:raw.heldSealedJournalCount,heldUnsealedJournalCount:raw.heldUnsealedJournalCount,lineCount:raw.lineCount,admittedLineCount:raw.admittedLineCount,heldLineCount:raw.heldLineCount,totalDebit:raw.totalDebit,totalCredit:raw.totalDebit,rows,censusPin:raw.censusPin};
}
function validatePaymentCoverage(raw:unknown,scope:{periodId:string;from:string;through:string},approved:number,history:ReturnType<typeof validateOpeningReconciliation>){
 const windows=[...history.periods,{periodId:scope.periodId,from:scope.from,through:scope.through,unpostedPayments:0}];
 const bounded=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=25000;
 if(!shape(raw,['basis','through','coveredCount','approvedCount','unassignedCount','unassignedInbound','unassignedOutbound','periodCounts','rows','fullLedgerComplete','periodAssignmentAuthorized','coveragePin'])||
  raw.basis!=='APPROVED_PAYMENT_DATE_PERIOD_COVERAGE'||raw.through!==scope.through||raw.fullLedgerComplete!==false||raw.periodAssignmentAuthorized!==false||!hash(raw.coveragePin)||
  !bounded(raw.coveredCount)||!bounded(raw.approvedCount)||!count(raw.unassignedCount)||raw.approvedCount!==raw.coveredCount+raw.unassignedCount||
  !amount(raw.unassignedInbound)||!amount(raw.unassignedOutbound)||!Array.isArray(raw.periodCounts)||raw.periodCounts.length!==windows.length||!Array.isArray(raw.rows)||raw.rows.length!==raw.unassignedCount)return hold();
 let covered=0;
 const periodCounts=raw.periodCounts.map((p,i)=>{const w=windows[i]!;
  if(!shape(p,['periodId','approvedCount'])||p.periodId!==w.periodId||!count(p.approvedCount)||p.approvedCount<w.unpostedPayments||i===windows.length-1&&p.approvedCount!==approved)return hold();
  covered+=p.approvedCount;return {periodId:w.periodId,approvedCount:p.approvedCount};
 });
 const seen=new Set<string>();let inbound=0n,outbound=0n;
 const rows=raw.rows.map(p=>{
  if(!shape(p,['paymentId','projectId','date','direction','amount'])||!uuid(p.paymentId)||seen.has(p.paymentId)||!uuid(p.projectId)||!day(p.date)||p.date>scope.through||
   windows.some(w=>typeof p.date==='string'&&p.date>=w.from&&p.date<=w.through)||!amount(p.amount)||satang(p.amount)<=0n||!['INBOUND','OUTBOUND'].includes(String(p.direction)))return hold();
  seen.add(p.paymentId);if(p.direction==='INBOUND')inbound+=satang(p.amount);else outbound+=satang(p.amount);
  return {paymentId:p.paymentId,projectId:p.projectId,date:p.date,direction:String(p.direction),amount:p.amount};
 });
 if(covered!==raw.coveredCount||inbound!==satang(raw.unassignedInbound)||outbound!==satang(raw.unassignedOutbound))return hold();
 return {approvedCount:raw.approvedCount,coveredCount:covered,unassignedCount:raw.unassignedCount,unassignedInbound:raw.unassignedInbound,unassignedOutbound:raw.unassignedOutbound,periodCounts,rows,coveragePin:raw.coveragePin};
}
function validateDraftCoverage(raw:unknown,unposted:number,journals:number,unsealed:number){
 const keys=['basis','selectedVersions','supersededSelected','latestSelected','latestUnlinked','latestUnsealed','latestSealed','unposted','censusPin','fullLedgerComplete','postingAuthorized'];
 if(!shape(raw,keys)||raw.basis!=='SELECTED_PERIOD_RECORDED_DRAFT_HISTORY'||raw.fullLedgerComplete!==false||raw.postingAuthorized!==false||!hash(raw.censusPin)||
 !count(raw.selectedVersions)||!count(raw.supersededSelected)||!count(raw.latestSelected)||!count(raw.latestUnlinked)||!count(raw.latestUnsealed)||!count(raw.latestSealed)||raw.unposted!==unposted||
 raw.selectedVersions!==raw.supersededSelected+raw.latestSelected||raw.latestSelected!==raw.latestUnlinked+raw.latestUnsealed+raw.latestSealed||unposted!==raw.latestUnlinked+raw.latestUnsealed||
 raw.latestSealed+raw.latestUnsealed>journals||raw.latestUnsealed>unsealed)return hold();
 return {selectedVersions:raw.selectedVersions,supersededSelected:raw.supersededSelected,latestSelected:raw.latestSelected,latestUnlinked:raw.latestUnlinked,latestUnsealed:raw.latestUnsealed,latestSealed:raw.latestSealed,unposted,censusPin:raw.censusPin};
}
export function validateCloseReview(cmd:CloseCommand,raw:unknown){
 if(!shape(raw,['scope','basis','currencyCode','counts','paymentMovement','invoiceMovement','vatCoverage','invoiceCensus','ledgerMovement','openingReconciliation','paymentCoverage','draftCoverage','projectReviews','blockers','reviewPin','bankSettlementVerified','fullLedgerComplete','periodCloseAuthorized'])||
 raw.basis!=='PAYMENT_AND_CORROBORATED_INVOICE_MOVEMENTS_ONLY'||raw.currencyCode!=='THB'||raw.bankSettlementVerified!==false||raw.fullLedgerComplete!==false||raw.periodCloseAuthorized!==false||
 !hash(raw.reviewPin)||(cmd.expectedReviewPin!==null&&raw.reviewPin!==cmd.expectedReviewPin))return hold();
 const {scope,counts,paymentMovement:m,invoiceMovement:im,projectReviews,blockers}=raw;
 if(!shape(scope,['companyId','periodId','from','through','closedAt'])||scope.companyId!==cmd.companyId||scope.periodId!==cmd.periodId||!day(scope.from)||!day(scope.through)||scope.from>scope.through||
 (scope.closedAt!==null&&(typeof scope.closedAt!=='string'||!Number.isFinite(Date.parse(scope.closedAt))||new Date(scope.closedAt).toISOString()!==scope.closedAt)))return hold();
 if(!shape(counts,countKeys)||!countKeys.every(k=>count(counts[k])))return hold();
 const c=counts as Record<typeof countKeys[number],number>;
 if(c.approvedPayments!==c.postedPayments+c.unpostedPayments||c.unsupportedPayments>c.unpostedPayments||c.paymentJournals!==c.postedPayments||c.unsealedJournals>c.otherJournals||
  c.atomicBatches*2>c.postedPayments||c.projects>c.approvedPayments)return hold();
 if(!shape(m,['inbound','outbound','totalDebit','totalCredit'])||!amount(m.inbound)||!amount(m.outbound)||!amount(m.totalDebit)||!amount(m.totalCredit)||
 m.totalDebit!==m.totalCredit||satang(m.inbound)+satang(m.outbound)!==satang(m.totalDebit)||(c.postedPayments===0)!==(m.totalDebit==='0.00'))return hold();
 if(!shape(im,['postedAP','postedAR','ap','ar','totalDebit','totalCredit','postedVATInput','postedVATOutput','vatInput','vatOutput','sourceCompletenessVerified'])||!count(im.postedAP)||!count(im.postedAR)||
 im.postedAP+im.postedAR!==c.invoiceJournals||!amount(im.ap)||!amount(im.ar)||!amount(im.totalDebit)||!amount(im.totalCredit)||
 im.totalDebit!==im.totalCredit||satang(im.ap)+satang(im.ar)!==satang(im.totalDebit)||(im.postedAP===0)!==(im.ap==='0.00')||(im.postedAR===0)!==(im.ar==='0.00')||
 !count(im.postedVATInput)||!count(im.postedVATOutput)||im.postedVATInput>im.postedAP||im.postedVATOutput>im.postedAR||!amount(im.vatInput)||!amount(im.vatOutput)||
 (im.postedVATInput===0)!==(im.vatInput==='0.00')||(im.postedVATOutput===0)!==(im.vatOutput==='0.00')||(im.postedVATInput>0&&satang(im.vatInput)>=satang(im.ap))||(im.postedVATOutput>0&&satang(im.vatOutput)>=satang(im.ar))||im.sourceCompletenessVerified!==false)return hold();
 const ledgerMovement=validateLedgerMovement(raw.ledgerMovement,c,m.totalDebit,im.totalDebit);
 const openingReconciliation=validateOpeningReconciliation(raw.openingReconciliation,{periodId:cmd.periodId,from:scope.from},ledgerMovement);
 const draftCoverage=validateDraftCoverage(raw.draftCoverage,c.unpostedDrafts,ledgerMovement.journalCount,ledgerMovement.heldUnsealedJournalCount);
 const paymentCoverage=validatePaymentCoverage(raw.paymentCoverage,{periodId:cmd.periodId,from:scope.from,through:scope.through},c.approvedPayments,openingReconciliation);
 const invoiceCensus=validateInvoiceCensus(raw.invoiceCensus,cmd.periodId,im.postedAP,im.postedAR,im.ap,im.ar);
 const v=raw.vatCoverage;
 if(!shape(v,['basis','rows','documentWindowCount','censusPin','taxPointVerified','filingAuthorized'])||v.basis!=='PROTECTED_POSTED_VAT_ALLOCATIONS_ONLY'||!Array.isArray(v.rows)||v.rows.length!==im.postedVATInput+im.postedVATOutput||!count(v.documentWindowCount)||!hash(v.censusPin)||v.taxPointVerified!==false||v.filingAuthorized!==false)return hold();
 const vatIds=new Set<string>(),taxAccounts=new Map<string,{debit:bigint;credit:bigint}>();let input=0n,output=0n,inputCount=0,outputCount=0,within=0;
 for(const a of v.rows){
  if(!shape(a,['journalId','invoiceId','kind','projectId','gross','invoiceEvidencePin','treatment','amount','base','taxAccountId','documentDate','postingDate','taxReviewPin'])||!uuid(a.journalId)||vatIds.has(a.journalId)||!uuid(a.taxAccountId)||!hash(a.invoiceEvidencePin)||!hash(a.taxReviewPin)||!day(a.documentDate)||!day(a.postingDate)||a.postingDate<scope.from||a.postingDate>scope.through||!amount(a.gross)||!amount(a.base)||!amount(a.amount)||satang(a.base)<=0n||satang(a.amount)<=0n||satang(a.base)+satang(a.amount)!==satang(a.gross))return hold();
  const inv=invoiceCensus.rows.find(r=>r.journalId===a.journalId);
  if(!inv||inv.status!=='POSTED_SELECTED_PERIOD'||inv.invoiceId!==a.invoiceId||inv.kind!==a.kind||inv.projectId!==a.projectId||inv.gross!==a.gross||a.treatment!==(a.kind==='AP'?'VAT_INPUT':'VAT_OUTPUT'))return hold();
  vatIds.add(a.journalId);if(a.documentDate>=scope.from&&a.documentDate<=scope.through)within++;
  const t=taxAccounts.get(a.taxAccountId)??{debit:0n,credit:0n};
  if(a.kind==='AP'){input+=satang(a.amount);inputCount++;t.debit+=satang(a.amount);}else{output+=satang(a.amount);outputCount++;t.credit+=satang(a.amount);}
  taxAccounts.set(a.taxAccountId,t);
 }
 if(input!==satang(im.vatInput)||output!==satang(im.vatOutput)||inputCount!==im.postedVATInput||outputCount!==im.postedVATOutput||within!==v.documentWindowCount)return hold();
 for(const [accountId,t] of taxAccounts){const a=ledgerMovement.rows.find(r=>r.accountId===accountId);if(!a||satang(a.invoiceDebit)<t.debit||satang(a.invoiceCredit)<t.credit)return hold();}
 const vatCoverage={count:v.rows.length,documentWindowCount:v.documentWindowCount,censusPin:v.censusPin};
 if(!Array.isArray(projectReviews)||projectReviews.length!==c.projects)return hold();
 const ids=new Set<string>();let approved=0,posted=0,batches=0;
 const projects=projectReviews.map(p=>{
  if(!shape(p,['projectId','snapshotPin','approvedPayments','postedPayments','atomicBatches'])||!uuid(p.projectId)||ids.has(p.projectId)||!hash(p.snapshotPin)||
   !count(p.approvedPayments)||!count(p.postedPayments)||!count(p.atomicBatches)||p.postedPayments>p.approvedPayments||p.atomicBatches*2>p.postedPayments)return hold();
  ids.add(p.projectId);approved+=p.approvedPayments;posted+=p.postedPayments;batches+=p.atomicBatches;
  return {projectId:p.projectId,snapshotPin:p.snapshotPin,approvedPayments:p.approvedPayments,postedPayments:p.postedPayments,atomicBatches:p.atomicBatches};
 });
 if(approved!==c.approvedPayments||posted!==c.postedPayments||batches!==c.atomicBatches)return hold();
 const expected=[...mandatory];
 if(invoiceCensus.counts.unpostedAP+invoiceCensus.counts.unpostedIssuedAR)expected.push('INVOICE_CANDIDATE_POSTING_GAPS');
 if(invoiceCensus.counts.legacyAR)expected.push('LEGACY_AR_RECOGNITION_UNRESOLVED');
 if(c.unpostedPayments)expected.push('PAYMENT_POSTING_GAPS');if(c.otherJournals)expected.push('OTHER_JOURNAL_SOURCES_NOT_ADMITTED');
 if(c.unsealedJournals)expected.push('UNSEALED_JOURNALS');if(c.unpostedDrafts)expected.push('UNPOSTED_DRAFTS');
 if(paymentCoverage.unassignedCount)expected.push('PAYMENT_DATES_OUTSIDE_RECORDED_PERIODS');
 if(!Array.isArray(blockers)||blockers.length!==expected.length||expected.some(b=>!blockers.includes(b)))return hold();
 return {scope:{companyId:cmd.companyId,periodId:cmd.periodId,from:scope.from,through:scope.through,closedAt:scope.closedAt as string|null},
 counts:{...c},paymentMovement:{inbound:m.inbound,outbound:m.outbound,totalDebit:m.totalDebit,totalCredit:m.totalCredit},invoiceMovement:{postedAP:im.postedAP,postedAR:im.postedAR,ap:im.ap,ar:im.ar,totalDebit:im.totalDebit,totalCredit:im.totalCredit,postedVATInput:im.postedVATInput,postedVATOutput:im.postedVATOutput,vatInput:im.vatInput,vatOutput:im.vatOutput,sourceCompletenessVerified:false as const},vatCoverage,invoiceCensus,ledgerMovement,openingReconciliation,paymentCoverage,draftCoverage,projectReviews:projects,blockers:expected,reviewPin:raw.reviewPin};
}
export type CloseReview=ReturnType<typeof validateCloseReview>;
type Request=(path:string,init:RequestInit)=>Promise<unknown>;
export function createOperationalClosePort(request:Request,scope:CloseScope){
 const identity=Object.freeze({...scope});
 return async(s:CloseScope,cmd:CloseCommand)=>{
  if(s.companyId!==identity.companyId||s.userId!==identity.userId||cmd.companyId!==identity.companyId)return hold();
  const body=pinCloseCommand(identity,cmd.periodId,cmd.expectedReviewPin);
  const r=await request('/accounting/operational/close/review',{method:'POST',cache:'no-store',body:JSON.stringify(body)});
  if(!shape(r,['data']))return hold();return validateCloseReview(body,r.data);
 };
}
