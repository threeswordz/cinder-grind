import {fetchAccountingReport,downloadAccountingReport,type CloseReport} from './operational-accounting-report';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,FormControlLabel,Paper,Stack,TextField,Typography} from '@mui/material';
import {canReviewClose,pinCloseCommand,type CloseCommand,type CloseScope,type CloseReview} from './operational-close-workbench';
import {OperationalSettlementWorkbench} from './OperationalSettlementWorkbench';
import type {SettlementPort} from './operational-settlement-workbench';
import {OperationalBankWorkbench} from './OperationalBankWorkbench';
import type {BankPort} from './operational-bank-workbench';
import {OperationalFinancialEvidenceWorkbench} from './OperationalFinancialEvidenceWorkbench';
import type {FinancialEvidencePort} from './operational-financial-workbench';
type Props=Readonly<{scope:CloseScope;permissions:readonly string[];port:(scope:CloseScope,cmd:CloseCommand)=>Promise<CloseReview>;financialPort?:FinancialEvidencePort;bankPort?:BankPort;settlementPort?:SettlementPort}>;
const captions:Record<string,string>={BANK_RECONCILIATION_UNVERIFIED:'Bank reconciliation is unverified',STATUTORY_ASSET_PAYROLL_REVIEW_UNAPPROVED:'Statutory, asset and payroll accounting approvals outstanding',
 OPENING_BALANCES_UNVERIFIED:'Opening balances are unverified',FINANCIAL_CLOSE_NOT_AUTHORIZED:'Financial close is not authorized',PAYMENT_POSTING_GAPS:'Approved payments not posted',PAYMENT_DATES_OUTSIDE_RECORDED_PERIODS:'Approved payments outside recorded GL periods',
 OTHER_JOURNAL_SOURCES_NOT_ADMITTED:'Other journal sources not admitted',UNSEALED_JOURNALS:'Unsealed journals',UNPOSTED_DRAFTS:'Unposted journal drafts',INVOICE_POSTING_COMPLETENESS_UNVERIFIED:'Invoice posting completeness is unverified',INVOICE_CANDIDATE_POSTING_GAPS:'Company-wide invoice candidates without protected journals',LEGACY_AR_RECOGNITION_UNRESOLVED:'Legacy approved AR requires recognition reconciliation'};
