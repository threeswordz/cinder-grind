import {useRef,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography,Table,TableBody,TableCell,TableHead,TableRow} from '@mui/material';
import type {CurrentUser} from '../api/auth';
import {accApi} from './acc01-api';
import type {AccAccount,AccCommand,AccDraft,AccLine,AccJournal} from './acc01-api';

type Props={user:CurrentUser;scopeId:string};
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
function ScopedPanel({user,scopeId}:Props){
 const can=(cap:string)=>user.permissions.includes('accounting.synthetic.'+cap);
 const [periodId,setPeriodId]=useState('');
 const [code,setCode]=useState('SYN-'),[name,setName]=useState(''),[accountType,setAccountType]=useState<AccAccount['accountType']>('ASSET');
 const [startDate,setStartDate]=useState(''),[endDate,setEndDate]=useState('');
 const [debitIds,setDebitIds]=useState<string[]>([]),[creditIds,setCreditIds]=useState<string[]>([]);
 const [edit,setEdit]=useState<Edit|null>(null),[preview,setPreview]=useState<{debit:string;credit:string}|null>(null);
 const [draftId,setDraftId]=useState(''),[journalKey,setJournalKey]=useState('');
 const [reverseDate,setReverseDate]=useState(''),[reversePeriod,setReversePeriod]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState(false),[notice,setNotice]=useState('');
 const lock=useRef(false),retry=useRef<(()=>Promise<void>)|null>(null);
 const identity=['acc01-synthetic',user.id,user.companyId,scopeId,[...user.permissions].sort().join(','),[...user.roleCodes].sort().join(',')];
 const master=useQuery({queryKey:[...identity,'master'],queryFn:async()=>{const [accounts,periods,mapping]=await Promise.all([accApi.accounts(scopeId),accApi.periods(scopeId),accApi.mapping(scopeId)]);return {accounts,periods,mapping};},retry:false,gcTime:0,refetchOnWindowFocus:true,refetchInterval:15000});
 const data=master.isError?undefined:master.data;
 const period=data?.periods.find(p=>p.id===periodId);
 const report=useQuery({queryKey:[...identity,'report',periodId],queryFn:async()=>{const [drafts,journals,balance]=await Promise.all([accApi.drafts(scopeId,periodId),accApi.journals(scopeId,periodId),accApi.balance(scopeId,periodId)]);return {drafts,journals,balance};},enabled:!!period,retry:false,gcTime:0,refetchOnWindowFocus:true,refetchInterval:15000});
 const rows=report.isError?undefined:report.data;
 const draftQuery=useQuery({queryKey:[...identity,'draft',draftId],queryFn:()=>accApi.draft(scopeId,draftId),enabled:!!period&&!!draftId,retry:false,gcTime:0});
 const journalQuery=useQuery({queryKey:[...identity,'journal',journalKey],queryFn:()=>accApi.journal(scopeId,journalKey),enabled:!!period&&!!journalKey,retry:false,gcTime:0});
 const draft=draftQuery.isError?undefined:draftQuery.data;
 const journal=journalQuery.isError?undefined:journalQuery.data;
 const currentDraft=!!draft&&!!rows&&!draft.journal&&!rows.drafts.some(x=>x.sourceEventKey===draft.sourceEventKey&&(x.version>draft.version||!!x.journal));
 const refresh=async()=>{await master.refetch();if(periodId)await report.refetch();if(draftId)await draftQuery.refetch();if(journalKey)await journalQuery.refetch();};
 const run=async(fn:()=>Promise<void>)=>{
  if(lock.current)return;lock.current=true;setBusy(true);setError(false);setNotice('');retry.current=fn;
  try{await fn();retry.current=null;setNotice('Recorded in synthetic scope.');await refresh();}
  catch{setError(true);await refresh();}
  finally{lock.current=false;setBusy(false);}
 };
 const blocked=busy||error;
 const changePeriod=(id:string)=>{setPeriodId(id);setDraftId('');setJournalKey('');setEdit(null);setPreview(null);setReverseDate('');setReversePeriod('');};
 const editCommand=(next:Partial<AccCommand>)=>{if(blocked)return;setPreview(null);setEdit(old=>old?{...old,command:{...old.command,...next}}:old);};
 const lineEdit=(i:number,next:Partial<AccLine>)=>{if(edit)editCommand({lines:edit.command.lines.map((l,j)=>i===j?{...l,...next}:l)});};
 const startDraft=(old?:AccDraft)=>{
  if(!period||period.closedAt||!data?.mapping||blocked)return;
  if(old&&(!currentDraft||old.periodId!==period.id||old.ruleRevisionId!==data.mapping.id))return;
  setPreview(null);setEdit({draftId:crypto.randomUUID(),expectedVersion:old?.version??0,command:{sourceEventKey:old?.sourceEventKey??event(),periodId:period.id,ruleRevisionId:data.mapping.id,postingDate:old?.postingDate??day(period.startDate),lines:old?old.lines.map(l=>({...l})):[newLine('DEBIT'),newLine('CREDIT')]}});
 };
 const valid=!!edit&&!!period&&!period.closedAt&&edit.command.periodId===period.id&&edit.command.ruleRevisionId===data?.mapping?.id&&
  edit.command.postingDate>=day(period.startDate)&&edit.command.postingDate<=day(period.endDate)&&edit.command.lines.length>=2&&edit.command.lines.every(l=>!!l.accountId&&/^(0|[1-9][0-9]{0,15})(\.[0-9]{1,2})?$/.test(l.amount));
 const loadJournal=(j:AccJournal|{sourceEventKey:string})=>{setJournalKey(j.sourceEventKey);setReverseDate('');setReversePeriod('');};
 if(!data)return <Stack spacing={1}><Typography variant="h6">Synthetic accounting (THB)</Typography><Alert severity={master.isError?'error':'info'}>{master.isError?'Accounting scope unavailable.':'Loading synthetic accounting scope…'}</Alert><Button disabled={busy||master.isFetching} onClick={()=>void master.refetch()}>Refresh</Button></Stack>;
 const byId=(id:string)=>data.accounts.find(a=>a.id===id);
 const toggle=(ids:string[],id:string)=>ids.includes(id)?ids.filter(x=>x!==id):[...ids,id];
 return <Stack spacing={2}>
  <Typography variant="h6">Synthetic accounting (THB)</Typography>
  <Alert severity="warning">Disposable test scope only. No operational posting, real accounts, grants, tax or opening balances.</Alert>
  {error&&<Alert severity="error">Command or refresh failed. Retry the identical command or dismiss and inspect the records before starting another.</Alert>}
  {notice&&<Alert severity="success">{notice}</Alert>}
  <Stack direction="row" gap={1} flexWrap="wrap">
   <Button disabled={busy} onClick={()=>void refresh()}>Refresh</Button>
   {error&&retry.current&&<Button disabled={busy} onClick={()=>{const fn=retry.current;if(fn)void run(fn);}}>Retry same command</Button>}
   {error&&<Button disabled={busy} onClick={()=>{retry.current=null;setEdit(null);setPreview(null);setError(false);setNotice('Inspect the refreshed records before a new command.');}}>Dismiss</Button>}
  </Stack>
  <Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
   <Typography variant="subtitle1">Chart of accounts</Typography>
   {data.accounts.map(a=><Typography key={a.id}>{a.code} — {a.name} / {a.accountType}{a.isActive?'':' (inactive)'}</Typography>)}
   {can('accounts')&&<><TextField label="Synthetic account code" value={code} disabled={blocked} onChange={e=>setCode(e.target.value)}/><TextField label="Account name" value={name} disabled={blocked} onChange={e=>setName(e.target.value)}/>
    <TextField select label="Account type" value={accountType} disabled={blocked} onChange={e=>setAccountType(e.target.value as AccAccount['accountType'])}>{(['ASSET','LIABILITY','EQUITY','REVENUE','EXPENSE'] as const).map(v=><MenuItem key={v} value={v}>{v}</MenuItem>)}</TextField>
    <Button disabled={blocked||!/^SYN-[A-Z0-9-]+$/.test(code)||!name.trim()} onClick={()=>{const cmd={code,name,accountType};void run(async()=>{await accApi.createAccount(scopeId,cmd);setCode('SYN-');setName('');});}}>Create synthetic account</Button></>}
  </Stack></Paper>
  <Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
   <Typography variant="subtitle1">Fiscal periods</Typography>
   <TextField select label="Fiscal period" value={periodId} disabled={blocked||!!edit} onChange={e=>changePeriod(e.target.value)}><MenuItem value="">Select period</MenuItem>{data.periods.map(p=><MenuItem key={p.id} value={p.id}>{day(p.startDate)} – {day(p.endDate)} / {p.closedAt?'Locked':'Open'}</MenuItem>)}</TextField>
   {can('periods')&&<><TextField type="date" label="Start date" InputLabelProps={{shrink:true}} value={startDate} disabled={blocked} onChange={e=>setStartDate(e.target.value)}/><TextField type="date" label="End date" InputLabelProps={{shrink:true}} value={endDate} disabled={blocked} onChange={e=>setEndDate(e.target.value)}/>
    <Button disabled={blocked||!startDate||!endDate||startDate>endDate} onClick={()=>{const cmd={startDate,endDate};void run(async()=>{await accApi.createPeriod(scopeId,cmd);setStartDate('');setEndDate('');});}}>Create period</Button>
    {period&&!period.closedAt&&<Button color="warning" disabled={blocked||!!edit} onClick={()=>{if(!window.confirm('Permanently lock this synthetic period?'))return;const id=period.id;void run(async()=>{await accApi.lock(scopeId,id);});}}>Lock period</Button>}</>}
  </Stack></Paper>
  <Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
   <Typography variant="subtitle1">Pinned mapping registry</Typography>
   {data.mapping?<><Typography>{data.mapping.ruleCode} / v{data.mapping.version}</Typography><Typography>Debit: {data.mapping.mapping.debitAccountIds.map(id=>byId(id)?.code??id).join(', ')}</Typography><Typography>Credit: {data.mapping.mapping.creditAccountIds.map(id=>byId(id)?.code??id).join(', ')}</Typography></>:<Typography>No readable pinned mapping.</Typography>}
   {!data.mapping&&can('mapping')&&<><Typography>Select allowed accounts for each journal side. Registration is immutable.</Typography>
    {data.accounts.filter(a=>a.isActive).map(a=><Stack key={a.id} direction="row" gap={1} alignItems="center"><Typography>{a.code}</Typography><Button variant={debitIds.includes(a.id)?'contained':'outlined'} disabled={blocked} onClick={()=>setDebitIds(v=>toggle(v,a.id))}>Debit</Button><Button variant={creditIds.includes(a.id)?'contained':'outlined'} disabled={blocked} onClick={()=>setCreditIds(v=>toggle(v,a.id))}>Credit</Button></Stack>)}
    <Button disabled={blocked||!debitIds.length||!creditIds.length} onClick={()=>{if(!window.confirm('Register the immutable synthetic mapping?'))return;const cmd={ruleCode:'SYNTHETIC',version:1,mapping:{debitAccountIds:[...debitIds],creditAccountIds:[...creditIds]}};void run(async()=>{await accApi.register(scopeId,cmd);});}}>Register mapping</Button></>}
  </Stack></Paper>
  {period&&<Paper variant="outlined" sx={{p:2}}><Stack spacing={1}>
   <Typography variant="subtitle1">Journal drafts and posted journals</Typography>
   {report.isError&&<Alert severity="error">Period records unavailable.</Alert>}
   {!rows&&!report.isError&&<Typography>Loading period records…</Typography>}
   {can('draft')&&!period.closedAt&&data.mapping&&<Button disabled={blocked||!!edit} onClick={()=>startDraft()}>New synthetic draft</Button>}
   {edit&&<Stack spacing={1}>
    <Typography>{edit.command.sourceEventKey} / next version {edit.expectedVersion+1}</Typography>
    <TextField label="Posting date" type="date" InputLabelProps={{shrink:true}} value={edit.command.postingDate} disabled={blocked} onChange={e=>editCommand({postingDate:e.target.value})}/>
    {edit.command.lines.map((l,i)=><Stack key={i} direction={{xs:'column',sm:'row'}} gap={1}>
     <TextField select label="Side" value={l.side} disabled={blocked} onChange={e=>lineEdit(i,{side:e.target.value as AccLine['side'],accountId:''})}><MenuItem value="DEBIT">Debit</MenuItem><MenuItem value="CREDIT">Credit</MenuItem></TextField>
     <TextField select label="Account" value={l.accountId} disabled={blocked} onChange={e=>lineEdit(i,{accountId:e.target.value})}><MenuItem value="">Select account</MenuItem>{data.accounts.filter(a=>a.isActive&&(l.side==='DEBIT'?data.mapping?.mapping.debitAccountIds:data.mapping?.mapping.creditAccountIds)?.includes(a.id)).map(a=><MenuItem key={a.id} value={a.id}>{a.code} — {a.name}</MenuItem>)}</TextField>
     <TextField label="THB amount" value={l.amount} disabled={blocked} onChange={e=>lineEdit(i,{amount:e.target.value})}/>
     <Button disabled={blocked||edit.command.lines.length<=2} onClick={()=>editCommand({lines:edit.command.lines.filter((_,j)=>j!==i)})}>Remove</Button>
    </Stack>)}
    <Button disabled={blocked||edit.command.lines.length>=1000} onClick={()=>editCommand({lines:[...edit.command.lines,newLine('DEBIT')]})}>Add line</Button>
    <Button disabled={blocked||!valid} onClick={()=>{const cmd=edit.command;void run(async()=>{const p=await accApi.preview(scopeId,cmd);setPreview({debit:p.debit,credit:p.credit});});}}>Preview balance</Button>
    {preview&&<Typography>Debit THB {preview.debit} / Credit THB {preview.credit}</Typography>}
    <Button variant="contained" disabled={blocked||!valid||!preview} onClick={()=>{const cmd=edit;void run(async()=>{const receipt=await accApi.save(scopeId,cmd);setDraftId(receipt.id);setEdit(null);setPreview(null);});}}>Save immutable draft version</Button>
    <Button disabled={busy} onClick={()=>{if(!error){setEdit(null);setPreview(null);}}}>Close draft</Button>
   </Stack>}
   {rows?.drafts.map(d=><Button key={d.id} disabled={blocked||!!edit} onClick={()=>setDraftId(d.id)}>{d.sourceEventKey} / v{d.version} / {d.journal?'Posted':'Draft'}</Button>)}
   {draftQuery.isError&&<Alert severity="error">Draft unavailable.</Alert>}
   {draft&&<Paper variant="outlined" sx={{p:1}}><Stack spacing={1}><Typography>Draft v{draft.version} — {draft.postingDate}</Typography>
    {draft.lines.map((l,i)=><Typography key={i}>{byId(l.accountId)?.code??l.accountId} / {l.side} / THB {l.amount}</Typography>)}
    {currentDraft&&!period.closedAt&&can('draft')&&<Button disabled={blocked||!!edit} onClick={()=>startDraft(draft)}>Create revised draft</Button>}
    {currentDraft&&!period.closedAt&&can('post')&&<Button color="warning" disabled={blocked||!!edit} onClick={()=>{if(!window.confirm('Post this exact synthetic draft version?'))return;const {id,version}=draft;void run(async()=>{await accApi.post(scopeId,id,version);});}}>Post synthetic draft</Button>}
   </Stack></Paper>}
   {rows?.journals.map(j=><Button key={j.id} disabled={blocked||!!edit} onClick={()=>loadJournal(j)}>{j.postingDate} — {j.sourceEventKey}{j.reversesJournalId?' / Reversal':''}</Button>)}
   {journalQuery.isError&&<Alert severity="error">Journal unavailable.</Alert>}
   {journal&&<Paper variant="outlined" sx={{p:1}}><Stack spacing={1}>
    <Typography>Posted journal — {journal.sourceEventKey}</Typography><Typography>{journal.postingDate} / {journal.rule.ruleCode} v{journal.rule.version} / THB</Typography>
    {journal.reversesJournalId&&<Typography>Reverses {journal.reversesJournalId}</Typography>}{journal.reversal&&<Button disabled={blocked} onClick={()=>{if(journal.reversal)loadJournal(journal.reversal);}}>Open reversal {journal.reversal.sourceEventKey}</Button>}
    {journal.lines.map(l=><Typography key={l.lineNo}>{l.account.code} — {l.account.name} / {l.side} / THB {l.amount}{l.projectId?' / Project '+l.projectId:''}</Typography>)}
    {can('reverse')&&!journal.reversesJournalId&&!journal.reversal&&<><TextField select label="Reversal period" value={reversePeriod} disabled={blocked} onChange={e=>{setReversePeriod(e.target.value);setReverseDate('');}}><MenuItem value="">Select open period</MenuItem>{data.periods.filter(p=>!p.closedAt).map(p=><MenuItem key={p.id} value={p.id}>{day(p.startDate)} – {day(p.endDate)}</MenuItem>)}</TextField><TextField type="date" label="Reversal date" InputLabelProps={{shrink:true}} value={reverseDate} disabled={blocked} onChange={e=>setReverseDate(e.target.value)}/>
     <Button color="warning" disabled={blocked||!reverseDate||!data.periods.some(p=>p.id===reversePeriod&&!p.closedAt&&reverseDate>=day(p.startDate)&&reverseDate<=day(p.endDate))} onClick={()=>{if(!window.confirm('Create a linked synthetic reversal?'))return;const id=journal.id,cmd={sourceEventKey:event(),periodId:reversePeriod,postingDate:reverseDate};void run(async()=>{await accApi.reverse(scopeId,id,cmd);});}}>Reverse synthetic journal</Button></>}
   </Stack></Paper>}
  </Stack></Paper>}
  {period&&rows&&<Paper variant="outlined" sx={{p:2,overflowX:'auto'}}><Typography variant="subtitle1">Period trial balance (posted journals only) — THB</Typography>
   <Table size="small"><TableHead><TableRow><TableCell>Account</TableCell><TableCell align="right">Debit</TableCell><TableCell align="right">Credit</TableCell><TableCell align="right">Net debit − credit</TableCell></TableRow></TableHead><TableBody>{rows.balance.map(r=><TableRow key={r.accountId}><TableCell>{byId(r.accountId)?.code??r.accountId}</TableCell><TableCell align="right">{r.debit}</TableCell><TableCell align="right">{r.credit}</TableCell><TableCell align="right">{r.net}</TableCell></TableRow>)}</TableBody></Table>
   {!rows.balance.length&&<Typography>No posted journal activity in this scope and period.</Typography>}
  </Paper>}
 </Stack>;
}
