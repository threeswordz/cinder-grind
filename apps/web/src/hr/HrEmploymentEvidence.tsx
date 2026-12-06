import { useLayoutEffect, useState } from 'react';
import { Alert, Button, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { ApiError } from '../api/client';
import { revealHrEmploymentReason, type HrEmploymentHistory } from './hr-api';
import type {EmploymentReveal} from './hr-employment-reveal-policy';
import {createHrRevealRequest} from './hr-reveal-request';

type Language = 'en' | 'th' | 'zh-TW';
const labels={
  en:{title:'Protected employment evidence',select:'Employment revision',reveal:'Reveal protected evidence',hide:'Hide protected evidence',reason:'Revision reason',reference:'Hiring approval reference',note:'Hidden by default. Each reveal is checked and audited by the server.',error:'Protected evidence is unavailable or access has changed.'},
  th:{title:'หลักฐานการจ้างงานที่ปกป้อง',select:'เวอร์ชันการจ้างงาน',reveal:'เปิดดูหลักฐานส่วนตัว',hide:'ซ่อนหลักฐานส่วนตัว',reason:'เหตุผลในการแก้ไข',reference:'เลขอ้างอิงการอนุมัติจ้าง',note:'ซ่อนเป็นค่าเริ่มต้น เซิร์ฟเวอร์ตรวจสอบสิทธิ์และบันทึกการเปิดดูทุกครั้ง',error:'ไม่สามารถเข้าถึงหลักฐานหรือสิทธิ์เปลี่ยนแปลง'},
  'zh-TW':{title:'受保護聘僱證明',select:'聘僱修訂版本',reveal:'顯示受保護證明',hide:'隱藏受保護證明',reason:'修訂原因',reference:'聘僱核准參考編號',note:'預設隱藏。每次顯示均由伺服器檢查並稽核。',error:'證明資料無法使用或存取權限已變更。'},
} satisfies Record<Language,Record<string,string>>;
type Props={userId:string;companyId:string;employeeId:string;history:HrEmploymentHistory;language:Language;revalidating:boolean;refreshAuthority:()=>void};
export function HrEmploymentEvidence(props:Props){
  return <EvidenceScope key={JSON.stringify([props.userId,props.companyId,props.employeeId,props.history.employment?.currentVersion])} {...props}/>;
}
function EvidenceScope({companyId,employeeId,history,language,revalidating,refreshAuthority}:Props){
  const t=labels[language], [gate]=useState(createHrRevealRequest);
  const [selected,setSelected]=useState('');
  const [revealed,setRevealed]=useState<{revisionId:string;value:EmploymentReveal}|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(false);
  const rows=history.employee.id===employeeId?history.employment?.revisions??[]:[];
  const eligible=rows.some(row=>row.id===selected);
  const clear=()=>{gate.invalidate();setRevealed(null);setBusy(false);setError(false);};
  useLayoutEffect(()=>{
    const conceal=()=>{if(document.visibilityState==='hidden'){gate.invalidate();setRevealed(null);setBusy(false);setError(false);}};
    document.addEventListener('visibilitychange',conceal);
    return ()=>{gate.invalidate();document.removeEventListener('visibilitychange',conceal);};
  },[gate]);
  useLayoutEffect(()=>{
    if(revalidating||!eligible){gate.invalidate();setRevealed(null);setBusy(false);setError(false);}
  },[gate,revalidating,eligible]);
  const visible=()=>document.visibilityState==='visible';
  const reveal=async()=>{
    if(revalidating||busy||!eligible||!visible())return;
    const token=gate.begin(), revisionId=selected;
    setRevealed(null);setBusy(true);setError(false);
    try {
      const value=await revealHrEmploymentReason(companyId,employeeId,revisionId,token);
      if(gate.accepts(token)&&visible())setRevealed({revisionId,value});
    } catch(failure) {
      if(gate.accepts(token)){
        setError(true);
        if(failure instanceof ApiError&&[401,403,404].includes(failure.status))refreshAuthority();
      }
    } finally {if(gate.accepts(token)){gate.finish(token);setBusy(false);}}
  };
  if(!rows.length)return null;
  return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}>
    <Typography variant="h6">{t.title}</Typography><Alert severity="info">{t.note}</Alert>
    <TextField select size="small" label={t.select} value={eligible?selected:''} disabled={revalidating}
      onChange={event=>{clear();setSelected(event.target.value);}}>
      <MenuItem value="">—</MenuItem>{rows.map(row=><MenuItem key={row.id} value={row.id}>#{row.version} — {row.createdAt.slice(0,10)}</MenuItem>)}
    </TextField>
    <Stack direction="row" gap={1}>
      <Button disabled={!eligible||revalidating||busy} onClick={()=>void reveal()}>{t.reveal}</Button>
      <Button disabled={!busy&&!revealed} onClick={clear}>{t.hide}</Button>
    </Stack>
    {error&&!revalidating&&<Alert severity="warning">{t.error}</Alert>}
    {!revalidating&&eligible&&revealed?.revisionId===selected&&<Stack spacing={1}>
      <Typography variant="body2" sx={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{t.reason}: {revealed.value.reason}</Typography>
      <Typography variant="body2" sx={{overflowWrap:'anywhere'}}>{t.reference}: {revealed.value.hiringApprovalReference}</Typography>
    </Stack>}
  </Stack></Paper>;
}
