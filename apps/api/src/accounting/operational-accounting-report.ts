import {createHash} from 'node:crypto';
import type {OperationalCloseReviewService} from './operational-close-review.service';
import type {OperationalSettlementReviewService} from './operational-settlement-review.service';
import type {OperationalBankReviewService} from './operational-bank-review.service';
import type {reviewTaxEvidence,reviewAssetEvidence,reviewPayrollEvidence,pinFinancialExport} from './operational-financial-review';
type Evidence=ReturnType<typeof reviewTaxEvidence>|ReturnType<typeof reviewAssetEvidence>|ReturnType<typeof reviewPayrollEvidence>;
export type FinancialReport='STATUTORY_DECLARED'|'ASSET_PROPOSAL'|'PAYROLL_AGGREGATE';
type Bank=Awaited<ReturnType<OperationalBankReviewService['review']>>;
type Close=Awaited<ReturnType<OperationalCloseReviewService['review']>>;
type Settlement=Awaited<ReturnType<OperationalSettlementReviewService['review']>>;
const closeReports=['AP_AR_CANDIDATES','LEDGER_MOVEMENTS','PAYMENT_DATE_COVERAGE','OPENING_MOVEMENTS','VAT_POSTED_ALLOCATIONS'] as const;
const settlementReports=['PAYMENT_ALLOCATIONS','AP_AR_CURRENT_BALANCES'] as const;
export type CloseReport=typeof closeReports[number];
export type SettlementReport=typeof settlementReports[number];
export type BankReport='BANK_CANDIDATES';
export function reportCommand(raw:unknown,allocation:boolean|'bank'){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
 const {report,...command}=raw as Record<string,unknown>;
 if(!(allocation==='bank'?['BANK_CANDIDATES']:allocation?settlementReports:closeReports).some(r=>r===report)||typeof command.expectedReviewPin!=='string'||!/^[a-f0-9]{64}$/.test(command.expectedReviewPin))return null;
 return {report:report as CloseReport|SettlementReport|BankReport,command};
}
type SignedSatang=Readonly<{signedSatang:string}>;
type Cell=string|number|boolean|null|SignedSatang;
// Signed values are admitted only through this numeric-literal type. The
// generic free-text path still rejects formula prefixes, even a bare minus.
const signedSatang=(v:string):SignedSatang=>{
 if(!/^(?:0|-?[1-9][0-9]{0,23})$/.test(v))throw Error('OPERATIONAL_REPORT_CELL_INVALID');
 return {signedSatang:v};
};
// No arbitrary free text is required. Refuse any unexpected spreadsheet
// formula/control prefix even in a code or reference derived from stored data.
function cell(v:Cell){
 if(v!==null&&typeof v==='object')return JSON.stringify(signedSatang(v.signedSatang).signedSatang);
 const s=v===null?'':String(v);
 if(/^[\s]*[=+\-@]|[\x00-\x1f\x7f]/u.test(s))throw Error('OPERATIONAL_REPORT_CELL_INVALID');
 return '"'+s.replace(/"/g,'""')+'"';
}
function csvReport(r:{scope:{companyId:string;periodId:string;from:string;through:string;projectId?:string|null};reviewPin:string},report:CloseReport|SettlementReport|BankReport|FinancialReport,basis:string,columns:readonly string[],rows:readonly (readonly Cell[])[]){
 const {scope,reviewPin}=r,projectId=scope.projectId??null;
 const header=['report','company_id','selected_period_id','scope_project_id','period_from','period_through','currency','review_pin','basis','financial_close_authorized',...columns];
 const meta=[report,scope.companyId,scope.periodId,projectId,scope.from,scope.through,'THB',reviewPin,basis,false];
 // An empty population is explicitly identified in a metadata-only row.
 const body=rows.length?rows:[columns.map((_,i)=>i===0?'EMPTY':null)];
 if(body.some(row=>row.length!==columns.length)||body.length>11000)throw Error('OPERATIONAL_REPORT_ROWS_INVALID');
 const csv=[header.map(cell).join(','),...body.map(row=>[...meta,...row].map(cell).join(','))].join('\r\n')+'\r\n';
 if(Buffer.byteLength(csv,'utf8')>8*1024*1024)throw Error('OPERATIONAL_REPORT_SIZE_HOLD');
 return {report,companyId:scope.companyId,periodId:scope.periodId,projectId,reviewPin,filename:'accounting-'+report.toLowerCase().replace(/_/g,'-')+'-'+scope.periodId+(projectId?'-'+projectId:'')+'.csv',
  contentType:'text/csv;charset=utf-8',rowCount:body.length,sha256:createHash('sha256').update(csv,'utf8').digest('hex'),csv};
}
export function closeReport(r:Close,report:CloseReport){
 switch(report){
  case 'VAT_POSTED_ALLOCATIONS':
   return csvReport(r,report,'PROTECTED_POSTED_VAT_ALLOCATIONS_NOT_STATUTORY_RETURN',['row_type','kind','invoice_id','project_id','journal_id','posting_date','declared_document_date','document_in_selected_window','treatment','tax_account_id','gross_thb','base_thb','vat_thb','invoice_evidence_pin','tax_review_pin','census_pin','tax_point_verified','filing_authorized'],
    r.vatCoverage.rows.map(v=>['PROTECTED_POSTED_VAT',v.kind,v.invoiceId,v.projectId,v.journalId,v.postingDate,v.documentDate,v.documentDate>=r.scope.from&&v.documentDate<=r.scope.through,v.treatment,v.taxAccountId,v.gross,v.base,v.amount,v.invoiceEvidencePin,v.taxReviewPin,r.vatCoverage.censusPin,false,false]));
  case 'AP_AR_CANDIDATES':
   return csvReport(r,report,'CURRENT_CANDIDATES_NOT_RECOGNITION_OR_PERIOD_END',['row_type','kind','invoice_id','invoice_project_id','invoice_date','gross_thb','status','journal_id','journal_period_id','census_pin'],
    r.invoiceCensus.rows.map(i=>['INVOICE',i.kind,i.invoiceId,i.projectId,i.invoiceDate,i.gross,i.status,i.journalId,i.journalPeriodId,r.invoiceCensus.censusPin]));
  case 'LEDGER_MOVEMENTS': {
   const l=r.ledgerMovement;
   const counts=Object.entries({recorded_journals:l.journalCount,admitted_journals:l.admittedJournalCount,held_sealed_journals:l.heldSealedJournalCount,held_unsealed_journals:l.heldUnsealedJournalCount,recorded_lines:l.lineCount,admitted_lines:l.admittedLineCount,held_lines:l.heldLineCount,unposted_latest_drafts:r.counts.unpostedDrafts});
   const drafts=r.draftCoverage;
   const draftCounts=Object.entries({recorded_draft_versions:drafts.selectedVersions,superseded_draft_versions:drafts.supersededSelected,latest_selected_drafts:drafts.latestSelected,latest_unlinked_drafts:drafts.latestUnlinked,latest_unsealed_linked_drafts:drafts.latestUnsealed,latest_sealed_linked_drafts:drafts.latestSealed});
   return csvReport(r,report,'CORROBORATED_MOVEMENTS_ONLY_NOT_FULL_LEDGER',['row_type','account_id','account_type','metric','count','payment_debit_thb','payment_credit_thb','invoice_debit_thb','invoice_credit_thb','census_pin'],
    [...counts.map(([k,n])=>['COUNT',null,null,k,n,null,null,null,null,l.censusPin]),...draftCounts.map(([k,n])=>['DRAFT_COUNT',null,null,k,n,null,null,null,null,drafts.censusPin]),...l.rows.map(a=>['ACCOUNT',a.accountId,a.accountType,null,null,a.paymentDebit,a.paymentCredit,a.invoiceDebit,a.invoiceCredit,l.censusPin])]);
  }
  case 'OPENING_MOVEMENTS': {
   const o=r.openingReconciliation;
   const columns=['row_type','prior_period_id','prior_period_from','prior_period_through','recorded_locked','account_id','account_type','metric','count','prior_period_debit_thb','prior_period_credit_thb','prior_movement_debit_thb','prior_movement_credit_thb','recorded_opening_net_debit_thb','recorded_opening_net_credit_thb','selected_movement_debit_thb','selected_movement_credit_thb','recorded_ending_net_debit_thb','recorded_ending_net_credit_thb','opening_pin','prior_period_review_pin'] as const;
   type Row=Partial<Record<typeof columns[number],Cell>>;
   const rows:Row[]=[];
   for(const [metric,count] of Object.entries({prior_period_count:o.priorPeriodCount,prior_journal_count:o.priorJournalCount,held_journal_count:o.heldJournalCount,prior_unposted_payments:o.unpostedPayments,prior_unposted_drafts:o.unpostedDrafts,open_prior_periods:o.openPeriods,gap_windows:o.gapWindows})){
    rows.push({row_type:'COUNT',metric,count,opening_pin:o.openingPin});
   }
   for(const p of o.periods){
    rows.push({row_type:'PRIOR_PERIOD',prior_period_id:p.periodId,prior_period_from:p.from,prior_period_through:p.through,recorded_locked:p.recordedLocked,prior_period_debit_thb:p.debit,prior_period_credit_thb:p.credit,opening_pin:o.openingPin,prior_period_review_pin:p.reviewPin});
    for(const [metric,count] of Object.entries({journal_count:p.journalCount,admitted_journal_count:p.admittedJournalCount,held_journal_count:p.heldJournalCount,unposted_payments:p.unpostedPayments,unposted_drafts:p.unpostedDrafts}))
     rows.push({row_type:'PRIOR_PERIOD_COUNT',prior_period_id:p.periodId,metric,count,opening_pin:o.openingPin,prior_period_review_pin:p.reviewPin});
   }
   const movement=(m:Pick<typeof o,'priorDebit'|'priorCredit'|'openingDebit'|'openingCredit'|'periodDebit'|'periodCredit'|'endingDebit'|'endingCredit'>):Row=>({prior_movement_debit_thb:m.priorDebit,prior_movement_credit_thb:m.priorCredit,recorded_opening_net_debit_thb:m.openingDebit,recorded_opening_net_credit_thb:m.openingCredit,selected_movement_debit_thb:m.periodDebit,selected_movement_credit_thb:m.periodCredit,recorded_ending_net_debit_thb:m.endingDebit,recorded_ending_net_credit_thb:m.endingCredit,opening_pin:o.openingPin});
   rows.push({row_type:'TOTAL',...movement(o)});
   for(const a of o.rows)rows.push({row_type:'ACCOUNT',account_id:a.accountId,account_type:a.accountType,...movement(a)});
   return csvReport(r,report,'RECORDED_MOVEMENT_ROLLFORWARD_NOT_VERIFIED_OPENING_OR_CLOSING_BALANCES',columns,rows.map(row=>columns.map(k=>row[k]??null)));
  }
  case 'PAYMENT_DATE_COVERAGE': {
   const p=r.paymentCoverage;
   return csvReport(r,report,'APPROVED_PAYMENT_DATE_COVERAGE_NOT_RECOGNITION',['row_type','covered_period_id','approved_count','payment_id','payment_project_id','payment_date','direction','amount_thb','coverage_pin'],
    [...p.periodCounts.map(c=>['RECORDED_PERIOD',c.periodId,c.approvedCount,null,null,null,null,null,p.coveragePin]),['UNASSIGNED_COUNT',null,p.unassignedCount,null,null,null,null,null,p.coveragePin],...p.rows.map(c=>['UNASSIGNED_PAYMENT',null,null,c.paymentId,c.projectId,c.date,c.direction,c.amount,p.coveragePin])]);
  }
 }
 throw Error('OPERATIONAL_REPORT_COMMAND_INVALID');
}
export function settlementReport(r:Settlement,report:SettlementReport){
 if(report==='AP_AR_CURRENT_BALANCES')return csvReport(r,report,'CURRENT_BALANCES_OF_INVOICES_WITH_SELECTED_PERIOD_ALLOCATIONS_NOT_PERIOD_END',['row_type','kind','invoice_id','invoice_basis','gross_thb','selected_allocated_thb','selected_posted_thb','selected_unposted_thb','other_current_approved_thb','current_approved_thb','current_outstanding_thb','invoice_evidence_pin','handoff_pin'],
  r.invoices.map(i=>['CURRENT_INVOICE',i.kind,i.invoiceId,i.basis,i.invoiceAmount,i.periodAllocated,i.postedPeriodAllocated,i.unpostedPeriodAllocated,i.otherCurrentApprovedAllocated,i.currentApprovedAllocated,i.currentOutstanding,i.invoiceEvidencePin,r.handoffPin]));
 if(report==='PAYMENT_ALLOCATIONS')return csvReport(r,report,'SELECTED_APPROVED_PAYMENTS_NOT_BANK_CLEARED',['row_type','kind','direction','payment_date','payment_id','journal_state','journal_id','allocation_status','held_reason','payment_amount_thb','allocation_id','invoice_id','allocation_amount_thb','source_pin','handoff_pin'],
  r.payments.flatMap(p=>[['PAYMENT',p.kind,p.direction,p.date,p.paymentId,p.journalState,p.journalId,p.status,p.heldReason,p.amount,null,null,null,p.sourcePin,r.handoffPin],
   ...p.allocations.map(a=>['ALLOCATION',p.kind,p.direction,p.date,p.paymentId,p.journalState,p.journalId,p.status,null,null,a.allocationId,a.invoiceId,a.amount,p.sourcePin,r.handoffPin])]));
 throw Error('OPERATIONAL_REPORT_COMMAND_INVALID');
}

/** Exact candidates only, including unmatched statement rows and all Project
 * payments. Keep statement and payment amounts separate to prevent accidental
 * summing across sides; declared account/free-text references remain bound by
 * the opaque statement/review pins and are intentionally not copied into CSV. */
export function bankReport(r:Bank){
 const columns=['row_type','metric','count','statement_row_id','payment_id','date','direction','statement_amount_satang','payment_amount_satang','payment_journal_state','payment_selected','candidate_status','reason','inflow_satang','outflow_satang','net_satang','declared_balance_satang','statement_pin','handoff_pin','bank_account_assignment_verified','bank_settlement_verified','actual_reconciliation','posting_authorized'] as const;
 type Row=Partial<Record<typeof columns[number],Cell>>;
 const rows:Row[]=[{row_type:'DECLARED_BALANCE',metric:'OPENING',declared_balance_satang:signedSatang(r.openingSatang)},{row_type:'DECLARED_BALANCE',metric:'CLOSING',declared_balance_satang:signedSatang(r.closingSatang)}];
 for(const [metric,t] of Object.entries(r.totals))rows.push({row_type:'CONTROL_TOTAL',metric,count:t.count,inflow_satang:signedSatang(t.inflowSatang),outflow_satang:signedSatang(t.outflowSatang),net_satang:signedSatang(t.netSatang)});
 const bankMatched=new Map(r.matches.map(m=>[m.bankId,m.paymentId])),paymentMatched=new Map(r.matches.map(m=>[m.paymentId,m.bankId]));
 const bankUnresolved=new Map(r.bankUnresolved.map(e=>[e.bankId,e.reason])),paymentUnresolved=new Map(r.paymentUnresolved.map(e=>[e.paymentId,e.reason]));
 for(const b of r.bankRows){
  const candidate=bankMatched.get(b.id),reason=bankUnresolved.get(b.id);
  if((candidate===undefined)===(reason===undefined))throw Error('OPERATIONAL_REPORT_ROWS_INVALID');
  rows.push({row_type:'STATEMENT',statement_row_id:b.id,payment_id:candidate??null,date:b.date,direction:b.direction,statement_amount_satang:signedSatang(b.satang),candidate_status:candidate?'EXACT_CANDIDATE':'UNRESOLVED',reason:reason??null});
 }
 for(const p of r.payments){
  const candidate=paymentMatched.get(p.paymentId),reason=paymentUnresolved.get(p.paymentId);
  if(p.selected?(candidate===undefined)===(reason===undefined):candidate!==undefined||reason!==undefined)throw Error('OPERATIONAL_REPORT_ROWS_INVALID');
  rows.push({row_type:'PAYMENT',statement_row_id:candidate??null,payment_id:p.paymentId,date:p.date,direction:p.direction,payment_amount_satang:signedSatang(p.satang),payment_journal_state:p.state,payment_selected:p.selected,candidate_status:candidate?'EXACT_CANDIDATE':p.selected?'UNRESOLVED':'NOT_SELECTED',reason:reason??null});
 }
 const evidence:Row={statement_pin:r.statementPin,handoff_pin:r.handoffPin,bank_account_assignment_verified:false,bank_settlement_verified:false,actual_reconciliation:false,posting_authorized:false};
 return csvReport(r,'BANK_CANDIDATES','DECLARED_STATEMENT_EXACT_CANDIDATES_NOT_ACTUAL_RECONCILIATION',columns,rows.map(row=>columns.map(k=>({...row,...evidence})[k]??null)));
}


/** Evidence-only export. Do not copy declared free-text document references,
 * employee identifiers, private HR payloads or unverified account labels. */
export function financialReport(period:ReturnType<typeof pinFinancialExport>['period'],r:Evidence,proposedPostingDate?:string){
 if(period.companyId!==r.companyId)throw Error('OPERATIONAL_FINANCIAL_REVIEW_HOLD');
 const meta={scope:{...period,projectId:'projectId' in r?r.projectId:null},reviewPin:r.reviewPin};
 const flags=['recorded_period_locked','posting_authorized','filing_authorized','policy_approved'] as const;
 const common=[period.closedAt!==null,false,false,false] as const;
 if(r.state==='STATUTORY_DOCUMENT_REVIEW_ONLY'){
  const columns=['row_type','treatment','source_kind','source_id','source_revision_pin','payment_allocation_pin','declared_document_date','document_in_selected_window','source_count','recorded_amount_thb','declared_base_thb','declared_tax_thb','tax_point_established','tax_document_verified','tax_base_verified',...flags];
  const rows:Cell[][]=Object.entries(r.allocationSummary).map(([t,a])=>['CONTROL_TOTAL',t,null,null,null,null,null,null,a.sourceCount,a.recordedAmount,a.declaredBase,a.declaredTax,false,false,false,...common]);
  for(const a of r.rows)rows.push(['DECLARED_SOURCE',a.treatment,a.sourceKind,a.sourceId,a.sourceRevisionId,a.allocationPin,a.documentDate,a.documentDate>=period.from&&a.documentDate<=period.through,null,a.recordedAmount,a.proposedTaxBase,a.proposedTaxAmount,false,false,false,...common]);
  return csvReport(meta,'STATUTORY_DECLARED','DECLARED_ALLOCATIONS_NOT_TAX_POINT_OR_FILING',columns,rows);
 }
 if(r.state==='ASSET_DEPRECIATION_PROPOSAL_ONLY'){
  if(r.periodId!==period.periodId||!proposedPostingDate||proposedPostingDate<period.from||proposedPostingDate>period.through)throw Error('OPERATIONAL_FINANCIAL_REVIEW_HOLD');
  const columns=['row_type','proposed_posting_date','equipment_id','register_version_id','source_pin','debit_account_id','credit_account_id','account_id','account_type','line_count','cost_thb','proposed_residual_thb','declared_prior_depreciation_thb','proposed_depreciation_thb','proposed_remaining_basis_thb','proposed_debit_thb','proposed_credit_thb','method_approved','prior_depreciation_verified',...flags];
  const b=r.basisTotals;
  const rows:Cell[][]=[['TOTAL',proposedPostingDate,null,null,null,null,null,null,null,r.lines.length,b.recordedCost,b.proposedResidual,b.declaredPriorDepreciation,b.proposedDepreciation,b.proposedRemainingBasis,r.totals.debit,r.totals.credit,false,false,...common]];
  for(const a of r.rows)rows.push(['PROPOSED_ASSET',proposedPostingDate,a.sourceId,a.registerVersionId,a.sourcePin,a.debitAccountId,a.creditAccountId,null,null,null,a.recordedCost,a.proposedResidual,a.declaredPriorDepreciation,a.proposedDepreciation,a.proposedRemainingBasis,null,null,false,false,...common]);
  for(const a of r.accountMovements)rows.push(['PROPOSED_ACCOUNT',proposedPostingDate,null,null,null,null,null,a.accountId,a.accountType,a.lineCount,null,null,null,null,null,a.debit,a.credit,false,false,...common]);
  return csvReport(meta,'ASSET_PROPOSAL','DECLARED_DEPRECIATION_MOVEMENTS_NOT_APPROVED_CALCULATION',columns,rows);
 }
 if(r.earnedMonth<period.from||r.earnedMonth>period.through)throw Error('OPERATIONAL_FINANCIAL_REVIEW_HOLD');
 const columns=['row_type','earned_month','scheduled_pay_date','metric','count','declared_amount_thb','custody_pin','employment_coverage_pin','population_complete','amounts_verified','payroll_calculated','employee_payment_authorized',...flags];
 const rows:Cell[][]=[];
 const tail=[r.custody.sourcePin,r.coverage.coveragePin,false,false,false,false,...common] as const;
 for(const k of ['gross','deductions','net','employerCharges','employerCost'] as const)rows.push(['DECLARED_AMOUNT',r.earnedMonth,r.custody.scheduledPayDate,k,null,r.statement[k],...tail]);
 for(const k of ['sourceCount','approvedCount','heldCount'] as const)rows.push(['CUSTODY_COUNT',r.earnedMonth,r.custody.scheduledPayDate,k,r.custody[k],null,...tail]);
 for(const k of ['recordedEmploymentCount','fullWindowRecords','partialWindowRecords','outsideWindowRecords','missingCurrentRevisionRecords','selectedSourceCount','matchedFullWindowSources','fullWindowRecordsWithoutMatchingSource','selectedSourcesOutsideMatchingFullWindow'] as const)rows.push(['COVERAGE_COUNT',r.earnedMonth,r.custody.scheduledPayDate,k,r.coverage[k],null,...tail]);
 return csvReport(meta,'PAYROLL_AGGREGATE','DECLARED_AGGREGATES_AND_CUSTODY_NOT_PAYROLL_CALCULATION',columns,rows);
}
