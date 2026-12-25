import { useEffect, useRef, useState } from 'react';
import { Alert, Button, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { ApiError } from '../api/client';
import { visibleFieldError } from './hr-ui-policy';
import { reviseHrEmployment, type HrEmploymentHistory } from './hr-api';
import { buildEmploymentRevision, employmentRevisionErrors, revisionFailure, revisionSendAllowed, type EmploymentRevisionBody, type RevisionFields } from './hr-employment-revision-draft';

type Language = 'en' | 'th' | 'zh-TW';
const labels = {
  en: { title:'Record employment revision', version:'Based on version', pay:'Pay basis (no amount)', form:'Employment form', site:'Office / site', start:'Start date', end:'End date (optional)', project:'Project UUID (optional)', approval:'Verified hiring approval reference', reason:'Revision reason', open:'Edit employment facts', save:'Record revision', retry:'Retry exact revision', cancel:'Discard draft', saved:'Employment revision recorded.', rejected:'Revision rejected. Refresh and start a new draft.', denied:'Access changed. Draft cleared.', uncertain:'Outcome uncertain. Retry the same revision; do not submit a different body.', stale:'Employment history changed. Discard and restart from the latest version.', note:'Records existing verified employment facts; does not approve hiring, change account access or calculate payroll.' },
  th: { title:'บันทึกการแก้ไขข้อมูลการจ้างงาน', version:'อ้างอิงเวอร์ชัน', pay:'ประเภทค่าจ้าง (ไม่แสดงจำนวนเงิน)', form:'ประเภทการจ้าง', site:'สำนักงาน / ไซต์งาน', start:'วันเริ่มงาน', end:'วันสิ้นสุด (ไม่บังคับ)', project:'รหัส UUID โครงการ (ไม่บังคับ)', approval:'เลขอ้างอิงการอนุมัติจ้างที่ตรวจสอบแล้ว', reason:'เหตุผลในการแก้ไข', open:'แก้ไขข้อมูลการจ้างงาน', save:'บันทึกการแก้ไข', retry:'ลองส่งข้อมูลเดิมอีกครั้ง', cancel:'ทิ้งแบบร่าง', saved:'บันทึกการแก้ไขแล้ว', rejected:'ข้อมูลถูกปฏิเสธ กรุณารีเฟรชและเริ่มใหม่', denied:'สิทธิ์เปลี่ยนแปลง ล้างแบบร่างแล้ว', uncertain:'ยังไม่ทราบผล กรุณาลองส่งข้อมูลเดิมอีกครั้ง', stale:'ประวัติการจ้างงานเปลี่ยนแปลง กรุณาเริ่มจากเวอร์ชันล่าสุด', note:'บันทึกข้อมูลการจ้างที่ตรวจสอบแล้ว ไม่อนุมัติการจ้าง ไม่เปลี่ยนสิทธิ์ และไม่คำนวณเงินเดือน' },
  'zh-TW': { title:'記錄聘僱修訂', version:'依據版本', pay:'薪資類型（不顯示金額）', form:'聘僱形式', site:'辦公室／工地', start:'開始日期', end:'結束日期（選填）', project:'專案 UUID（選填）', approval:'已核實聘僱核准參考編號', reason:'修訂原因', open:'編輯聘僱資料', save:'記錄修訂', retry:'重試相同修訂', cancel:'捨棄草稿', saved:'已記錄聘僱修訂。', rejected:'修訂遭拒，請重新整理後建立新草稿。', denied:'存取權限已變更，草稿已清除。', uncertain:'結果未確認，請重試相同修訂，不要提交不同內容。', stale:'聘僱歷史已變更，請從最新版本重新開始。', note:'記錄已核實的聘僱資料，不會核准聘僱、變更帳戶權限或計算薪資。' },
} satisfies Record<Language, Record<string,string>>;

const validationMessages = {
 en:{required:'Required.',invalid:'Enter a valid value.',tooLong:'Exceeds allowed length.',dateOrder:'End date must not precede start date.'},
 th:{required:'กรุณากรอกข้อมูล',invalid:'กรุณากรอกข้อมูลให้ถูกต้อง',tooLong:'ข้อมูลยาวเกินกำหนด',dateOrder:'วันสิ้นสุดต้องไม่ก่อนวันเริ่มงาน'},
 'zh-TW':{required:'必填。',invalid:'請輸入有效資料。',tooLong:'超過允許長度。',dateOrder:'結束日期不得早於開始日期。'},
};
type Draft = { version:number; requestId:string; fields:RevisionFields; started:boolean };
export function HrEmploymentRevision({companyId, employeeId, history, language, revalidating, onRefresh}: {
  companyId:string; employeeId:string; history:HrEmploymentHistory; language:Language;
  revalidating:boolean; onRefresh:()=>void;
}) {
  const t=labels[language];
  const [draft,setDraft]=useState<Draft|null>(null);
  const [pending,setPending]=useState<EmploymentRevisionBody|null>(null);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState<'saved'|'rejected'|'denied'|'uncertain'|null>(null);
  const generation=useRef(0), sending=useRef(false);
  const observed=history.employment?.currentVersion??0;
  const latest=history.employment?.revisions.find(r=>r.version===observed);
  const consistent=history.employee.id===employeeId && (observed===0 ? !history.employment?.revisions.length : !!latest);
  const discard=()=>{generation.current++;setDraft(null);setPending(null);setNotice(null);};
  useEffect(()=>{
    const conceal=()=>{if(document.visibilityState==='hidden'){generation.current++;setDraft(null);setPending(null);setNotice(null);}};
    document.addEventListener('visibilitychange',conceal);
    return ()=>{generation.current++;document.removeEventListener('visibilitychange',conceal);};
  },[]);
  const start=()=>{
    if(revalidating||!consistent||sending.current)return;
    setNotice(null);setPending(null);
    setDraft({version:observed,requestId:crypto.randomUUID(),started:false,fields:{
      payBasis:latest?.payBasis??'',employmentForm:latest?.employmentForm??'',siteKind:latest?.siteKind??'',
      startDate:latest?.startDate.slice(0,10)??'',endDate:latest?.endDate?.slice(0,10)??'',projectId:latest?.projectId??'',
      hiringApprovalReference:'',reason:'',
    }});
  };
  const change=(key:keyof RevisionFields,value:string)=>{
    if(sending.current||pending||revalidating)return;
    setDraft(old=>old?{...old,requestId:crypto.randomUUID(),started:true,fields:{...old.fields,[key]:value}}:old);
  };
  const body=draft?pending??buildEmploymentRevision(draft.fields,draft.version,draft.requestId):null;
  const stale=!!draft&&!pending&&draft.version!==observed;
  const allowed=!!draft&&!!body&&consistent&&revisionSendAllowed(draft.version,observed,pending,revalidating)&&!busy;
  const save=async()=>{
    if(!allowed||!body||sending.current)return;
    sending.current=true;setBusy(true);setPending(body);setNotice(null);
    const turn=generation.current;
    try {
      await reviseHrEmployment(companyId,employeeId,body);
      if(turn===generation.current){setDraft(null);setPending(null);setNotice('saved');onRefresh();}
    } catch(error) {
      if(turn!==generation.current)return;
      const result=revisionFailure(error instanceof ApiError?error.status:undefined);
      if(result==='UNCERTAIN')setNotice('uncertain');
      else {setDraft(null);setPending(null);setNotice(result==='DENIED'?'denied':'rejected');onRefresh();}
    } finally {
      sending.current=false;setBusy(false);
    }
  };
  const locked=busy||!!pending||revalidating||stale;
  const errors=draft?employmentRevisionErrors(draft.fields):{};
  const feedback=(key:keyof RevisionFields)=>{const error=visibleFieldError(errors[key],!!draft?.started);return !locked&&error?{error:true,helperText:validationMessages[language][error]}:{};};
  const choices=(key:keyof RevisionFields,label:string,options:string[])=>
    <TextField select fullWidth size="small" label={label} {...feedback(key)} value={draft?.fields[key]??''} disabled={locked} onChange={e=>change(key,e.target.value)}>
      <MenuItem value="" disabled>—</MenuItem>{options.map(value=><MenuItem key={value} value={value}>{value}</MenuItem>)}
    </TextField>;
  return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}>
    <Typography variant="h6">{t.title}</Typography><Alert severity="info">{t.note}</Alert>
    {notice&&<Alert severity={notice==='saved'?'success':'warning'}>{t[notice]}</Alert>}
    {!draft?<Button disabled={busy||revalidating||!consistent} onClick={start}>{t.open}</Button>:<>
      <Typography>{t.version}: {draft.version}</Typography>
      {stale&&<Alert severity="warning">{t.stale}</Alert>}
      <Stack direction={{xs:'column',md:'row'}} gap={2}>
        {choices('payBasis',t.pay,['MONTHLY','DAILY'])}{choices('employmentForm',t.form,['PROBATION','PERMANENT','FIXED_TERM','TEMPORARY'])}{choices('siteKind',t.site,['OFFICE','SITE'])}
      </Stack>
      <Stack direction={{xs:'column',md:'row'}} gap={2}>
        <TextField fullWidth size="small" type="date" label={t.start} {...feedback('startDate')} InputLabelProps={{shrink:true}} value={draft.fields.startDate} disabled={locked} onChange={e=>change('startDate',e.target.value)}/>
        <TextField fullWidth size="small" type="date" label={t.end} {...feedback('endDate')} InputLabelProps={{shrink:true}} value={draft.fields.endDate} disabled={locked} onChange={e=>change('endDate',e.target.value)}/>
        <TextField fullWidth size="small" label={t.project} {...feedback('projectId')} value={draft.fields.projectId} disabled={locked} onChange={e=>change('projectId',e.target.value)}/>
      </Stack>
      <TextField fullWidth required size="small" label={t.approval} {...feedback('hiringApprovalReference')} inputProps={{maxLength:200}} value={draft.fields.hiringApprovalReference} disabled={locked} onChange={e=>change('hiringApprovalReference',e.target.value)}/>
      <TextField fullWidth required size="small" label={t.reason} {...feedback('reason')} inputProps={{maxLength:1000}} value={draft.fields.reason} disabled={locked} onChange={e=>change('reason',e.target.value)}/>
      <Stack direction="row" gap={1}>
        <Button variant="contained" disabled={!allowed} onClick={()=>void save()}>{pending?t.retry:t.save}</Button>
        <Button disabled={busy} onClick={()=>{discard();onRefresh();}}>{t.cancel}</Button>
      </Stack>
    </>}
  </Stack></Paper>;
}
