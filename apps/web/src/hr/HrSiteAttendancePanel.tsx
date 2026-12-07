import {useRef,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography,Table,TableBody,TableCell,TableContainer,TableHead,TableRow} from '@mui/material';
import {z} from 'zod';
import {apiRequest} from '../api/client';
import type {CurrentUser} from '../api/auth';
import {hasLocalAttendanceOverlap} from './hr-attendance-correction-policy';
import {assertSiteAttendanceReadback,matchesAttendanceReviewScope} from './hr-attendance-readback';
import {siteSourcesReady,canWriteSiteSource,assertSiteSourceReceipt,type SiteSourceAction} from './hr06-site-source-policy';

type Language='en'|'th'|'zh-TW';
const labels={
 en:{title:'Site attendance',language:'Language',project:'Project',period:'Period start (1st or 16th)',open:'Open period',next:'Next page',first:'First page',empty:'No recorded attendance.',refresh:'Refresh',version:'Version',employee:'Employee',day:'Work date',start:'Start (minutes)',end:'End (minutes)',work:'Work type',allocation:'Work allocation',same:'Sending site',add:'Add line',remove:'Remove line',reason:'Reason for edit',save:'Save draft snapshot',submit:'Submit period',resubmit:'Resubmit period',error:'Attendance unavailable, denied or changed. Refresh before retrying.',stale:'Data changed. Reopen the period.',invalid:'Check worker, date, minutes and work type.',raw:'Raw time only; no payroll calculation. Save a draft before submitting.',unsaved:'Save your edits before submission.',state:'State'},
 th:{title:'เวลาทำงานไซต์',language:'ภาษา',project:'โครงการ',period:'วันเริ่มงวด (วันที่ 1 หรือ 16)',open:'เปิดงวด',next:'หน้าถัดไป',first:'หน้าแรก',empty:'ยังไม่มีข้อมูลเวลาทำงาน',refresh:'รีเฟรช',version:'รุ่น',employee:'พนักงาน',day:'วันที่ทำงาน',start:'เริ่ม (นาที)',end:'สิ้นสุด (นาที)',work:'ประเภทงาน',allocation:'การจัดสรรงาน',same:'ไซต์ต้นทาง',add:'เพิ่มรายการ',remove:'ลบรายการ',reason:'เหตุผลการแก้ไข',save:'บันทึกฉบับร่าง',submit:'ส่งงวด',resubmit:'ส่งงวดอีกครั้ง',error:'ไม่สามารถเข้าถึงหรือข้อมูลเปลี่ยน กรุณารีเฟรชก่อนลองอีกครั้ง',stale:'ข้อมูลเปลี่ยน กรุณาเปิดงวดใหม่',invalid:'ตรวจสอบพนักงาน วันที่ เวลา และประเภทงาน',raw:'บันทึกเวลาดิบเท่านั้น ไม่คำนวณค่าจ้าง บันทึกร่างก่อนส่ง',unsaved:'บันทึกการแก้ไขก่อนส่ง',state:'สถานะ'},
 'zh-TW':{title:'工地出勤',language:'語言',project:'專案',period:'期間開始日（1 日或 16 日）',open:'開啟期間',next:'下一頁',first:'第一頁',empty:'尚無出勤記錄。',refresh:'重新整理',version:'版本',employee:'員工',day:'工作日期',start:'開始（分鐘）',end:'結束（分鐘）',work:'工作類型',allocation:'工作分配',same:'原工地',add:'新增項目',remove:'移除項目',reason:'更改原因',save:'儲存草稿快照',submit:'提交期間',resubmit:'重新提交期間',error:'出勤資料無法使用、遭拒或已變更。請重新整理後重試。',stale:'資料已變更，請重新開啟期間。',invalid:'請檢查員工、日期、時間與工作類型。',raw:'僅記錄原始時間，不計算薪資。提交前請儲存草稿。',unsaved:'提交前請儲存更改。',state:'狀態'}
} satisfies Record<Language,Record<string,string>>;
const uuid=z.string().uuid();
const project=z.object({id:uuid,projectCode:z.string(),projectName:z.string()});
const worker=z.object({id:uuid,employeeCode:z.string(),employeeName:z.string()});
const page=<T extends z.ZodTypeAny>(item:T)=>z.object({data:z.object({items:z.array(item).max(100),nextAfter:uuid.nullable()})});
const wireLine=z.object({employeeId:uuid,workDate:z.string(),startMinute:z.number().int().min(0).max(1439),endMinute:z.number().int().min(1).max(1440),workType:z.string().max(100),allocationId:uuid.nullable()});
const snapshotSchema=z.object({id:uuid,version:z.number().int().positive(),projectId:uuid,periodStart:z.string(),state:z.enum(['DRAFT','SUBMITTED','RETURNED']),action:z.enum(['CREATE','EDIT','SUBMIT','RETURN','RESUBMIT','HR_CORRECT']),reason:z.string().nullable(),lines:z.array(wireLine.extend({employee:z.object({employeeCode:z.string(),employeeName:z.string()})})).max(1000)});
const allocation=z.object({id:uuid,validFrom:z.string(),validThrough:z.string(),targetProject:z.object({projectCode:z.string(),projectName:z.string()})});
type Snapshot=z.infer<typeof snapshotSchema>;
type Line=z.infer<typeof wireLine>;
type DisplayLine=Line&{employeeLabel:string};
const periodRoute=(id:string,period:string)=>'/hr/projects/'+encodeURIComponent(id)+'/attendance/'+encodeURIComponent(period);
const dayValid=(day:string,period:string)=>{
 if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return false;
 const d=new Date(day+'T00:00:00.000Z');
 return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===day&&day.slice(0,7)===period.slice(0,7)&&
   (Number(day.slice(8))<=15)===(period.slice(8)==='01');
};
const clock=(m:number)=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');

