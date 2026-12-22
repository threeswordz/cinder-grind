import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,FormControlLabel,Paper,Stack,TextField,Typography} from '@mui/material';
import {canReviewClose,pinCloseCommand,type CloseCommand,type CloseScope,type CloseReview} from './operational-close-workbench';
type Props=Readonly<{scope:CloseScope;permissions:readonly string[];port:(scope:CloseScope,cmd:CloseCommand)=>Promise<CloseReview>}>;
const captions:Record<string,string>={BANK_RECONCILIATION_UNVERIFIED:'Bank reconciliation is unverified',STATUTORY_ASSET_PAYROLL_REVIEW_UNAPPROVED:'Statutory, asset and payroll accounting approvals outstanding',
 OPENING_BALANCES_UNVERIFIED:'Opening balances are unverified',FINANCIAL_CLOSE_NOT_AUTHORIZED:'Financial close is not authorized',PAYMENT_POSTING_GAPS:'Approved payments not posted',
 OTHER_JOURNAL_SOURCES_NOT_ADMITTED:'Other journal sources not admitted',UNSEALED_JOURNALS:'Unsealed journals',UNPOSTED_DRAFTS:'Unposted journal drafts',INVOICE_POSTING_COMPLETENESS_UNVERIFIED:'Invoice posting completeness is unverified'};
export function OperationalCloseWorkbench(props:Props){
 if(!canReviewClose(props.permissions))return null;
 return <Inner key={JSON.stringify([props.scope.companyId,props.scope.userId,[...props.permissions].sort()])} {...props}/>;
}
function Inner({scope,port}:Props){
 const [period,setPeriod]=useState(''),[review,setReview]=useState<CloseReview|null>(null);
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false),[rechecked,setRechecked]=useState(false);
 const [outstandingOnly,setOutstandingOnly]=useState(false);
 const mounted=useRef(true),lock=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
 const load=async(recheck:boolean)=>{
  if(lock.current)return;
  lock.current=true;setBusy(true);setFailed(false);setRechecked(false);
  try{
   const cmd=pinCloseCommand(scope,period,recheck?review?.reviewPin??null:null);
   setReview(null);
   const result=await port(scope,cmd);
   if(mounted.current){setReview(result);setRechecked(recheck);}
  }catch{if(mounted.current){setReview(null);setFailed(true);}}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 return <Stack spacing={2}>
  <Typography variant="h6">Period-close evidence review</Typography>
  <Alert severity="warning">Company-wide approved-payment and corroborated invoice journal movements only. No complete ledger, bank settlement or financial close is authorized.</Alert>
  <TextField label="GL period ID" value={period} disabled={busy} onChange={e=>{if(lock.current)return;setPeriod(e.target.value);setReview(null);setFailed(false);setRechecked(false);}}/>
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
   <Typography>Other journals: {review.counts.otherJournals} · Unsealed: {review.counts.unsealedJournals} · Unposted drafts: {review.counts.unpostedDrafts}</Typography>
   {review.blockers.map(b=><Alert severity="warning" key={b}>{captions[b]}</Alert>)}
   <Typography variant="body2" sx={{overflowWrap:'anywhere'}}>Evidence pin: {review.reviewPin}</Typography>
   {rechecked&&<Alert severity="success">Exact evidence rechecked; financial close remains held.</Alert>}
   <Button disabled={busy} onClick={()=>void load(true)}>Recheck exact evidence</Button>
  </Stack></Paper>}
 </Stack>;
}
