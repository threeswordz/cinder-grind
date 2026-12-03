import {useQuery} from '@tanstack/react-query';
import {Alert,Button,Paper,Stack,Typography} from '@mui/material';
import {paymentApi} from '../api/finance';
export function SupplierEvidencePanel({projectId,invoiceId}:{projectId:string;invoiceId:string}){
 const query=useQuery({queryKey:['supplier-payment-evidence',projectId,invoiceId],queryFn:()=>paymentApi.supplierEvidence(projectId,invoiceId),retry:false,gcTime:0,refetchOnMount:'always',refetchOnWindowFocus:true});
 const data=query.isSuccess&&!query.isFetching?query.data.data:undefined;
 return <Paper variant="outlined" sx={{p:1.5}}><Stack spacing={1}>
  <Typography fontWeight={600}>Supplier payment evidence</Typography>
  <Alert severity="info">Approved allocations and pending reservations are separate. Bank settlement is not verified.</Alert>
  <Button size="small" disabled={query.isFetching} onClick={()=>void query.refetch()}>Refresh payment evidence</Button>
  {!data?<Alert severity={query.isError?'error':'info'}>{query.isError?'Payment evidence unavailable.':'Loading current payment evidence.'}</Alert>:<>
   <Typography>Invoice THB {data.invoiceAmount}</Typography>
   <Typography>Approved allocated THB {data.approvedAllocated}</Typography>
   <Typography>Pending allocated THB {data.pendingAllocated}</Typography>
   <Typography>Outstanding THB {data.outstandingAmount}</Typography>
   <Typography>Unreserved THB {data.unreservedAmount}</Typography>
   {data.rows.map(r=><Typography key={r.allocationId} variant="body2">{r.paymentNumber} · {r.state} · THB {r.allocatedAmount}</Typography>)}
  </>}
 </Stack></Paper>;
}
