import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,FormControlLabel,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import {pinInvoiceChoice,type InvoiceChoice,type InvoiceScope} from './operational-invoice-workbench';
import {vatCapabilities,pinVatEvidence,pinVatRule,pinVatValidation,type VatRuleInput,type VatEvidence,type VatPort} from './operational-vat-workbench';
type Props=Readonly<{scope:InvoiceScope;permissions:readonly string[];port:VatPort}>;
const blankRule=():VatRuleInput=>({revisionId:'',kind:'AP',ruleCode:'',version:'',effectiveFrom:'',effectiveThrough:'',dateBasis:'INVOICE_DATE',eventTimezone:'',debitAccountId:'',creditAccountId:'',taxAccountId:'',taxPolicyReference:''});
const blankEvidence=():VatEvidence=>({documentReference:'',documentDate:'',base:'',tax:''});
const valid=(fn:()=>unknown)=>{try{fn();return true;}catch{return false;}};
export function OperationalVatWorkbench(props:Props){
 const c=vatCapabilities(props.permissions,'AP'),a=vatCapabilities(props.permissions,'AR');
 if(!c.prepare&&!c.review&&!c.preview&&!a.preview)return null;
 return <Inner key={JSON.stringify([props.scope.companyId,props.scope.projectId,props.scope.userId,[...props.permissions].sort()])} {...props}/>;
}
function Inner({scope,permissions,port}:Props){
 const [draft,setDraft]=useState(blankRule),[ruleId,setRuleId]=useState(''),[rule,setRule]=useState<Awaited<ReturnType<VatPort['reviewRule']>>|null>(null);
 const [approvalRef,setApprovalRef]=useState('');
 const [choice,setChoice]=useState<InvoiceChoice>({kind:vatCapabilities(permissions,'AP').preview?'AP':'AR',invoiceId:'',revisionId:''});
 const [evidence,setEvidence]=useState(blankEvidence),[review,setReview]=useState<Awaited<ReturnType<VatPort['preview']>>|null>(null);
 const [reference,setReference]=useState(''),[attested,setAttested]=useState(false),[pending,setPending]=useState<{review:Awaited<ReturnType<VatPort['preview']>>;command:ReturnType<typeof pinVatValidation>}|null>(null);
 const [receipt,setReceipt]=useState<Awaited<ReturnType<VatPort['post']>>|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const lock=useRef(false),mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
 const caps=vatCapabilities(permissions,choice.kind),ruleCaps=vatCapabilities(permissions,draft.kind),blocked=busy||pending!==null;
 const run=async(errorText:string,work:()=>Promise<void>)=>{if(lock.current)return;lock.current=true;setBusy(true);setError('');try{await work();}catch{if(mounted.current)setError(errorText);}finally{lock.current=false;if(mounted.current)setBusy(false);}};
 const changeRule=(patch:Partial<VatRuleInput>)=>{if(lock.current||pending)return;setDraft(v=>({...v,...patch}));setRule(null);setApprovalRef('');setError('');};
 const clearReview=()=>{setReview(null);setReceipt(null);setReference('');setAttested(false);setError('');};
 const editChoice=(patch:Partial<InvoiceChoice>)=>{if(lock.current||pending)return;setChoice(c=>({...c,...patch}));clearReview();};
 const editEvidence=(patch:Partial<VatEvidence>)=>{if(lock.current||pending)return;setEvidence(e=>({...e,...patch}));clearReview();};
 const loadRule=()=>{setRule(null);setApprovalRef('');void run('VAT mapping review unavailable.',async()=>{const r=await port.reviewRule(scope,ruleId);if(mounted.current)setRule(r);});};
 const load=()=>{clearReview();void run('VAT invoice review unavailable. No journal confirmed.',async()=>{const r=await port.preview(scope,choice,evidence);if(mounted.current)setReview(r);});};
 const send=(r:NonNullable<typeof review>,c:ReturnType<typeof pinVatValidation>)=>{if(lock.current||!caps.post)return;setPending({review:r,command:c});void run('VAT posting outcome not confirmed. Retry the identical retained validation.',async()=>{const result=await port.post(scope,r,c);if(mounted.current){setReceipt(result);setPending(null);setReview(null);setReference('');setAttested(false);}});};
 const ready=review&&valid(()=>pinVatValidation(review,reference,attested));
 return <Paper variant="outlined" sx={{p:2,overflowWrap:'anywhere'}}><Stack spacing={2}>
  <Typography variant="h6">Declared VAT configuration and posting</Typography>
  <Alert severity="warning">Use only independently approved mapping and explicit declared document amounts. No tax rate, tax point, external document or filing is verified. AR recognition remains on confirmed issuance.</Alert>
  {ruleCaps.prepare&&<>
   <Typography variant="subtitle1">Prepare a VAT invoice rule revision</Typography>
   <TextField select label="VAT rule kind" value={draft.kind} disabled={blocked} onChange={e=>{const kind=e.target.value as VatRuleInput['kind'];changeRule({kind,dateBasis:kind==='AP'?'INVOICE_DATE':'ISSUANCE_DATE',eventTimezone:''});}}><MenuItem value="AP">AP input VAT</MenuItem><MenuItem value="AR">AR output VAT</MenuItem></TextField>
   {([['revisionId','VAT rule revision ID'],['ruleCode','VAT rule code'],['version','VAT rule version'],['effectiveFrom','VAT effective from'],['effectiveThrough','VAT effective through']] as const).map(([k,l])=><TextField key={k} label={l} value={draft[k]} disabled={blocked} onChange={e=>changeRule({[k]:e.target.value})}/>)}
   <Button disabled={blocked} onClick={()=>changeRule({revisionId:crypto.randomUUID()})}>Generate VAT revision ID</Button>
   <TextField select label="VAT recognition basis" value={draft.dateBasis} disabled={blocked} onChange={e=>changeRule({dateBasis:e.target.value as VatRuleInput['dateBasis'],eventTimezone:''})}>
    {draft.kind==='AP'? [<MenuItem key="invoice" value="INVOICE_DATE">Invoice date</MenuItem>,<MenuItem key="approval" value="APPROVAL_DATE">Independent approval date</MenuItem>]:<MenuItem value="ISSUANCE_DATE">Confirmed issuance date</MenuItem>}
   </TextField>
   {draft.dateBasis!=='INVOICE_DATE'&&<TextField label="VAT event timezone" value={draft.eventTimezone} disabled={blocked} onChange={e=>changeRule({eventTimezone:e.target.value})}/>}
   {([['debitAccountId','VAT rule debit account ID'],['creditAccountId','VAT rule credit account ID'],['taxAccountId','VAT allocation account ID'],['taxPolicyReference','VAT approved policy reference']] as const).map(([k,l])=><TextField key={k} label={l} value={draft[k]} disabled={blocked} onChange={e=>changeRule({[k]:e.target.value})}/>)}
   <Button disabled={blocked||!valid(()=>pinVatRule(draft))} onClick={()=>void run('VAT rule preparation not confirmed. Review the same revision ID before retrying.',async()=>{const r=await port.prepare(scope,draft);if(mounted.current){setRule(r);setRuleId(r.proposal.revisionId);setApprovalRef('');}})}>Prepare VAT rule</Button>
  </>}
  {ruleCaps.review&&<><Typography variant="subtitle1">Review immutable VAT rule</Typography>
   <TextField label="Review VAT revision ID" value={ruleId} disabled={blocked} onChange={e=>{if(lock.current)return;setRuleId(e.target.value);setRule(null);setApprovalRef('');setError('');}}/>
   <Button disabled={blocked||!ruleId} onClick={loadRule}>Review VAT rule</Button></>}
  {rule&&<Stack spacing={1}><Typography>VAT rule {rule.state}: {rule.proposal.ruleCode} v{rule.proposal.version}</Typography>
   <Typography>{rule.proposal.kind} · {rule.proposal.dateBasis} · {rule.proposal.eventTimezone??'Date-only'} · {rule.proposal.effectiveFrom} to {rule.proposal.effectiveThrough}</Typography>
   <Typography>Debit {rule.proposal.debitAccountId} · Credit {rule.proposal.creditAccountId} · {rule.proposal.vatAllocation.treatment} {rule.proposal.vatAllocation.accountId}</Typography>
   <Typography>Policy reference: {rule.proposal.taxPolicyReference}</Typography><Typography>Proposal pin: {rule.proposalPin}</Typography><Typography>Prepared by: {rule.preparedByUserId}</Typography>
   {rule.state==='APPROVED'&&<Typography>Approved by: {rule.approvedByUserId} · {rule.approvalReference}</Typography>}
   {rule.state==='PREPARED'&&ruleCaps.approve&&rule.preparedByUserId!==scope.userId&&<>
    <TextField label="VAT independent approval reference" value={approvalRef} disabled={blocked} onChange={e=>setApprovalRef(e.target.value)}/>
    <Button disabled={blocked||!approvalRef.trim()} onClick={()=>void run('VAT approval not confirmed; review the exact revision again.',async()=>{const r=await port.approve(scope,rule,approvalRef);if(mounted.current)setRule(r);})}>Approve exact VAT rule</Button></>}
  </Stack>}
  {(vatCapabilities(permissions,'AP').preview||vatCapabilities(permissions,'AR').preview)&&<>
   <Typography variant="subtitle1">Validate declared VAT invoice</Typography>
   <TextField select label="VAT invoice kind" value={choice.kind} disabled={blocked} onChange={e=>editChoice({kind:e.target.value as InvoiceChoice['kind']})}>
    {vatCapabilities(permissions,'AP').preview&&<MenuItem value="AP">AP input VAT</MenuItem>}{vatCapabilities(permissions,'AR').preview&&<MenuItem value="AR">AR output VAT</MenuItem>}
   </TextField>
   <TextField label="VAT invoice ID" value={choice.invoiceId} disabled={blocked} onChange={e=>editChoice({invoiceId:e.target.value})}/>
   <TextField label="Approved VAT revision ID" value={choice.revisionId} disabled={blocked} onChange={e=>editChoice({revisionId:e.target.value})}/>
   {([['documentReference','VAT document reference'],['documentDate','VAT document date'],['base','VAT declared base (THB)'],['tax','VAT declared tax (THB)']] as const).map(([k,l])=><TextField key={k} label={l} value={evidence[k]} disabled={blocked} onChange={e=>editEvidence({[k]:e.target.value})}/>)}
   <Button disabled={blocked||!caps.preview||!valid(()=>{pinInvoiceChoice(scope,choice);pinVatEvidence(evidence);})} onClick={load}>Review declared VAT invoice</Button>
   {review&&<Stack spacing={1}><Typography>VAT invoice total THB {review.invoice.total} · Recognition date {review.invoice.postingDate}</Typography>
    <Typography>{review.invoice.sourceAuthorization} · Period {review.invoice.periodId} · {review.invoice.taxPolicyReference}</Typography>
    {review.lines.map(l=><Typography key={l.accountId}>{l.side} {l.accountId} — THB {l.amount}</Typography>)}
    <Typography>VAT review pin: {review.taxReviewPin}</Typography>
    {caps.post&&<><TextField label="VAT accounting evidence reference" value={reference} disabled={blocked} onChange={e=>setReference(e.target.value)}/>
     <FormControlLabel label="I validate the exact declared VAT allocation and approved mapping" control={<Checkbox checked={attested} disabled={blocked} onChange={e=>setAttested(e.target.checked)}/>}/>
     {!pending&&<Button disabled={busy||!ready} variant="contained" onClick={()=>{if(ready&&review)send(review,pinVatValidation(review,reference,attested));}}>Validate and post declared VAT invoice</Button>}</>}
   </Stack>}
   {pending&&error&&<Button disabled={busy} onClick={()=>send(pending.review,pending.command)}>Retry identical VAT validation</Button>}
   {receipt&&<Alert severity="success">{receipt.replayed?'Exact VAT posting replay confirmed':'Protected VAT invoice journal posted'} — THB {receipt.total} · Journal {receipt.journalId}. No statutory calculation or document verification.</Alert>}
  </>}
  {error&&<Alert severity="error">{error}</Alert>}
 </Stack></Paper>;
}
