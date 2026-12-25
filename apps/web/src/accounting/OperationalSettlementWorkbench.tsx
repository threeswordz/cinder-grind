import {fetchAccountingReport,downloadAccountingReport,type SettlementReport} from './operational-accounting-report';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,FormControlLabel,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import type {CloseScope,CloseReview} from './operational-close-workbench';
import {pinSettlementCommand,type SettlementPort,type SettlementReview} from './operational-settlement-workbench';
export function OperationalSettlementWorkbench({scope,close,port}:{scope:CloseScope;close:CloseReview;port:SettlementPort}){
 const eligible=close.projectReviews.filter(p=>p.approvedPayments<=100);
 const [project,setProject]=useState(eligible[0]?.projectId??''),[review,setReview]=useState<SettlementReview|null>(null),[busy,setBusy]=useState(false),[failed,setFailed]=useState(false),[rechecked,setRechecked]=useState(false),[heldOnly,setHeldOnly]=useState(false);
 const [exported,setExported]=useState(false);
 const mounted=useRef(true),lock=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const load=async(recheck:boolean)=>{
  if(lock.current)return;lock.current=true;setBusy(true);setFailed(false);setRechecked(false);setExported(false);
  try{const cmd=pinSettlementCommand(scope,close,project,recheck?review?.reviewPin??null:null);setReview(null);const result=await port(scope,close,cmd);
   if(mounted.current){setReview(result);setRechecked(recheck);}
  }catch{if(mounted.current){setReview(null);setFailed(true);}}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 const exportReport=async(report:SettlementReport)=>{
  if(lock.current||!review)return;
  lock.current=true;setBusy(true);setFailed(false);setExported(false);
  try{
   const file=await fetchAccountingReport(pinSettlementCommand(scope,close,project,review.reviewPin),report);
   if(mounted.current){downloadAccountingReport(file);setExported(true);}
  }catch{if(mounted.current){setReview(null);setRechecked(false);setFailed(true);}}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 return <Paper variant="outlined" sx={{p:2}}><Stack spacing={1.5}>
  <Typography variant="h6">Period payment allocation review</Typography>
  <Alert severity="info">The selected period's independently corroborated AP/AR allocations are compared with current approved invoice allocations across all dates. Current outstanding amounts are not period-end or bank-cleared balances. Posting and financial close remain held.</Alert>
  {close.projectReviews.some(p=>p.approvedPayments>100)&&<Alert severity="warning">Projects with more than 100 approved payment events require a separately bounded review; no partial census is shown.</Alert>}
  {!eligible.length?<Typography>No supported Project handoff available in this period.</Typography>:<>
   <TextField select label="Allocation review Project" disabled={busy} value={project} onChange={e=>{if(lock.current)return;setProject(e.target.value);setReview(null);setFailed(false);setRechecked(false);setExported(false);}}>{eligible.map(p=><MenuItem key={p.projectId} value={p.projectId}>{p.projectId}</MenuItem>)}</TextField>
   <Button disabled={busy||!project} onClick={()=>void load(false)}>Review payment allocations</Button>
  </>}
  {failed&&<Alert severity="error">Allocation evidence unavailable or changed. Reload period evidence and review again.</Alert>}
  {review&&<>
   <Typography>Reconciled approved payments: {review.reconciledPaymentCount} · Held: {review.heldPaymentCount} · Allocations: {review.allocationCount}</Typography>
   {([['Inbound',review.inbound],['Outbound',review.outbound]] as const).map(([name,t])=><Typography key={name}>{name} (THB) — Approved: {t.approved} · Reconciled: {t.reconciled} · Posted: {t.posted} · Unposted reconciled: {t.unpostedReconciled} · Held: {t.held}</Typography>)}
   <Typography variant="subtitle1">Payment allocation evidence</Typography>
   <FormControlLabel control={<Checkbox checked={heldOnly} onChange={e=>setHeldOnly(e.target.checked)}/>} label="Show only held payments"/>
   {heldOnly&&!review.payments.some(p=>p.status==='HELD')&&<Typography>No held payments in this review.</Typography>}
   {review.payments.filter(p=>!heldOnly||p.status==='HELD').map(p=><Paper key={p.paymentId} variant="outlined" sx={{p:1}}>
    <Typography sx={{overflowWrap:'anywhere'}}>{p.date} · {p.kind} · THB {p.amount} · {p.paymentId}</Typography>
    <Typography variant="body2">{p.journalState} · {p.status}{p.heldReason?' · '+p.heldReason:''}</Typography>
    {p.allocations.map(a=><Typography key={a.allocationId} variant="body2" sx={{overflowWrap:'anywhere'}}>Invoice {a.invoiceId} · Allocation THB {a.amount}</Typography>)}
    {p.sourcePin&&<Typography variant="caption" sx={{overflowWrap:'anywhere'}}>Source evidence pin: {p.sourcePin}</Typography>}
   </Paper>)}
   <Typography variant="subtitle1">Distinct invoice balances (current)</Typography>
   {review.invoices.map(i=><Paper key={i.kind+':'+i.invoiceId} variant="outlined" sx={{p:1}}>
    <Typography sx={{overflowWrap:'anywhere'}}>{i.kind} · {i.basis} · Invoice {i.invoiceId}</Typography>
    <Typography>Invoice THB {i.invoiceAmount} · Selected-period allocation THB {i.periodAllocated}</Typography>
    <Typography variant="body2">Posted / unposted period allocations: {i.postedPeriodAllocated} / {i.unpostedPeriodAllocated}</Typography>
    <Typography variant="body2">Other current approved allocations: {i.otherCurrentApprovedAllocated} · Current approved: {i.currentApprovedAllocated} · Current outstanding: {i.currentOutstanding}</Typography>
    {i.basis==='LEGACY_APPROVED'&&<Typography variant="caption">Legacy receipt allocation evidence only; no DEC-047 recognition or invoice posting authorized.</Typography>}
   </Paper>)}
   <Typography variant="caption" sx={{overflowWrap:'anywhere'}}>Allocation review pin: {review.reviewPin}</Typography>
   {rechecked&&<Alert severity="success">Exact allocation evidence rechecked; bank settlement and financial close remain held.</Alert>}
   <Button disabled={busy} onClick={()=>void exportReport('PAYMENT_ALLOCATIONS')}> Export payment allocation CSV</Button>
   <Button disabled={busy} onClick={()=>void exportReport('AP_AR_CURRENT_BALANCES')}> Export current AP/AR balance CSV</Button>
   {exported&&<Alert severity="success">Exact evidence CSV downloaded; no posting or financial close authorized.</Alert>}
   <Button disabled={busy} onClick={()=>void load(true)}>Recheck exact payment allocations</Button>
  </>}
 </Stack></Paper>;
}
