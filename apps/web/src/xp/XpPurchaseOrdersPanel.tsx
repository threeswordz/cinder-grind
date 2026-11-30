import {Alert,Button,Checkbox,FormControlLabel,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import {useContext,useState} from 'react';
import {xpApi,type XpPo,type XpHeader,type XpPoLine,type XpDispatch} from '../api/xp';
import {purchaseOrdersApi,type PoAward} from '../api/purchase-orders';
import {MonetaryLocaleContext} from '../role-ui/monetary-presentation';
import {xpLabels} from './xp-labels';
import {savedId,useXpCommand,useXpRead,xpUiScope,type XpActor} from './xp-ui-state';
type Command=ReturnType<typeof useXpCommand>;
export function XpNotice({c}:{c:Command}){
 const t=xpLabels[useContext(MonetaryLocaleContext)];
 return c.uncertain?<Alert severity="warning">{t.uncertain}<Stack direction="row"><Button disabled={c.busy} onClick={c.retry}>{t.retry}</Button><Button disabled={c.busy} onClick={()=>void c.refresh()}>{t.refresh}</Button></Stack></Alert>:null;
}
function AwardPicker({scope,supplier,disabled,onSelect}:{scope:string;supplier?:string|undefined;disabled:boolean;onSelect:(ids:string[])=>void}){
 const t=xpLabels[useContext(MonetaryLocaleContext)];
 const [project,setProject]=useState(''),[chosen,setChosen]=useState<Array<{project:string;award:PoAward}>>([]);
 const projects=useXpRead(scope,['award-projects'],purchaseOrdersApi.createProjects),awards=useXpRead(scope,['awards',project],()=>purchaseOrdersApi.awards(project),Boolean(project));
 const activeSupplier=supplier??chosen[0]?.award.supplierId;
 function toggle(a:PoAward){
  const next=chosen.some(x=>x.award.id===a.id)?chosen.filter(x=>x.award.id!==a.id):[...chosen,{project,award:a}];
  setChosen(next);onSelect(!supplier&&new Set(next.map(x=>x.project)).size<2?[]:next.map(x=>x.award.id));
 }
 return <Stack spacing={1}><Typography>{t.award}</Typography>
  <TextField select label={t.project} value={project} disabled={disabled||projects.isError} onChange={e=>setProject(e.target.value)}><MenuItem value="">{t.choose}</MenuItem>{!projects.isError&&projects.data?.data.map(p=><MenuItem key={p.id} value={p.id}>{p.projectCode} · {p.projectName}</MenuItem>)}</TextField>
  {(projects.isError||awards.isError)&&<Alert severity="error">{t.error}</Alert>}
  {!awards.isError&&awards.data?.data.map(a=><FormControlLabel key={a.id} label={a.supplierNameSnapshot+' · '+a.description+' · '+a.quantity+' '+a.uom.uomCode}
   control={<Checkbox checked={chosen.some(x=>x.award.id===a.id)} disabled={disabled||Boolean(activeSupplier&&a.supplierId!==activeSupplier)} onChange={()=>toggle(a)}/>}/>)}
  {chosen.map(x=><Button key={x.award.id} disabled={disabled} onClick={()=>toggle(x.award)}>{t.remove} · {x.award.description}</Button>)}
 </Stack>;
}
const headerKeys=['remarks','deliveryLocation','deliveryContact','deliveryTerms','paymentTerms','creditTerms','discountAmount','freightAmount','additionalChargeAmount','vatRatePercent'] as const;
type DraftLine={lineId:string;quantity:string;unitPrice:string;wbsId:string|null;costCodeId:string|null;remarks:string|null;remove?:true};
function LineEditor({line,draft,scope,disabled,change}:{line:XpPoLine;draft:DraftLine;scope:string;disabled:boolean;change:(p:Partial<DraftLine>)=>void}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],options=useXpRead(scope,['po-options',line.projectId],()=>purchaseOrdersApi.options(line.projectId));
 return <Paper variant="outlined" sx={{p:1}}><Stack spacing={1}><Typography>{line.description} · {line.uomCode}</Typography>
  <TextField label={t.quantity} value={draft.quantity} disabled={disabled||Boolean(draft.remove)} onChange={e=>change({quantity:e.target.value})}/>
  <TextField label={t.price} value={draft.unitPrice} disabled={disabled||Boolean(draft.remove)} onChange={e=>change({unitPrice:e.target.value})}/>
  <TextField select label={t.wbs} value={draft.wbsId??''} disabled={disabled||Boolean(draft.remove)||options.isError} onChange={e=>change({wbsId:e.target.value||null})}><MenuItem value="">{t.choose}</MenuItem>{!options.isError&&options.data?.data.wbs.map(w=><MenuItem key={w.id} value={w.id}>{w.wbsCode} · {w.wbsName}</MenuItem>)}</TextField>
  <TextField select label={t.costCode} value={draft.costCodeId??''} disabled={disabled||Boolean(draft.remove)||options.isError} onChange={e=>change({costCodeId:e.target.value||null})}><MenuItem value="">{t.choose}</MenuItem>{!options.isError&&options.data?.data.costCodes.map(w=><MenuItem key={w.id} value={w.id}>{w.costCode} · {w.costName}</MenuItem>)}</TextField>
  <TextField label={t.remarks} value={draft.remarks??''} disabled={disabled||Boolean(draft.remove)} onChange={e=>change({remarks:e.target.value||null})}/>
  <Button disabled={disabled||Boolean(draft.remove)} onClick={()=>change({remove:true})}>{t.remove}</Button>
 </Stack></Paper>;
}
function Draft({order,scope,actor,onSaved}:{order:XpPo;scope:string;actor:XpActor;onSaved:()=>void}){
 const t=xpLabels[useContext(MonetaryLocaleContext)], [header,setHeader]=useState<XpHeader>(()=>Object.fromEntries(headerKeys.map(k=>[k,order[k]])) as XpHeader),
 [exception,setException]=useState(''),[add,setAdd]=useState<string[]>([]),[lines,setLines]=useState<DraftLine[]>(()=>order.lines.map(l=>({lineId:l.id,quantity:l.quantity,unitPrice:l.unitPrice,wbsId:l.wbsId,costCodeId:l.costCodeId,remarks:l.remarks})));
 const c=useXpCommand(scope,onSaved);
 return <Stack spacing={1}><XpNotice c={c}/>
  {headerKeys.map(k=><TextField key={k} label={t[k]} value={header[k]??''} disabled={c.locked} onChange={e=>setHeader(h=>({...h,[k]:e.target.value||null}))}/>)}
  <TextField label={t.supplierQuoteExceptionReason} value={exception} disabled={c.locked} onChange={e=>setException(e.target.value)}/>
  {order.lines.map((line,index)=><LineEditor key={line.id} line={line} draft={lines[index]!} scope={scope} disabled={c.locked} change={p=>setLines(ls=>ls.map((l,i)=>i===index?{...l,...p}:l))}/>)}
  {actor.permissions.includes('procurement.po.create')&&<AwardPicker scope={scope} supplier={order.supplierId} disabled={c.locked} onSelect={setAdd}/>}
  <Button variant="contained" disabled={c.locked} onClick={()=>{const body={requestKey:crypto.randomUUID(),expectedUpdatedAt:order.updatedAt,header:{...header,...(exception?{supplierQuoteExceptionReason:exception}:{})},lines:lines.map(l=>l.remove?{lineId:l.lineId,remove:true as const}:l),addAwardIds:[...add]};c.send(()=>xpApi.edit(order.id,body));}}>{t.save}</Button>
 </Stack>;
}
function Dispatch({order,scope,actor}:{order:XpPo;scope:string;actor:XpActor}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],q=useXpRead(scope,['dispatch',order.id],()=>xpApi.dispatchHistory(order.id));
 const [kind,setKind]=useState<XpDispatch['kind']>('DISPATCH'),[channel,setChannel]=useState<XpDispatch['channel']>('EMAIL'),[recipient,setRecipient]=useState(''),[reference,setReference]=useState(''),[ack,setAck]=useState('');
 const c=useXpCommand(scope,()=>{setReference('');setAck('');});
 const events=q.isError?[]:q.data?.data??[];
 return <Stack spacing={1}><Alert severity="info">{t.manual}</Alert><XpNotice c={c}/>{q.isError&&<Alert severity="error">{t.error}</Alert>}
  {events.map(e=><Paper key={e.id} variant="outlined" sx={{p:1}}>{e.kind} · {e.channel} · {e.recipient} · {e.evidenceReference}</Paper>)}
  {actor.roleCodes.includes('PROCUREMENT_OFFICER')&&actor.permissions.includes('procurement.po.edit')&&<>
   <TextField select label={t.dispatch} value={kind} disabled={c.locked} onChange={e=>setKind(e.target.value as XpDispatch['kind'])}><MenuItem value="DISPATCH">{t.dispatch}</MenuItem><MenuItem value="ACKNOWLEDGMENT">{t.ack}</MenuItem></TextField>
   <TextField select label={t.channel} value={channel} disabled={c.locked} onChange={e=>setChannel(e.target.value as XpDispatch['channel'])}><MenuItem value="EMAIL">EMAIL</MenuItem><MenuItem value="LINE">LINE</MenuItem></TextField>
   {kind==='ACKNOWLEDGMENT'&&<TextField select label={t.original} value={ack} disabled={c.locked} onChange={e=>setAck(e.target.value)}><MenuItem value="">{t.choose}</MenuItem>{events.filter(e=>e.kind==='DISPATCH').map(e=><MenuItem key={e.id} value={e.id}>{e.recordedAt} · {e.recipient}</MenuItem>)}</TextField>}
   <TextField label={t.recipient} value={recipient} disabled={c.locked} onChange={e=>setRecipient(e.target.value)}/><TextField label={t.reference} value={reference} disabled={c.locked} onChange={e=>setReference(e.target.value)}/>
   <Button disabled={c.locked||recipient.trim().length<3||reference.trim().length<3||(kind==='ACKNOWLEDGMENT'?!ack:order.approvalState!=='APPROVED'||Boolean(order.cancelledAt))} onClick={()=>{const body={requestKey:crypto.randomUUID(),kind,channel,recipient,evidenceReference:reference,acknowledgesEventId:kind==='ACKNOWLEDGMENT'?ack:null};c.send(()=>xpApi.dispatch(order.id,body));}}>{kind==='DISPATCH'?t.dispatch:t.ack}</Button>
  </>}
 </Stack>;
}
function Detail({id,scope,actor,latest,onOpen}:{id:string;scope:string;actor:XpActor;latest:boolean;onOpen:(id:string)=>void}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],q=useXpRead(scope,['order',id],()=>xpApi.order(id)),[workflow,setWorkflow]=useState(''),[reason,setReason]=useState(''),[comment,setComment]=useState(''),[pdfError,setPdfError]=useState(false);
 const workflows=useXpRead(scope,['po-workflows'],purchaseOrdersApi.workflows,actor.permissions.includes('procurement.po.submit'));
 const c=useXpCommand(scope,data=>{const next=savedId(data);if(next&&next!==id)onOpen(next);});
 if(q.isError)return <Alert severity="error">{t.error}</Alert>;
 const o=q.data?.data;if(!o)return null;
 const draft=!o.submittedAt&&!o.cancelledAt&&latest;
 async function download(){setPdfError(false);try{const {blob,fileName}=await xpApi.pdf(id);const url=URL.createObjectURL(blob);try{const a=document.createElement('a');a.href=url;a.download=fileName??'purchase-order.pdf';a.click();}finally{URL.revokeObjectURL(url);}}catch{setPdfError(true);}}
 return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}><Typography variant="h6">{o.displayNumber??o.poNumber} · {t.revision} {o.revisionNo} · THB</Typography><Typography>{t.status}: {o.approvalState??'DRAFT'}</Typography><XpNotice c={c}/>
 {draft&&actor.permissions.includes('procurement.po.edit')?<Draft key={o.updatedAt} order={o} scope={scope} actor={actor} onSaved={()=>void q.refetch()}/>:o.lines.map(l=><Typography key={l.id}>{l.description} · {l.quantity} {l.uomCode} · THB {l.amount}</Typography>)}
 {draft&&actor.permissions.includes('procurement.po.submit')&&<Stack direction="row"><TextField select label={t.workflow} value={workflow} disabled={c.locked||workflows.isError} onChange={e=>setWorkflow(e.target.value)}><MenuItem value="">{t.choose}</MenuItem>{!workflows.isError&&workflows.data?.data.map(w=><MenuItem key={w.id} value={w.workflowCode}>{w.workflowName}</MenuItem>)}</TextField><Button disabled={c.locked||!workflow} onClick={()=>{const body={requestKey:crypto.randomUUID(),expectedUpdatedAt:o.updatedAt,workflowCode:workflow};c.send(()=>xpApi.submit(id,body));}}>{t.submit}</Button></Stack>}
 {latest&&!o.cancelledAt&&['APPROVED','REJECTED'].includes(o.approvalState??'')&&actor.permissions.includes('procurement.po.revise')&&<Stack><TextField label={t.reason} value={reason} disabled={c.locked} onChange={e=>setReason(e.target.value)}/><Button disabled={c.locked||!reason.trim()} onClick={()=>{const body={requestKey:crypto.randomUUID(),expectedUpdatedAt:o.updatedAt,reason};c.send(()=>xpApi.revise(id,body));}}>{t.revise}</Button></Stack>}
 {o.approvalState==='SUBMITTED'&&actor.permissions.includes('procurement.po.approve')&&<Stack><TextField label={t.comment} value={comment} disabled={c.locked} onChange={e=>setComment(e.target.value)}/><Stack direction="row"><Button disabled={c.locked} onClick={()=>c.send(()=>xpApi.decide(id,{action:'APPROVE',comment}))}>{t.approve}</Button><Button disabled={c.locked} onClick={()=>c.send(()=>xpApi.decide(id,{action:'REJECT',comment}))}>{t.reject}</Button></Stack></Stack>}
 {o.approvalState==='APPROVED'&&!o.cancelledAt&&<Button onClick={()=>void download()}>{t.pdf}</Button>}{pdfError&&<Alert severity="error">{t.error}</Alert>}
 <Dispatch order={o} scope={scope} actor={actor}/>
 </Stack></Paper>;
}
// Mounted only by the future admitted workspace; no App navigation changes.
export function XpPurchaseOrdersPanel({actor}:{actor:XpActor}){
 if(!actor.userId||!actor.permissions.includes('procurement.po.view'))return null;
 const scope=xpUiScope(actor);
 return <Workspace key={scope} scope={scope} actor={actor}/>;
}
function Workspace({scope,actor}:{scope:string;actor:XpActor}){
 const t=xpLabels[useContext(MonetaryLocaleContext)], [pages,setPages]=useState<Array<string|undefined>>([undefined]),[open,setOpen]=useState(''),[awardIds,setAwards]=useState<string[]>([]),[remarks,setRemarks]=useState('');
 const q=useXpRead(scope,['orders',pages.at(-1)],()=>xpApi.orders(pages.at(-1))),c=useXpCommand(scope,data=>{const id=savedId(data);if(id)setOpen(id);setAwards([]);setRemarks('');});
 return <Stack spacing={2}><Typography variant="h6">{t.orders}</Typography><XpNotice c={c}/>
 {actor.permissions.includes('procurement.po.create')&&<Paper variant="outlined" sx={{p:2}}><Stack spacing={1}><AwardPicker key={c.busy?'busy':'ready'} scope={scope} disabled={c.locked} onSelect={setAwards}/><TextField label={t.remarks} value={remarks} disabled={c.locked} onChange={e=>setRemarks(e.target.value)}/><Button disabled={c.locked||awardIds.length<2} onClick={()=>{const body={requestKey:crypto.randomUUID(),awardIds:[...awardIds],remarks:remarks||null};c.send(()=>xpApi.create(body));}}>{t.create}</Button></Stack></Paper>}
 {q.isError?<Alert severity="error">{t.error}</Alert>:<Paper variant="outlined" sx={{p:1}}><Stack>{q.data?.data.items.map(o=><Button key={o.id} onClick={()=>setOpen(o.id)}>{o.number} · {t.revision} {o.revisionNo} · {o.approvalState??'DRAFT'}</Button>)}<Stack direction="row"><Button disabled={pages.length<2} onClick={()=>setPages(p=>p.slice(0,-1))}>{t.previous}</Button><Button disabled={!q.data?.data.nextCursor} onClick={()=>setPages(p=>[...p,q.data!.data.nextCursor!])}>{t.next}</Button></Stack></Stack></Paper>}
 {open&&!q.isError&&<Detail key={open} id={open} scope={scope} actor={actor} latest={q.data?.data.items.find(o=>o.id===open)?.isLatest??false} onOpen={setOpen}/>}
 </Stack>;
}
