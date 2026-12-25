import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,FormControlLabel,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import type {CloseScope,CloseReview} from './operational-close-workbench';
import {fetchAccountingReport,downloadAccountingReport} from './operational-accounting-report';
import {pinBankCommand,type BankPort,type BankReview} from './operational-bank-workbench';
export function OperationalBankWorkbench({scope,close,port}:{scope:CloseScope;close:CloseReview;port:BankPort}){
 const [projectId,setProject]=useState(close.projectReviews[0]?.projectId??''),[statementReference,setStatement]=useState(''),[declaredAccountReference,setAccount]=useState('');
 const [openingSatang,setOpening]=useState(''),[closingSatang,setClosing]=useState(''),[bankCsv,setCsv]=useState('id,date,direction,satang,reference');
 const [paymentIds,setPayments]=useState<string[]>([]),[review,setReview]=useState<BankReview|null>(null),[available,setAvailable]=useState<BankReview['payments']>([]);
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false),[rechecked,setRechecked]=useState(false);
 const [exported,setExported]=useState(false);
 const lock=useRef(false),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 const change=(fn:()=>void)=>{if(lock.current)return;fn();setReview(null);setRechecked(false);setFailed(false);setExported(false);};
 const load=async(recheck:boolean)=>{
  if(lock.current)return;lock.current=true;setBusy(true);setFailed(false);setRechecked(false);setExported(false);
  try{
   const cmd=pinBankCommand(scope,close,{projectId,statementReference,declaredAccountReference,openingSatang,closingSatang,bankCsv,paymentIds,expectedReviewPin:recheck?review?.reviewPin??null:null});
   setReview(null);
   const result=await port(scope,close,cmd);
   if(mounted.current){setAvailable(result.payments);setReview(result);setRechecked(recheck);}
  }catch{if(mounted.current){setReview(null);setAvailable([]);setPayments([]);setFailed(true);}}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 const exportReport=async()=>{
  if(lock.current||!review)return;lock.current=true;setBusy(true);setFailed(false);setExported(false);
  try{
   const cmd=pinBankCommand(scope,close,{projectId,statementReference,declaredAccountReference,openingSatang,closingSatang,bankCsv,paymentIds,expectedReviewPin:review.reviewPin});
   const file=await fetchAccountingReport(cmd,'BANK_CANDIDATES');
   if(mounted.current){downloadAccountingReport(file);setExported(true);}
  }catch{if(mounted.current){setReview(null);setAvailable([]);setPayments([]);setRechecked(false);setFailed(true);}}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 if(!close.projectReviews.length)return <Alert severity="info">No approved-payment Project handoff in this period. Bank-only evidence and Company-wide bank allocation remain held.</Alert>;
 return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}>
  <Typography variant="h6">Monthly bank statement candidate review</Typography>
  <Alert severity="warning">Preparation only. The declared account reference is not a verified bank-account assignment. Exact candidates are not matched or cleared transactions; independent reconciliation acceptance, settlement and financial close remain held.</Alert>
  <TextField select label="Bank review Project" value={projectId} disabled={busy} onChange={e=>change(()=>{setProject(e.target.value);setAvailable([]);setPayments([]);})}>
   {close.projectReviews.map(p=><MenuItem key={p.projectId} value={p.projectId}>{p.projectId}</MenuItem>)}
  </TextField>
  <Typography>{close.scope.from} – {close.scope.through} · THB</Typography>
  <TextField label="Statement reference" value={statementReference} disabled={busy} onChange={e=>change(()=>setStatement(e.target.value))}/>
  <TextField label="Declared bank account reference" value={declaredAccountReference} disabled={busy} onChange={e=>change(()=>setAccount(e.target.value))}/>
  <TextField label="Opening balance (satang)" value={openingSatang} disabled={busy} onChange={e=>change(()=>setOpening(e.target.value))}/>
  <TextField label="Closing balance (satang)" value={closingSatang} disabled={busy} onChange={e=>change(()=>setClosing(e.target.value))}/>
  <TextField multiline minRows={4} label="Normalized statement CSV" value={bankCsv} disabled={busy} onChange={e=>change(()=>setCsv(e.target.value))}
   helperText="Columns: id,date,direction,satang,reference. YYYY-MM-DD; INBOUND or OUTBOUND; positive integer satang. No bank-specific conversion."/>
  {available.length>0&&<Stack spacing={1}><Typography variant="subtitle1">Explicitly select payment candidates</Typography>
   <Typography variant="body2">Unselected payments remain part of the Project census and can prevent an ambiguous match.</Typography>
   {available.map(p=><FormControlLabel key={p.paymentId} control={<Checkbox checked={paymentIds.includes(p.paymentId)} disabled={busy} onChange={e=>change(()=>setPayments(ids=>e.target.checked?[...ids,p.paymentId]:ids.filter(id=>id!==p.paymentId)))}/>}
    label={p.paymentId+' · '+p.date+' · '+p.direction+' · '+p.satang+' satang · '+(p.reference??'Missing reference')+' · '+p.state}/>)}
  </Stack>}
  <Button disabled={busy||!projectId||!statementReference||!declaredAccountReference||!openingSatang||!closingSatang} onClick={()=>void load(false)}>Review bank candidates</Button>
  {failed&&<Alert severity="error">Bank review unavailable, invalid or changed. Reload period evidence and prepare fresh statement evidence.</Alert>}
  {review&&<Stack spacing={1}>
   <Typography>Statement rows: {review.totals.statement.count} · Project approved payments: {review.totals.project.count} · Selected: {review.totals.selected.count} · Unselected: {review.totals.unselected.count}</Typography>
   <Typography>Exact candidates: {review.matches.length} · Unresolved statement rows: {review.bankUnresolved.length} · Unresolved selected payments: {review.paymentUnresolved.length}</Typography>
   {Object.entries(review.totals).map(([k,t])=><Typography key={k} variant="body2">{k} — Inflow / outflow / net (satang): {t.inflowSatang} / {t.outflowSatang} / {t.netSatang}</Typography>)}
   {review.matches.map(m=><Typography key={m.bankId} sx={{overflowWrap:'anywhere'}}>Candidate {m.bankId} → {m.paymentId}</Typography>)}
   {review.bankUnresolved.map(e=><Typography key={e.bankId}>Statement {e.bankId}: {e.reason}</Typography>)}
   {review.paymentUnresolved.map(e=><Typography key={e.paymentId} sx={{overflowWrap:'anywhere'}}>Payment {e.paymentId}: {e.reason}</Typography>)}
   <Typography variant="caption" sx={{overflowWrap:'anywhere'}}>Statement pin: {review.statementPin}</Typography>
   <Typography variant="caption" sx={{overflowWrap:'anywhere'}}>Candidate review pin: {review.reviewPin}</Typography>
   {rechecked&&<Alert severity="success">Exact bank candidate evidence rechecked; reconciliation remains held.</Alert>}
   <Button disabled={busy} onClick={()=>void exportReport()}>Export bank candidate reconciliation CSV</Button>
   {exported&&<Alert severity="success">Exact bank evidence CSV downloaded; actual bank reconciliation remains held.</Alert>}
   <Button disabled={busy} onClick={()=>void load(true)}>Recheck exact bank candidates</Button>
  </Stack>}
 </Stack></Paper>;
}
