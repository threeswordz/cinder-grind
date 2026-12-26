import {useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import type {CurrentUser} from '../api/auth';
import {decideHr03,listHr03,submitHr03} from './hr03-request-api';
import {HrLeaveYearPanel} from './HrLeaveYearPanel';
import type {Hr03Command,Hr03Day,Hr03Decision,Hr03Row} from './hr03-request-api';

type Language='en'|'th'|'zh-TW';
const translations={
 en:{title:'Leave and overtime requests',scope:'Synthetic request and captured time evidence only. Not approved payable overtime or entitlement balances.',refresh:'Refresh',next:'Next page',first:'First page',error:'Request unavailable. Check access or retry the same submission.',newRequest:'New request',resubmit:'Resubmit',correct:'Correct',cancel:'Request cancellation',reason:'Reason',leaveType:'Synthetic leave type',date:'Work date',portion:'Leave portion',minutes:'Requested overtime minutes',actual:'Actual overtime: not linked',captured:'Captured evidence minutes',notPayable:'Evidence only — not payable overtime',NOT_CAPTURED:'No evidence captured',NOT_AVAILABLE:'Evidence not available for this request',CURRENT_SOURCE:'Current attendance source',STALE_SOURCE:'Stale attendance source — historical evidence only',HISTORICAL_REQUEST:'Historical request — evidence only',addDay:'Add day',remove:'Remove',send:'Submit',approve:'Approve',reject:'Reject',return:'Return',close:'Close form',history:'Approval history',requestHistory:'Request history',allRequests:'All requests',effective:'Effective approved version',empty:'No visible request revisions',success:'Recorded. Refresh to confirm current state.',retry:'Retry same command',full:'Full day',am:'Morning half',pm:'Afternoon half'},
 th:{title:'คำขอลาและทำงานล่วงเวลา',scope:'ข้อมูลทดสอบและหลักฐานเวลาที่บันทึกเท่านั้น ไม่ใช่การอนุมัติค่าล่วงเวลาหรือสิทธิ์การลา',refresh:'รีเฟรช',next:'หน้าถัดไป',first:'หน้าแรก',error:'ไม่สามารถดำเนินการได้ กรุณาตรวจสอบสิทธิ์หรือลองส่งคำขอเดิมอีกครั้ง',newRequest:'คำขอใหม่',resubmit:'ส่งใหม่',correct:'แก้ไข',cancel:'ขอยกเลิก',reason:'เหตุผล',leaveType:'ประเภทลาทดสอบ',date:'วันที่ทำงาน',portion:'ช่วงเวลาลา',minutes:'นาทีล่วงเวลาที่ขอ',actual:'เวลาล่วงเวลาจริง: ยังไม่เชื่อมโยง',captured:'นาทีตามหลักฐานที่บันทึก',notPayable:'หลักฐานเท่านั้น — ไม่ใช่ค่าล่วงเวลาที่อนุมัติ',NOT_CAPTURED:'ยังไม่มีหลักฐาน',NOT_AVAILABLE:'ไม่มีหลักฐานสำหรับคำขอนี้',CURRENT_SOURCE:'แหล่งข้อมูลเวลาปัจจุบัน',STALE_SOURCE:'แหล่งข้อมูลเวลาไม่เป็นปัจจุบัน — หลักฐานย้อนหลังเท่านั้น',HISTORICAL_REQUEST:'คำขอย้อนหลัง — หลักฐานเท่านั้น',addDay:'เพิ่มวัน',remove:'ลบ',send:'ส่งคำขอ',approve:'อนุมัติ',reject:'ปฏิเสธ',return:'ส่งกลับ',close:'ปิดแบบฟอร์ม',history:'ประวัติการอนุมัติ',requestHistory:'ประวัติคำขอ',allRequests:'คำขอทั้งหมด',effective:'รุ่นที่อนุมัติและมีผล',empty:'ไม่มีรายการที่เข้าถึงได้',success:'บันทึกแล้ว รีเฟรชเพื่อยืนยันสถานะ',retry:'ลองส่งคำขอเดิม',full:'เต็มวัน',am:'ครึ่งวันเช้า',pm:'ครึ่งวันบ่าย'},
 'zh-TW':{title:'請假及加班申請',scope:'僅供合成測試及工時證據，不代表核准給付的加班或假別餘額。',refresh:'重新整理',next:'下一頁',first:'第一頁',error:'無法處理申請，請檢查權限或重試相同指令。',newRequest:'新增申請',resubmit:'重新提交',correct:'更正',cancel:'申請取消',reason:'原因',leaveType:'測試假別',date:'工作日期',portion:'請假時段',minutes:'申請加班分鐘',actual:'實際加班：尚未連結',captured:'已記錄證據分鐘',notPayable:'僅供證據 — 非核准給付加班',NOT_CAPTURED:'尚無工時證據',NOT_AVAILABLE:'此申請無可用證據',CURRENT_SOURCE:'目前出勤來源',STALE_SOURCE:'出勤來源已變更 — 僅歷史證據',HISTORICAL_REQUEST:'歷史申請 — 僅供證據',addDay:'新增日期',remove:'移除',send:'提交',approve:'核准',reject:'拒絕',return:'退回',close:'關閉表單',history:'審批歷史',requestHistory:'申請歷史',allRequests:'所有申請',effective:'有效核准版本',empty:'沒有可檢視的申請版本',success:'已記錄，請重新整理確認狀態。',retry:'重試相同指令',full:'全天',am:'上午半天',pm:'下午半天'}
} satisfies Record<Language,Record<string,string>>;
type Props={user:CurrentUser;scopeId:string;language:Language};
type Draft={requestId:string;revisionId:string;expectedVersion:number;operation:Hr03Command['operation'];reason:string;leaveType:string;days:Hr03Day[];fixedFacts:boolean};
const emptyDay=(kind:'LEAVE'|'OVERTIME'):Hr03Day=>kind==='LEAVE'?{workDate:'',leavePortion:'FULL_DAY'}:{workDate:'',requestedOvertimeMinutes:60};
const copyDays=(row:Pick<Hr03Row,'days'>):Hr03Day[]=>row.days.map(d=>d.leavePortion!==null?{workDate:d.workDate,leavePortion:d.leavePortion}:{workDate:d.workDate,requestedOvertimeMinutes:d.requestedOvertimeMinutes??0});
/** Deliberately not mounted. Coordinator provides a server-owned authorized scope ID.
 * Key identity/scope/permissions so stale forms and request results cannot cross boundaries. */
export function Hr03RequestPanel(props:Props){
 const {user,scopeId}=props;
 if(!user.permissions.some(p=>p==='hr.request.synthetic.make'||p==='hr.request.synthetic.review'))return null;
 return <ScopedPanel key={JSON.stringify([user.id,user.companyId,scopeId,[...user.permissions].sort(),[...user.roleCodes].sort()])} {...props}/>;
}
function ScopedPanel({user,scopeId,language}:Props){
 const t=translations[language];
 const [after,setAfter]=useState<string|undefined>();
 const [historyId,setHistoryId]=useState<string|undefined>();
 const [beforeVersion,setBeforeVersion]=useState<number|undefined>();
 const [draft,setDraft]=useState<Draft|null>(null);
 const [review,setReview]=useState<{row:Hr03Row;reason:string}|null>(null);
 const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false),[success,setSuccess]=useState(false);
 const retry=useRef<(()=>Promise<unknown>)|null>(null);
 const lock=useRef(false);
 const queries=useQueryClient();
 const query=useQuery({queryKey:['hr03-synthetic',user.id,user.companyId,scopeId,[...user.permissions].sort().join(','),[...user.roleCodes].sort().join(','),after??'',historyId??'',beforeVersion??0],
  queryFn:()=>listHr03(scopeId,historyId?{requestId:historyId,...(beforeVersion!==undefined?{beforeVersion}:{})}:after!==undefined?{after}:{}),retry:false,gcTime:0,refetchOnWindowFocus:true,refetchInterval:15000});
 const data=query.isError?undefined:query.data;
 const run=async(fn:()=>Promise<unknown>)=>{
  if(lock.current)return;lock.current=true;setBusy(true);setFailed(false);setSuccess(false);retry.current=fn;
  try{await fn();retry.current=null;setDraft(null);setReview(null);setSuccess(true);
   await Promise.all([query.refetch(),queries.invalidateQueries({queryKey:['hr03-leave-year',user.id,user.companyId,scopeId]})]);}
  catch{setFailed(true);await query.refetch();}
  finally{lock.current=false;setBusy(false);}
 };
 const close=()=>{retry.current=null;setDraft(null);setReview(null);setFailed(false);setSuccess(false);};
 const start=(operation:Draft['operation'],row?:Hr03Row)=>{
  if(!data||busy)return;
  const base=operation==='CORRECTION'||operation==='CANCELLATION'?row?.effectiveApproved:row;
  if((operation==='CORRECTION'||operation==='CANCELLATION')&&!base)return;
  close();
  setDraft({requestId:row?.requestId??crypto.randomUUID(),revisionId:crypto.randomUUID(),expectedVersion:row?.version??0,operation,
   reason:'',leaveType:base?.leaveType??'',days:base?copyDays(base):[emptyDay(data.kind)],fixedFacts:operation==='CANCELLATION'||(operation==='RESUBMISSION'&&row?.operation==='CANCELLATION')});
 };
 const edit=(next:Partial<Draft>)=>{if(!busy&&!failed)setDraft(old=>old?{...old,...next}:old);};
 const changeDay=(i:number,next:Hr03Day)=>{if(draft)edit({days:draft.days.map((d,j)=>i===j?next:d)});};
 const valid=draft&&data&&draft.reason.trim()&&draft.reason.length<=1000&&(data.kind!=='LEAVE'||(draft.leaveType.trim()&&draft.leaveType.length<=50))&&
  draft.days.length>0&&new Set(draft.days.map(d=>d.workDate)).size===draft.days.length&&draft.days.every(d=>/^\d{4}-\d{2}-\d{2}$/.test(d.workDate)&&
   (!('requestedOvertimeMinutes'in d)||(Number.isSafeInteger(d.requestedOvertimeMinutes)&&d.requestedOvertimeMinutes>=1&&d.requestedOvertimeMinutes<=1440)));
 const send=()=>{if(!valid||!draft||!data||failed)return;
  const command:Hr03Command={requestId:draft.requestId,revisionId:draft.revisionId,expectedVersion:draft.expectedVersion,employeeId:data.employeeId,
   operation:draft.operation,reason:draft.reason,...(data.kind==='LEAVE'?{leaveType:draft.leaveType}:{}),days:draft.days};
  void run(()=>submitHr03(scopeId,command));
 };
 const decide=(action:Hr03Decision['action'])=>{if(!review||failed||!data||!data.items.some(row=>row.revisionId===review.row.revisionId&&row.canReview))return;
  if(action!=='APPROVE'&&!review.reason.trim())return;
  const command:Hr03Decision={expectedVersion:review.row.version,expectedStep:review.row.step,action,...(review.reason.trim()?{reason:review.reason}:{})};
  const revisionId=review.row.revisionId;void run(()=>decideHr03(scopeId,revisionId,command));
 };
 if(!data)return <Stack spacing={1} data-testid="hr03-unavailable"><Typography variant="h6">{t.title}</Typography><Alert severity={query.isError?'warning':'info'}>{query.isError?t.error:t.scope}</Alert>
  <Button onClick={()=>void query.refetch()} disabled={query.isFetching}>{t.refresh}</Button></Stack>;
 const draftStillAllowed=!!draft&&data.canMake&&(draft.operation==='REQUEST'||data.items.some(row=>row.requestId===draft.requestId&&row.version===draft.expectedVersion&&(draft.operation==='RESUBMISSION'?row.canResubmit:row.canAmend)));
 const reviewStillAllowed=!!review&&data.items.some(row=>row.revisionId===review.row.revisionId&&row.canReview);
 return <Stack spacing={2} data-testid="hr03-request-panel">
  <Typography variant="h6">{t.title} — {data.employeeCode} / {data.employeeName}</Typography><Alert severity="info">{t.scope}</Alert>
  {failed&&<Alert severity="warning" data-testid="hr03-command-failed">{t.error}</Alert>}{success&&<Alert severity="success" data-testid="hr03-command-recorded">{t.success}</Alert>}
  <Stack direction="row" gap={1} flexWrap="wrap">
   <Button disabled={busy||query.isFetching} onClick={()=>void query.refetch()}>{t.refresh}</Button>
   {data.canMake&&<Button disabled={busy||!!draft||!!review} onClick={()=>start('REQUEST')}>{t.newRequest}</Button>}
   {historyId?<Button disabled={busy||!!draft||!!review} onClick={()=>{setHistoryId(undefined);setBeforeVersion(undefined);setAfter(undefined);}}>{t.allRequests}</Button>:
    after&&<Button disabled={busy||!!draft||!!review} onClick={()=>setAfter(undefined)}>{t.first}</Button>}
   {historyId&&beforeVersion!==undefined&&<Button disabled={busy||!!draft||!!review} onClick={()=>setBeforeVersion(undefined)}>{t.first}</Button>}
   {historyId?data.nextBeforeVersion!==null&&<Button disabled={busy||!!draft||!!review} onClick={()=>setBeforeVersion(data.nextBeforeVersion??undefined)}>{t.next}</Button>:
    data.nextCursor&&<Button disabled={busy||!!draft||!!review} onClick={()=>setAfter(data.nextCursor??undefined)}>{t.next}</Button>}
  </Stack>
  {failed&&retry.current&&<Button disabled={busy} onClick={()=>{const fn=retry.current;if(fn)void run(fn);}}>{t.retry}</Button>}
  {draft&&<Paper variant="outlined" sx={{p:2}} data-testid="hr03-maker-form"><Stack spacing={1}>
   <Typography>{draft.operation}</Typography>
   {data.kind==='LEAVE'&&<TextField label={t.leaveType} value={draft.leaveType} disabled={busy||failed||draft.fixedFacts||!draftStillAllowed} onChange={e=>edit({leaveType:e.target.value})}/>}
   {draft.days.map((day,i)=><Stack key={i} direction={{xs:'column',sm:'row'}} gap={1}>
    <TextField type="date" label={t.date} InputLabelProps={{shrink:true}} value={day.workDate} disabled={busy||failed||draft.fixedFacts||!draftStillAllowed} onChange={e=>changeDay(i,{...day,workDate:e.target.value})}/>
    {'leavePortion'in day?<TextField select label={t.portion} value={day.leavePortion} disabled={busy||failed||draft.fixedFacts||!draftStillAllowed} onChange={e=>changeDay(i,{...day,leavePortion:e.target.value as typeof day.leavePortion})}>
      <MenuItem value="FULL_DAY">{t.full}</MenuItem><MenuItem value="HALF_AM">{t.am}</MenuItem><MenuItem value="HALF_PM">{t.pm}</MenuItem></TextField>:
     <TextField type="number" label={t.minutes} value={day.requestedOvertimeMinutes} disabled={busy||failed||draft.fixedFacts||!draftStillAllowed} onChange={e=>changeDay(i,{...day,requestedOvertimeMinutes:Number(e.target.value)})}/>}
    <Button disabled={busy||failed||draft.fixedFacts||!draftStillAllowed||draft.days.length<=1} onClick={()=>edit({days:draft.days.filter((_,j)=>i!==j)})}>{t.remove}</Button>
   </Stack>)}
   <Button disabled={busy||failed||draft.fixedFacts||!draftStillAllowed||draft.days.length>=366} onClick={()=>edit({days:[...draft.days,emptyDay(data.kind)]})}>{t.addDay}</Button>
   <TextField label={t.reason} multiline value={draft.reason} disabled={busy||failed||!draftStillAllowed} onChange={e=>edit({reason:e.target.value})}/>
   <Button variant="contained" disabled={busy||failed||!valid||!draftStillAllowed} onClick={send}>{t.send}</Button><Button disabled={busy} onClick={close}>{t.close}</Button>
  </Stack></Paper>}
  {review&&<Paper variant="outlined" sx={{p:2}} data-testid="hr03-review-form"><Stack spacing={1}>
   <Typography>{review.row.requestId} / v{review.row.version} / {review.row.step}</Typography>
   <TextField label={t.reason} multiline value={review.reason} disabled={busy||failed||!reviewStillAllowed} onChange={e=>setReview(old=>old?{...old,reason:e.target.value}:old)}/>
   <Stack direction="row" gap={1}>{(['APPROVE','REJECT','RETURN'] as const).map(action=><Button key={action} disabled={busy||failed||!reviewStillAllowed||review.reason.length>1000||(action!=='APPROVE'&&!review.reason.trim())} onClick={()=>decide(action)}>{action==='APPROVE'?t.approve:action==='REJECT'?t.reject:t.return}</Button>)}</Stack><Button disabled={busy} onClick={close}>{t.close}</Button>
  </Stack></Paper>}
  {data.kind==='LEAVE'&&!data.canMake&&['hr.request.synthetic.review','hr.employment.view'].every(p=>user.permissions.includes(p))&&
   <HrLeaveYearPanel user={user} scopeId={scopeId} employeeId={data.employeeId} language={language}/>}
  {!data.items.length&&<Typography>{t.empty}</Typography>}
  {data.items.map(row=><Paper key={row.revisionId} variant="outlined" sx={{p:2}} data-testid="hr03-request-revision" data-request-id={row.requestId} data-revision-id={row.revisionId} data-version={row.version}><Stack spacing={1}>
   <Typography>{row.operation} / v{row.version} / {row.state} / {row.current?'●':'○'}</Typography>
   <Typography variant="caption">{row.requestId}{row.resubmittedFromRevisionId?' ← '+row.resubmittedFromRevisionId:''}</Typography>
   <Typography>{row.leaveType??''} {row.reason}</Typography>
   {row.effectiveApproved&&row.effectiveApproved.revisionId!==row.revisionId&&<Typography variant="body2">{t.effective}: v{row.effectiveApproved.version}</Typography>}
   {row.days.map(d=><Typography key={d.workDate}>{d.workDate} — {d.leavePortion??(t.minutes+': '+d.requestedOvertimeMinutes)}</Typography>)}
   {data.kind==='OVERTIME'&&(row.actualEvidence===undefined?<Typography>{t.actual}</Typography>:<Stack spacing={0.5} data-testid="hr03-actual-evidence">
    <Typography variant="subtitle2">{t.notPayable}</Typography>
    {row.actualEvidence.map(e=><Typography key={e.workDate} data-testid="hr03-evidence-day" data-evidence-state={e.status} variant="body2" color={e.status==='STALE_SOURCE'||e.status==='HISTORICAL_REQUEST'?'warning.main':'text.primary'}>
     {e.workDate} — {t[e.status]}{e.capturedMinutes!==null?' · '+t.captured+': '+e.capturedMinutes:''}
    </Typography>)}
   </Stack>)}
   <Typography variant="subtitle2">{t.history}</Typography>
   {row.decisions.map((d,i)=><Typography key={i} variant="body2">{d.step}: {d.action} · {d.actionAt} {d.comment??''}</Typography>)}
   <Stack direction="row" gap={1} flexWrap="wrap">
    {!historyId&&<Button disabled={busy||!!draft||!!review} onClick={()=>{setHistoryId(row.requestId);setBeforeVersion(undefined);setAfter(undefined);}}>{t.requestHistory}</Button>}
    {row.canResubmit&&<Button disabled={busy||!!draft||!!review} onClick={()=>start('RESUBMISSION',row)}>{t.resubmit}</Button>}
    {row.canAmend&&<><Button disabled={busy||!!draft||!!review} onClick={()=>start('CORRECTION',row)}>{t.correct}</Button><Button disabled={busy||!!draft||!!review} onClick={()=>start('CANCELLATION',row)}>{t.cancel}</Button></>}
    {row.canReview&&<Button disabled={busy||!!draft||!!review} onClick={()=>{close();setReview({row,reason:''});}}>{t.history} / {t.approve}</Button>}
   </Stack>
  </Stack></Paper>)}
 </Stack>;
}
