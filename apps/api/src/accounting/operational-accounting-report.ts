import {createHash} from 'node:crypto';
import type {OperationalCloseReviewService} from './operational-close-review.service';
import type {OperationalSettlementReviewService} from './operational-settlement-review.service';
type Close=Awaited<ReturnType<OperationalCloseReviewService['review']>>;
type Settlement=Awaited<ReturnType<OperationalSettlementReviewService['review']>>;
const closeReports=['AP_AR_CANDIDATES','LEDGER_MOVEMENTS','PAYMENT_DATE_COVERAGE'] as const;
const settlementReports=['PAYMENT_ALLOCATIONS','AP_AR_CURRENT_BALANCES'] as const;
export type CloseReport=typeof closeReports[number];
export type SettlementReport=typeof settlementReports[number];
export function reportCommand(raw:unknown,allocation:boolean){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))return null;
 const {report,...command}=raw as Record<string,unknown>;
 if(!(allocation?settlementReports:closeReports).some(r=>r===report)||typeof command.expectedReviewPin!=='string'||!/^[a-f0-9]{64}$/.test(command.expectedReviewPin))return null;
 return {report:report as CloseReport|SettlementReport,command};
}
type Cell=string|number|boolean|null;
// No arbitrary free text is required. Refuse any unexpected spreadsheet
// formula/control prefix even in a code or reference derived from stored data.
function cell(v:Cell){
 const s=v===null?'':String(v);
 if(/^[\s]*[=+\-@]|[\x00-\x1f\x7f]/u.test(s))throw Error('OPERATIONAL_REPORT_CELL_INVALID');
 return '"'+s.replace(/"/g,'""')+'"';
}
function csvReport(r:Close|Settlement,report:CloseReport|SettlementReport,basis:string,columns:readonly string[],rows:readonly (readonly Cell[])[]){
 const {scope,reviewPin}=r,projectId='projectId' in scope?scope.projectId:null;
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
  case 'AP_AR_CANDIDATES':
   return csvReport(r,report,'CURRENT_CANDIDATES_NOT_RECOGNITION_OR_PERIOD_END',['row_type','kind','invoice_id','invoice_project_id','invoice_date','gross_thb','status','journal_id','journal_period_id','census_pin'],
    r.invoiceCensus.rows.map(i=>['INVOICE',i.kind,i.invoiceId,i.projectId,i.invoiceDate,i.gross,i.status,i.journalId,i.journalPeriodId,r.invoiceCensus.censusPin]));
  case 'LEDGER_MOVEMENTS': {
   const l=r.ledgerMovement;
   const counts=Object.entries({recorded_journals:l.journalCount,admitted_journals:l.admittedJournalCount,held_sealed_journals:l.heldSealedJournalCount,held_unsealed_journals:l.heldUnsealedJournalCount,recorded_lines:l.lineCount,admitted_lines:l.admittedLineCount,held_lines:l.heldLineCount,unposted_latest_drafts:r.counts.unpostedDrafts});
   return csvReport(r,report,'CORROBORATED_MOVEMENTS_ONLY_NOT_FULL_LEDGER',['row_type','account_id','account_type','metric','count','payment_debit_thb','payment_credit_thb','invoice_debit_thb','invoice_credit_thb','census_pin'],
    [...counts.map(([k,n])=>['COUNT',null,null,k,n,null,null,null,null,l.censusPin]),...l.rows.map(a=>['ACCOUNT',a.accountId,a.accountType,null,null,a.paymentDebit,a.paymentCredit,a.invoiceDebit,a.invoiceCredit,l.censusPin])]);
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