export function HrSiteAttendancePanel({user}:{user:CurrentUser}){
 return <HrSiteAttendanceScope key={JSON.stringify([user.id,user.companyId])} user={user}/>;
}
function HrSiteAttendanceScope({user}:{user:CurrentUser}){
 const [language,setLanguage]=useState<Language>('en');
 const [after,setAfter]=useState<string|null>(null);
 const [selected,setSelected]=useState('');
 const [period,setPeriod]=useState('');
 const [target,setTarget]=useState<{id:string;period:string}|null>(null);
 const t=labels[language];
 const projects=useQuery({queryKey:['hr02-site-projects',user.id,user.companyId,after],queryFn:async()=>page(project).parse(await apiRequest<unknown>('/hr/attendance/site-projects'+(after?'?after='+encodeURIComponent(after):''))).data,retry:false,gcTime:0,refetchOnWindowFocus:true,refetchInterval:15000,enabled:user.permissions.includes('hr.attendance.site.view')});
 if(!user.permissions.includes('hr.attendance.site.view'))return null;
 const selectedValid=!!projects.data?.items.some(p=>p.id===selected);
 const changePage=(cursor:string|null)=>{setAfter(cursor);setSelected('');setTarget(null);};
 return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}>
   <Typography variant="h6">{t.title}</Typography><Alert severity="info">{t.raw}</Alert>
   <TextField select size="small" label={t.language} value={language} onChange={e=>setLanguage(e.target.value as Language)}><MenuItem value="en">English</MenuItem><MenuItem value="th">ไทย</MenuItem><MenuItem value="zh-TW">繁體中文</MenuItem></TextField>
   {projects.isError||projects.isPaused?<Alert severity="warning">{t.error}</Alert>:<>
   <TextField select size="small" label={t.project} value={selectedValid?selected:''} onChange={e=>{setSelected(e.target.value);setTarget(null);}}><MenuItem value="">—</MenuItem>{projects.data?.items.map(p=><MenuItem key={p.id} value={p.id}>{p.projectCode} — {p.projectName}</MenuItem>)}</TextField>
   <Stack direction="row" gap={1}><Button disabled={!after} onClick={()=>changePage(null)}>{t.first}</Button><Button disabled={!projects.data?.nextAfter} onClick={()=>changePage(projects.data?.nextAfter??null)}>{t.next}</Button></Stack>
   <TextField size="small" type="date" slotProps={{inputLabel:{shrink:true}}} label={t.period} value={period} onChange={e=>{setPeriod(e.target.value);setTarget(null);}}/>
   <Button disabled={!projects.isSuccess||projects.isFetching||!selectedValid||!/^\d{4}-\d{2}-(01|16)$/.test(period)} onClick={()=>setTarget({id:selected,period})}>{t.open}</Button>
   {target&&selectedValid&&target.id===selected&&<SitePeriod key={JSON.stringify([user.id,user.companyId,target.id,target.period])} user={user} projectId={target.id} period={target.period} language={language} projectRevalidating={projects.isFetching}/>}
   </>}
 </Stack></Paper>;
}

