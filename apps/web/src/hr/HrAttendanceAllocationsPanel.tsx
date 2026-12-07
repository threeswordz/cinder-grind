import {useRef,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import {z} from 'zod';
import {apiRequest} from '../api/client';
import type {CurrentUser} from '../api/auth';
import type {HrCompany} from './hr-api';
import {currentAllocationRead} from './hr-allocation-read';
type Language='en'|'th'|'zh-TW';
const labels={
 en:{title:'Attendance allocation administration',source:'Sending Project',company:'Receiving Company',target:'Receiving Project',from:'Valid from',through:'Valid through',ref:'Authorization reference',create:'Create allocation',revoke:'Revoke selected allocation',choose:'Select allocation',revoked:'Revoked',active:'Not revoked',inactive:'Inactive Project',first:'First page',next:'Next page',refresh:'Refresh',error:'Request failed or access changed. Verify before retrying.',saved:'Allocation recorded.',note:'Allocation does not transfer Project access. Revocation preserves history.'},
 th:{title:'จัดการการจัดสรรเวลาทำงาน',source:'โครงการต้นทาง',company:'บริษัทปลายทาง',target:'โครงการปลายทาง',from:'เริ่มใช้',through:'สิ้นสุด',ref:'เอกสารอ้างอิงการอนุมัติ',create:'สร้างการจัดสรร',revoke:'ยกเลิกการจัดสรรที่เลือก',choose:'เลือกการจัดสรร',revoked:'ยกเลิกแล้ว',active:'ยังไม่ยกเลิก',inactive:'โครงการไม่ใช้งาน',first:'หน้าแรก',next:'หน้าถัดไป',refresh:'รีเฟรช',error:'คำขอล้มเหลวหรือสิทธิ์เปลี่ยน กรุณาตรวจสอบก่อนลองใหม่',saved:'บันทึกแล้ว',note:'การจัดสรรไม่โอนสิทธิ์โครงการ การยกเลิกยังคงประวัติ'},
 'zh-TW':{title:'出勤分配管理',source:'派出專案',company:'接收公司',target:'接收專案',from:'有效起日',through:'有效迄日',ref:'授權參考',create:'建立分配',revoke:'撤銷選定分配',choose:'選擇分配',revoked:'已撤銷',active:'未撤銷',inactive:'停用專案',first:'第一頁',next:'下一頁',refresh:'重新整理',error:'請求失敗或權限變更，請確認後重試。',saved:'已記錄分配。',note:'分配不會轉移專案存取權限，撤銷保留歷史。'}
} satisfies Record<Language,Record<string,string>>;
const uuid=z.string().uuid();
const project=z.object({id:uuid,projectCode:z.string(),projectName:z.string(),isActive:z.boolean()});
const allocation=z.object({id:uuid,sourceCompanyId:uuid,sourceProjectId:uuid,targetCompanyId:uuid,targetProjectId:uuid,validFrom:z.string(),validThrough:z.string(),revokedAt:z.string().nullable()});
const page=<T extends z.ZodTypeAny>(schema:T)=>z.object({data:z.object({items:z.array(schema).max(100),nextAfter:uuid.nullable()})});
const url=(id:string)=>'/hr/companies/'+encodeURIComponent(id);
const day=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
export function HrAttendanceAllocationsPanel({user,sourceCompanyId,companies,language}:{user:CurrentUser;sourceCompanyId:string;companies:HrCompany[];language:Language}){
 const t=labels[language],allowed=companies.filter(c=>c.permissions.includes('hr.employment.view'));
 const [source,setSource]=useState(''),[targetCompany,setTargetCompany]=useState(''),[target,setTarget]=useState('');
 const [sa,setSa]=useState<string|null>(null),[ta,setTa]=useState<string|null>(null),[after,setAfter]=useState<string|null>(null),[chosen,setChosen]=useState('');
 const [from,setFrom]=useState(''),[through,setThrough]=useState(''),[reference,setReference]=useState('');
 const [requestId,setRequestId]=useState(()=>crypto.randomUUID()),[busy,setBusy]=useState(false),[error,setError]=useState(false),[saved,setSaved]=useState(false);
 const lock=useRef(false);
 const change=()=>{setRequestId(crypto.randomUUID());setError(false);setSaved(false);};
 const reset=()=>{setChosen('');setAfter(null);setReference('');change();};
 const getProjects=async(id:string,cursor:string|null)=>page(project).parse(await apiRequest<unknown>(url(id)+'/attendance-allocation-projects'+(cursor?'?after='+encodeURIComponent(cursor):''),{cache:'no-store'})).data;
 const manage=user.permissions.includes('hr.attendance.allocation.manage');
 const sourceAllowed=manage&&allowed.some(c=>c.id===sourceCompanyId),targetAllowed=manage&&allowed.some(c=>c.id===targetCompany);
 const sp=useQuery({queryKey:['hr02-allocation-projects',user.id,user.companyId,sourceCompanyId,sa],queryFn:()=>getProjects(sourceCompanyId,sa),enabled:sourceAllowed,retry:false,gcTime:0,refetchInterval:15000,refetchOnWindowFocus:true});
 const tp=useQuery({queryKey:['hr02-allocation-projects',user.id,user.companyId,targetCompany,ta],queryFn:()=>getProjects(targetCompany,ta),enabled:targetAllowed,retry:false,gcTime:0,refetchInterval:15000,refetchOnWindowFocus:true});
 const src=sp.data?.items.find(p=>p.id===source),dst=tp.data?.items.find(p=>p.id===target);
 const scoped=sourceAllowed&&targetAllowed&&!!src&&!!dst&&src.id!==dst.id&&sp.isSuccess&&!sp.isError&&!sp.isPaused&&tp.isSuccess&&!tp.isError&&!tp.isPaused;
 const sourcePage=currentAllocationRead(sp,sourceAllowed),targetPage=currentAllocationRead(tp,targetAllowed);
 const currentScope=scoped&&!!sourcePage&&!!targetPage;
 const route=url(sourceCompanyId)+'/projects/'+encodeURIComponent(source)+'/attendance-allocations';
 const entries=useQuery({queryKey:['hr02-allocations',user.id,user.companyId,sourceCompanyId,source,targetCompany,target,after],queryFn:async()=>{
  const q=new URLSearchParams({targetCompanyId:targetCompany,targetProjectId:target});if(after)q.set('after',after);
  const result=page(allocation).parse(await apiRequest<unknown>(route+'?'+q.toString(),{cache:'no-store'})).data;
  if(result.items.some(r=>r.sourceCompanyId!==sourceCompanyId||r.sourceProjectId!==source||r.targetCompanyId!==targetCompany||r.targetProjectId!==target))throw new Error('scope mismatch');
  return result;
 },enabled:scoped,retry:false,gcTime:0,refetchInterval:15000,refetchOnWindowFocus:true});
 const currentEntries=currentAllocationRead(entries,currentScope);
 const selected=currentEntries?.items.find(r=>r.id===chosen&&!r.revokedAt);
 const ready=!!currentEntries&&!busy&&!!reference.trim();
 const canCreate=ready&&src?.isActive&&dst?.isActive&&day(from)&&day(through)&&from<=through;
 const canRevoke=ready&&!!selected;
 const write=async(action:'CREATE'|'REVOKE')=>{
  if(lock.current||(action==='CREATE'?!canCreate:!canRevoke))return;
  lock.current=true;setBusy(true);setError(false);setSaved(false);
  try{
   const body={requestId,action,targetCompanyId:targetCompany,targetProjectId:target,authorizationReference:reference.trim(),...(action==='CREATE'?{validFrom:from,validThrough:through}:{allocationId:selected!.id})};
   const receipt=z.object({data:z.object({id:uuid,version:z.number().int()})}).parse(await apiRequest<unknown>(route,{method:'POST',body:JSON.stringify(body)})).data;
   if(receipt.version!==(action==='CREATE'?1:2)||action==='REVOKE'&&receipt.id!==selected!.id)throw new Error('receipt mismatch');
   reset();setSaved(true);await entries.refetch();
  }catch{setError(true);await entries.refetch();}
  finally{lock.current=false;setBusy(false);}
 };
 if(!sourceAllowed)return null;
 const option=(p:z.infer<typeof project>)=><MenuItem key={p.id} value={p.id}>{p.projectCode} — {p.projectName}{p.isActive?'':' ('+t.inactive+')'}</MenuItem>;
 return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}><Typography variant="h6">{t.title}</Typography><Alert severity="info">{t.note}</Alert>
 <TextField select size="small" label={t.source} value={sourcePage&&src?source:''} disabled={busy||!sourcePage} onChange={e=>{setSource(e.target.value);reset();}}><MenuItem value="">—</MenuItem>{sourcePage?.items.map(option)}</TextField>
 <Stack direction="row"><Button disabled={busy||!sa} onClick={()=>{setSa(null);setSource('');reset();}}>{t.first}</Button><Button disabled={busy||!sourcePage?.nextAfter} onClick={()=>{setSa(sourcePage?.nextAfter??null);setSource('');reset();}}>{t.next}</Button></Stack>
 <TextField select size="small" label={t.company} value={targetAllowed?targetCompany:''} disabled={busy} onChange={e=>{setTargetCompany(e.target.value);setTarget('');setTa(null);reset();}}><MenuItem value="">—</MenuItem>{allowed.map(c=><MenuItem key={c.id} value={c.id}>{c.companyCode} — {c.companyName}</MenuItem>)}</TextField>
 <TextField select size="small" label={t.target} value={targetPage&&dst?target:''} disabled={busy||!targetPage} onChange={e=>{setTarget(e.target.value);reset();}}><MenuItem value="">—</MenuItem>{targetPage?.items.filter(p=>p.id!==source).map(option)}</TextField>
 <Stack direction="row"><Button disabled={busy||!ta} onClick={()=>{setTa(null);setTarget('');reset();}}>{t.first}</Button><Button disabled={busy||!targetPage?.nextAfter} onClick={()=>{setTa(targetPage?.nextAfter??null);setTarget('');reset();}}>{t.next}</Button></Stack>
 {(error||sp.isError||tp.isError||entries.isError||sp.isPaused||tp.isPaused||entries.isPaused)&&<Alert severity="warning">{t.error}</Alert>}{saved&&currentEntries&&<Alert severity="success">{t.saved}</Alert>}
 <Button disabled={busy||sp.isFetching||tp.isFetching||entries.isFetching} onClick={()=>{void Promise.all([sp.refetch(),...(targetAllowed?[tp.refetch()]:[]),...(scoped?[entries.refetch()]:[])]);}}>{t.refresh}</Button>
 {currentEntries&&<>
 <TextField select size="small" label={t.choose} value={selected?chosen:''} disabled={busy} onChange={e=>{setChosen(e.target.value);change();}}><MenuItem value="">—</MenuItem>{currentEntries.items.map(r=><MenuItem key={r.id} value={r.id} disabled={!!r.revokedAt}>{r.validFrom.slice(0,10)} — {r.validThrough.slice(0,10)} ({r.revokedAt?t.revoked:t.active}) · {r.id.slice(0,8)}</MenuItem>)}</TextField>
 <Stack direction="row"><Button disabled={busy||!after} onClick={()=>{setAfter(null);setChosen('');change();}}>{t.first}</Button><Button disabled={busy||!currentEntries.nextAfter} onClick={()=>{setAfter(currentEntries.nextAfter);setChosen('');change();}}>{t.next}</Button></Stack>
 <Stack direction={{xs:'column',sm:'row'}} gap={1}><TextField type="date" size="small" slotProps={{inputLabel:{shrink:true}}} label={t.from} value={from} disabled={busy} onChange={e=>{setFrom(e.target.value);change();}}/><TextField type="date" size="small" slotProps={{inputLabel:{shrink:true}}} label={t.through} value={through} disabled={busy} onChange={e=>{setThrough(e.target.value);change();}}/></Stack>
 <TextField label={t.ref} value={reference} inputProps={{maxLength:200}} disabled={busy} onChange={e=>{setReference(e.target.value);change();}}/>
 <Stack direction="row" gap={1}><Button variant="contained" disabled={!canCreate} onClick={()=>void write('CREATE')}>{t.create}</Button><Button color="warning" disabled={!canRevoke} onClick={()=>void write('REVOKE')}>{t.revoke}</Button></Stack></>}
 </Stack></Paper>;
}
