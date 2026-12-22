import {useEffect,useRef,useState} from 'react';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import {ruleFieldErrors,blankRuleFields,pinRuleApproval,pinRuleProposal,ruleCapabilities,validateRuleApproval,validateRuleReceipt,validateRuleReview,ruleQueueQuery,validateRuleQueue,
 type RuleAccount,type RuleApproval,type RuleFields,type RulePolicy,type RuleProposal,type RuleReceipt,type RuleReview,type RuleScope,type RuleListQuery,type RuleReviewPage} from './operational-gl-rule-workbench';

// Explicitly injected authenticated service port; no invented routes, grants
// or live wiring. Future route admission must bind identity on the server.
export type OperationalGlRulePort=Readonly<{
 prepare:(scope:RuleScope,command:RuleProposal)=>Promise<RuleReceipt>;
 list:(scope:RuleScope,query:RuleListQuery)=>Promise<RuleReviewPage>;
 review:(scope:RuleScope,revisionId:string)=>Promise<RuleReview>;
 approve:(scope:RuleScope,command:RuleApproval)=>Promise<RulePolicy>;
}>;
type Props=Readonly<{scope:RuleScope;projectLabel:string;accounts:readonly RuleAccount[];permissions:readonly string[];port:OperationalGlRulePort}>;
type Pending=Readonly<{kind:'PREPARE';proposal:RuleProposal}|{kind:'APPROVE';review:RuleReview;command:RuleApproval}>;
export function OperationalGlRuleWorkbench(props:Props){
 // Changing authority, scope or account census destroys sensitive in-memory
 // review, command and receipts. Never display a late old-scope response.
 const {scope,permissions,accounts}=props;
 const key=JSON.stringify([scope.companyId,scope.projectId,scope.userId,[...permissions].sort(),[...accounts].sort((a,b)=>a.id.localeCompare(b.id)).map(a=>[a.id,a.companyId,a.code,a.name,a.isActive])]);
 return <RuleWorkbenchInner key={key} {...props}/>;
}
function RuleWorkbenchInner({scope,projectLabel,accounts,permissions,port}:Props){
 const capabilities=ruleCapabilities(permissions);
 const [fields,setFields]=useState<RuleFields>(blankRuleFields);
 const [revisionId,setRevisionId]=useState('');
 const [queueState,setQueueState]=useState<RuleReview['state']>('PREPARED');
 const [queue,setQueue]=useState<RuleReviewPage|null>(null);
 const [review,setReview]=useState<RuleReview|null>(null);
 const [reference,setReference]=useState('');
 const [receipt,setReceipt]=useState<RuleReceipt|null>(null);
 const [approved,setApproved]=useState<RulePolicy|null>(null);
 const [pending,setPending]=useState<Pending|null>(null);
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
 const mounted=useRef(true),lock=useRef(false);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;}},[]);
 const run=async(work:()=>Promise<void>)=>{
  if(lock.current)return;
  lock.current=true;setBusy(true);setFailed(false);
  try{await work();}catch{if(mounted.current)setFailed(true);}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 const send=(cmd:Pending)=>{
  if((cmd.kind==='PREPARE'&&!capabilities.prepare)||(cmd.kind==='APPROVE'&&!capabilities.approve))return;
  setPending(cmd);
  void run(async()=>{
   if(cmd.kind==='PREPARE'){
    const saved=validateRuleReceipt(cmd.proposal,await port.prepare(scope,cmd.proposal));
    if(!mounted.current)return;
    setReceipt(saved);setRevisionId(saved.revisionId);setFields(blankRuleFields);setReview(null);setApproved(null);setReference('');
   }else{
    const result=validateRuleApproval(scope,cmd.review,cmd.command,await port.approve(scope,cmd.command));
    if(!mounted.current)return;
    setApproved(result);setReview({...cmd.review,state:'APPROVED'});setReference('');
   }
   setQueue(null);setPending(null);
  });
 };
 const loadQueue=(afterId:string|null=null)=>{
  if(!capabilities.review||pending||lock.current)return;
  setQueue(null);setReview(null);setApproved(null);setReference('');setRevisionId('');
  const query=ruleQueueQuery(queueState,afterId);
  void run(async()=>{const page=validateRuleQueue(scope,query,await port.list(scope,query),accounts);
   if(mounted.current)setQueue(page);
  });
 };
 const load=(id=revisionId)=>{
  if(!capabilities.review||pending||lock.current)return;
  setRevisionId(id);
  setReview(null);setApproved(null);setReference('');
  void run(async()=>{const verified=validateRuleReview(scope,id,await port.review(scope,id),accounts);
   if(mounted.current)setReview(verified);
  });
 };
 const blocked=busy||pending!==null;
 const update=<K extends keyof RuleFields>(key:K,value:RuleFields[K])=>{if(!blocked)setFields(f=>({...f,[key]:value}));};
 const selectable=accounts.filter(a=>a.companyId===scope.companyId&&a.isActive);
 const accountName=(id:string)=>{const a=accounts.find(a=>a.id===id&&a.companyId===scope.companyId);return a?a.code+' — '+a.name:id;};
 const errors=ruleFieldErrors(scope,fields,accounts);
 const feedback=(key:keyof RuleFields)=>({error:Boolean(errors[key]),helperText:errors[key]});
 let valid=false;try{pinRuleProposal(scope,fields,accounts,'00000000-0000-0000-0000-000000000001');valid=true;}catch{/* Existing proposal guard remains authoritative. */}
 let approval:RuleApproval|null=null;
 if(review&&capabilities.approve)try{approval=pinRuleApproval(scope,review,accounts,reference);}catch{/* Await a valid independent review. */}
 if(!capabilities.prepare&&!capabilities.review)return null;
 return <Stack spacing={2}>
  <Typography variant="h6">Operational GL rules — {projectLabel}</Typography>
  <Alert severity="info">Approved payment events only. Explicit account mappings; no statutory, bank settlement or posting authorization is inferred.</Alert>
  {failed&&<Alert severity="error">The operation was not confirmed. {pending?'Retry the identical retained command; do not create a replacement revision.':'Reload the authorized revision.'}</Alert>}
  {pending&&failed&&<><Typography sx={{overflowWrap:'anywhere'}}>Retained revision: {pending.kind==='PREPARE'?pending.proposal.revisionId:pending.command.revisionId}</Typography><Button disabled={busy} onClick={()=>send(pending)}>Retry identical command</Button></>}
  {capabilities.prepare&&<Paper variant="outlined" sx={{p:2}}><Stack spacing={1.5}>
   <Typography variant="subtitle1">Prepare rule revision</Typography>
   <TextField label="Rule code" value={fields.ruleCode} {...feedback('ruleCode')} disabled={blocked} onChange={e=>update('ruleCode',e.target.value)}/>
   <TextField label="Version" value={fields.version} {...feedback('version')} disabled={blocked} onChange={e=>update('version',e.target.value)}/>
   <TextField select label="Payment direction" value={fields.direction} {...feedback('direction')} disabled={blocked} onChange={e=>update('direction',e.target.value as RuleFields['direction'])}>
    <MenuItem value="">Select direction</MenuItem><MenuItem value="OUTBOUND">Outbound payment</MenuItem><MenuItem value="INBOUND">Inbound receipt</MenuItem>
   </TextField>
   <TextField type="date" label="Effective from" value={fields.effectiveFrom} {...feedback('effectiveFrom')} disabled={blocked} slotProps={{inputLabel:{shrink:true}}} onChange={e=>update('effectiveFrom',e.target.value)}/>
   <TextField type="date" label="Effective through" value={fields.effectiveThrough} {...feedback('effectiveThrough')} disabled={blocked} slotProps={{inputLabel:{shrink:true}}} onChange={e=>update('effectiveThrough',e.target.value)}/>
   {(['debitAccountId','creditAccountId'] as const).map(key=><TextField key={key} select label={key==='debitAccountId'?'Debit account':'Credit account'} value={fields[key]} {...feedback(key)} disabled={blocked} onChange={e=>update(key,e.target.value)}>
    <MenuItem value="">Select account</MenuItem>{selectable.map(a=><MenuItem key={a.id} value={a.id}>{a.code} — {a.name}</MenuItem>)}
   </TextField>)}
   <Button variant="contained" disabled={blocked||!valid} onClick={()=>{if(!lock.current)send({kind:'PREPARE',proposal:pinRuleProposal(scope,fields,accounts,crypto.randomUUID())});}}>Save immutable proposal</Button>
   {receipt&&<Alert severity="success">Revision {receipt.revisionId} — {receipt.state}. Proposal pin: {receipt.proposalPin}</Alert>}
  </Stack></Paper>}
  {capabilities.review&&<Paper variant="outlined" sx={{p:2}}><Stack spacing={1.5}>
   <Typography variant="subtitle1">Review independent proposal</Typography>
   <TextField select label="Rule queue" value={queueState} disabled={blocked} onChange={e=>{
    setQueueState(e.target.value as RuleReview['state']);setQueue(null);setReview(null);setApproved(null);setReference('');setRevisionId('');
   }}>
    <MenuItem value="PREPARED">Awaiting review</MenuItem><MenuItem value="APPROVED">Approved revisions</MenuItem>
   </TextField>
   <Button disabled={blocked} onClick={()=>loadQueue()}>Load rule queue</Button>
   {queue&&<>
    {!queue.rows.length&&<Typography>No revisions in this page.</Typography>}
    {queue.rows.map(row=><Paper key={row.revisionId} variant="outlined" sx={{p:1}}>
     <Typography>{row.ruleCode} / v{row.version} — {row.direction}</Typography>
     <Typography variant="body2">{row.effectiveFrom} – {row.effectiveThrough}</Typography>
     <Typography variant="body2">{accountName(row.debitAccountId)} → {accountName(row.creditAccountId)}</Typography>
     <Button disabled={blocked} onClick={()=>load(row.revisionId)}>Review exact revision</Button>
    </Paper>)}
    {queue.nextCursor&&<Button disabled={blocked} onClick={()=>loadQueue(queue.nextCursor)}>Next page</Button>}
   </>}
   <TextField label="Revision ID" value={revisionId} disabled={blocked} onChange={e=>{setRevisionId(e.target.value);setReview(null);setApproved(null);setReference('');}}/>
   <Button disabled={blocked||!revisionId.trim()} onClick={()=>load()}>Load exact proposal</Button>
   {review&&<>
    <Typography>{review.ruleCode} / v{review.version} · {review.state}</Typography>
    <Typography>{review.direction} · {review.effectiveFrom} – {review.effectiveThrough}</Typography>
    <Typography>Debit: {accountName(review.debitAccountId)}</Typography>
    <Typography>Credit: {accountName(review.creditAccountId)}</Typography>
    <Typography>Prepared by: {review.preparedByUserId}</Typography>
    <Typography sx={{overflowWrap:'anywhere'}}>Proposal pin: {review.proposalPin}</Typography>
    {review.preparedByUserId===scope.userId&&<Alert severity="info">The preparer cannot approve this revision.</Alert>}
    {capabilities.approve&&review.state==='PREPARED'&&review.preparedByUserId!==scope.userId&&<>
     <TextField label="Independent approval reference" value={reference} error={Boolean(reference&&(reference!==reference.trim()||reference.length>200))} helperText="Required; 1–200 characters without surrounding spaces." disabled={blocked} onChange={e=>setReference(e.target.value)}/>
     <Button variant="contained" disabled={blocked||!approval} onClick={()=>{if(approval&&!lock.current)send({kind:'APPROVE',review,command:approval});}}>Approve exact revision</Button>
    </>}
   </>}
   {approved&&<Alert severity="success">Approved revision {approved.revisionId}; reference {approved.approvalReference}. No journal was posted.</Alert>}
  </Stack></Paper>}
 </Stack>;
}
