import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Alert,Button,Card,CardContent,MenuItem,Stack,TextField,Typography} from '@mui/material';
import {paymentApi} from '../api/finance';

export function PaymentRunHistoryPanel({projectId,busy,onReview}:{projectId:string;busy:boolean;onReview:(id:string)=>void}){
 const [selected,setSelected]=useState('');
 const query=useQuery({queryKey:['finance-payment-run-history',projectId],queryFn:()=>paymentApi.recentRuns(projectId),enabled:!!projectId,retry:false,gcTime:0,refetchOnMount:'always',refetchOnWindowFocus:true});
 const fresh=query.isSuccess&&!query.isFetching&&query.data.data.projectId===projectId;
 const data=fresh?query.data?.data:undefined;
 const current=data?.runs.find(r=>r.id===selected);
 return <Card variant="outlined"><CardContent><Stack spacing={1}>
  <Typography variant="h6">Recent payment submission groups</Typography>
  <Typography variant="body2" color="text.secondary">Recorded submission groups with current individual payment states. Not bank transfer or settlement evidence.</Typography>
  <Button disabled={busy||query.isFetching} onClick={()=>void query.refetch()}>Refresh submission history</Button>
  {!fresh?<Alert severity={query.isError?'error':'info'}>{query.isError?'Submission history unavailable. Refresh to recheck access and evidence.':'Loading current submission history.'}</Alert>:null}
  {data&&data.hasMore?<Alert severity="info">Showing the latest 20 submission groups only.</Alert>:null}
  {data&&data.runs.length===0?<Typography>No recorded submission groups in this Project.</Typography>:null}
  {data&&data.runs.length>0?<TextField select label="Recorded submission group" value={current?.id??''} disabled={busy} onChange={e=>setSelected(e.target.value)}>
   <MenuItem value="">Select group</MenuItem>
   {data.runs.map(r=><MenuItem key={r.id} value={r.id}>{r.submittedAt.slice(0,19).replace('T',' ')} UTC · {r.workflowCode} · {r.members.length} payments</MenuItem>)}
  </TextField>:null}
  {current?.members.map(m=><Stack key={m.paymentId} direction="row" alignItems="center" spacing={1}>
   <Typography>{m.paymentNumber} · THB {m.amount} · {m.state}</Typography>
   <Button disabled={busy||!fresh} onClick={()=>{if(fresh&&!busy)onReview(m.paymentId);}}>Open recorded payment</Button>
  </Stack>)}
 </Stack></CardContent></Card>;
}