function SitePeriod({user,projectId,period,language,projectRevalidating}:{user:CurrentUser;projectId:string;period:string;language:Language;projectRevalidating:boolean}){
 const t=labels[language],route=periodRoute(projectId,period);
 const query=useQuery({queryKey:['hr02-site-period',user.id,user.companyId,projectId,period],queryFn:async()=>{
   const data=z.object({data:snapshotSchema.nullable()}).parse(await apiRequest<unknown>(route,{cache:'no-store'})).data;
   if(!matchesAttendanceReviewScope(data,projectId,period))throw new Error('scope mismatch');return data;
 },retry:false,gcTime:0,refetchOnWindowFocus:true,refetchInterval:15000});
 if(query.isError||query.isPaused)return <Stack spacing={1}><Alert severity="warning">{t.error}</Alert><Button onClick={()=>void query.refetch()}>{t.refresh}</Button></Stack>;
 if(!query.isSuccess)return <Typography>…</Typography>;
 return <Stack spacing={1}><Stack direction="row" gap={1}><Typography>{period} · {t.version} {query.data?.version??0} · {query.data?.state??'—'}</Typography><Button onClick={()=>void query.refetch()}>{t.refresh}</Button></Stack>
   {query.data?.reason&&<Typography variant="body2">{query.data.reason}</Typography>}
   {user.permissions.includes('hr.attendance.site.manage')&&query.data?.state!=='SUBMITTED'?
     <SiteEditor key={query.data?.version??0} user={user} projectId={projectId} period={period} language={language} snapshot={query.data} revalidating={query.isFetching||projectRevalidating} onSaved={async()=>{await query.refetch();}}/>:
     <SiteRows rows={query.data?.lines.map(r=>({...r,employeeLabel:r.employee.employeeCode+' — '+r.employee.employeeName}))??[]} language={language}/>}
 </Stack>;
}
function SiteRows({rows,language,onRemove}:{rows:DisplayLine[];language:Language;onRemove?:((i:number)=>void)|undefined}){
 const t=labels[language];
 if(!rows.length)return <Typography>{t.empty}</Typography>;
 return <TableContainer><Table size="small"><TableHead><TableRow>{[t.employee,t.day,t.start,t.end,t.work,t.allocation].map(v=><TableCell key={v}>{v}</TableCell>)}{onRemove&&<TableCell/>}</TableRow></TableHead><TableBody>{rows.map((r,i)=><TableRow key={i}><TableCell>{r.employeeLabel}</TableCell><TableCell>{r.workDate.slice(0,10)}</TableCell><TableCell>{clock(r.startMinute)}</TableCell><TableCell>{clock(r.endMinute)}</TableCell><TableCell>{r.workType}</TableCell><TableCell>{r.allocationId??t.same}</TableCell>{onRemove&&<TableCell><Button onClick={()=>onRemove(i)}>{t.remove}</Button></TableCell>}</TableRow>)}</TableBody></Table></TableContainer>;
}
function SiteEditor({user,projectId,period,language,snapshot,revalidating,onSaved}:{user:CurrentUser;projectId:string;period:string;language:Language;snapshot:Snapshot|null;revalidating:boolean;onSaved:()=>Promise<void>}){
 const t=labels[language], route=periodRoute(projectId,period),initial=()=>snapshot?.lines.map(r=>({...wireLine.parse(r),workDate:r.workDate.slice(0,10),employeeLabel:r.employee.employeeCode+' — '+r.employee.employeeName}))??[];
 const [rows,setRows]=useState<DisplayLine[]>(initial);
 const [day,setDay]=useState(period),[after,setAfter]=useState<string|null>(null),[employee,setEmployee]=useState(''),[allocationId,setAllocationId]=useState(''),[start,setStart]=useState('480'),[end,setEnd]=useState('1020'),[work,setWork]=useState(''),[reason,setReason]=useState('');
 const [requestId,setRequestId]=useState(()=>crypto.randomUUID()),[busy,setBusy]=useState(false),[error,setError]=useState(false);
 const lock=useRef(false);
 const roster=useQuery({queryKey:['hr02-site-roster',user.id,user.companyId,projectId,day,after],queryFn:async()=>page(worker).parse(await apiRequest<unknown>('/hr/projects/'+encodeURIComponent(projectId)+'/attendance-roster/'+encodeURIComponent(day)+(after?'?after='+encodeURIComponent(after):''))).data,enabled:dayValid(day,period),retry:false,gcTime:0,refetchOnWindowFocus:true,refetchInterval:15000});
 const allocations=useQuery({queryKey:['hr02-site-allocations',user.id,user.companyId,projectId,period],queryFn:async()=>z.object({data:z.array(allocation).max(100)}).parse(await apiRequest<unknown>(route+'/allocations')).data,retry:false,gcTime:0,refetchOnWindowFocus:true,refetchInterval:15000});
 const sourcesReady=!revalidating&&siteSourcesReady(roster,allocations,dayValid(day,period));
 const selected=sourcesReady?roster.data?.items.find(w=>w.id===employee):undefined;
 const applicable=allocations.data?.filter(a=>a.validFrom.slice(0,10)<=day&&a.validThrough.slice(0,10)>=day)??[];
 const changed=JSON.stringify(rows)!==JSON.stringify(initial());
 const canWrite=(action:SiteSourceAction)=>canWriteSiteSource(action,snapshot,changed,rows.length,reason,sourcesReady&&!hasLocalAttendanceOverlap(rows));
 const resetRequest=()=>{setRequestId(crypto.randomUUID());setError(false);};
 const change=(v:DisplayLine[])=>{setRows(v);resetRequest();};
 const add=()=>{
   if(lock.current||busy||!sourcesReady||!selected||!dayValid(day,period)||!/^\d{1,4}$/.test(start)||!/^\d{1,4}$/.test(end)||Number(start)>=Number(end)||Number(start)<0||Number(end)>1440||!work.trim()||work.trim().length>100||rows.length>=1000||allocationId&&!applicable.some(a=>a.id===allocationId))return;
   const line:DisplayLine={employeeId:selected.id,employeeLabel:selected.employeeCode+' — '+selected.employeeName,workDate:day,startMinute:Number(start),endMinute:Number(end),workType:work.trim(),allocationId:allocationId||null};
   if(hasLocalAttendanceOverlap([...rows,line])){setError(true);return;}change([...rows,line]);
 };
 const save=async(action:SiteSourceAction)=>{
   if(lock.current||busy||!canWrite(action))return;
   lock.current=true;setBusy(true);setError(false);
   try{
     const body={requestId,expectedVersion:snapshot?.version??0,action,...((action==='CREATE'||action==='EDIT')?{lines:rows.map(r=>wireLine.parse(r)),...(action==='EDIT'?{reason:reason.trim()}:{})}:{})};
     const result=z.object({data:z.object({id:uuid,version:z.number().int().positive()})}).parse(await apiRequest<unknown>(route,{method:'POST',body:JSON.stringify(body)}));
     assertSiteSourceReceipt(snapshot,result.data);
     const recorded=z.object({data:snapshotSchema.nullable()}).parse(await apiRequest<unknown>(route,{cache:'no-store'})).data;
     assertSiteAttendanceReadback(snapshot,projectId,period,result.data,recorded,action,action==='EDIT'?reason.trim():null,rows);
     await onSaved();
   }catch{setError(true);}
   finally{lock.current=false;setBusy(false);}
 };
 if(roster.isError||allocations.isError||roster.isPaused||allocations.isPaused)return <Alert severity="warning">{t.error}</Alert>;
 return <Stack spacing={2}>
   <>
   <TextField size="small" type="date" slotProps={{inputLabel:{shrink:true}}} label={t.day} value={day} disabled={busy} onChange={e=>{setDay(e.target.value);setEmployee('');setAllocationId('');setAfter(null);}}/>
   <TextField select size="small" label={t.employee} disabled={busy||!roster.isSuccess||roster.isFetching} value={selected?employee:''} onChange={e=>setEmployee(e.target.value)}><MenuItem value="">—</MenuItem>{roster.data?.items.map(w=><MenuItem key={w.id} value={w.id}>{w.employeeCode} — {w.employeeName}</MenuItem>)}</TextField>
   <Stack direction="row" gap={1}><Button disabled={busy||!after} onClick={()=>{setAfter(null);setEmployee('');}}>{t.first}</Button><Button disabled={busy||!roster.data?.nextAfter} onClick={()=>{setAfter(roster.data?.nextAfter??null);setEmployee('');}}>{t.next}</Button></Stack>
   <Stack direction={{xs:'column',sm:'row'}} gap={1}><TextField size="small" type="number" label={t.start} value={start} disabled={busy} onChange={e=>setStart(e.target.value)}/><TextField size="small" type="number" label={t.end} value={end} disabled={busy} onChange={e=>setEnd(e.target.value)}/><TextField size="small" label={t.work} value={work} disabled={busy} inputProps={{maxLength:100}} onChange={e=>setWork(e.target.value)}/></Stack>
   <TextField select size="small" label={t.allocation} disabled={busy||!sourcesReady} value={applicable.some(a=>a.id===allocationId)?allocationId:''} onChange={e=>setAllocationId(e.target.value)}><MenuItem value="">{t.same}</MenuItem>{applicable.map(a=><MenuItem key={a.id} value={a.id}>{a.targetProject.projectCode} — {a.targetProject.projectName}</MenuItem>)}</TextField>
   <Button disabled={busy||!sourcesReady||!selected||!work.trim()} onClick={add}>{t.add}</Button>
   </>
   <SiteRows rows={rows} language={language} onRemove={busy?undefined:i=>change(rows.filter((_,j)=>i!==j))}/>
   {error&&<Alert severity="warning">{t.error}</Alert>}
   {snapshot&&changed&&<TextField label={t.reason} disabled={busy} value={reason} inputProps={{maxLength:1000}} onChange={e=>{setReason(e.target.value);resetRequest();}}/>}
   {changed&&<Alert severity="info">{t.unsaved}</Alert>}
   <Stack direction="row" gap={1}><Button variant="contained" disabled={busy||!canWrite(snapshot?'EDIT':'CREATE')} onClick={()=>void save(snapshot?'EDIT':'CREATE')}>{t.save}</Button>
   {snapshot&&<Button variant="outlined" disabled={busy||!canWrite(snapshot.state==='RETURNED'?'RESUBMIT':'SUBMIT')} onClick={()=>void save(snapshot.state==='RETURNED'?'RESUBMIT':'SUBMIT')}>{snapshot.state==='RETURNED'?t.resubmit:t.submit}</Button>}</Stack>
 </Stack>;
}
