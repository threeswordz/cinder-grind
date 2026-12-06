import {Alert,Button,Checkbox,FormControlLabel,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import {useContext,useEffect,useRef,useState} from 'react';
import {useQueries} from '@tanstack/react-query';
import {xpApi,type XpPo,type XpHeader,type XpPoLine,type XpDispatch,type XpPur10Action} from '../api/xp';
import {documentsApi} from '../api/documents';
import {purchaseOrdersApi,type PoAward,type PoOptions} from '../api/purchase-orders';
import {MonetaryLocaleContext} from '../role-ui/monetary-presentation';
import {xpLabels} from './xp-labels';
import {savedId,useXpCommand,useXpRead,xpReadOptions,xpUiScope,XpCommandBoundary,type XpActor} from './xp-ui-state';
import {isXpCurrentChoice} from './xp-current-choice';
import {resolveXpAwards,type AwardRef} from './xp-award-selection';
import {xpDraftCoding} from './xp-draft-coding';
import {xpDraftChanged,xpDraftCommercial,xpHeaderKeys as headerKeys} from './xp-draft-commercial';
type Command=ReturnType<typeof useXpCommand>;
export function XpNotice({c}:{c:Command}){
 const t=xpLabels[useContext(MonetaryLocaleContext)];
 return c.uncertain?<Alert severity="warning">{t.uncertain}<Stack direction="row">{c.canRetry&&<Button disabled={c.busy} onClick={c.retry}>{t.retry}</Button>}<Button disabled={c.busy} onClick={()=>void c.refresh()}>{t.refresh}</Button></Stack></Alert>:null;
}
function useAwardSelection(scope:string,enabled:boolean,supplier?:string){
 const [project,setProject]=useState(''),[chosen,setChosen]=useState<AwardRef[]>([]);
 const projects=useXpRead(scope,['award-projects'],purchaseOrdersApi.createProjects,enabled);
 const activeProject=isXpCurrentChoice(projects.data?.data,project,p=>p.id)?project:'';
 const projectIds=[...new Set([activeProject,...chosen.map(x=>x.projectId)])].filter(p=>isXpCurrentChoice(projects.data?.data,p,x=>x.id));
 const queries=useQueries({queries:projectIds.map(p=>xpReadOptions(scope,['awards',p],()=>purchaseOrdersApi.awards(p)))});
 function read(p:string):PoAward[]|undefined{
  const q=queries[projectIds.indexOf(p)];
  return q&&!q.isError&&!q.isFetching?q.data?.data:undefined;
 }
 const selection=resolveXpAwards(chosen,projects.data?.data,read,supplier);
 const awards=read(activeProject);
 const remove=(id:string)=>setChosen(prev=>prev.filter(x=>x.awardId!==id));
 function toggle(a:PoAward){
  if(chosen.some(x=>x.awardId===a.id)){remove(a.id);return;}
  if(!activeProject||!selection.valid||!isXpCurrentChoice(awards,a.id,x=>x.id)||(selection.supplier&&a.supplierId!==selection.supplier))return;
  setChosen(prev=>prev.some(x=>x.awardId===a.id)?prev:[...prev,{projectId:activeProject,awardId:a.id}]);
 }
 return {projects,activeProject,setProject,chosen,awards,selection,remove,toggle,error:projects.isError||queries.some(q=>q.isError),clear:()=>{setChosen([]);setProject('');}};
}
function AwardPicker({picker,disabled}:{picker:ReturnType<typeof useAwardSelection>;disabled:boolean}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],{projects,activeProject,chosen,awards,selection}=picker;
 return <Stack spacing={1}><Typography>{t.award}</Typography>
  <TextField select label={t.project} value={activeProject} disabled={disabled||!projects.data} onChange={e=>picker.setProject(e.target.value)}><MenuItem value="">{t.choose}</MenuItem>{projects.data?.data.map(p=><MenuItem key={p.id} value={p.id}>{p.projectCode} · {p.projectName}</MenuItem>)}</TextField>
  {picker.error&&<Alert severity="error">{t.error}</Alert>}
  {!selection.valid&&<Alert severity="warning">{t.awardUnavailable}</Alert>}
  {awards?.map(a=><FormControlLabel key={a.id} label={a.supplierNameSnapshot+' · '+a.description+' · '+a.quantity+' '+a.uom.uomCode}
   control={<Checkbox checked={chosen.some(x=>x.awardId===a.id)} disabled={disabled||(!chosen.some(x=>x.awardId===a.id)&&(!selection.valid||Boolean(selection.supplier&&a.supplierId!==selection.supplier)))} onChange={()=>picker.toggle(a)}/>}/>)}
  {chosen.map((x,i)=><Button key={x.awardId} disabled={disabled} onClick={()=>picker.remove(x.awardId)}>{t.remove} · {selection.rows[i]?.description??t.awardUnavailable}</Button>)}
 </Stack>;
}
type DraftLine={lineId:string;quantity:string;unitPrice:string;wbsId:string|null;costCodeId:string|null;remarks:string|null;remove?:true};
function LineEditor({line,draft,options,disabled,change}:{line:XpPoLine;draft:DraftLine;options:PoOptions|undefined;disabled:boolean;change:(p:Partial<DraftLine>)=>void}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],coding=xpDraftCoding(draft,options);
 return <Paper variant="outlined" sx={{p:1}}><Stack spacing={1}><Typography>{line.projectCode} · {line.projectName}</Typography><Typography>{line.description} · {line.uomCode}</Typography>
  <TextField label={t.quantity} value={draft.quantity} disabled={disabled||Boolean(draft.remove)} onChange={e=>change({quantity:e.target.value})}/>
  <TextField label={t.price} value={draft.unitPrice} disabled={disabled||Boolean(draft.remove)} onChange={e=>change({unitPrice:e.target.value})}/>
  <TextField select label={t.wbs} value={draft.wbsId??''} disabled={disabled||Boolean(draft.remove)||(!options&&coding.wbsValid)} error={!draft.remove&&!coding.wbsValid} onChange={e=>change({wbsId:e.target.value||null})}><MenuItem value="">{t.choose}</MenuItem>{!coding.wbsValid&&<MenuItem value={draft.wbsId??''} disabled>{t.codingUnavailable}</MenuItem>}{options?.wbs.map(w=><MenuItem key={w.id} value={w.id}>{w.wbsCode} · {w.wbsName}</MenuItem>)}</TextField>
  <TextField select label={t.costCode} value={draft.costCodeId??''} disabled={disabled||Boolean(draft.remove)||(!options&&coding.costCodeValid)} error={!draft.remove&&!coding.costCodeValid} onChange={e=>change({costCodeId:e.target.value||null})}><MenuItem value="">{t.choose}</MenuItem>{!coding.costCodeValid&&<MenuItem value={draft.costCodeId??''} disabled>{t.codingUnavailable}</MenuItem>}{options?.costCodes.map(w=><MenuItem key={w.id} value={w.id}>{w.costCode} · {w.costName}</MenuItem>)}</TextField>
  <TextField label={t.remarks} value={draft.remarks??''} disabled={disabled||Boolean(draft.remove)} onChange={e=>change({remarks:e.target.value||null})}/>
  <Button disabled={disabled||Boolean(draft.remove)} onClick={()=>change({remove:true})}>{t.remove}</Button>
 </Stack></Paper>;
}
function DraftSubmit({order,scope,blocked=false}:{order:XpPo;scope:string;blocked?:boolean}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],[workflow,setWorkflow]=useState('');
 const workflows=useXpRead(scope,['po-workflows'],purchaseOrdersApi.workflows);
 const current=isXpCurrentChoice(workflows.data?.data,workflow,w=>w.workflowCode),c=useXpCommand(scope,()=>{});
 const enabled=!blocked&&!c.locked&&current&&new Set(order.lines.map(l=>l.projectId)).size>=2;
 return <Stack direction="row"><TextField select label={t.workflow} value={current?workflow:''} disabled={blocked||c.locked||!workflows.data} onChange={e=>setWorkflow(e.target.value)}><MenuItem value="">{t.choose}</MenuItem>{workflows.data?.data.map(w=><MenuItem key={w.id} value={w.workflowCode}>{w.workflowName}</MenuItem>)}</TextField><Button data-testid="xp-submit-draft" disabled={!enabled} onClick={()=>{if(!enabled)return;const body={requestKey:crypto.randomUUID(),expectedUpdatedAt:order.updatedAt,workflowCode:workflow};c.send(()=>xpApi.submit(order.id,body),true);}}>{t.submit}</Button></Stack>;
}
function Draft({order,scope,actor,onReset,current}:{order:XpPo;scope:string;actor:XpActor;onReset:()=>void;current:boolean}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],originalHeader=Object.fromEntries(headerKeys.map(k=>[k,order[k]])) as XpHeader,
 originalException=order.supplierQuoteExceptionReason??'',originalLines:DraftLine[]=order.lines.map(l=>({lineId:l.id,quantity:l.quantity,unitPrice:l.unitPrice,wbsId:l.wbsId,costCodeId:l.costCodeId,remarks:l.remarks}));
 const [edits,setEdits]=useState<{version:string;header:XpHeader;exception:string;lines:DraftLine[]}|null>(null);
 const [awardVersion,setAwardVersion]=useState<string|null>(null);
 const {header,exception,lines}=edits??{header:originalHeader,exception:originalException,lines:originalLines};
 function change(patch:Partial<{header:XpHeader;exception:string;lines:DraftLine[]}>) {
  setEdits(prev=>{
   const next={...{version:order.updatedAt,header,exception,lines},...prev,...patch};
   return xpDraftChanged(next.header,next.exception,next.lines,0,originalHeader,originalException,originalLines)?next:null;
  });
 }
 const picker=useAwardSelection(scope,current&&actor.permissions.includes('procurement.po.create'),order.supplierId);
 const projectIds=[...new Set(order.lines.map(l=>l.projectId))];
 const queries=useQueries({queries:projectIds.map(p=>xpReadOptions(scope,['po-options',p],()=>purchaseOrdersApi.options(p),current))});
 function optionsFor(projectId:string):PoOptions|undefined{
  const q=queries[projectIds.indexOf(projectId)];
  return q&&!q.isError&&!q.isFetching?q.data?.data:undefined;
 }
 const c=useXpCommand(scope,onReset);
 const stale=Boolean((edits&&edits.version!==order.updatedAt)||(picker.chosen.length&&awardVersion!==order.updatedAt));
 if(!current)return null;
 if(stale)return <Alert severity="warning">{t.draftChangedElsewhere}<Button disabled={c.locked} onClick={onReset}>{t.discardDraftEdits}</Button></Alert>;
 const codingValid=order.lines.every((line,index)=>xpDraftCoding(lines[index]!,optionsFor(line.projectId)).valid);
 const commercial=xpDraftCommercial(header,exception,lines,picker.chosen.length);
 const dirty=xpDraftChanged(header,exception,lines,picker.chosen.length,originalHeader,originalException,originalLines);
 const canSave=dirty&&!c.locked&&picker.selection.valid&&codingValid&&commercial.valid;
 return <Stack spacing={1}>
  {headerKeys.map(k=><TextField key={k} label={t[k]} value={header[k]??''} error={commercial.invalidHeader.includes(k)} disabled={c.locked} onChange={e=>change({header:{...header,[k]:e.target.value||null}})}/>)}
  <TextField label={t.supplierQuoteExceptionReason} value={exception} error={exception.length>2000} disabled={c.locked} onChange={e=>change({exception:e.target.value})}/>
  {order.lines.map((line,index)=><LineEditor key={line.id} line={line} draft={lines[index]!} options={optionsFor(line.projectId)} disabled={c.locked} change={p=>change({lines:lines.map((l,i)=>i===index?{...l,...p}:l)})}/>)}
  {actor.permissions.includes('procurement.po.create')&&<AwardPicker picker={{...picker,toggle:a=>{setAwardVersion(order.updatedAt);picker.toggle(a);}}} disabled={c.locked}/>}
  {!codingValid&&<Alert severity="warning">{t.codingUnavailable}</Alert>}
  {!commercial.valid&&<Alert severity="warning">{commercial.empty?t.draftEmpty:t.draftInvalid}</Alert>}
  {dirty&&<Alert severity="info">{t.draftUnsaved}</Alert>}
  <Button data-testid="xp-save-draft" variant="contained" disabled={!canSave} onClick={()=>{if(!canSave)return;const body={requestKey:crypto.randomUUID(),expectedUpdatedAt:order.updatedAt,header:{...header,supplierQuoteExceptionReason:exception||null},lines:lines.map(l=>l.remove?{lineId:l.lineId,remove:true as const}:l),addAwardIds:picker.chosen.map(x=>x.awardId)};c.send(()=>xpApi.edit(order.id,body),true);}}>{t.save}</Button>
  <Button disabled={!dirty||c.locked} onClick={onReset}>{t.discardDraftEdits}</Button>
  {actor.permissions.includes('procurement.po.submit')&&<DraftSubmit order={order} scope={scope} blocked={dirty||!commercial.valid||!codingValid}/>}
 </Stack>;
}
function Dispatch({order,scope,actor}:{order:XpPo;scope:string;actor:XpActor}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],q=useXpRead(scope,['dispatch',order.id],()=>xpApi.dispatchHistory(order.id));
 const [kind,setKind]=useState<XpDispatch['kind']>('DISPATCH'),[channel,setChannel]=useState<XpDispatch['channel']>('EMAIL'),[recipient,setRecipient]=useState(''),[reference,setReference]=useState(''),[ack,setAck]=useState('');
 const [file,setFile]=useState<File|null>(null),[type,setType]=useState(''),[downloadError,setDownloadError]=useState(false);
 const canAttach=['documents.document.view','documents.document.upload','documents.document.link','procurement.po.edit'].every(p=>actor.permissions.includes(p))&&actor.roleCodes.includes('PROCUREMENT_OFFICER');
 const types=useXpRead(scope,['document-types'],documentsApi.typeOptions,canAttach);
 const typeCurrent=isXpCurrentChoice(types.data?.data,type,d=>d.id);
 const live=useRef(false);useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
 const c=useXpCommand(scope,()=>{setReference('');setAck('');setFile(null);setType('');});
 async function downloadEvidence(eventId:string){setDownloadError(false);try{const {blob,fileName}=await xpApi.dispatchDownload(order.id,eventId);if(!live.current)return;const url=URL.createObjectURL(blob);try{const a=document.createElement('a');a.href=url;a.download=fileName??'evidence';a.click();}finally{URL.revokeObjectURL(url);}}catch{if(live.current)setDownloadError(true);}}
 const events=q.data?.data??[];
 const originals=events.filter(e=>e.kind==='DISPATCH');
 const currentAck=isXpCurrentChoice(originals,ack,e=>e.id);
 const canReport=actor.roleCodes.includes('PROCUREMENT_OFFICER')&&actor.permissions.includes('procurement.po.edit')&&(order.isCurrentApproved||originals.length>0);
 return <Stack spacing={1}><Alert severity="info">{t.manual}</Alert>{q.isError&&<Alert severity="error">{t.error}</Alert>}
  {downloadError&&<Alert severity="error">{t.error}</Alert>}
  {events.map(e=><Paper key={e.id} variant="outlined" sx={{p:1}}>{e.kind} · {e.channel} · {e.recipient} · {e.evidenceReference}{e.attachment&&actor.permissions.includes('documents.document.view')&&<Stack><Typography>{e.attachment.fileName} · {e.attachment.fileSizeBytes} B</Typography><Button data-testid={'xp-dispatch-evidence-'+e.id} onClick={()=>void downloadEvidence(e.id)}>{t.downloadEvidence}</Button></Stack>}</Paper>)}
  {canReport&&<>
   <TextField select label={t.dispatch} value={kind} disabled={c.locked} onChange={e=>setKind(e.target.value as XpDispatch['kind'])}><MenuItem value="DISPATCH">{t.dispatch}</MenuItem><MenuItem value="ACKNOWLEDGMENT">{t.ack}</MenuItem></TextField>
   <TextField select label={t.channel} value={channel} disabled={c.locked} onChange={e=>setChannel(e.target.value as XpDispatch['channel'])}><MenuItem value="EMAIL">EMAIL</MenuItem><MenuItem value="LINE">LINE</MenuItem></TextField>
   {kind==='ACKNOWLEDGMENT'&&<TextField select label={t.original} value={currentAck?ack:''} disabled={c.locked||!q.data} onChange={e=>setAck(e.target.value)}><MenuItem value="">{t.choose}</MenuItem>{originals.map(e=><MenuItem key={e.id} value={e.id}>{e.recordedAt} · {e.recipient}</MenuItem>)}</TextField>}
   <TextField label={t.recipient} value={recipient} disabled={c.locked} onChange={e=>setRecipient(e.target.value)}/><TextField label={t.reference} value={reference} disabled={c.locked} onChange={e=>setReference(e.target.value)}/>
   {canAttach&&<><TextField select label={t.documentType} value={typeCurrent?type:''} disabled={c.locked||!types.data} onChange={e=>setType(e.target.value)}><MenuItem value="">{t.choose}</MenuItem>{types.data?.data.map(d=><MenuItem key={d.id} value={d.id}>{d.documentTypeCode} · {d.documentTypeName}</MenuItem>)}</TextField>
   <Button component="label" disabled={c.locked}>{t.file}<input hidden type="file" accept="application/pdf,image/png,image/jpeg" onChange={e=>{setFile(e.target.files?.[0]??null);e.target.value='';}}/></Button>
   {file&&<Stack direction="row"><Typography>{file.name}</Typography><Button disabled={c.locked} onClick={()=>setFile(null)}>{t.remove}</Button></Stack>}</>}
   <Button disabled={c.locked||!q.data||Boolean(file&&(!typeCurrent||!canAttach))||recipient.trim().length<3||reference.trim().length<3||(kind==='ACKNOWLEDGMENT'?!currentAck:!order.isCurrentApproved)} onClick={()=>{const body={requestKey:crypto.randomUUID(),kind,channel,recipient,evidenceReference:reference,acknowledgesEventId:kind==='ACKNOWLEDGMENT'?ack:null};const selected=file;c.send(()=>selected?xpApi.dispatchEvidence(order.id,{...body,documentTypeId:type},selected):xpApi.dispatch(order.id,body),true);}}>{kind==='DISPATCH'?t.dispatch:t.ack}</Button>
  </>}
 </Stack>;
}
function CancellationCase({order,scope}:{order:XpPo;scope:string}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],q=useXpRead(scope,['pur10',order.id],()=>xpApi.cancellationCase(order.id));
 const [note,setNote]=useState(''),[evidence,setEvidence]=useState(''),[agreed,setAgreed]=useState(false),[noDeposit,setNoDeposit]=useState(false),[noDelivery,setNoDelivery]=useState(false);
 const c=useXpCommand(scope,()=>{setNote('');setEvidence('');setAgreed(false);setNoDeposit(false);setNoDelivery(false);});
 if(q.isError)return <Alert severity="error">{t.error}</Alert>;
 const data=q.data?.data;if(!data)return null;
 const state=data.case,previous=data.expectedPreviousEventId;
 const labels:Record<XpPur10Action,string>={PROPOSE:t.proposeCancel,PM_FORWARD:t.forwardCancel,PM_RETURN:t.returnCancel,
  BEN_APPROVE:t.approveCancel,BEN_REJECT:t.rejectCancel};
 const actions:Array<[XpPur10Action,string]>=(data.allowedActions??[]).map(action=>[action,labels[action]]);
 const canFinalize=data.canRequestFinalization===true;
 return <Paper data-testid="xp-cancellation-case" variant="outlined" sx={{p:1}}><Stack spacing={1}><Typography variant="h6">{t.cancellationCase}</Typography>
  <Alert severity="info">{t.cancelNotice}</Alert>{state&&<Typography>{t.status}: {t[state.status]}</Typography>}
  {!order.cancelledAt&&actions.length>0&&<><TextField label={t.reason} value={note} disabled={c.locked} onChange={e=>setNote(e.target.value)}/>
  {actions.map(([action,label])=><Button key={action} data-testid={'xp-cancel-'+action} disabled={c.locked||note.trim().length<3} onClick={()=>c.send(()=>xpApi.cancellationEvent(order.id,{action,expectedVersion:state?.version??0,expectedPreviousEventId:previous,note:note.trim()}))}>{label}</Button>)}</>}
  {!order.cancelledAt&&canFinalize&&state&&previous&&<><TextField label={t.supplierAgreement} value={evidence} disabled={c.locked} onChange={e=>setEvidence(e.target.value)}/>
   <FormControlLabel control={<Checkbox checked={agreed} disabled={c.locked} onChange={e=>setAgreed(e.target.checked)}/>} label={t.supplierAgreed}/>
   <FormControlLabel control={<Checkbox checked={noDeposit} disabled={c.locked} onChange={e=>setNoDeposit(e.target.checked)}/>} label={t.noDeposit}/>
   <FormControlLabel control={<Checkbox checked={noDelivery} disabled={c.locked} onChange={e=>setNoDelivery(e.target.checked)}/>} label={t.noDelivery}/>
   <Button data-testid="xp-cancel-finalize" color="error" disabled={c.locked||!agreed||!noDeposit||!noDelivery||evidence.trim().length<10} onClick={()=>c.send(()=>xpApi.cancellationFinalize(order.id,{expectedVersion:state.version,expectedPreviousEventId:previous,supplierAgreementEvidence:evidence.trim(),supplierAgreed:true,noDepositOrPenalty:true,noDeliveryOrInvoice:true}))}>{t.finalizeCancel}</Button></>}
 </Stack></Paper>;
}
function CommitmentSummary({lines}:{lines:XpPoLine[]}){
 const t=xpLabels[useContext(MonetaryLocaleContext)];
 const subtotals=new Map<string,{label:string;amount:bigint}>();
 for(const line of lines){
  const existing=subtotals.get(line.projectId);
  const amount=BigInt(line.amount.replace('.',''));
  subtotals.set(line.projectId,{label:line.projectCode+' · '+line.projectName,amount:(existing?.amount??0n)+amount});
 }
 const total=[...subtotals.values()].reduce((sum,project)=>sum+project.amount,0n);
 function thb(amount:bigint){
  const digits=amount.toString().padStart(9,'0');
  return 'THB '+digits.slice(0,-8)+'.'+digits.slice(-8);
 }
 return <Paper variant="outlined" sx={{p:1}}><Stack>
  <Typography>{t.commitmentSubtotal} · {thb(total)}</Typography>
  {[...subtotals].map(([id,{label,amount}])=><Typography key={id}>{label} · {thb(amount)}</Typography>)}
 </Stack></Paper>;
}
function Detail({id,scope,actor,onOpen,parentCurrent}:{id:string;scope:string;actor:XpActor;onOpen:(id:string)=>void;parentCurrent:boolean}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],q=useXpRead(scope,['order',id],()=>xpApi.order(id)),[reason,setReason]=useState(''),[comment,setComment]=useState(''),[pdfError,setPdfError]=useState(false);
 const live=useRef(false);useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
 const c=useXpCommand(scope,data=>{const next=savedId(data);if(next&&next!==id)onOpen(next);});
 const [draftVersion,setDraftVersion]=useState(0);
 const o=q.retainedData?.data;
 if(!o)return q.isError?<Alert severity="error">{t.error}</Alert>:null;
 const current=parentCurrent&&Boolean(q.data),latest=o.isLatest,draft=!o.submittedAt&&!o.cancelledAt&&latest;
 const showDraft=draft&&actor.permissions.includes('procurement.po.edit');
 async function download(){setPdfError(false);try{const {blob,fileName}=await xpApi.pdf(id);if(!live.current)return;const url=URL.createObjectURL(blob);try{const a=document.createElement('a');a.href=url;a.download=fileName??'purchase-order.pdf';a.click();}finally{URL.revokeObjectURL(url);}}catch{if(live.current)setPdfError(true);}}
 return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}>{q.isError&&<Alert severity="error">{t.error}</Alert>}{current&&<><Typography variant="h6">{o.displayNumber??o.poNumber} · {t.revision} {o.revisionNo} · THB</Typography><Typography>{t.status}: {o.cancelledAt?t.cancelled:o.approvalState??'DRAFT'}</Typography></>}
 {showDraft&&<Draft key={draftVersion} order={o} scope={scope} actor={actor} current={current} onReset={()=>setDraftVersion(v=>v+1)}/>}
 {current&&<>{!showDraft&&o.lines.map(l=><Paper key={l.id} variant="outlined" sx={{p:1}}><Typography>{l.projectCode} · {l.projectName}</Typography><Typography>{l.description} · {l.quantity} {l.uomCode} · THB {l.amount}</Typography>{l.receivedQuantity!==null&&<Typography>{t.receivedAcrossRevisions}: {l.receivedQuantity} {l.uomCode}</Typography>}{l.remainingReceiptQuantity!==null&&<Typography>{t.remainingReceiptQuantity}: {l.remainingReceiptQuantity} {l.uomCode}</Typography>}</Paper>)}
 {draft&&!actor.permissions.includes('procurement.po.edit')&&actor.permissions.includes('procurement.po.submit')&&<DraftSubmit order={o} scope={scope}/>}
 {latest&&!o.cancelledAt&&['APPROVED','REJECTED'].includes(o.approvalState??'')&&actor.permissions.includes('procurement.po.revise')&&<Stack><TextField label={t.reason} value={reason} disabled={c.locked} onChange={e=>setReason(e.target.value)}/><Button disabled={c.locked||!reason.trim()} onClick={()=>{const body={requestKey:crypto.randomUUID(),expectedUpdatedAt:o.updatedAt,reason};c.send(()=>xpApi.revise(id,body),true);}}>{t.revise}</Button></Stack>}
 {o.approvalState==='SUBMITTED'&&actor.permissions.includes('procurement.po.approve')&&<Stack><TextField label={t.comment} value={comment} disabled={c.locked} onChange={e=>setComment(e.target.value)}/><Stack direction="row"><Button disabled={c.locked} onClick={()=>c.send(()=>xpApi.decide(id,{action:'APPROVE',comment}))}>{t.approve}</Button><Button disabled={c.locked} onClick={()=>c.send(()=>xpApi.decide(id,{action:'REJECT',comment}))}>{t.reject}</Button></Stack></Stack>}
 {o.isCurrentApproved&&<CommitmentSummary lines={o.lines}/>}
 {o.isCurrentApproved&&<Button data-testid="xp-approved-pdf" onClick={()=>void download()}>{t.pdf}</Button>}{pdfError&&<Alert severity="error">{t.error}</Alert>}
 {latest&&o.approvalState==='APPROVED'&&actor.roleCodes.some(r=>['PROCUREMENT_OFFICER','PROJECT_MANAGER','MANAGEMENT'].includes(r))&&<CancellationCase order={o} scope={scope}/>}
 {o.approvalState==='APPROVED'&&<Dispatch order={o} scope={scope} actor={actor}/>}</>}
 </Stack></Paper>;
}
// Mounted only by the future admitted workspace; no App navigation changes.
export function XpPurchaseOrdersPanel({actor}:{actor:XpActor}){
 if(!actor.userId||!actor.permissions.includes('procurement.po.view'))return null;
 const scope=xpUiScope(actor);
 return <XpCommandBoundary key={scope} scope={scope}><Workspace scope={scope} actor={actor}/></XpCommandBoundary>;
}
function ProjectAllocations({scope}:{scope:string}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],projects=useXpRead(scope,['allocation-projects'],xpApi.allocationProjects);
 const [project,setProject]=useState(''),[pages,setPages]=useState<Array<string|undefined>>([undefined]),[currentOnly,setCurrentOnly]=useState(true);
 const visible=Boolean(project&&projects.data?.data.some(p=>p.id===project));
 const q=useXpRead(scope,['project-allocations',project,currentOnly,pages.at(-1)],()=>xpApi.allocations(project,pages.at(-1),currentOnly),visible);
 return <Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
  <Typography variant="h6">{t.ownAllocations}</Typography>
  <FormControlLabel label={t.currentAllocations} control={<Checkbox checked={currentOnly} onChange={e=>{setCurrentOnly(e.target.checked);setPages([undefined]);}}/>}/>
  <Alert severity="info">{currentOnly?t.currentAllocationNotice:t.allocationHistory}</Alert>
  {projects.isError?<Alert severity="error">{t.error}</Alert>:<TextField select label={t.project} value={visible?project:''} onChange={e=>{setProject(e.target.value);setPages([undefined]);}}>
   <MenuItem value="">{t.choose}</MenuItem>{projects.data?.data.map(p=><MenuItem key={p.id} value={p.id}>{p.projectCode} · {p.projectName}</MenuItem>)}
  </TextField>}
  {visible&&(q.isError?<Alert severity="error">{t.error}</Alert>:<Stack spacing={1}>
   {q.data?.data.items.map(a=><Paper key={a.id} variant="outlined" sx={{p:1}}>
    <Typography>{a.materialCode??''} {a.description}</Typography><Typography>{a.quantity} {a.uomCode} · THB {a.amount}</Typography>
    <Typography>{t.approvedAt}: {a.approvedAt}{a.cancelled?' · '+t.cancelled:''}</Typography>
    {a.receivedQuantity!==null&&<Typography>{currentOnly?t.receivedAcrossRevisions:t.receivedQuantity}: {a.receivedQuantity} {a.uomCode}</Typography>}
    {a.remainingReceiptQuantity!==null&&<Typography>{t.remainingReceiptQuantity}: {a.remainingReceiptQuantity} {a.uomCode}</Typography>}
   </Paper>)}
   {q.data?.data.items.length===0&&<Typography>{t.noRecords}</Typography>}
   <Stack direction="row"><Button disabled={pages.length<2} onClick={()=>setPages(p=>p.slice(0,-1))}>{t.previous}</Button><Button disabled={!q.data?.data.nextCursor} onClick={()=>setPages(p=>[...p,q.data!.data.nextCursor!])}>{t.next}</Button></Stack>
  </Stack>)}
 </Stack></Paper>;
}
function Workspace({scope,actor}:{scope:string;actor:XpActor}){
 const t=xpLabels[useContext(MonetaryLocaleContext)], [pages,setPages]=useState<Array<string|undefined>>([undefined]),[open,setOpen]=useState(''),[remarks,setRemarks]=useState('');
 const picker=useAwardSelection(scope,actor.permissions.includes('procurement.po.create'));
 const q=useXpRead(scope,['orders',pages.at(-1)],()=>xpApi.orders(pages.at(-1))),c=useXpCommand(scope,data=>{const id=savedId(data);if(id)setOpen(id);picker.clear();setRemarks('');});
 return <Stack spacing={2}><Typography variant="h6">{t.orders}</Typography><XpNotice c={c}/>
 <ProjectAllocations scope={scope}/>
 {actor.permissions.includes('procurement.po.create')&&<Paper variant="outlined" sx={{p:2}}><Stack spacing={1}><AwardPicker picker={picker} disabled={c.locked}/><TextField label={t.remarks} value={remarks} disabled={c.locked} onChange={e=>setRemarks(e.target.value)}/><Button disabled={c.locked||picker.chosen.length===0||!picker.selection.valid} onClick={()=>{if(!picker.selection.valid||picker.chosen.length===0)return;const body={requestKey:crypto.randomUUID(),awardIds:picker.chosen.map(x=>x.awardId),remarks:remarks||null};c.send(()=>xpApi.create(body),true);}}>{t.create}</Button></Stack></Paper>}
 {q.isError?<Alert severity="error">{t.error}</Alert>:<Paper variant="outlined" sx={{p:1}}><Stack>{q.data?.data.items.map(o=><Button key={o.id} data-testid={'xp-order-'+o.id} disabled={c.locked} onClick={()=>setOpen(o.id)}>{o.number} · {t.revision} {o.revisionNo} · {o.cancelledAt?t.cancelled:o.approvalState??'DRAFT'}</Button>)}<Stack direction="row"><Button disabled={c.locked||pages.length<2} onClick={()=>setPages(p=>p.slice(0,-1))}>{t.previous}</Button><Button disabled={c.locked||!q.data?.data.nextCursor} onClick={()=>setPages(p=>[...p,q.data!.data.nextCursor!])}>{t.next}</Button></Stack></Stack></Paper>}
 {open&&(!q.isError||q.retainedData)&&<Detail key={open} id={open} scope={scope} actor={actor} onOpen={setOpen} parentCurrent={Boolean(q.data)}/>}
 </Stack>;
}
