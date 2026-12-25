import {useEffect,useRef,useState} from 'react';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import {paymentCapabilities,pinPaymentChoices,type PaymentScope,type PaymentChoice,type PaymentPort,type PaymentReview} from './operational-payment-workbench';
type Props=Readonly<{scope:PaymentScope;permissions:readonly string[];port:PaymentPort}>;
const blank=():PaymentChoice=>({paymentId:'',direction:'OUTBOUND'});
export function OperationalPaymentWorkbench(props:Props){
 if(!paymentCapabilities(props.permissions).preview)return null;
 return <Inner key={JSON.stringify([props.scope.companyId,props.scope.projectId,props.scope.userId,[...props.permissions].sort()])} {...props}/>;
}
function Inner({scope,permissions,port}:Props){
 const capability=paymentCapabilities(permissions);
 const [choices,setChoices]=useState<PaymentChoice[]>([blank()]),[review,setReview]=useState<PaymentReview|null>(null);
 const [pending,setPending]=useState<PaymentReview|null>(null),[receipt,setReceipt]=useState<Awaited<ReturnType<PaymentPort['post']>>|null>(null);
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
 const mounted=useRef(true),lock=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
 const blocked=busy||pending!==null;
 function update(i:number,patch:Partial<PaymentChoice>){if(lock.current||pending)return;setChoices(c=>c.map((v,j)=>i===j?{...v,...patch}:v));setReview(null);setReceipt(null);setFailed(false);}
 const run=async(work:()=>Promise<void>)=>{if(lock.current)return;lock.current=true;setBusy(true);setFailed(false);try{await work();}catch{if(mounted.current)setFailed(true);}finally{lock.current=false;if(mounted.current)setBusy(false);}};
 const load=()=>{if(blocked||lock.current)return;setReview(null);setReceipt(null);void run(async()=>{const result=await port.preview(scope,choices);if(mounted.current)setReview(result);});};
 const send=(r:PaymentReview)=>{if(!capability.post||lock.current)return;setPending(r);void run(async()=>{const result=await port.post(scope,r);if(mounted.current){setReceipt(result);setPending(null);setReview(null);setChoices([blank()]);}});};
 let valid=false;try{pinPaymentChoices(scope,choices);valid=true;}catch{/* Invalid selection. */}
 return <Stack spacing={2}>
  <Typography variant="h6">Approved payment journal review</Typography>
  <Alert severity="warning">Only protected approved-payment events. Posting does not verify bank settlement or authorize invoice recognition.</Alert>
  {choices.map((c,i)=><Paper variant="outlined" key={i} sx={{p:2}}><Stack spacing={1}>
   <TextField label={'Payment ID '+(i+1)} value={c.paymentId} disabled={blocked} onChange={e=>update(i,{paymentId:e.target.value})}/>
   <TextField select label={'Direction '+(i+1)} value={c.direction} disabled={blocked} onChange={e=>update(i,{direction:e.target.value as PaymentChoice['direction']})}>
    <MenuItem value="OUTBOUND">Outbound payment</MenuItem><MenuItem value="INBOUND">Inbound receipt</MenuItem>
   </TextField>
   {choices.length>1&&<Button disabled={blocked} onClick={()=>{if(lock.current||pending)return;setChoices(v=>v.filter((_,j)=>i!==j));setReview(null);setReceipt(null);}}>Remove payment</Button>}
  </Stack></Paper>)}
  <Button disabled={blocked||choices.length>=20} onClick={()=>{if(lock.current||pending)return;setChoices(v=>[...v,blank()]);setReview(null);setReceipt(null);}}>Add payment</Button>
  <Button disabled={blocked||!valid} variant="contained" onClick={load}>Preview approved payment journal</Button>
  {failed&&<Alert severity="error">{pending?'Posting outcome not confirmed. Retry the identical retained command.':'Preview unavailable; no posting confirmed.'}</Alert>}
  {review&&<Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
   <Typography>Reviewed {review.members.length} payment(s); balanced THB {review.total}</Typography>
   {review.members.map(m=><Paper key={m.paymentId} variant="outlined" sx={{p:1,overflowWrap:'anywhere'}}>
    <Typography>{m.direction} {m.paymentId} · THB {m.amount} · {m.postingDate}</Typography>
    <Typography>Debit {m.debitAccountId} / Credit {m.creditAccountId}</Typography>
    <Typography>Rule revision {m.ruleRevisionId} · Period {m.periodId}</Typography>
    {m.balances.map(b=><Typography key={b.invoiceId}>Invoice {b.invoiceId} — allocated THB {b.selected}; outstanding THB {b.outstanding}</Typography>)}
   </Paper>)}
   <Typography sx={{overflowWrap:'anywhere'}}>Review pin: {review.reviewPin}</Typography>
   {capability.post&&!pending&&<Button disabled={busy} variant="contained" onClick={()=>send(review)}>{review.batch?'Post exact atomic batch':'Post exact reviewed journal'}</Button>}
  </Stack></Paper>}
  {pending&&failed&&<Button disabled={busy} onClick={()=>send(pending)}>Retry identical posting command</Button>}
  {receipt&&<Paper variant="outlined" sx={{p:2}}><Stack spacing={1}><Alert severity="success">{receipt.replay?'Exact posting replay confirmed':'Protected posting confirmed'} — {receipt.journalIds.length} sealed journal(s). Bank settlement remains unverified.</Alert><Typography variant="subtitle2">Posted journal references</Typography>{receipt.journalIds.map(id=><Typography key={id} variant="body2" sx={{overflowWrap:'anywhere'}}>{id}</Typography>)}</Stack></Paper>}
 </Stack>;
}