export function OperationalCloseWorkbench(props:Props){
 if(!canReviewClose(props.permissions))return null;
 return <Inner key={JSON.stringify([props.scope.companyId,props.scope.userId,[...props.permissions].sort()])} {...props}/>;
}
function Inner({scope,port,permissions,financialPort,bankPort,settlementPort}:Props){
 const [period,setPeriod]=useState(''),[review,setReview]=useState<CloseReview|null>(null);
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false),[rechecked,setRechecked]=useState(false);
 const [outstandingOnly,setOutstandingOnly]=useState(false),[invoiceGapsOnly,setInvoiceGapsOnly]=useState(true);
 const [exported,setExported]=useState(false);
 const mounted=useRef(true),lock=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
 const load=async(recheck:boolean)=>{
  if(lock.current)return;
  lock.current=true;setBusy(true);setFailed(false);setRechecked(false);setExported(false);
  try{
   const cmd=pinCloseCommand(scope,period,recheck?review?.reviewPin??null:null);
   setReview(null);
   const result=await port(scope,cmd);
   if(mounted.current){setReview(result);setRechecked(recheck);}
  }catch{if(mounted.current){setReview(null);setFailed(true);}}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 const exportReport=async(report:CloseReport)=>{
  if(lock.current||!review)return;
  lock.current=true;setBusy(true);setFailed(false);setExported(false);
  try{
   const file=await fetchAccountingReport(pinCloseCommand(scope,period,review.reviewPin),report);
   if(mounted.current){downloadAccountingReport(file);setExported(true);}
  }catch{if(mounted.current){setReview(null);setRechecked(false);setFailed(true);}}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 return <Stack spacing={2}>
  <Typography variant="h6">Period-close evidence review</Typography>
  <Alert severity="warning">Company-wide approved-payment and corroborated invoice journal movements only. No complete ledger, bank settlement or financial close is authorized.</Alert>
  <TextField label="GL period ID" value={period} disabled={busy} onChange={e=>{if(lock.current)return;setPeriod(e.target.value);setReview(null);setFailed(false);setRechecked(false);setExported(false);}}/>
  <Button variant="contained" disabled={busy||!period} onClick={()=>void load(false)}>Review period evidence</Button>
  {failed&&<Alert severity="error">Review unavailable or changed. Load fresh evidence; do not reuse the earlier review.</Alert>}
  {review&&<Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
   <Typography variant="subtitle1">{review.scope.from} to {review.scope.through} — {review.scope.closedAt?'Recorded locked period':'Open period'}</Typography>
   <Typography>Approved payments: {review.counts.approvedPayments} · Posted: {review.counts.postedPayments} · Unposted: {review.counts.unpostedPayments}</Typography>
   <Typography>Project handoffs: {review.counts.projects} · Reconciled atomic batches: {review.counts.atomicBatches}</Typography>
   <Typography>Unsupported payments: {review.counts.unsupportedPayments}</Typography>
   <Typography>Payment inflows / outflows (THB): {review.paymentMovement.inbound} / {review.paymentMovement.outbound}</Typography>
   <FormControlLabel control={<Checkbox checked={outstandingOnly} onChange={e=>setOutstandingOnly(e.target.checked)}/>} label="Show only projects with outstanding payments"/>
   {outstandingOnly&&!review.projectReviews.some(p=>p.approvedPayments>p.postedPayments)&&<Typography>No projects with outstanding approved payments.</Typography>}
   {review.projectReviews.filter(p=>!outstandingOnly||p.approvedPayments>p.postedPayments).map(project=><Paper key={project.projectId} variant="outlined" sx={{p:1}}>
    <Typography variant="body2" sx={{overflowWrap:'anywhere'}}>Project: {project.projectId}</Typography>
    <Typography variant="body2">Approved: {project.approvedPayments} · Posted: {project.postedPayments} · Outstanding: {project.approvedPayments-project.postedPayments} · Atomic batches: {project.atomicBatches}</Typography>
    <Typography variant="caption" sx={{overflowWrap:'anywhere'}}>Project evidence pin: {project.snapshotPin}</Typography>
   </Paper>)}
   <Typography>Payment movement debits / credits (THB): {review.paymentMovement.totalDebit} / {review.paymentMovement.totalCredit}</Typography>
   <Typography>Posted AP invoices: {review.invoiceMovement.postedAP} · THB {review.invoiceMovement.ap}</Typography>
   <Typography>Posted AR invoices: {review.invoiceMovement.postedAR} · THB {review.invoiceMovement.ar}</Typography>
   <Typography>Invoice movement debits / credits (THB): {review.invoiceMovement.totalDebit} / {review.invoiceMovement.totalCredit}</Typography>
   <Typography>Declared VAT input journals: {review.invoiceMovement.postedVATInput} · THB {review.invoiceMovement.vatInput} / Output: {review.invoiceMovement.postedVATOutput} · THB {review.invoiceMovement.vatOutput}</Typography>
   <Typography variant="caption">Protected posted VAT allocation movements only; not statutory return, tax calculation or filing reconciliation.</Typography>
   <Typography variant="subtitle1">Recorded journal census and admitted account movements</Typography>
   <Typography>Recorded journals: {review.ledgerMovement.journalCount} · Corroborated: {review.ledgerMovement.admittedJournalCount} · Held sealed: {review.ledgerMovement.heldSealedJournalCount} · Held unsealed: {review.ledgerMovement.heldUnsealedJournalCount}</Typography>
   <Typography>Recorded lines: {review.ledgerMovement.lineCount} · Corroborated: {review.ledgerMovement.admittedLineCount} · Held: {review.ledgerMovement.heldLineCount}</Typography>
   <Typography>Admitted ledger debit / credit (THB): {review.ledgerMovement.totalDebit} / {review.ledgerMovement.totalCredit}</Typography>
   {review.ledgerMovement.rows.map(a=><Paper key={a.accountId} variant="outlined" sx={{p:1}}>
    <Typography>{a.code} — {a.name} · {a.accountType}</Typography>
    <Typography variant="body2">Debit / credit (THB): {a.debit} / {a.credit}</Typography>
    <Typography variant="body2">Payment debit / credit: {a.paymentDebit} / {a.paymentCredit} · Invoice debit / credit: {a.invoiceDebit} / {a.invoiceCredit}</Typography>
   </Paper>)}
   <Typography>Recorded draft versions: {review.draftCoverage.selectedVersions} · Superseded: {review.draftCoverage.supersededSelected} · Latest: {review.draftCoverage.latestSelected}</Typography>
   <Typography>Latest drafts unlinked: {review.draftCoverage.latestUnlinked} · Linked unsealed: {review.draftCoverage.latestUnsealed} · Linked sealed: {review.draftCoverage.latestSealed}</Typography>
   <Typography variant="caption" sx={{overflowWrap:'anywhere'}}>Recorded draft history pin: {review.draftCoverage.censusPin}</Typography>
   <Typography variant="caption" sx={{overflowWrap:'anywhere'}}>Recorded journal census pin: {review.ledgerMovement.censusPin}</Typography>
   <Alert severity="info">Account movements include corroborated payments and invoices only. Held journals are counted, not admitted. Opening balances, full ledger completeness and approval to close remain unverified.</Alert>
   <Typography variant="subtitle1">Recorded opening and ending movement reconciliation</Typography>
   <Alert severity="info">Cumulative corroborated recorded movements, not verified opening or closing balances. No initial balance or fiscal-year rollover is assumed. {review.openingReconciliation.priorPeriodCount===0?'No prior recorded GL periods found.':''}</Alert>
   <Typography>Prior periods: {review.openingReconciliation.priorPeriodCount} · Prior journals: {review.openingReconciliation.priorJournalCount} · Held journals: {review.openingReconciliation.heldJournalCount} · Open prior periods: {review.openingReconciliation.openPeriods} · Recorded calendar gaps: {review.openingReconciliation.gapWindows}</Typography>
   <Typography>Prior unposted payments: {review.openingReconciliation.unpostedPayments} · Prior unposted drafts: {review.openingReconciliation.unpostedDrafts}</Typography>
   <Typography>Prior net debit / credit (THB): {review.openingReconciliation.openingDebit} / {review.openingReconciliation.openingCredit}</Typography>
   <Typography>Ending net debit / credit (THB): {review.openingReconciliation.endingDebit} / {review.openingReconciliation.endingCredit}</Typography>
   {review.openingReconciliation.periods.map(p=><Typography key={p.periodId} variant="body2">{p.from} – {p.through} · {p.recordedLocked?'Recorded locked':'Open'} · Journals {p.admittedJournalCount}/{p.journalCount} · Admitted THB {p.debit}</Typography>)}
   {review.openingReconciliation.rows.map(a=><Paper key={a.accountId} variant="outlined" sx={{p:1}}>
    <Typography>{a.code} — {a.name}</Typography>
    <Typography variant="body2">Prior net debit / credit: {a.openingDebit} / {a.openingCredit}</Typography>
    <Typography variant="body2">Current movement debit / credit: {a.periodDebit} / {a.periodCredit}</Typography>
    <Typography variant="body2">Ending net debit / credit: {a.endingDebit} / {a.endingCredit}</Typography>
   </Paper>)}
   <Typography variant="caption" sx={{overflowWrap:'anywhere'}}>Recorded opening reconciliation pin: {review.openingReconciliation.openingPin}</Typography>
   <Typography variant="subtitle1">Approved payment dates through period end</Typography>
   <Typography>All approved payment events: {review.paymentCoverage.approvedCount} · Within recorded periods: {review.paymentCoverage.coveredCount} · Outside recorded periods: {review.paymentCoverage.unassignedCount}</Typography>
   <Typography>Unassigned payment date inflows / outflows (THB): {review.paymentCoverage.unassignedInbound} / {review.paymentCoverage.unassignedOutbound}</Typography>
   <Alert severity="info">Unassigned dates remain held; this census neither creates periods nor determines recognition or posting authority.</Alert>
   {review.paymentCoverage.rows.map(p=><Typography key={p.paymentId} sx={{overflowWrap:'anywhere'}}>{p.date} · {p.direction} · THB {p.amount} · Payment {p.paymentId} · Project {p.projectId}</Typography>)}
   <Typography variant="caption" sx={{overflowWrap:'anywhere'}}>Payment-period coverage pin: {review.paymentCoverage.coveragePin}</Typography>
   <Typography variant="subtitle1">Company-wide invoice candidate census</Typography>
   <Alert severity="info">This census covers current approved AP, issued AR and legacy approved AR across all dates. A missing journal does not establish the recognition period or authorize posting.</Alert>
   <Typography>Approved AP: {review.invoiceCensus.counts.approvedAP} · Issued AR: {review.invoiceCensus.counts.issuedAR} · Legacy approved AR: {review.invoiceCensus.counts.legacyAR}</Typography>
   <Typography>Posted in selected period: {review.invoiceCensus.counts.postedSelected} · Posted elsewhere: {review.invoiceCensus.counts.postedOther}</Typography>
   <Typography>Unposted AP candidates: {review.invoiceCensus.counts.unpostedAP} · Unposted issued AR candidates: {review.invoiceCensus.counts.unpostedIssuedAR}</Typography>
   <FormControlLabel control={<Checkbox checked={invoiceGapsOnly} onChange={e=>setInvoiceGapsOnly(e.target.checked)}/>} label="Show only unposted or legacy invoice candidates"/>
   {invoiceGapsOnly&&!review.invoiceCensus.rows.some(r=>r.journalId===null)&&<Typography>No unmatched current invoice candidates.</Typography>}
   {review.invoiceCensus.rows.filter(r=>!invoiceGapsOnly||r.journalId===null).map(r=><Paper key={r.kind+':'+r.invoiceId} variant="outlined" sx={{p:1}}>
    <Typography variant="body2">{r.kind} · Invoice date {r.invoiceDate} · Gross THB {r.gross}</Typography>
    <Typography variant="body2" sx={{overflowWrap:'anywhere'}}>Invoice: {r.invoiceId} · Project: {r.projectId}</Typography>
    <Typography variant="body2">{r.status==='UNPOSTED_CANDIDATE'?'Awaiting source, account and tax validation':r.status==='LEGACY_AR_HELD'?'Legacy AR recognition held':r.status==='POSTED_OTHER_PERIOD'?'Protected journal in another period':'Protected journal in selected period'}</Typography>
    {r.journalId&&<Typography variant="caption" sx={{overflowWrap:'anywhere'}}>Journal: {r.journalId} · Period: {r.journalPeriodId}</Typography>}
   </Paper>)}
   <Typography variant="caption" sx={{overflowWrap:'anywhere'}}>Candidate census pin: {review.invoiceCensus.censusPin}</Typography>
   <Typography>Other journals: {review.counts.otherJournals} · Unsealed: {review.counts.unsealedJournals} · Unposted drafts: {review.counts.unpostedDrafts}</Typography>
   {review.blockers.map(b=><Alert severity="warning" key={b}>{captions[b]}</Alert>)}
   <Typography variant="body2" sx={{overflowWrap:'anywhere'}}>Evidence pin: {review.reviewPin}</Typography>
   {rechecked&&<Alert severity="success">Exact evidence rechecked; financial close remains held.</Alert>}
   <Typography>Posted VAT documents within selected window: {review.vatCoverage.documentWindowCount}/{review.vatCoverage.count} · No statutory tax point or filing verified.</Typography>
   <Typography>Posted VAT census pin: {review.vatCoverage.censusPin}</Typography>
   <Button disabled={busy} onClick={()=>void exportReport('VAT_POSTED_ALLOCATIONS')}>Export posted VAT allocation CSV</Button>
   <Button disabled={busy} onClick={()=>void exportReport('AP_AR_CANDIDATES')}> Export AP/AR candidate CSV</Button>
   <Button disabled={busy} onClick={()=>void exportReport('LEDGER_MOVEMENTS')}> Export admitted ledger movement CSV</Button>
   <Button disabled={busy} onClick={()=>void exportReport('OPENING_MOVEMENTS')}>Export recorded opening movement CSV</Button>
   <Button disabled={busy} onClick={()=>void exportReport('PAYMENT_DATE_COVERAGE')}> Export payment date coverage CSV</Button>
   {exported&&<Alert severity="success">Exact evidence CSV downloaded; no posting or financial close authorized.</Alert>}
   <Button disabled={busy} onClick={()=>void load(true)}>Recheck exact evidence</Button>
  </Stack></Paper>}
  {review&&settlementPort&&<OperationalSettlementWorkbench key={'settlement:'+review.reviewPin} scope={scope} close={review} port={settlementPort}/>}
  {review&&bankPort&&<OperationalBankWorkbench key={'bank:'+review.reviewPin} scope={scope} close={review} port={bankPort}/>}
  {review&&financialPort&&<OperationalFinancialEvidenceWorkbench key={'financial:'+review.reviewPin} scope={scope} period={review.scope} permissions={permissions} port={financialPort}/>}
 </Stack>;
}
