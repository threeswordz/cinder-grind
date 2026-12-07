import {useQuery} from '@tanstack/react-query';
import {Alert,Button,Paper,Stack,Typography} from '@mui/material';
import {clientFinanceApi,paymentApi} from '../api/finance';
import {freshPaymentRead} from './payment-action-context';

type Props={projectId:string;invoiceId:string};

export function SupplierEvidencePanel(props:Props){
 return <InvoiceEvidencePanel {...props} kind="supplier"/>;
}

export function ReceiptEvidencePanel(props:Props){
 return <InvoiceEvidencePanel {...props} kind="client"/>;
}

function InvoiceEvidencePanel({projectId,invoiceId,kind}:Props&{kind:'supplier'|'client'}){
 const read=kind==='supplier'?paymentApi.supplierEvidence:clientFinanceApi.receiptEvidence;
 const label=kind==='supplier'?'Payment':'Receipt allocation';
 const query=useQuery({queryKey:['invoice-allocation-evidence',kind,projectId,invoiceId],queryFn:()=>read(projectId,invoiceId),retry:false,gcTime:0,refetchOnMount:'always',refetchOnWindowFocus:true});
 const data=freshPaymentRead(query,true);
 const unavailable=query.isError||query.isPaused;
 return <Paper variant="outlined" sx={{p:1.5}}><Stack spacing={1}>
  <Typography fontWeight={600}>{kind==='supplier'?'Supplier payment evidence':'Customer receipt allocation evidence'}</Typography>
  <Alert severity="info">Approved allocations and pending reservations are separate. Bank settlement is not verified.</Alert>
  <Button size="small" disabled={query.isFetching} onClick={()=>void query.refetch()}>Refresh {label.toLowerCase()} evidence</Button>
  {!data?<Alert severity={unavailable?'error':'info'}>{unavailable?label+' evidence unavailable.':'Loading current '+label.toLowerCase()+' evidence.'}</Alert>:<>
   <Typography>Invoice THB {data.invoiceAmount}</Typography>
   <Typography>Approved allocated THB {data.approvedAllocated}</Typography>
   <Typography>Pending allocated THB {data.pendingAllocated}</Typography>
   <Typography>Outstanding THB {data.outstandingAmount}</Typography>
   <Typography>Unreserved THB {data.unreservedAmount}</Typography>
   {data.rows.length===0&&<Typography>No recorded allocations.</Typography>}
   {data.rows.map(r=><Typography key={r.allocationId} variant="body2">{r.paymentNumber} · {r.state} · THB {r.allocatedAmount}</Typography>)}
  </>}
 </Stack></Paper>;
}
