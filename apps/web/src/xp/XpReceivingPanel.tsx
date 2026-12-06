import {Alert,Button,Checkbox,FormControlLabel,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import {useContext,useEffect,useRef,useState} from 'react';
import {xpApi,type XpPo,type XpRoot,type XpChild,type XpCapture} from '../api/xp';
import {receivingApi} from '../api/receiving';
import {inventoryApi} from '../api/inventory';
import {documentsApi} from '../api/documents';
import {MonetaryLocaleContext} from '../role-ui/monetary-presentation';
import {receivingLabels} from '../inventory/receiving-labels';
import {xpLabels} from './xp-labels';
import {useXpCommand,useXpRead,xpUiScope,savedId,XpCommandBoundary,type XpActor} from './xp-ui-state';
import {XpNotice} from './XpPurchaseOrdersPanel';
import {quantitiesConserve} from './xp-receiving-quantities';
import {isXpCurrentChoice,missingXpChoices} from './xp-current-choice';
const conditions=['NORMAL','SHORT','EXCESS','WRONG','DAMAGED'] as const;
const conditionLabel=(labels:typeof xpLabels.en,value:string)=>{const condition=conditions.find(condition=>condition===value);return condition?labels[condition]:value;};
const purposes=['DELIVERY_NOTE','RECEIVER_SIGNATURE','CONDITION_PHOTO','QUALITY_RESULT'] as const;
const localTime=()=>{const d=new Date();return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);};
const custodyStatus=(labels:typeof receivingLabels.en,status:string)=>status==='HELD'||status==='CHECKED'||status==='VOID'?labels[status]:status;
const can=(actor:XpActor,...caps:string[])=>caps.every(p=>actor.permissions.includes(p));
type Allocation={selected:boolean;observedQuantity:string;goodQuantity:string;condition:typeof conditions[number];note:string;qualityRequired:boolean};
type Quantity={observedQuantity:string;goodQuantity:string};
const emptyQuantity=():Quantity=>({observedQuantity:'',goodQuantity:''});
const emptyAllocation=():Allocation=>({selected:false,...emptyQuantity(),condition:'NORMAL',note:'',qualityRequired:false});
function Capture({po,scope,onSaved,replacement,current=true}:{po:XpPo;scope:string;onSaved:(id:string)=>void;replacement?:XpRoot;current?:boolean}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],materials=po.lines.filter(l=>l.lineType==='MATERIAL'&&l.materialId),
 [allocations,setAllocations]=useState<Record<string,Allocation>>(()=>Object.fromEntries(materials.map(l=>[l.id,emptyAllocation()]))),
 [totals,setTotals]=useState<Record<string,Quantity>>({}),[warehouse,setWarehouse]=useState(replacement?.warehouseId??''),[date,setDate]=useState(localTime),
 [receiver,setReceiver]=useState(replacement?.receiverName??''),[reason,setReason]=useState(''),[reference,setReference]=useState(replacement?.externalReference??'');
 const selected=materials.filter(l=>allocations[l.id]?.selected);
 const missing=missingXpChoices(materials,Object.keys(allocations).filter(id=>allocations[id]?.selected),l=>l.id);
 const groups=[...new Map(selected.map(l=>[l.materialId+':'+l.uomId,l])).entries()];
 const project=selected[0]?.projectId??'';
 const [warehousePages,setWarehousePages]=useState<Array<string|undefined>>([undefined]);
 const warehouses=useXpRead(scope,['receiving-warehouses',project,warehousePages.at(-1)],
  ()=>receivingApi.choices(project,'warehouses',warehousePages.at(-1)),Boolean(project)&&current&&!replacement);
 const centralOnly=selected.some(l=>l.projectId!==project);
 const warehouseOptions=warehouses.data?.data.items.filter(w=>w.projectId===null||(!centralOnly&&w.projectId===project))??[];
 function changeWarehousePage(pages:Array<string|undefined>){setWarehouse('');setWarehousePages(pages);}
 const c=useXpCommand(scope,data=>{const id=savedId(data);if(id)onSaved(id);});
 function change(id:string,patch:Partial<Allocation>){setAllocations(ls=>({...ls,[id]:{...(ls[id]??emptyAllocation()),...patch}}));}
 function selectAllocation(id:string,checked:boolean){
  change(id,{selected:checked});
  if(replacement)return;
  const next=materials.filter(line=>line.id===id?checked:allocations[line.id]?.selected);
  const nextProject=next[0]?.projectId??'';
  if(nextProject!==project){
   changeWarehousePage([undefined]);
  }else if(next.some(line=>line.projectId!==project)&&!warehouseOptions.some(w=>w.id===warehouse&&w.projectId===null)){
   setWarehouse('');
  }
 }
 const warehouseCurrent=isXpCurrentChoice(warehouseOptions,warehouse,w=>w.id);
 const reconciled=selected.length>0&&groups.every(([key])=>{
  const group=selected.filter(l=>l.materialId+':'+l.uomId===key);
  return quantitiesConserve(totals[key],group.map(l=>({input:allocations[l.id]!,ordered:l.remainingReceiptQuantity})));
 });
 const valid=current&&missing.length===0&&reconciled&&Boolean((replacement?warehouse===replacement.warehouseId:warehouseCurrent)&&
  receiver.trim()&&reason.trim()&&(replacement||Number.isFinite(Date.parse(date))));
 function save(){
  if(!valid)return;
  const body:XpCapture={requestKey:crypto.randomUUID(),orderId:po.id,warehouseId:warehouse,receivedAt:replacement?.receivedAt??new Date(date).toISOString(),receiverName:receiver,reason,externalReference:replacement?replacement.externalReference:reference||null,...(replacement?{supersedesId:replacement.id,expectedRootVersion:replacement.version}:{}),
   physicalLines:groups.map(([key,l])=>({materialId:l.materialId!,uomId:l.uomId,...totals[key]!})),
   allocations:selected.map(l=>{const a=allocations[l.id]!;return {physicalLineNo:groups.findIndex(([k])=>k===l.materialId+':'+l.uomId)+1,
    purchaseOrderLineId:l.id,observedQuantity:a.observedQuantity,goodQuantity:a.goodQuantity,condition:a.condition,note:a.note,qualityRequired:a.qualityRequired};})};
  c.send(()=>xpApi.capture(body),true);
 }
 if(!current)return null;
 return <Paper variant="outlined" sx={{p:2}}><Stack spacing={1}><Typography variant="h6">{replacement?t.replaceRoot:t.capture}</Typography>{replacement&&<Alert severity="info">{t.replacementNotice}</Alert>}
  {missing.length>0&&<Alert severity="warning">{t.selectionUnavailable}<Button disabled={c.locked} onClick={()=>setAllocations(ls=>Object.fromEntries(Object.entries(ls).filter(([id])=>!missing.includes(id))))}>{t.remove}</Button></Alert>}
  {materials.map(l=>{const a=allocations[l.id]??emptyAllocation();return <Paper key={l.id} variant="outlined" sx={{p:1}}><Stack spacing={1}>
   <FormControlLabel label={l.projectCode+' · '+l.projectName+' · '+l.description+' · '+l.uomCode+' · '+l.quantity} control={<Checkbox checked={a.selected} disabled={c.locked} onChange={e=>selectAllocation(l.id,e.target.checked)}/>}/>
   {l.remainingReceiptQuantity!==null&&<Typography>{t.remainingReceiptQuantity}: {l.remainingReceiptQuantity} {l.uomCode}</Typography>}
   {a.selected&&<><Typography>{t.allocation}</Typography><TextField label={t.observed} value={a.observedQuantity} disabled={c.locked} onChange={e=>change(l.id,{observedQuantity:e.target.value})}/><TextField label={t.good} value={a.goodQuantity} disabled={c.locked} onChange={e=>change(l.id,{goodQuantity:e.target.value})}/>
   <TextField select label={t.condition} value={a.condition} disabled={c.locked} onChange={e=>change(l.id,{condition:e.target.value as Allocation['condition']})}>{conditions.map(v=><MenuItem key={v} value={v}>{t[v]}</MenuItem>)}</TextField>
   <TextField label={t.note} value={a.note} disabled={c.locked} onChange={e=>change(l.id,{note:e.target.value})}/><FormControlLabel label={t.quality} control={<Checkbox checked={a.qualityRequired} disabled={c.locked} onChange={e=>change(l.id,{qualityRequired:e.target.checked})}/>}/></>}
  </Stack></Paper>;})}
  {groups.map(([key,l])=><Paper key={key} variant="outlined" sx={{p:1}}><Stack spacing={1}><Typography>{t.physical} · {l.materialCode??l.description} · {l.uomCode}</Typography>
   {(['observedQuantity','goodQuantity'] as const).map(k=><TextField key={k} label={k==='observedQuantity'?t.observed:t.good} value={totals[key]?.[k]??''} disabled={c.locked} onChange={e=>setTotals(v=>({...v,[key]:{...(v[key]??emptyQuantity()),[k]:e.target.value}}))}/>)}
  </Stack></Paper>)}
  {replacement?<Typography>{t.warehouse}: {replacement.warehouseId} · {t.receivedAt}: {replacement.receivedAt}</Typography>:<><TextField select label={t.warehouse} value={warehouseCurrent?warehouse:'' } disabled={c.locked||!warehouses.data} onChange={e=>setWarehouse(e.target.value)}><MenuItem value="">{t.choose}</MenuItem>{warehouseOptions.map(w=><MenuItem key={w.id} value={w.id}>{w.warehouseName??w.id}</MenuItem>)}</TextField>
  {(warehousePages.length>1||warehouses.data?.data.nextCursor)&&<Stack direction="row">
   <Button disabled={c.locked||warehousePages.length<2} onClick={()=>changeWarehousePage(warehousePages.slice(0,-1))}>{t.previous}</Button>
   <Button disabled={c.locked||!warehouses.data?.data.nextCursor} onClick={()=>changeWarehousePage([...warehousePages,warehouses.data!.data.nextCursor!])}>{t.next}</Button>
  </Stack>}
  <TextField label={t.receivedAt} type="datetime-local" value={date} disabled={c.locked} onChange={e=>setDate(e.target.value)} slotProps={{inputLabel:{shrink:true}}}/></>}
  <TextField label={t.receiver} value={receiver} disabled={c.locked} onChange={e=>setReceiver(e.target.value)}/><TextField label={t.reason} value={reason} disabled={c.locked} onChange={e=>setReason(e.target.value)}/><TextField label={t.reference} value={reference} disabled={c.locked||Boolean(replacement)} onChange={e=>setReference(e.target.value)}/>
  {selected.length>0&&!reconciled&&<Alert severity="info">{t.receiptQuantityMismatch}</Alert>}
  <Button data-testid="xp-capture-delivery" variant="contained" disabled={c.locked||!valid} onClick={save}>{replacement?t.replaceRoot:t.capture}</Button>
 </Stack></Paper>;
}
function Evidence({root,scope}:{root:XpRoot;scope:string}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],types=useXpRead(scope,['document-types'],documentsApi.typeOptions,root.canAttach);
 const [type,setType]=useState(''),[purpose,setPurpose]=useState<typeof purposes[number]>('DELIVERY_NOTE'),[signature,setSignature]=useState(false),[replace,setReplace]=useState(''),[reason,setReason]=useState(''),[file,setFile]=useState<File|null>(null);
 const typeCurrent=isXpCurrentChoice(types.data?.data,type,d=>d.id);
 const replaceCurrent=!replace||isXpCurrentChoice(root.evidence.filter(e=>e.active&&e.purpose===purpose),replace,e=>e.id);
 const c=useXpCommand(scope,()=>{setFile(null);setReason('');setReplace('');});
 const [downloadError,setDownloadError]=useState(false);
 const live=useRef(false);
 useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
 async function download(evidenceId:string){
  setDownloadError(false);
  try{
   const {blob,fileName}=await xpApi.evidenceDownload(root.id,evidenceId);
   if(!live.current)return;
   const url=URL.createObjectURL(blob);
   try{const link=document.createElement('a');link.href=url;link.download=fileName??'evidence';link.click();}
   finally{URL.revokeObjectURL(url);}
  }catch{if(live.current)setDownloadError(true);}
 }
 return <Stack spacing={1}><Typography variant="h6">{t.evidence}</Typography>
  {downloadError&&<Alert severity="error">{t.error}</Alert>}
  {root.evidence.map(e=><Stack key={e.id} direction="row" alignItems="center">
   <Typography>{t[e.purpose as typeof purposes[number]]??e.purpose} · {e.recordedAt} · {e.active?'✓':'—'}</Typography>
   {e.active&&<Button onClick={()=>void download(e.id)}>{t.downloadEvidence}</Button>}
  </Stack>)}
  {root.canAttach&&<>
   <TextField select label={t.documentType} value={typeCurrent?type:''} disabled={c.locked||!types.data} onChange={e=>setType(e.target.value)}><MenuItem value="">{t.choose}</MenuItem>{types.data?.data.map(d=><MenuItem key={d.id} value={d.id}>{d.documentTypeCode} · {d.documentTypeName}</MenuItem>)}</TextField>
   <TextField select label={t.purpose} value={purpose} disabled={c.locked} onChange={e=>{setPurpose(e.target.value as typeof purpose);setSignature(false);setReplace('');}}>{purposes.map(p=><MenuItem key={p} value={p}>{t[p]}</MenuItem>)}</TextField>
   {purpose==='RECEIVER_SIGNATURE'&&<FormControlLabel label={t.signature} control={<Checkbox checked={signature} disabled={c.locked} onChange={e=>setSignature(e.target.checked)}/>}/>}
   <TextField select label={t.replace} value={replaceCurrent?replace:''} disabled={c.locked} onChange={e=>setReplace(e.target.value)}><MenuItem value="">{t.choose}</MenuItem>{root.evidence.filter(e=>e.active&&e.purpose===purpose).map(e=><MenuItem key={e.id} value={e.id}>{e.recordedAt}</MenuItem>)}</TextField>
   <Button component="label" disabled={c.locked}>{t.file}<input hidden type="file" accept="application/pdf,image/png,image/jpeg" onChange={e=>{setFile(e.target.files?.[0]??null);e.target.value='';}}/></Button>
   {file&&<Typography>{file.name}</Typography>}<TextField label={t.reason} value={reason} disabled={c.locked} onChange={e=>setReason(e.target.value)}/>
   <Button disabled={c.locked||!file||!typeCurrent||!replaceCurrent||!reason.trim()||(purpose==='RECEIVER_SIGNATURE'&&!signature)} onClick={()=>{if(!file)return;const metadata={requestKey:crypto.randomUUID(),expectedVersion:root.version,documentTypeId:type,purpose,signatureConfirmed:signature,supersedesId:replace||null,reason};const selected=file;c.send(()=>xpApi.evidence(root.id,metadata,selected),true);}}>{t.upload}</Button>
  </>}
 </Stack>;
}
function RootDetail({id,scope,po,onSaved}:{id:string;scope:string;po:XpPo;onSaved:(id:string)=>void}){
 const locale=useContext(MonetaryLocaleContext),t=xpLabels[locale],q=useXpRead(scope,['root',id],()=>xpApi.root(id)),[reason,setReason]=useState(''),[replace,setReplace]=useState(false);
 const c=useXpCommand(scope,()=>setReason(''));
 if(q.isError)return <Alert severity="error">{t.error}</Alert>;
 const root=q.data?.data;if(!root)return null;
 return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}><Typography variant="h6">{t.root} · {custodyStatus(receivingLabels[locale],root.status)} · {root.receivedAt}</Typography>
  {root.children.map(child=><Paper key={child.id} variant="outlined" sx={{p:1}}><Typography>{t.project} {child.projectId}</Typography>{child.lines.map(l=><Typography key={l.id}>{l.description} · {l.observedQuantity} / {l.goodQuantity} {l.uomCode}</Typography>)}</Paper>)}
  <Evidence key={root.version} root={root} scope={scope}/>
  {(root.canCheck||root.canReturn||root.canVoid)&&root.children.length>0&&<Stack><TextField label={t.reason} value={reason} disabled={c.locked} onChange={e=>setReason(e.target.value)}/>{root.canCheck&&<Button disabled={c.locked||!reason.trim()} onClick={()=>{const body={requestKey:crypto.randomUUID(),expectedRootVersion:root.version,reason};c.send(()=>xpApi.check(root.children[0]!.id,body),true);}}>{t.check}</Button>}{root.canReturn&&<Button disabled={c.locked||!reason.trim()} onClick={()=>{const body={requestKey:crypto.randomUUID(),expectedRootVersion:root.version,reason};c.send(()=>xpApi.rootReturn(root.id,body),true);}}>{t.returnRoot}</Button>}{root.canVoid&&<Button color="error" disabled={c.locked||!reason.trim()} onClick={()=>{const body={requestKey:crypto.randomUUID(),expectedRootVersion:root.version,reason};c.send(()=>xpApi.rootVoid(root.id,body),true);}}>{t.voidRoot}</Button>}</Stack>}
  {root.canReplace&&root.orderId===po.id&&<><Button disabled={c.locked} onClick={()=>setReplace(v=>!v)}>{t.replaceRoot}</Button>{replace&&<Capture key={root.id+':'+root.version} po={po} scope={scope} replacement={root} onSaved={onSaved}/>}</>}
 </Stack></Paper>;
}
function ReceiptActions({child,scope,actor}:{child:XpChild;scope:string;actor:XpActor}){
 const t=xpLabels[useContext(MonetaryLocaleContext)],receipt=child.receipt,
 [remarks,setRemarks]=useState(''),[workflow,setWorkflow]=useState(''),[date,setDate]=useState(''),[comment,setComment]=useState(''),[reason,setReason]=useState('');
 const workflows=useXpRead(scope,['receipt-workflows'],inventoryApi.receiptWorkflows,can(actor,'inventory.receipt.submit'));
 const workflowCurrent=isXpCurrentChoice(workflows.data?.data,workflow,w=>w.workflowCode);
 const c=useXpCommand(scope,()=>{setComment('');setReason('');});
 return <Stack spacing={1}>{receipt&&<Typography>{t.receipt} · {receipt.receiptNumber} · {receipt.reversedAt?'REVERSED':receipt.approvalState??'DRAFT'}</Typography>}
 {!receipt&&child.status==='CHECKED'&&can(actor,'inventory.receipt.create','documents.document.view')&&<><TextField label={t.remarks} value={remarks} disabled={c.locked} onChange={e=>setRemarks(e.target.value)}/><Button disabled={c.locked} onClick={()=>{const body={requestKey:crypto.randomUUID(),childId:child.id,expectedChildVersion:child.version,remarks:remarks||null};c.send(()=>xpApi.createReceipt(body),true);}}>{t.createGr}</Button></>}
 {receipt&&!receipt.submittedAt&&can(actor,'inventory.receipt.submit','documents.document.view')&&<><TextField select label={t.workflow} value={workflowCurrent?workflow:''} disabled={c.locked||!workflows.data} onChange={e=>setWorkflow(e.target.value)}><MenuItem value="">{t.choose}</MenuItem>{workflows.data?.data.map(w=><MenuItem key={w.workflowCode} value={w.workflowCode}>{w.workflowName}</MenuItem>)}</TextField>
  <TextField label={t.date} type="date" value={date} disabled={c.locked} onChange={e=>setDate(e.target.value)} slotProps={{inputLabel:{shrink:true}}}/><Button disabled={c.locked||!workflowCurrent} onClick={()=>c.send(()=>xpApi.submitReceipt(receipt.id,{workflowCode:workflow,...(date?{conversionBusinessDate:date}:{})}))}>{t.submit}</Button></>}
 {receipt&&receipt.approvalState==='SUBMITTED'&&can(actor,'inventory.receipt.approve','documents.document.view')&&<><TextField label={t.comment} value={comment} disabled={c.locked} onChange={e=>setComment(e.target.value)}/><Stack direction="row"><Button disabled={c.locked} onClick={()=>{const body={action:'APPROVE' as const,postKey:crypto.randomUUID(),comment};c.send(()=>xpApi.decideReceipt(receipt.id,body));}}>{t.approve}</Button><Button disabled={c.locked} onClick={()=>c.send(()=>xpApi.decideReceipt(receipt.id,{action:'REJECT',comment}))}>{t.reject}</Button></Stack></>}
 {receipt?.postedAt&&!receipt.reversedAt&&can(actor,'inventory.receipt.reverse')&&<><TextField label={t.reason} value={reason} disabled={c.locked} onChange={e=>setReason(e.target.value)}/><Button disabled={c.locked||!reason.trim()} onClick={()=>{const body={reversalKey:crypto.randomUUID(),reason};c.send(()=>xpApi.reverseReceipt(receipt.id,body),true);}}>{t.reverse}</Button></>}
 </Stack>;
}
function ChildDetail({id,scope,actor}:{id:string;scope:string;actor:XpActor}){
 const locale=useContext(MonetaryLocaleContext),t=xpLabels[locale],labels=receivingLabels[locale];
 const q=useXpRead(scope,['child',id],()=>xpApi.child(id));
 if(q.isError)return <Alert severity="error">{t.error}</Alert>;
 const child=q.data?.data;if(!child)return null;
 const late=child.deadline==='OVERDUE'||child.deadline==='LINKED_LATE';
 return <Paper variant="outlined" sx={{p:2}}><Stack spacing={1}><Typography variant="h6">{t.child} · {custodyStatus(labels,child.status)}</Typography>
 <Alert severity={late?'warning':'info'}>{labels[child.deadline]} · {labels.due} {child.poLinkDueAt}</Alert>
 {child.lines.map(l=><Typography key={l.id}>{l.description} · {l.observedQuantity} / {l.goodQuantity} {l.uomCode} · {conditionLabel(t,l.condition)}</Typography>)}
 <ReceiptActions child={child} scope={scope} actor={actor}/></Stack></Paper>;
}
function Workspace({scope,actor}:{scope:string;actor:XpActor}){
 const locale=useContext(MonetaryLocaleContext),t=xpLabels[locale],labels=receivingLabels[locale];
 const [project,setProject]=useState(''),[child,setChild]=useState(''),[childPages,setChildPages]=useState<Array<string|undefined>>([undefined]),
 [order,setOrder]=useState(''),[root,setRoot]=useState(''),[orderPages,setOrderPages]=useState<Array<string|undefined>>([undefined]);
 const [captureVersion,setCaptureVersion]=useState(0);
 const full=can(actor,'procurement.po.view','documents.document.view')&&(can(actor,'inventory.receiving.capture')||(actor.roleCodes.includes('PROCUREMENT_OFFICER')&&can(actor,'inventory.receiving.check')));
 const projects=useXpRead(scope,['receiving-projects'],receivingApi.projects);
 const activeProject=isXpCurrentChoice(projects.data?.data,project,p=>p.id);
 const children=useXpRead(scope,['children',project,childPages.at(-1)],()=>xpApi.children(project,childPages.at(-1)),activeProject);
 const orders=useXpRead(scope,['orders',orderPages.at(-1)],()=>xpApi.orders(orderPages.at(-1)),full);
 const activeOrder=full&&isXpCurrentChoice(orders.data?.data.items,order,o=>o.id);
 const orderDetail=useXpRead(scope,['order',order],()=>xpApi.order(order),activeOrder);
 const retainedOrder=full&&isXpCurrentChoice(orders.retainedData?.data.items,order,o=>o.id)?orderDetail.retainedData?.data:undefined;
 const roots=useXpRead(scope,['roots',order],()=>xpApi.roots(order),activeOrder);
 const activeRoot=activeOrder&&isXpCurrentChoice(roots.data?.data,root,r=>r.id);
 const activeChild=activeProject&&isXpCurrentChoice(children.data?.data.items,child,c=>c.id);
 const c=useXpCommand(scope,()=>{}),commandLocked=c.locked;
 return <Stack spacing={2}><Typography variant="h6">{t.receiving}</Typography><XpNotice c={c}/>
  {full&&<Paper variant="outlined" sx={{p:2}}><Stack spacing={1}><Typography>{t.root}</Typography><TextField select label={t.orders} value={activeOrder?order:''} disabled={c.locked||!orders.data} onChange={e=>{setOrder(e.target.value);setRoot('');}}><MenuItem value="">{t.choose}</MenuItem>{orders.data?.data.items.map(o=><MenuItem key={o.id} value={o.id}>{o.number} · {t.revision} {o.revisionNo}</MenuItem>)}</TextField>
   <Stack direction="row"><Button disabled={c.locked||orderPages.length<2} onClick={()=>{setOrder('');setRoot('');setOrderPages(p=>p.slice(0,-1));}}>{t.previous}</Button><Button disabled={c.locked||!orders.data?.data.nextCursor} onClick={()=>{setOrder('');setRoot('');setOrderPages(p=>[...p,orders.data!.data.nextCursor!]);}}>{t.next}</Button></Stack>
   {retainedOrder?.isCurrentApproved&&can(actor,'inventory.receiving.capture','inventory.receiving.link_po')&&<Capture key={order+':'+captureVersion} po={retainedOrder} current={Boolean(orderDetail.data)} scope={scope} onSaved={id=>{setRoot(id);setCaptureVersion(v=>v+1);}}/>}
   {roots.data?.data.map(r=><Button key={r.id} disabled={c.locked} onClick={()=>setRoot(r.id)}>{r.receivedAt} · {custodyStatus(labels,r.status)}</Button>)}
   {activeRoot&&orderDetail.data&&<RootDetail key={root} id={root} scope={scope} po={orderDetail.data.data} onSaved={setRoot}/>}
   {(orders.isError||orderDetail.isError||roots.isError)&&<Alert severity="error">{t.error}</Alert>}
  </Stack></Paper>}
  <TextField select label={t.project} value={activeProject?project:''} disabled={c.locked||!projects.data} onChange={e=>{setProject(e.target.value);setChild('');setChildPages([undefined]);}}><MenuItem value="">{t.choose}</MenuItem>{projects.data?.data.map(p=><MenuItem key={p.id} value={p.id}>{p.projectCode} · {p.projectName}</MenuItem>)}</TextField>
  {(projects.isError||children.isError)&&<Alert severity="error">{t.error}</Alert>}
  {activeProject&&children.data&&<><Paper variant="outlined" sx={{p:1}}><Stack>{children.data.data.items.map(c=><Button key={c.id} disabled={commandLocked} onClick={()=>setChild(c.id)}>{c.receivedAt} · {custodyStatus(labels,c.status)} · {labels[c.deadline]}</Button>)}
   <Stack direction="row"><Button disabled={c.locked||childPages.length<2} onClick={()=>{setChild('');setChildPages(p=>p.slice(0,-1));}}>{t.previous}</Button><Button disabled={c.locked||!children.data.data.nextCursor} onClick={()=>{setChild('');setChildPages(p=>[...p,children.data!.data.nextCursor!]);}}>{t.next}</Button></Stack></Stack></Paper>
   {activeChild&&<ChildDetail key={child} id={child} scope={scope} actor={actor}/>}</>}
 </Stack>;
}
// Separate full-root and Project-only custody UI, never mounted before admission.
export function XpReceivingPanel({actor}:{actor:XpActor}){
 if(!actor.userId||!can(actor,'inventory.receiving.view','inventory.receipt.view'))return null;
 const scope=xpUiScope(actor);return <XpCommandBoundary key={scope} scope={scope}><Workspace scope={scope} actor={actor}/></XpCommandBoundary>;
}
