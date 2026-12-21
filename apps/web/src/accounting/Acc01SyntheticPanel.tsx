import {useEffect,useRef,useState} from 'react';
import {movementCsv} from './acc08-movement-csv.mjs';
import {profitLossCsv} from './acc08-profit-loss-csv.mjs';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography,Table,TableBody,TableCell,TableHead,TableRow} from '@mui/material';
import type {CurrentUser} from '../api/auth';
import {acc01Text,type Acc01Locale,type Acc01Label} from './acc01-i18n';
import {accApi} from './acc01-api';
import {closeReviewSelection} from './acc08-close-review';
import {reconcileCloseSources} from './acc08-close-source';
import {submitSyntheticLock} from './acc08-lock-receipt';
import type {AccAccount,AccCommand,AccDraft,AccLine,AccJournal} from './acc01-api';

type Props={user:CurrentUser;scopeId:string;language?:Acc01Locale};
type Edit={draftId:string;expectedVersion:number;command:AccCommand};
const event=()=>'SYNTHETIC:'+crypto.randomUUID();
const newLine=(side:AccLine['side']):AccLine=>({accountId:'',projectId:null,side,amount:''});
const day=(v:string)=>v.slice(0,10);
/** Unmounted synthetic-only panel. Never grants capabilities or changes live navigation. */
export function Acc01SyntheticPanel(props:Props){
 const {user,scopeId}=props;
 if(!user.permissions.includes('accounting.synthetic.view'))return null;
 return <ScopedPanel key={JSON.stringify([user.id,user.companyId,scopeId,[...user.permissions].sort(),[...user.roleCodes].sort()])} {...props}/>;
}
function ScopedPanel({user,scopeId,language='en'}:Props){
 const queryClient=useQueryClient();
 const t=(label:Acc01Label)=>acc01Text(language,label);
 const can=(cap:string)=>user.permissions.includes('accounting.synthetic.'+cap);
 const [periodId,setPeriodId]=useState('');
 const [closeRequested,setCloseRequested]=useState(false);
 const [pnlRequested,setPnlRequested]=useState(false);
 const [code,setCode]=useState('SYN-'),[name,setName]=useState(''),[accountType,setAccountType]=useState<AccAccount['accountType']>('ASSET');
 const [startDate,setStartDate]=useState(''),[endDate,setEndDate]=useState('');
 const [debitIds,setDebitIds]=useState<string[]>([]),[creditIds,setCreditIds]=useState<string[]>([]);
 const [edit,setEdit]=useState<Edit|null>(null),[preview,setPreview]=useState<{debit:string;credit:string}|null>(null);
 const [draftId,setDraftId]=useState(''),[journalKey,setJournalKey]=useState('');
 const [reverseDate,setReverseDate]=useState(''),[reversePeriod,setReversePeriod]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState(false),[notice,setNotice]=useState<Acc01Label|''>('');
 const lock=useRef(false),retry=useRef<(()=>Promise<void>)|null>(null);
 const exportTurn=useRef(0),[exportBusy,setExportBusy]=useState(false),[exportError,setExportError]=useState(false);
 useEffect(()=>{
  const hide=()=>{if(document.visibilityState==='hidden'){exportTurn.current++;setExportBusy(false);}};
  document.addEventListener('visibilitychange',hide);
  return ()=>{exportTurn.current++;document.removeEventListener('visibilitychange',hide);};
 },[]);
 const identity=['acc01-synthetic',user.id,user.companyId,scopeId,[...user.permissions].sort().join(','),[...user.roleCodes].sort().join(',')];
 const masterKey=[...identity,'master'];
 const reportKey=[...identity,'report',periodId];
 const master=useQuery({queryKey:masterKey,queryFn:async()=>{const [accounts,periods,mapping,projects]=await Promise.all([accApi.accounts(scopeId),accApi.periods(scopeId),accApi.mapping(scopeId),accApi.projects(scopeId)]);return {accounts,periods,mapping,projects};},retry:false,gcTime:0,refetchOnWindowFocus:true,refetchInterval:15000});
 const data=master.isError?undefined:master.data;
 const period=data?.periods.find(p=>p.id===periodId);
 const report=useQuery({queryKey:reportKey,queryFn:async()=>{const [drafts,journals,balance]=await Promise.all([accApi.drafts(scopeId,periodId),accApi.journals(scopeId,periodId),accApi.balanceExport(scopeId,periodId)]);return {drafts,journals,balance};},enabled:!!period,retry:false,gcTime:0,refetchOnWindowFocus:true,refetchInterval:15000});
 const rows=report.isError?undefined:report.data;
 const pnlKey=[...identity,'financial-movements',periodId];
 const pnlQuery=useQuery({queryKey:pnlKey,queryFn:()=>accApi.financialMovements(scopeId,periodId),enabled:!!period&&pnlRequested,retry:false,gcTime:0,refetchOnWindowFocus:true,refetchInterval:15000});
 const pnl=pnlRequested&&!pnlQuery.isError&&!pnlQuery.isFetching&&!master.isFetching&&!report.isError&&!report.isFetching?pnlQuery.data?.profitLoss:undefined;
 const closeCheck=useQuery({queryKey:[...identity,'close-preflight',periodId],queryFn:()=>accApi.closePreflight(scopeId,periodId),enabled:false,retry:false,gcTime:0});
 const closeSelection=closeReviewSelection(user.companyId,periodId,closeRequested,master,report,closeCheck);
 const closeSourceReady=closeSelection.ready&&reconcileCloseSources(user.companyId,periodId,data,rows);
 const closeLockReady=closeSourceReady&&closeSelection.canLock;
 const closeFacts=closeSourceReady?closeSelection.facts:undefined;
 const draftQuery=useQuery({queryKey:[...identity,'draft',draftId],queryFn:()=>accApi.draft(scopeId,draftId),enabled:!!period&&!!draftId,retry:false,gcTime:0});
 const journalQuery=useQuery({queryKey:[...identity,'journal',journalKey],queryFn:()=>accApi.journal(scopeId,journalKey),enabled:!!period&&!!journalKey,retry:false,gcTime:0});
 const draft=draftQuery.isError?undefined:draftQuery.data;
 const journal=journalQuery.isError?undefined:journalQuery.data;
 const currentDraft=!!draft&&!!rows&&!draft.journal&&!rows.drafts.some(x=>x.sourceEventKey===draft.sourceEventKey&&(x.version>draft.version||!!x.journal));
 const refresh=async()=>{await master.refetch();if(periodId)await report.refetch();if(pnlRequested&&periodId)await pnlQuery.refetch();if(draftId)await draftQuery.refetch();if(journalKey)await journalQuery.refetch();};
 const run=async(fn:()=>Promise<void>)=>{
  if(lock.current)return;lock.current=true;setBusy(true);setError(false);setNotice('');retry.current=fn;
  try{await fn();retry.current=null;setNotice('Recorded in synthetic scope.');await refresh();}
  catch{setError(true);await refresh();}
  finally{lock.current=false;setBusy(false);}
 };
 const blocked=busy||error;
 const changePeriod=(id:string)=>{setCloseRequested(false);setPnlRequested(false);exportTurn.current++;setExportBusy(false);setExportError(false);setPeriodId(id);setDraftId('');setJournalKey('');setEdit(null);setPreview(null);setReverseDate('');setReversePeriod('');};
 const exportReport=async(kind:'balance'|'pnl'='balance')=>{
  if(!period||exportBusy||blocked||master.isFetching||report.isFetching||report.isError||document.visibilityState!=='visible')return;
  if(kind==='pnl'&&(!pnl||pnlQuery.isFetching||pnlQuery.isError))return;
  const selected=period.id,turn=++exportTurn.current;setExportBusy(true);setExportError(false);
  const masterErrorCount=master.errorUpdateCount,reportErrorCount=report.errorUpdateCount,pnlErrorCount=pnlQuery.errorUpdateCount;
  try{
   // Fresh authorized read, not the previous cache; discard on scope/period
   // change, unmount or tab concealment.
   const fresh=kind==='pnl'?await accApi.financialMovements(scopeId,selected):await accApi.balanceExport(scopeId,selected);
   if(turn!==exportTurn.current||document.visibilityState!=='visible')return;
   // A parallel authority recheck can finish before this response. Read the
   // current query states because the click's render may still hold old data.
   const currentMaster=queryClient.getQueryState<typeof data>(masterKey);
   const currentReport=queryClient.getQueryState(reportKey);
   const currentPnl=queryClient.getQueryState(pnlKey);
   if(currentMaster?.status!=='success'||currentMaster.fetchStatus!=='idle'||currentMaster.errorUpdateCount!==masterErrorCount||
      !currentMaster.data?.periods.some(item=>item.id===selected)||
      currentReport?.status!=='success'||currentReport.fetchStatus!=='idle'||currentReport.errorUpdateCount!==reportErrorCount||
      (kind==='pnl'&&(currentPnl?.status!=='success'||currentPnl.fetchStatus!=='idle'||currentPnl.errorUpdateCount!==pnlErrorCount))){
    setExportError(true);
    return;
   }
   const csv='profitLoss' in fresh?profitLossCsv(fresh,selected):movementCsv(fresh,selected);
   const metadata='profitLoss' in fresh?fresh.profitLoss:fresh;
   const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
   const link=document.createElement('a');link.href=url;link.download=(kind==='pnl'?'synthetic-profit-loss-movements-':'synthetic-period-movements-')+metadata.startDate+'-'+metadata.endDate+'.csv';
   try{link.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),0);}
  }catch{if(turn===exportTurn.current)setExportError(true);}
  finally{if(turn===exportTurn.current)setExportBusy(false);}
 };
 const editCommand=(next:Partial<AccCommand>)=>{if(blocked)return;setPreview(null);setEdit(old=>old?{...old,command:{...old.command,...next}}:old);};
 const lineEdit=(i:number,next:Partial<AccLine>)=>{if(edit)editCommand({lines:edit.command.lines.map((l,j)=>i===j?{...l,...next}:l)});};
 const startDraft=(old?:AccDraft)=>{
  if(!period||period.closedAt||!data?.mapping||blocked)return;
  if(old&&(!currentDraft||old.periodId!==period.id||old.ruleRevisionId!==data.mapping.id))return;
  setPreview(null);setEdit({draftId:crypto.randomUUID(),expectedVersion:old?.version??0,command:{sourceEventKey:old?.sourceEventKey??event(),periodId:period.id,ruleRevisionId:data.mapping.id,postingDate:old?.postingDate??day(period.startDate),lines:old?old.lines.map(l=>({...l})):[newLine('DEBIT'),newLine('CREDIT')]}});
 };
 const valid=!!edit&&!!period&&!period.closedAt&&edit.command.periodId===period.id&&edit.command.ruleRevisionId===data?.mapping?.id&&
  edit.command.postingDate>=day(period.startDate)&&edit.command.postingDate<=day(period.endDate)&&edit.command.lines.length>=2&&edit.command.lines.every(l=>!!l.accountId&&(l.projectId===null||!!data?.projects.some(p=>p.id===l.projectId))&&/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,2})?$/.test(l.amount));
 const loadJournal=(j:AccJournal|{sourceEventKey:string})=>{setJournalKey(j.sourceEventKey);setReverseDate('');setReversePeriod('');};
 if(!data)return <Stack spacing={1}><Typography variant="h6">{t("Synthetic accounting (THB)")}</Typography><Alert severity={master.isError?'error':'info'}>{master.isError?t('Accounting scope unavailable.'):t('Loading synthetic accounting scope…')}</Alert><Button disabled={busy||master.isFetching} onClick={()=>void master.refetch()}>{t("Refresh")}</Button></Stack>;
 const byId=(id:string)=>data.accounts.find(a=>a.id===id);
 const projectLabel=(id:string)=>{const p=data.projects.find(x=>x.id===id);return p?p.projectCode+' — '+p.projectName:t('Unavailable Project')+' ('+id+')';};
 const toggle=(ids:string[],id:string)=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id];
 return <Stack spacing={2}>
  <Typography variant="h6">{t("Synthetic accounting (THB)")}</Typography>
  <Alert severity="warning">{t("Disposable test scope only. No operational posting, real accounts, grants, tax or opening balances.")}</Alert>
  {error&&<Alert severity="error">{t("Command or refresh failed. Retry the identical command or dismiss and inspect the records before starting another.")}</Alert>}
  {notice&&<Alert severity="success">{t(notice)}</Alert>}
  <Stack direction="row" gap={1} flexWrap="wrap">
   <Button disabled={busy} onClick={()=>void refresh()}>{t("Refresh")}</Button>
   {error&&retry.current&&<Button disabled={busy} onClick={()=>{const fn=retry.current;if(fn)void run(fn);}}>{t("Retry same command")}</Button>}
   {error&&<Button disabled={busy} onClick={()=>{retry.current=null;setEdit(null);setPreview(null);setError(false);setNotice('Inspect the refreshed records before a new command.');}}>{t("Dismiss")}</Button>}
  </Stack>
  <Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
   <Typography variant="subtitle1">{t("Chart of accounts")}</Typography>
   {data.accounts.map(a=><Typography key={a.id}>{a.code} — {a.name} / {t(a.accountType)}{a.isActive?'':t(' (inactive)')}</Typography>)}
   {can('accounts')&&<><TextField label={t("Synthetic account code")} value={code} disabled={blocked} onChange={e=>setCode(e.target.value)}/><TextField label={t("Account name")} value={name} disabled={blocked} onChange={e=>setName(e.target.value)}/>
    <TextField select label={t("Account type")} value={accountType} disabled={blocked} onChange={e=>setAccountType(e.target.value as AccAccount['accountType'])}>{(['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE'] as const).map(v=><MenuItem key={v} value={v}>{t(v)}</MenuItem>)}</TextField>
    <Button disabled={blocked||!/^SYN-[A-Z0-9-]+$/.test(code)||!name.trim()} onClick={()=>{const cmd={code,name,accountType};void run(async()=>{await accApi.createAccount(scopeId,cmd);setCode('SYN-');setName('');});}}>{t("Create synthetic account")}</Button></>}
  </Stack></Paper>
  <Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
   <Typography variant="subtitle1">{t("Fiscal periods")}</Typography>
   <TextField select label={t("Fiscal period")} value={periodId} disabled={blocked||!!edit} onChange={e=>changePeriod(e.target.value)}><MenuItem value="">{t("Select period")}</MenuItem>{data.periods.map(p=><MenuItem key={p.id} value={p.id}>{day(p.startDate)} – {day(p.endDate)} / {p.closedAt?t('Locked'):t('Open')}</MenuItem>)}</TextField>
   {can('periods')&&<><TextField type="date" label={t("Start date")} InputLabelProps={{shrink:true}} value={startDate} disabled={blocked} onChange={e=>setStartDate(e.target.value)}/><TextField type="date" label={t("End date")} InputLabelProps={{shrink:true}} value={endDate} disabled={blocked} onChange={e=>setEndDate(e.target.value)}/>
    <Button disabled={blocked||!startDate||!endDate||startDate>endDate} onClick={()=>{const cmd={startDate,endDate};void run(async()=>{await accApi.createPeriod(scopeId,cmd);setStartDate('');setEndDate('');});}}>{t("Create period")}</Button>
    {period&&!period.closedAt&&<Button color="warning" disabled={blocked||!!edit||!closeLockReady} onClick={()=>{if(!closeLockReady||!window.confirm(t("Permanently lock this synthetic period?")))return;const selected={...period},pin=closeFacts?.evidenceFingerprint;void run(()=>submitSyntheticLock(selected,pin,(id,expected)=>accApi.lock(scopeId,id,expected)));}}>{t("Lock period")}</Button>}</>}
  </Stack></Paper>
  <Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
   <Typography variant="subtitle1">{t("Pinned mapping registry")}</Typography>
   {data.mapping?<><Typography>{data.mapping.ruleCode} / v{data.mapping.version}</Typography><Typography>{t('Debit')}: {data.mapping.mapping.debitAccountIds.map(id=>byId(id)?.code??id).join(', ')}</Typography><Typography>{t('Credit')}: {data.mapping.mapping.creditAccountIds.map(id=>byId(id)?.code??id).join(', ')}</Typography></>:<Typography>{t("No readable pinned mapping.")}</Typography>}
   {!data.mapping&&can('mapping')&&<><Typography>{t("Select allowed accounts for each journal side. Registration is immutable.")}</Typography>
    {data.accounts.filter(a=>a.isActive).map(a=><Stack key={a.id} direction="row" gap={1} alignItems="center"><Typography>{a.code}</Typography><Button variant={debitIds.includes(a.id)?'contained':'outlined'} disabled={blocked} onClick={()=>setDebitIds(v=>toggle(v,a.id))}>{t("Debit")}</Button><Button variant={creditIds.includes(a.id)?'contained':'outlined'} disabled={blocked} onClick={()=>setCreditIds(v=>toggle(v,a.id))}>{t("Credit")}</Button></Stack>)}
    <Button disabled={blocked||!debitIds.length||!creditIds.length} onClick={()=>{if(!window.confirm(t("Register the immutable synthetic mapping?")))return;const cmd={ruleCode:'SYNTHETIC',version:1,mapping:{debitAccountIds:[...debitIds],creditAccountIds:[...creditIds]}};void run(async()=>{await accApi.register(scopeId,cmd);});}}>{t("Register mapping")}</Button></>}
  </Stack></Paper>
  {period&&<Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
   <Typography variant="subtitle1">{t("Journal drafts and posted journals")}</Typography>
   {report.isError&&<Alert severity="error">{t("Period records unavailable.")}</Alert>}
   {!rows&&!report.isError&&<Typography>{t("Loading period records…")}</Typography>}
   {can('draft')&&!period.closedAt&&data.mapping&&<Button disabled={blocked||!!edit} onClick={()=>startDraft()}>{t("New synthetic draft")}</Button>}
   {edit&&<Stack spacing={1}>
    <Typography>{edit.command.sourceEventKey} / {t('next version')} {edit.expectedVersion+1}</Typography>
    <TextField label={t("Posting date")} type="date" InputLabelProps={{shrink:true}} value={edit.command.postingDate} disabled={blocked} onChange={e=>editCommand({postingDate:e.target.value})}/>
    {edit.command.lines.map((l,i)=><Stack key={i} direction={{xs:'column',sm:'row'}} gap={1}>
     <TextField select label={t("Side")} value={l.side} disabled={blocked} onChange={e=>lineEdit(i,{side:e.target.value as AccLine['side'],accountId:''})}><MenuItem value="DEBIT">{t("Debit")}</MenuItem><MenuItem value="CREDIT">{t("Credit")}</MenuItem></TextField>
     <TextField select label={t("Account")} value={l.accountId} disabled={blocked} onChange={e=>lineEdit(i,{accountId:e.target.value})}><MenuItem value="">{t("Select account")}</MenuItem>{data.accounts.filter(a=>a.isActive&&(l.side==='DEBIT'?data.mapping?.mapping.debitAccountIds:data.mapping?.mapping.creditAccountIds)?.includes(a.id)).map(a=><MenuItem key={a.id} value={a.id}>{a.code} — {a.name}</MenuItem>)}</TextField>
     <TextField select label={t("Project")} value={l.projectId??''} disabled={blocked} onChange={e=>lineEdit(i,{projectId:e.target.value||null})}>
      <MenuItem value="">{t("No Project")}</MenuItem>
      {l.projectId&&!data.projects.some(p=>p.id===l.projectId)&&<MenuItem value={l.projectId} disabled>{projectLabel(l.projectId)}</MenuItem>}
      {data.projects.map(p=><MenuItem key={p.id} value={p.id}>{projectLabel(p.id)}</MenuItem>)}
     </TextField>
     <TextField label={t("THB amount")} value={l.amount} disabled={blocked} onChange={e=>lineEdit(i,{amount:e.target.value})}/>
     <Button disabled={blocked||edit.command.lines.length<=2} onClick={()=>editCommand({lines:edit.command.lines.filter((_,j)=>j!==i)})}>{t("Remove")}</Button>
    </Stack>)}
    <Button disabled={blocked||edit.command.lines.length>=1000} onClick={()=>editCommand({lines:[...edit.command.lines,newLine('DEBIT')]})}>{t("Add line")}</Button>
    <Button disabled={blocked||!valid} onClick={()=>{const cmd=edit.command;void run(async()=>{const p=await accApi.preview(scopeId,cmd);setPreview({debit:p.debit,credit:p.credit});});}}>{t("Preview balance")}</Button>
    {preview&&<Typography>{t('Debit')} THB {preview.debit} / {t('Credit')} THB {preview.credit}</Typography>}
    <Button variant="contained" disabled={blocked||!valid||!preview} onClick={()=>{const cmd=edit;void run(async()=>{const receipt=await accApi.save(scopeId,cmd);setDraftId(receipt.id);setEdit(null);setPreview(null);});}}>{t("Save immutable draft version")}</Button>
    <Button disabled={busy} onClick={()=>{if(!error){setEdit(null);setPreview(null);}}}>{t("Close draft")}</Button>
   </Stack>}
   {rows?.drafts.map(d=><Button key={d.id} disabled={blocked||!!edit} onClick={()=>setDraftId(d.id)}>{d.sourceEventKey} / v{d.version} / {d.journal?t('Posted'):t('Draft')}</Button>)}
   {draftQuery.isError&&<Alert severity="error">{t("Draft unavailable.")}</Alert>}
   {draft&&<Paper variant="outlined" sx={{p:1}}><Stack spacing={1}><Typography>{t('Draft')} v{draft.version} — {draft.postingDate}</Typography>
    {draft.lines.map((l,i)=><Typography key={i}>{byId(l.accountId)?.code??l.accountId} / {t(l.side)} / THB {l.amount}{l.projectId?' / '+t('Project')+' '+projectLabel(l.projectId):''}</Typography>)}
    {currentDraft&&!period.closedAt&&can('draft')&&<Button disabled={blocked||!!edit} onClick={()=>startDraft(draft)}>{t("Create revised draft")}</Button>}
    {currentDraft&&!period.closedAt&&can('post')&&<Button color="warning" disabled={blocked||!!edit} onClick={()=>{if(!window.confirm(t("Post this exact synthetic draft version?")))return;const {id,version}=draft;void run(async()=>{await accApi.post(scopeId,id,version);});}}>{t("Post synthetic draft")}</Button>}
   </Stack></Paper>}
   {rows?.journals.map(j=><Button key={j.id} disabled={blocked||!!edit} onClick={()=>loadJournal(j)}>{j.postingDate} — {j.sourceEventKey}{j.reversesJournalId?' / '+t('Reversal'):''}</Button>)}
   {journalQuery.isError&&<Alert severity="error">{t("Journal unavailable.")}</Alert>}
   {journal&&<Paper variant="outlined" sx={{p:1}}><Stack spacing={1}>
    <Typography>{t('Posted journal')} — {journal.sourceEventKey}</Typography><Typography>{journal.postingDate} / {journal.rule.ruleCode} v{journal.rule.version} / THB</Typography>
    {journal.reversesJournalId&&<Typography>{t('Reverses')} {journal.reversesJournalId}</Typography>}{journal.reversal&&<Button disabled={blocked} onClick={()=>{if(journal.reversal)loadJournal(journal.reversal);}}>{t('Open reversal')} {journal.reversal.sourceEventKey}</Button>}
    {journal.lines.map(l=><Typography key={l.lineNo}>{l.account.code} — {l.account.name} / {t(l.side)} / THB {l.amount}{l.projectId?' / '+t('Project')+' '+projectLabel(l.projectId):''}</Typography>)}
    {can('reverse')&&!journal.reversesJournalId&&!journal.reversal&&<><TextField select label={t("Reversal period")} value={reversePeriod} disabled={blocked} onChange={e=>{setReversePeriod(e.target.value);setReverseDate('');}}><MenuItem value="">{t("Select open period")}</MenuItem>{data.periods.filter(p=>!p.closedAt).map(p=><MenuItem key={p.id} value={p.id}>{day(p.startDate)} – {day(p.endDate)}</MenuItem>)}</TextField><TextField type="date" label={t("Reversal date")} InputLabelProps={{shrink:true}} value={reverseDate} disabled={blocked} onChange={e=>setReverseDate(e.target.value)}/>
     <Button color="warning" disabled={blocked||!reverseDate||!data.periods.some(p=>p.id===reversePeriod&&!p.closedAt&&reverseDate>=day(p.startDate)&&reverseDate<=day(p.endDate))} onClick={()=>{if(!window.confirm(t("Create a linked synthetic reversal?")))return;const id=journal.id,cmd={sourceEventKey:event(),periodId:reversePeriod,postingDate:reverseDate};void run(async()=>{await accApi.reverse(scopeId,id,cmd);});}}>{t("Reverse synthetic journal")}</Button></>}
   </Stack></Paper>}
  </Stack></Paper>}
  {period&&<Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
   <Typography variant="subtitle1">{t('Synthetic close observations')}</Typography>
   <Alert severity="info">{t('Technical observations only. No accountant acceptance or authorization to close.')}</Alert>
   <Button disabled={blocked||!closeSourceReady||closeCheck.isFetching} onClick={()=>{if(!closeSourceReady)return;setCloseRequested(true);void closeCheck.refetch();}}>{t('Check close observations')}</Button>
   {!closeSourceReady&&closeSelection.ready&&<Alert severity="warning">{t('Period records unavailable.')}</Alert>}
   {closeRequested&&!closeFacts&&!closeCheck.isFetching&&<Alert severity={closeCheck.isError?'error':'warning'}>{t('Close observations unavailable.')}</Alert>}
   {closeFacts&&!blocked&&<>
    <Typography>{t('Latest drafts')}: {closeFacts.latestDraftCount}</Typography>
    <Typography>{t('Latest unposted drafts')}: {closeFacts.latestUnpostedDraftCount}</Typography>
    <Typography>{t('Sealed journals')}: {closeFacts.sealedJournalCount}</Typography>
    <Typography>{t('Unsealed journals')}: {closeFacts.unsealedJournalCount}</Typography>
    <Typography>{t('Debit')} THB {closeFacts.totalDebit} / {t('Credit')} THB {closeFacts.totalCredit}</Typography>
    <Typography>{closeFacts.locked?t('Locked'):t('Open')}</Typography>
   </>}
  </Stack></Paper>}
  {period&&rows&&!report.isFetching&&<Paper variant="outlined" sx={{p:2,overflowX:'auto'}}><Typography variant="subtitle1">{t("Period trial balance (posted journals only) — THB")}</Typography>
   <Typography variant="body2">{t("Period movements only; not an opening or closing balance.")} — {rows.balance.startDate} – {rows.balance.endDate} / {rows.balance.locked?t('Locked'):t('Open')}</Typography>
   <Button disabled={blocked||exportBusy||master.isFetching||report.isFetching} onClick={()=>void exportReport()}>{t("Export synthetic movement CSV")}</Button>
   {exportError&&<Alert severity="error">{t("Movement export unavailable.")}</Alert>}
   <Table size="small"><TableHead><TableRow><TableCell>{t("Account")}</TableCell><TableCell align="right">{t("Debit")}</TableCell><TableCell align="right">{t("Credit")}</TableCell><TableCell align="right">{t("Net debit − credit")}</TableCell></TableRow></TableHead><TableBody>{rows.balance.rows.map(r=><TableRow key={r.accountId}><TableCell>{r.accountCode} — {r.accountName} / {t(r.accountType)}</TableCell><TableCell align="right">{r.debit}</TableCell><TableCell align="right">{r.credit}</TableCell><TableCell align="right">{r.net}</TableCell></TableRow>)}<TableRow><TableCell>{t("Total")}</TableCell><TableCell align="right">{rows.balance.totalDebit}</TableCell><TableCell align="right">{rows.balance.totalCredit}</TableCell><TableCell align="right">0.00</TableCell></TableRow></TableBody></Table>
   {!rows.balance.rows.length&&<Typography>{t("No posted journal activity in this scope and period.")}</Typography>}
  </Paper>}
  {period&&rows&&!report.isError&&<Paper variant="outlined" sx={{p:2,overflowX:'auto'}}><Stack spacing={1}>
   <Typography variant="subtitle1">{t('Period profit and loss movements — THB')}</Typography>
   <Typography variant="body2">{t('Sealed synthetic movements only; not a statutory profit and loss statement.')}</Typography>
   <Button disabled={blocked||master.isFetching||report.isFetching||pnlQuery.isFetching} onClick={()=>{if(pnlRequested)void pnlQuery.refetch();else setPnlRequested(true);}}>{t('Load reconciled profit and loss')}</Button>
   {pnlRequested&&pnlQuery.isFetching&&<Typography>{t('Loading period records…')}</Typography>}
   {pnlRequested&&pnlQuery.isError&&<Alert severity="error">{t('Profit and loss reconciliation unavailable.')}</Alert>}
   {pnl&&!blocked&&<>
    <Typography>{pnl.startDate} – {pnl.endDate} / {pnl.locked?t('Locked'):t('Open')} / {t('Sealed journals')}: {pnl.journalCount}</Typography>
    <Table size="small" aria-label={t('Period profit and loss movements — THB')}><TableHead><TableRow><TableCell>{t('Account')}</TableCell><TableCell>{t('Account type')}</TableCell><TableCell align="right">{t('Debit')}</TableCell><TableCell align="right">{t('Credit')}</TableCell><TableCell align="right">{t('Signed movement')}</TableCell></TableRow></TableHead>
     <TableBody>{pnl.rows.map(r=><TableRow key={r.accountId}><TableCell>{r.accountCode} — {r.accountName}</TableCell><TableCell>{t(r.accountType)}</TableCell><TableCell align="right">{r.debit}</TableCell><TableCell align="right">{r.credit}</TableCell><TableCell align="right">{r.movement}</TableCell></TableRow>)}</TableBody>
    </Table>
    {!pnl.rows.length&&<Typography>{t('No revenue or expense movement in this scope and period.')}</Typography>}
    <Typography>{t('Revenue movement')}: THB {pnl.revenueMovement}</Typography>
    <Typography>{t('Expense movement')}: THB {pnl.expenseMovement}</Typography>
    <Typography fontWeight={600}>{t('Net income movement')}: THB {pnl.netIncomeMovement}</Typography>
    <Typography variant="subtitle2">{t('Same-snapshot source reconciliation')}</Typography>
    <Table size="small"><TableHead><TableRow><TableCell>{t('Account type')}</TableCell><TableCell align="right">{t('Debit')}</TableCell><TableCell align="right">{t('Credit')}</TableCell></TableRow></TableHead><TableBody>
     <TableRow><TableCell>{t('Profit and loss accounts')}</TableCell><TableCell align="right">{pnl.classifiedDebit}</TableCell><TableCell align="right">{pnl.classifiedCredit}</TableCell></TableRow>
     <TableRow><TableCell>{t('Other accounts')}</TableCell><TableCell align="right">{pnl.otherDebit}</TableCell><TableCell align="right">{pnl.otherCredit}</TableCell></TableRow>
     <TableRow><TableCell>{t('Total')}</TableCell><TableCell align="right">{pnl.sourceTotalDebit}</TableCell><TableCell align="right">{pnl.sourceTotalCredit}</TableCell></TableRow>
    </TableBody></Table>
    <Button disabled={exportBusy||master.isFetching||report.isFetching||pnlQuery.isFetching} onClick={()=>void exportReport('pnl')}>{t('Export reconciled profit and loss CSV')}</Button>
    {exportError&&<Alert severity="error">{t('Movement export unavailable.')}</Alert>}
   </>}
  </Stack></Paper>}
 </Stack>;
}
