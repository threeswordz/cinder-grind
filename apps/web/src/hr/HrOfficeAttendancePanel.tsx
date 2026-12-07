import {useRef,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography,Table,TableBody,TableCell,TableContainer,TableHead,TableRow} from '@mui/material';
import type {CurrentUser} from '../api/auth';
import {officeAttendanceReadReady} from './hr-attendance-correction-policy';
import {officePreviewChanges,officePreviewDiff} from './hr-office-preview-diff';
import {getOfficeAttendance,previewOfficeAttendance,saveOfficeAttendance,type OfficePreview,type OfficeImportMapping} from './hr-attendance-api';

type Language='en'|'th'|'zh-TW';
const labels={
 en:{title:'Office attendance',period:'Period start (1st or 16th)',open:'Open period',load:'Refresh',empty:'No recorded office attendance.',version:'Version',file:'Select normalized UTF-8 CSV',format:'CSV header: employeeCode,workDate,startTime,endTime,workType. Use YYYY-MM-DD and HH:mm. Preview replaces the full period snapshot only after confirmation.',preview:'Preview file',previewTitle:'Preview — not saved',reason:'Reason for recording or correction',save:'Confirm and save entire period',saved:'Saved. Refresh to read the recorded version.',error:'Unable to access or process attendance. Check the file, permissions and current version.',stale:'The period changed. Preview the file again.',worker:'Employee',day:'Date',start:'In',end:'Out',work:'Work type',clear:'Clear preview',raw:'Raw time only. No payroll approval or calculation.'},
 th:{title:'เวลาทำงานสำนักงาน',period:'วันเริ่มงวด (วันที่ 1 หรือ 16)',open:'เปิดงวด',load:'รีเฟรช',empty:'ยังไม่มีข้อมูลเวลาทำงานสำนักงาน',version:'รุ่น',file:'เลือกไฟล์ CSV UTF-8 ตามรูปแบบ',format:'หัวตาราง CSV: employeeCode,workDate,startTime,endTime,workType ใช้ YYYY-MM-DD และ HH:mm ข้อมูลตัวอย่างจะแทนทั้งงวดเมื่อยืนยันเท่านั้น',preview:'ตรวจตัวอย่างไฟล์',previewTitle:'ตัวอย่าง — ยังไม่บันทึก',reason:'เหตุผลในการบันทึกหรือแก้ไข',save:'ยืนยันและบันทึกทั้งงวด',saved:'บันทึกแล้ว รีเฟรชเพื่อดูข้อมูล',error:'ไม่สามารถเข้าถึงหรือประมวลผล กรุณาตรวจสอบไฟล์ สิทธิ์ และรุ่นข้อมูล',stale:'ข้อมูลงวดเปลี่ยนแปลง กรุณาตรวจตัวอย่างใหม่',worker:'พนักงาน',day:'วันที่',start:'เข้า',end:'ออก',work:'ประเภทงาน',clear:'ล้างตัวอย่าง',raw:'ข้อมูลเวลาดิบเท่านั้น ไม่ใช่การอนุมัติหรือคำนวณค่าจ้าง'},
 'zh-TW':{title:'辦公室出勤',period:'期間開始日（1 日或 16 日）',open:'開啟期間',load:'重新整理',empty:'尚無辦公室出勤記錄。',version:'版本',file:'選擇標準 UTF-8 CSV 檔',format:'CSV 欄名：employeeCode,workDate,startTime,endTime,workType。日期與時間格式 YYYY-MM-DD、HH:mm。確認後才會取代整個期間快照。',preview:'預覽檔案',previewTitle:'預覽 — 尚未儲存',reason:'登錄或更正原因',save:'確認並儲存整個期間',saved:'已儲存。重新整理以檢視記錄版本。',error:'無法存取或處理出勤。請檢查檔案、權限與目前版本。',stale:'期間已變更，請重新預覽檔案。',worker:'員工',day:'日期',start:'上班',end:'下班',work:'工作類型',clear:'清除預覽',raw:'僅記錄原始時間，不代表薪資核准或計算。'}
} satisfies Record<Language,Record<string,string>>;
const columns=['employeeCode','workDate','startTime','endTime','workType'] as const;
const initialMapping:OfficeImportMapping={employeeCode:'employeeCode',workDate:'workDate',startTime:'startTime',endTime:'endTime',workType:'workType'};
const mapLabels={
 en:{mode:'File format',normal:'Standard CSV',mapped:'Explicit column mapping',hint:'Enter exact header names for paired work intervals. Dates YYYY-MM-DD, times HH:mm, employee codes must match ERP. Raw clock punches are not automatically paired.',employeeCode:'Employee code column',workDate:'Date column',startTime:'Start column',endTime:'End column',workType:'Work type column'},
 th:{mode:'รูปแบบไฟล์',normal:'CSV มาตรฐาน',mapped:'ระบุคอลัมน์',hint:'ระบุชื่อหัวตารางตรงตามไฟล์ช่วงเวลาทำงาน วันที่ YYYY-MM-DD เวลา HH:mm รหัสพนักงานต้องตรงกับ ERP ไม่จับคู่เวลาเข้าออกอัตโนมัติ',employeeCode:'คอลัมน์รหัสพนักงาน',workDate:'คอลัมน์วันที่',startTime:'คอลัมน์เวลาเข้า',endTime:'คอลัมน์เวลาออก',workType:'คอลัมน์ประเภทงาน'},
 'zh-TW':{mode:'檔案格式',normal:'標準 CSV',mapped:'指定欄位對應',hint:'輸入已配對工作區間的確切欄名。日期 YYYY-MM-DD、時間 HH:mm、員工代碼須與 ERP 相符。不會自動配對打卡紀錄。',employeeCode:'員工代碼欄',workDate:'日期欄',startTime:'上班欄',endTime:'下班欄',workType:'工作類型欄'}
} satisfies Record<Language,Record<string,string>>;
const clock=(v:number)=>String(Math.floor(v/60)).padStart(2,'0')+':'+String(v%60).padStart(2,'0');
const verifySaveLabels={
  en:'Verify previous save',
  th:'ตรวจสอบการบันทึกครั้งก่อน',
  'zh-TW':'驗證上次儲存',
};

