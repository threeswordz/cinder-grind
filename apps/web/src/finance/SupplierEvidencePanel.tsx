import {useQuery} from '@tanstack/react-query';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import {useState} from 'react';
import {filterInvoiceAllocations,isAllocationEvidenceFilter,type AllocationEvidenceFilter} from './invoice-allocation-filter';
import {clientFinanceApi,paymentApi} from '../api/finance';
import {freshPaymentRead} from './payment-action-context';
import {summarizeAllocationEvidence} from './invoice-allocation-subtotals';
import {reconcileInvoiceAllocationBalance,type InvoiceBalanceRead} from './supplier-evidence-response';

type Props={projectId:string;invoiceId:string;balance:InvoiceBalanceRead;onRefreshBalance:()=>Promise<unknown>};

export function SupplierEvidencePanel(props:Props){
 return <InvoiceEvidencePanel {...props} kind="supplier"/>;
}

export function ReceiptEvidencePanel(props:Props){
 return <InvoiceEvidencePanel {...props} kind="client"/>;
}

function InvoiceEvidencePanel({projectId,invoiceId,kind,balance,onRefreshBalance}:Props&{kind:'supplier'|'client'}){
 const read=kind==='supplier'?paymentApi.supplierEvidence:clientFinanceApi.receiptEvidence;
 const label=kind==='supplier'?'Payment':'Receipt allocation';
 const query=useQuery({queryKey:['invoice-allocation-evidence',kind,projectId,invoiceId],queryFn:()=>read(projectId,invoiceId),retry:false,gcTime:0,refetchOnMount:'always',refetchOnWindowFocus:true});
 const current=freshPaymentRead(query,true);
 const mismatch=!!current&&!reconcileInvoiceAllocationBalance(projectId,balance,current);
 const data=mismatch?undefined:current;
 const [filter,setFilter]=useState<AllocationEvidenceFilter>('all');
 const [search,setSearch]=useState('');
 const visibleRows=data?filterInvoiceAllocations(data.rows,filter,search):[];
 const selectedSubtotals=data?summarizeAllocationEvidence(visibleRows):null;
 const unavailable=query.isError||query.isPaused;
 return <Paper variant="outlined" sx={{p:1.5}}><Stack spacing={1}>
  <Typography fontWeight={600}>{kind==='supplier'?'Supplier payment evidence':'Customer receipt allocation evidence'}</Typography>
  <Alert severity="info">Approved allocations and pending reservations are separate. Bank settlement is not verified.</Alert>
  <Button size="small" disabled={query.isFetching} onClick={()=>void query.refetch()}>Refresh {label.toLowerCase()} evidence</Button>
  {mismatch?<Alert severity="warning">Invoice balance and allocation evidence differ. Allocation details withheld. <Button onClick={()=>void Promise.all([onRefreshBalance(),query.refetch()])}>Refresh invoice and allocation evidence</Button></Alert>:!data?<Alert severity={unavailable?'error':'info'}>{unavailable?label+' evidence unavailable.':'Loading current '+label.toLowerCase()+' evidence.'}</Alert>:<>
   <Typography variant="caption" color="text.secondary">Approved amounts agree with the current invoice balance. Bank settlement is not verified.</Typography>
   <Typography>Invoice THB {data.invoiceAmount}</Typography>
   <Typography>Approved allocated THB {data.approvedAllocated}</Typography>
   <Typography>Pending allocated THB {data.pendingAllocated}</Typography>
   <Typography>Outstanding THB {data.outstandingAmount}</Typography>
   <Typography>Unreserved THB {data.unreservedAmount}</Typography>
   <Stack direction={{xs:'column',sm:'row'}} spacing={1}>
    <TextField select size="small" label="Allocation status" value={filter} onChange={e=>{if(isAllocationEvidenceFilter(e.target.value))setFilter(e.target.value);}} sx={{minWidth:180}}>
     <MenuItem value="all">All allocations</MenuItem>
     <MenuItem value="approved">Approved allocations</MenuItem>
     <MenuItem value="pending">Pending reservations</MenuItem>
     <MenuItem value="historical">Rejected or cancelled</MenuItem>
    </TextField>
    <TextField size="small" label="Search payment number" value={search} onChange={e=>setSearch(e.target.value)}/>
   </Stack>
   <Typography variant="caption" color="text.secondary">Showing {visibleRows.length} of {data.rows.length} allocations. Invoice balances above include all applicable allocations.</Typography>
   {data.rows.length===0?<Typography>No recorded allocations.</Typography>:visibleRows.length===0?<Typography>No allocations match the filters.</Typography>:null}
   {selectedSubtotals===null?<Alert severity="warning">Selected allocation subtotals unavailable.</Alert>:selectedSubtotals.length>0?<Stack spacing={0.5} sx={{border:1,borderColor:'divider',p:1}}>
    <Typography fontWeight={600}>Selected allocation evidence by state</Typography>
    <Typography variant="caption" color="text.secondary">Filtered allocation amounts only; rejected and cancelled history does not reduce the invoice balance. Counts refer to selected rows and distinct payments.</Typography>
    {selectedSubtotals.map(s=><Typography key={s.state} variant="body2">{s.state} · {s.allocationCount} allocations · {s.paymentCount} payments · THB {s.amount}</Typography>)}
   </Stack>:null}
   {visibleRows.map(r=><Typography key={r.allocationId} variant="body2">{r.paymentNumber} · {r.state} · THB {r.allocatedAmount}</Typography>)}
  </>}
 </Stack></Paper>;
}
