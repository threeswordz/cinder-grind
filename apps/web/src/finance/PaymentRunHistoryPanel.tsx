import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Alert,Button,Card,CardContent,MenuItem,Stack,TextField,Typography} from '@mui/material';
import {paymentApi} from '../api/finance';
import {freshPaymentRead} from './payment-action-context';
import {summarizeRecordedPaymentGroup} from './payment-run-history-response';

export function PaymentRunHistoryPanel({projectId,busy,onReview}:{projectId:string;busy:boolean;onReview:(id:string)=>void}){
 const [selected,setSelected]=useState('');
 const [memberState,setMemberState]=useState('ALL');
 const [anchors,setAnchors]=useState<string[]>([]);
 const after=anchors.at(-1);
 const query=useQuery({queryKey:['finance-payment-run-history',projectId,after??''],queryFn:()=>paymentApi.recentRuns(projectId,after),enabled:!!projectId,retry:false,gcTime:0,refetchOnMount:'always',refetchOnWindowFocus:true});
 const candidate=freshPaymentRead(query,!!projectId);
 const data=candidate&&candidate.projectId===projectId&&!candidate.runs.some(r=>r.id===after)?candidate:undefined;
 const unavailable=query.isError||query.isPaused|| (!!candidate&&!data);
 const current=data?.runs.find(r=>r.id===selected);
 const summary=current?summarizeRecordedPaymentGroup(current.members):null;
 const visibleMembers=current?.members.filter(m=>memberState==='ALL'||m.state===memberState)??[];
 return <Card variant="outlined"><CardContent><Stack spacing={1}>
  <Typography variant="h6">Recent payment submission groups</Typography>
  <Typography variant="body2" color="text.secondary">Recorded submission groups with current individual payment states. Not bank transfer or settlement evidence.</Typography>
  <Button disabled={busy||query.isFetching} onClick={()=>void query.refetch()}>Refresh submission history</Button>
  {!data?<Alert severity={unavailable?'error':'info'}>{unavailable?'Submission history unavailable. Refresh to recheck access and evidence.':'Loading current submission history.'}</Alert>:null}
  <Stack direction="row" spacing={1}>
   <Button disabled={busy||query.isFetching||!anchors.length} onClick={()=>{setSelected('');setAnchors(old=>old.slice(0,-1));}}>Newer groups</Button>
   <Typography>Page {anchors.length+1}</Typography>
   <Button disabled={busy||!data?.hasMore||!data.runs.length} onClick={()=>{const last=data?.runs.at(-1);if(last){setSelected('');setAnchors(old=>[...old,last.id]);}}}>Older groups</Button>
   {anchors.length>0?<Button disabled={busy} onClick={()=>{setSelected('');setAnchors([]);}}>Latest groups</Button>:null}
  </Stack>
  {data&&data.runs.length===0?<Typography>{after?'No older recorded submission groups.':'No recorded submission groups in this Project.'}</Typography>:null}
  {data&&data.runs.length>0?<TextField select label="Recorded submission group" value={current?.id??''} disabled={busy} onChange={e=>{setSelected(e.target.value);setMemberState('ALL');}}>
   <MenuItem value="">Select group</MenuItem>
   {data.runs.map(r=><MenuItem key={r.id} value={r.id}>{r.submittedAt.slice(0,19).replace('T',' ')} UTC · {r.workflowCode} · {r.members.length} payments</MenuItem>)}
  </TextField>:null}
  {current&&!summary?<Alert severity="error">Recorded group totals unavailable.</Alert>:null}
  {summary?<Stack spacing={0.5}>
   <Typography fontWeight={600}>Recorded group total: THB {summary.amount} · {summary.count} payments</Typography>
   {summary.states.filter(s=>s.count>0).map(s=><Typography key={s.state} variant="body2">{s.state}: {s.count} · THB {s.amount}</Typography>)}
   <Typography variant="caption" color="text.secondary">Amounts by current payment state; not bank settlement or transfer totals.</Typography>
   <TextField select label="Payment state" value={memberState} disabled={busy} onChange={e=>setMemberState(e.target.value)}>
    <MenuItem value="ALL">All payment states</MenuItem>
    {summary.states.map(s=><MenuItem key={s.state} value={s.state}>{s.state}</MenuItem>)}
   </TextField>
   {visibleMembers.length===0?<Typography>No payments in this state.</Typography>:null}
  </Stack>:null}
  {summary&&visibleMembers.map(m=><Stack key={m.paymentId} direction="row" alignItems="center" spacing={1}>
   <Typography>{m.paymentNumber} · THB {m.amount} · {m.state}</Typography>
   <Button disabled={busy||!data} onClick={()=>{if(data&&!busy)onReview(m.paymentId);}}>Open recorded payment</Button>
  </Stack>)}
 </Stack></CardContent></Card>;
}
