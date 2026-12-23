import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,FormControlLabel,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import {invoiceCapabilities,pinInvoiceChoice,pinInvoiceValidation,pinInvoiceTax,type InvoiceScope,type InvoiceChoice,type InvoicePort,type InvoiceReview,type InvoiceValidation,type InvoiceTaxInput} from './operational-invoice-workbench';
import {OperationalVatWorkbench} from './OperationalVatWorkbench';
import type {VatPort} from './operational-vat-workbench';
type Props=Readonly<{scope:InvoiceScope;permissions:readonly string[];port:InvoicePort;vatPort?:VatPort}>;
const blankTax=():InvoiceTaxInput=>({documentReference:'',documentDate:'',proposedTaxBase:'',proposedTaxAmount:''});
export function OperationalInvoiceWorkbench(props:Props){
 const gross=invoiceCapabilities(props.permissions,'AP').preview||invoiceCapabilities(props.permissions,'AR').preview;
 return <>{gross&&<Inner key={JSON.stringify([props.scope.companyId,props.scope.projectId,props.scope.userId,[...props.permissions].sort()])} {...props}/>}
 {props.vatPort&&<OperationalVatWorkbench scope={props.scope} permissions={props.permissions} port={props.vatPort}/>}</>;
}
function Inner({scope,permissions,port}:Props){
 const [choice,setChoice]=useState<InvoiceChoice>({invoiceId:'',kind:invoiceCapabilities(permissions,'AP').preview?'AP':'AR',revisionId:''});
 const [review,setReview]=useState<InvoiceReview|null>(null),[pending,setPending]=useState<{review:InvoiceReview;command:InvoiceValidation}|null>(null);
 const [receipt,setReceipt]=useState<Awaited<ReturnType<InvoicePort['validate']>>|null>(null);
 const [reference,setReference]=useState(''),[attested,setAttested]=useState(false);
 const [mode,setMode]=useState<'GROSS'|'TAX'>('GROSS'),[taxInput,setTaxInput]=useState<InvoiceTaxInput>(blankTax);
 const [taxResult,setTaxResult]=useState<Awaited<ReturnType<InvoicePort['tax']>>|null>(null),[taxRechecked,setTaxRechecked]=useState(false);
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
 const mounted=useRef(true),lock=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
 const cap=invoiceCapabilities(permissions,choice.kind),blocked=busy||pending!==null;
 const clear=()=>{setReview(null);setReceipt(null);setReference('');setAttested(false);setMode('GROSS');setTaxInput(blankTax());setTaxResult(null);setTaxRechecked(false);setFailed(false);};
 const update=(patch:Partial<InvoiceChoice>)=>{if(lock.current||pending)return;setChoice(c=>({...c,...patch}));clear();};
 const run=async(work:()=>Promise<void>)=>{if(lock.current)return;lock.current=true;setBusy(true);setFailed(false);try{await work();}catch{if(mounted.current)setFailed(true);}finally{lock.current=false;if(mounted.current)setBusy(false);}};
 const load=()=>{if(blocked||!cap.preview||lock.current)return;clear();void run(async()=>{const r=await port.preview(scope,choice);if(mounted.current)setReview(r);});};
 const send=(r:InvoiceReview,c:InvoiceValidation)=>{if(!cap.validate||lock.current)return;setPending({review:r,command:c});void run(async()=>{const result=await port.validate(scope,r,c);if(mounted.current){setReceipt(result);setPending(null);setReview(null);setAttested(false);setReference('');}});};
 const tax=(recheck:boolean)=>{if(!review||!cap.tax||blocked||lock.current)return;const pin=recheck?taxResult?.reviewPin??null:null;setTaxResult(null);setTaxRechecked(false);void run(async()=>{const result=await port.tax(scope,review,taxInput,pin);if(mounted.current){setTaxResult(result);setTaxRechecked(recheck);}});};
 let valid=false,validation:InvoiceValidation|null=null,taxValid=false;
 try{pinInvoiceChoice(scope,choice);valid=true;}catch{/* Invalid selection. */}
 try{if(review)validation=pinInvoiceValidation(review,reference,attested);}catch{/* Explicit validation not supplied. */}
 try{if(review){pinInvoiceTax(review,taxInput,null);taxValid=true;}}catch{/* Exact declared amounts required. */}
 return <Stack spacing={2}>
  <Typography variant="h6">Invoice accounting validation</Typography>
  <Alert severity="warning">Only independently approved AP or confirmed-issued AR invoices and approved mapping revisions. Gross-only validation posts a journal; separate tax allocation review does not post.</Alert>
  <TextField select label="Invoice kind" value={choice.kind} disabled={blocked} onChange={e=>update({kind:e.target.value as InvoiceChoice['kind']})}>
   {invoiceCapabilities(permissions,'AP').preview&&<MenuItem value="AP">Supplier invoice (AP)</MenuItem>}
   {invoiceCapabilities(permissions,'AR').preview&&<MenuItem value="AR">Confirmed-issued client invoice (AR)</MenuItem>}
  </TextField>
  <TextField label="Invoice ID" value={choice.invoiceId} disabled={blocked} onChange={e=>update({invoiceId:e.target.value})}/>
  <TextField label="Approved invoice rule revision ID" value={choice.revisionId} disabled={blocked} onChange={e=>update({revisionId:e.target.value})}/>
  <Button disabled={blocked||!valid||!cap.preview} variant="contained" onClick={load}>Review exact invoice</Button>
  {failed&&<Alert severity="error">{pending?'Posting outcome not confirmed. Retry the identical retained Accounting validation.':'Review unavailable; no posting confirmed.'}</Alert>}
  {review&&<Paper variant="outlined" sx={{p:2,overflowWrap:'anywhere'}}><Stack spacing={1}>
   <Typography>Invoice total THB {review.total} · Recognition date {review.postingDate}</Typography>
   <Typography>{review.sourceAuthorization} · Period {review.periodId}</Typography>
   <Typography>Debit {review.debitAccountId} / Credit {review.creditAccountId}</Typography>
   <Typography>Tax policy reference: {review.taxPolicyReference}</Typography>
   {review.items.map(i=><Typography key={i.id}>Line {i.lineNo} — THB {i.amount}</Typography>)}
   <Typography variant="body2">Source evidence pin: {review.sourcePin}</Typography>
   {cap.tax&&<TextField select label="Accounting workflow" value={mode} disabled={blocked} onChange={e=>{if(lock.current||pending)return;setMode(e.target.value as typeof mode);setAttested(false);setReference('');setTaxResult(null);setTaxRechecked(false);}}>
    <MenuItem value="GROSS">Gross-only validation and posting</MenuItem><MenuItem value="TAX">Declared VAT allocation review (held)</MenuItem>
   </TextField>}
   {mode==='GROSS'&&cap.validate&&<>
    <TextField label="Accounting evidence reference" value={reference} disabled={blocked} onChange={e=>setReference(e.target.value)}/>
    <FormControlLabel label="I validate that no separate tax journal lines are required under the approved mapping" control={<Checkbox checked={attested} disabled={blocked} onChange={e=>setAttested(e.target.checked)}/>}/>
    {!pending&&<Button disabled={busy||!validation} variant="contained" onClick={()=>{if(validation)send(review,validation);}}>Validate and automatically post invoice</Button>}
   </>}
   {mode==='TAX'&&cap.tax&&<>
    <Alert severity="info">Enter declared tax document amounts. Base plus VAT must equal the invoice total. Tax point, document contents, statutory treatment and posting remain unverified.</Alert>
    {([['documentReference','Tax document reference'],['documentDate','Tax document date (YYYY-MM-DD)'],['proposedTaxBase','Declared tax base (THB)'],['proposedTaxAmount','Declared VAT (THB)']] as const).map(([key,label])=><TextField key={key} label={label} value={taxInput[key]} disabled={blocked} onChange={e=>{if(lock.current)return;setTaxInput(v=>({...v,[key]:e.target.value}));setTaxResult(null);setTaxRechecked(false);}}/>)}
    <Button disabled={blocked||!taxValid} onClick={()=>tax(false)}>Review declared VAT allocation</Button>
    {taxResult&&<><Typography>{taxResult.treatment} · Declared base THB {taxResult.base} · VAT THB {taxResult.tax}</Typography>
     <Typography>Tax review pin: {taxResult.reviewPin}</Typography>
     <Button disabled={blocked} onClick={()=>tax(true)}>Recheck exact VAT evidence</Button>
     {taxRechecked&&<Alert severity="success">Exact VAT evidence rechecked; statutory posting remains held.</Alert>}</>}
   </>}
  </Stack></Paper>}
  {pending&&failed&&<Button disabled={busy} onClick={()=>send(pending.review,pending.command)}>Retry identical invoice validation</Button>}
  {receipt&&<Alert severity="success">{receipt.replayed?'Exact invoice posting replay confirmed':'Protected invoice journal posted'} — THB {receipt.total} · Journal {receipt.journalId}. No separate tax calculation verified.</Alert>}
 </Stack>;
}