const diffLabels={
 en:{title:'Changes to recorded attendance intervals',added:'Added',removed:'Removed',unchanged:'Unchanged',note:'A corrected interval is counted as one removal and one addition. These are raw interval counts, not payroll amounts.'},
 th:{title:'การเปลี่ยนแปลงช่วงเวลาทำงานที่บันทึกไว้',added:'เพิ่ม',removed:'ลบ',unchanged:'ไม่เปลี่ยนแปลง',note:'ช่วงเวลาที่แก้ไขนับเป็นการลบหนึ่งรายการและเพิ่มหนึ่งรายการ เป็นจำนวนช่วงเวลา ไม่ใช่ยอดเงินเดือน'},
 'zh-TW':{title:'已記錄出勤時段的變更',added:'新增',removed:'移除',unchanged:'未變更',note:'更正一個時段計為移除及新增各一筆。此為原始時段筆數，並非薪資金額。'}
} satisfies Record<Language,Record<string,string>>;

function sameAttendanceLines(expected:OfficePreview['lines'],recorded:OfficePreview['lines']) {
  const keys=(lines:OfficePreview['lines'])=>lines.map(line=>JSON.stringify([
    line.employeeId,line.workDate.endsWith('T00:00:00.000Z')?line.workDate.slice(0,10):line.workDate,
    line.startMinute,line.endMinute,line.workType,
  ])).sort();
  if(expected.length!==recorded.length)return false;
  const actual=keys(recorded);
  return keys(expected).every((key,i)=>key===actual[i]);
}
export function HrOfficeAttendancePanel({user,companyId,language}:{user:CurrentUser;companyId:string;language:Language}){
  return <OfficeScope key={JSON.stringify([user.id,user.companyId,companyId])} user={user} companyId={companyId} language={language}/>;
}
function OfficeScope({user,companyId,language}:{user:CurrentUser;companyId:string;language:Language}){
  const [input,setInput]=useState('');
  const [period,setPeriod]=useState('');
  const t=labels[language];
  return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}>
    <Typography variant="h6">{t.title}</Typography><Alert severity="info">{t.raw}</Alert>
    <Stack direction={{xs:'column',sm:'row'}} gap={1}>
      <TextField size="small" type="date" label={t.period} slotProps={{inputLabel:{shrink:true}}} value={input} onChange={e=>setInput(e.target.value)}/>
      <Button disabled={!/^\d{4}-\d{2}-(01|16)$/.test(input)} onClick={()=>setPeriod(input)}>{t.open}</Button>
    </Stack>
    {period&&<Period key={companyId+':'+period} user={user} companyId={companyId} period={period} language={language}/>}
  </Stack></Paper>;
}
function Period({user,companyId,period,language}:{user:CurrentUser;companyId:string;period:string;language:Language}){
  const t=labels[language];
  const query=useQuery({queryKey:['hr02-office',user.id,user.companyId,companyId,period],
    queryFn:()=>getOfficeAttendance(companyId,period),retry:false,gcTime:0,refetchInterval:15000,refetchOnWindowFocus:true});
  const [file,setFile]=useState<File|null>(null);
  const [mode,setMode]=useState<'normal'|'mapped'>('normal');
  const [mapping,setMapping]=useState<OfficeImportMapping>(initialMapping);
  const mt=mapLabels[language],lock=useRef(false);
  const validMapping=mode==='normal'||columns.every(k=>mapping[k].trim()&&mapping[k]===mapping[k].trim())&&new Set(columns.map(k=>mapping[k])).size===columns.length;
  const [preview,setPreview]=useState<OfficePreview|null>(null);
  const [reason,setReason]=useState('');
  const [requestId,setRequestId]=useState(()=>crypto.randomUUID());
  const attemptedSave=useRef<{requestId:string;batchId:string|null}|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [saved,setSaved]=useState(false);
  const reset=()=>{attemptedSave.current=null;setPreview(null);setReason('');setRequestId(crypto.randomUUID());setError(false);setSaved(false);};
  const readReady=officeAttendanceReadReady(query);
  const version=query.data?.version??0;
  const stale=preview!==null&&preview.expectedVersion!==version;
  // After a lost response, only replay the identical request against a
  // current, matching next revision. The server must confirm the receipt.
  const attempt=attemptedSave.current;
  const recorded=query.data;
  const canVerifyPreviousSave=!!(readReady&&preview&&recorded&&attempt?.requestId===requestId&&
    (attempt.batchId===null||attempt.batchId===recorded.id)&&
    recorded.version===preview.expectedVersion+1&&sameAttendanceLines(preview.lines,recorded.lines));
  const readFile=async()=>{
    if(!file||file.size>262144||!readReady||busy||lock.current||!validMapping)return;
    lock.current=true;reset();setBusy(true);
    try{setPreview(await previewOfficeAttendance(companyId,period,await file.text(),version,mode==='mapped'?mapping:undefined));}
    catch{setError(true);}
    finally{lock.current=false;setBusy(false);}
  };
  const save=async()=>{
    if(!preview||!readReady||(stale&&!canVerifyPreviousSave)||!reason.trim()||busy||lock.current)return;
    lock.current=true;setBusy(true);setError(false);
    if(attemptedSave.current?.requestId!==requestId){
      attemptedSave.current={requestId,batchId:recorded?.id??null};
    }
    try{
      const receipt=await saveOfficeAttendance(companyId,period,{...preview,reason:reason.trim(),requestId});
      if(receipt.version!==preview.expectedVersion+1||(query.data&&receipt.id!==query.data.id))throw new Error('office attendance receipt mismatch');
      const readback=await query.refetch();
      if(!officeAttendanceReadReady(readback)||readback.data?.id!==receipt.id||readback.data.version!==receipt.version)throw new Error('office attendance readback mismatch');
      // A version alone is not evidence that the full confirmed source was recorded.
      if(!sameAttendanceLines(preview.lines,readback.data.lines))throw new Error('office attendance source mismatch');
      reset();setFile(null);setSaved(true);
    }
    catch{setError(true);}
    finally{lock.current=false;setBusy(false);}
  };
  if(query.isError||query.isPaused)return <Stack spacing={1}><Alert severity="warning">{t.error}</Alert><Button disabled={busy||query.isFetching} onClick={()=>void query.refetch()}>{t.load}</Button></Stack>;
  if(!readReady)return <Button disabled>…</Button>;
  const rows=preview?.lines??query.data?.lines??[];
  const diff=preview&&!stale?officePreviewDiff(query.data?.lines??[],preview.lines):null;
  const changes=preview&&!stale?officePreviewChanges(query.data?.lines??[],preview.lines):null;
  const d=diffLabels[language];
  const names=new Map(query.data?.lines.map(l=>[l.employeeId,l.employee.employeeCode+' — '+l.employee.employeeName])??[]);
  return <Stack spacing={2}>
    <Stack direction="row" justifyContent="space-between"><Typography>{period} · {t.version} {version}</Typography><Button disabled={busy} onClick={()=>void query.refetch()}>{t.load}</Button></Stack>
    {!query.data&&<Typography>{t.empty}</Typography>}
    <TextField select size="small" label={mt.mode} value={mode} disabled={busy} onChange={e=>{reset();setMode(e.target.value==='mapped'?'mapped':'normal');}}><MenuItem value="normal">{mt.normal}</MenuItem><MenuItem value="mapped">{mt.mapped}</MenuItem></TextField>
    <Typography variant="body2">{mode==='normal'?t.format:mt.hint}</Typography>
    {mode==='mapped'&&<Stack spacing={1}>{columns.map(k=><TextField key={k} size="small" label={mt[k]} value={mapping[k]} disabled={busy} inputProps={{maxLength:200}} onChange={e=>{reset();setMapping(old=>({...old,[k]:e.target.value}));}}/>)}</Stack>}
    <Button component="label" disabled={busy}>{t.file}<input hidden type="file" accept=".csv,text/csv" onChange={e=>{reset();const f=e.target.files?.[0]??null;setFile(f&&f.size<=262144?f:null);if(f&&f.size>262144)setError(true);e.target.value='';}}/></Button>
    {file&&<Typography variant="body2">{file.name}</Typography>}
    <Button variant="outlined" disabled={!file||busy||query.isFetching||!validMapping} onClick={()=>void readFile()}>{t.preview}</Button>
    {error&&<Alert severity="warning">{t.error}</Alert>}{saved&&<Alert severity="success">{t.saved}</Alert>}
    {stale&&!canVerifyPreviousSave&&<Alert severity="warning">{t.stale}</Alert>}
    {preview&&<Alert severity="info">{t.previewTitle}</Alert>}
    {diff&&<Paper variant="outlined" sx={{p:1.5}}><Stack spacing={0.5}>
      <Typography fontWeight={600}>{d.title}</Typography>
      <Typography>{d.added}: {diff.added} · {d.removed}: {diff.removed} · {d.unchanged}: {diff.unchanged}</Typography>
      <Typography variant="caption" color="text.secondary">{d.note}</Typography>
      {changes&&([['removed',changes.removed],['added',changes.added]] as const).map(([kind,lines])=>lines.length>0&&<TableContainer key={kind}>
        <Typography fontWeight={600}>{d[kind]}: {lines.length}</Typography>
        <Table size="small" aria-label={d[kind]}><TableHead><TableRow>
          {[t.worker,t.day,t.start,t.end,t.work].map(x=><TableCell key={x}>{x}</TableCell>)}
        </TableRow></TableHead><TableBody>{lines.map((r,i)=><TableRow key={i}>
          <TableCell>{names.get(r.employeeId)??r.employeeId}</TableCell><TableCell>{r.workDate.slice(0,10)}</TableCell>
          <TableCell>{clock(r.startMinute)}</TableCell><TableCell>{clock(r.endMinute)}</TableCell><TableCell>{r.workType}</TableCell>
        </TableRow>)}</TableBody></Table>
      </TableContainer>)}
    </Stack></Paper>}
    {rows.length>0&&<TableContainer><Table size="small"><TableHead><TableRow>
      {[t.worker,t.day,t.start,t.end,t.work].map(x=><TableCell key={x}>{x}</TableCell>)}
    </TableRow></TableHead><TableBody>{rows.map((r,i)=><TableRow key={i}>
      <TableCell>{names.get(r.employeeId)??r.employeeId}</TableCell><TableCell>{r.workDate.slice(0,10)}</TableCell>
      <TableCell>{clock(r.startMinute)}</TableCell><TableCell>{clock(r.endMinute)}</TableCell><TableCell>{r.workType}</TableCell>
    </TableRow>)}</TableBody></Table></TableContainer>}
    {preview&&<><TextField label={t.reason} value={reason} disabled={busy||stale} inputProps={{maxLength:1000}} onChange={e=>{setReason(e.target.value);setRequestId(crypto.randomUUID());setError(false);}}/>
      <Stack direction="row" gap={1}><Button onClick={reset} disabled={busy}>{t.clear}</Button>
      <Button variant="contained" disabled={busy||query.isFetching||(stale&&!canVerifyPreviousSave)||!reason.trim()} onClick={()=>void save()}>{canVerifyPreviousSave?verifySaveLabels[language]:t.save}</Button></Stack></>}
  </Stack>;
}
