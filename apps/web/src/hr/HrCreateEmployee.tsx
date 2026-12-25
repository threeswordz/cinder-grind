import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { createHrEmployee } from './hr-api';
import type { HrCompany } from './hr-api';
import { ApiError } from '../api/client';
import { visibleFieldError } from './hr-ui-policy';
import { registrationLock } from './hr-registration-lock';
import { employeeRegistrationErrors, prepareEmployeeRegistration, registrationSendAllowed, registrationFailure, type RegistrationBody, type RegistrationFields } from './hr-employee-registration';

type Language = 'en' | 'th' | 'zh-TW';
const optionLabels = {
  "en": {
    "MONTHLY": "Monthly",
    "DAILY": "Daily",
    "PROBATION": "Probation",
    "PERMANENT": "Permanent",
    "FIXED_TERM": "Fixed term",
    "TEMPORARY": "Temporary",
    "OFFICE": "Office",
    "SITE": "Site"
  },
  "th": {
    "MONTHLY": "รายเดือน",
    "DAILY": "รายวัน",
    "PROBATION": "ทดลองงาน",
    "PERMANENT": "ประจำ",
    "FIXED_TERM": "มีกำหนดระยะเวลา",
    "TEMPORARY": "ชั่วคราว",
    "OFFICE": "สำนักงาน",
    "SITE": "ไซต์งาน"
  },
  "zh-TW": {
    "MONTHLY": "月薪",
    "DAILY": "日薪",
    "PROBATION": "試用期",
    "PERMANENT": "正式聘僱",
    "FIXED_TERM": "定期聘僱",
    "TEMPORARY": "臨時聘僱",
    "OFFICE": "辦公室",
    "SITE": "工地"
  }
};
const validationMessages = {
  en: {required: 'Required.', tooLong: 'Exceeds the allowed length.', invalid: 'Enter a valid value.', dateOrder: 'End date must be on or after the start date.', sourceDenied: 'Select an available previous Company.'},
  th: {required: 'กรุณากรอกข้อมูล', tooLong: 'ข้อมูลยาวเกินกำหนด', invalid: 'กรุณากรอกข้อมูลให้ถูกต้อง', dateOrder: 'วันสิ้นสุดต้องไม่ก่อนวันเริ่มงาน', sourceDenied: 'กรุณาเลือกบริษัทเดิมที่มีสิทธิ์เข้าถึง'},
  'zh-TW': {required: '必填。', tooLong: '超過允許長度。', invalid: '請輸入有效資料。', dateOrder: '結束日期不得早於開始日期。', sourceDenied: '請選擇可存取的原公司。'},
};
const translations = {
  en: {
    title: 'Register employee', code: 'Employee code', name: 'Employee name',
    job: 'Job title (optional)', pay: 'Pay basis (no amount)', form: 'Employment form',
    site: 'Office / site', start: 'Start date', end: 'End date (optional)',
    project: 'Project UUID (optional)', approval: 'Verified hiring approval reference',
    reason: 'Registration reason', add: 'Create employee', success: 'Employee successfully registered.',
    error: 'The employee could not be registered. Check your authorization and entered information.',
    predecessor: 'Verified previous employment (optional)', source: 'Previous Company', priorEmployee: 'Previous employee UUID', verification: 'Link verification reason', retry: 'Retry exact registration', discard: 'Discard draft and refresh', uncertain: 'Outcome uncertain. Retry only the same registration, or discard and reconcile the employee list before starting another.', denied: 'Access changed; draft cleared. Verify existing records before starting again.', rejected: 'Registration rejected. Refresh and prepare a new draft.',
    disclaimer: 'Record a real Ben (office) or Khaimook (site) hiring approval reference. This form cannot approve hiring.',
  },
  th: {
    title: 'ลงทะเบียนพนักงาน', code: 'รหัสพนักงาน', name: 'ชื่อพนักงาน',
    job: 'ตำแหน่ง (ไม่บังคับ)', pay: 'ประเภทค่าจ้าง (ไม่แสดงจำนวนเงิน)', form: 'ประเภทการจ้าง',
    site: 'สำนักงาน / ไซต์งาน', start: 'วันเริ่มงาน', end: 'วันสิ้นสุด (ไม่บังคับ)',
    project: 'รหัส UUID โครงการ (ไม่บังคับ)', approval: 'เลขอ้างอิงการอนุมัติจ้างที่ตรวจสอบแล้ว',
    reason: 'เหตุผลในการลงทะเบียน', add: 'สร้างข้อมูลพนักงาน', success: 'ลงทะเบียนพนักงานสำเร็จ',
    error: 'ไม่สามารถลงทะเบียนได้ กรุณาตรวจสอบสิทธิ์และข้อมูล',
    predecessor: 'การจ้างเดิมที่ตรวจสอบแล้ว (ไม่บังคับ)', source: 'บริษัทเดิม', priorEmployee: 'UUID พนักงานเดิม', verification: 'เหตุผลที่ตรวจสอบการเชื่อมโยง', retry: 'ลองส่งทะเบียนเดิมอีกครั้ง', discard: 'ทิ้งแบบร่างและรีเฟรช', uncertain: 'ยังไม่ทราบผล ส่งข้อมูลเดิมเท่านั้น หรือทิ้งแบบร่างและตรวจสอบรายชื่อก่อนเริ่มใหม่', denied: 'สิทธิ์เปลี่ยนแปลง ล้างแบบร่างแล้ว ตรวจสอบข้อมูลก่อนเริ่มใหม่', rejected: 'ลงทะเบียนไม่สำเร็จ รีเฟรชและสร้างแบบร่างใหม่',
    disclaimer: 'ต้องอ้างอิงการอนุมัติจริงจาก Ben (สำนักงาน) หรือ Khaimook (ไซต์งาน) แบบฟอร์มนี้ไม่ใช่การอนุมัติจ้าง',
  },
  'zh-TW': {
    title: '建立員工資料', code: '員工編號', name: '員工姓名',
    job: '職稱（選填）', pay: '薪資類型（不顯示金額）', form: '聘僱形式',
    site: '辦公室／工地', start: '開始日期', end: '結束日期（選填）',
    project: '專案 UUID（選填）', approval: '已核實聘僱核准參考編號',
    reason: '登錄原因', add: '建立員工', success: '員工已成功建立',
    error: '無法建立員工，請檢查權限與輸入資料',
    predecessor: '已核實的前次聘僱（選填）', source: '原公司', priorEmployee: '原員工 UUID', verification: '關聯驗證原因', retry: '重試相同登錄', discard: '捨棄草稿並重新整理', uncertain: '結果未確認。僅重試相同登錄，或捨棄草稿並核對員工清單後再建立。', denied: '存取權限已變更，草稿已清除。請先核對既有資料。', rejected: '登錄遭拒，請重新整理並建立新草稿。',
    disclaimer: '必須填入 Ben（辦公室）或 Khaimook（工地）的真實聘僱核准參考資料；本表單不會核准聘僱',
  },
} satisfies Record<Language, Record<string, string>>;

type Fields = RegistrationFields;
const emptyFields = (): Fields => ({
  employeeCode: '', employeeName: '', jobTitle: '', payBasis: 'MONTHLY',
  employmentForm: 'PROBATION', siteKind: 'OFFICE', startDate: '', endDate: '',
  projectId: '', hiringApprovalReference: '', reason: '', predecessorCompanyId:'', predecessorEmployeeId:'', verificationReason:'',
});

export function HrCreateEmployee({ userId, companyId, language, onCreated, identitySources, revalidating, employeeListReady, refreshAuthority }: {
  userId: string; companyId: string; language: Language; onCreated: () => void;
  identitySources: readonly HrCompany[]; revalidating: boolean;
  employeeListReady: boolean; refreshAuthority:()=>Promise<boolean>;
}) {
  const [fields, setFields] = useState<Fields>(emptyFields);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [notice,setNotice]=useState<'denied'|'rejected'|'success'|null>(null);
  const [pending,setPending]=useState<RegistrationBody|null>(null);
  const lock=useMemo(()=>registrationLock(userId,companyId),[userId,companyId]);
  const [unresolved,setUnresolved]=useState(lock.held);
  const generation=useRef(0), sending=useRef(false);
  const t = translations[language], sources=identitySources.map(source=>source.id);
  const reset=()=>{generation.current++;setFields(emptyFields());setPending(null);setRequestId(crypto.randomUUID());};
  useLayoutEffect(()=>{
    const conceal=()=>{if(document.visibilityState==='hidden'){reset();setNotice(null);setUnresolved(lock.held());}};
    document.addEventListener('visibilitychange',conceal);
    return ()=>{generation.current++;document.removeEventListener('visibilitychange',conceal);};
  },[]);
  useLayoutEffect(()=>{
    if(!revalidating&&fields.predecessorCompanyId&&!sources.includes(fields.predecessorCompanyId)){
      reset();setNotice('denied');
    }
  },[revalidating,fields.predecessorCompanyId,JSON.stringify(sources)]);
  const reconciliationRequired=unresolved&&!pending;
  const discardAndRefresh=async()=>{
    if(sending.current||busy||revalidating)return;
    const settled=lock.idle();
    reset();setNotice(null);setBusy(true);
    const turn=generation.current;
    try {
      const refreshed=await refreshAuthority();
      if(refreshed&&settled&&turn===generation.current){lock.release();setUnresolved(false);}
    }
    catch { /* The unresolved registration stays locked. */ }
    finally {setBusy(false);}
  };
  // Without a loaded employee list the user cannot check for an existing record.
  const locked=busy||!!pending||revalidating||reconciliationRequired||!employeeListReady;
  const change = <K extends keyof Fields>(key: K, value: Fields[K]) => {
    if (sending.current||locked) return;
    setFields(previous => ({ ...previous, [key]: value, ...(key==='predecessorCompanyId'?{predecessorEmployeeId:'',verificationReason:''}:{}) }));
    setRequestId(crypto.randomUUID());
    setNotice(null);
  };
  const validation=employeeRegistrationErrors(fields,requestId,sources);
  const blank=emptyFields(), started=(Object.keys(blank) as (keyof Fields)[]).some(key=>fields[key]!==blank[key]);
  const feedback=(key:keyof Fields)=>{
    const error=visibleFieldError(validation[key],started);
    return !locked&&error?{error:true,helperText:validationMessages[language][error]}:{};
  };
  const body=pending??prepareEmployeeRegistration(fields,requestId,sources);
  const valid=!reconciliationRequired&&(!!pending||employeeListReady)&&registrationSendAllowed(body,revalidating,sources);
  const submit=async()=>{
    if(!valid||!body||sending.current||busy)return;
    const retrying=lock.held();
    lock.begin();setUnresolved(true);
    sending.current=true;setBusy(true);setNotice(null);setPending(body);
    const turn=generation.current;
    try{
      await createHrEmployee(companyId,body);
      lock.settle();
      if(turn===generation.current){lock.release();setUnresolved(false);reset();setNotice('success');onCreated();}
    }catch(error){
      lock.settle();
      if(turn!==generation.current)return;
      const failure=registrationFailure(error instanceof ApiError?error.status:undefined);
      if(failure!=='UNCERTAIN'){
        // A refused retry does not show whether the first attempt was saved.
        if(!retrying){lock.release();setUnresolved(false);}
        reset();setNotice(failure==='DENIED'?'denied':'rejected');void refreshAuthority();
      }
    }finally{sending.current=false;setBusy(false);}
  };
  return <Paper variant="outlined" sx={{ p: 2 }}>
    <Stack spacing={2}>
      <Typography variant="h6">{t.title}</Typography>
      <Alert severity="info">{t.disclaimer}</Alert>
      {unresolved && !(busy&&pending) && <Alert severity="warning">{t.uncertain}</Alert>}
      {notice && <Alert severity={notice==='success'?'success':'warning'}>{t[notice]}</Alert>}
      <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
        <TextField disabled={locked} fullWidth size="small" required label={t.code} {...feedback('employeeCode')} value={fields.employeeCode}
          inputProps={{ maxLength: 50 }} onChange={e => change('employeeCode', e.target.value)} />
        <TextField disabled={locked} fullWidth size="small" required label={t.name} {...feedback('employeeName')} value={fields.employeeName}
          inputProps={{ maxLength: 200 }} onChange={e => change('employeeName', e.target.value)} />
        <TextField disabled={locked} fullWidth size="small" label={t.job} {...feedback('jobTitle')} value={fields.jobTitle}
          inputProps={{ maxLength: 150 }} onChange={e => change('jobTitle', e.target.value)} />
      </Stack>
      <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
        <TextField disabled={locked} select fullWidth size="small" label={t.pay} {...feedback('payBasis')} value={fields.payBasis}
          onChange={e => change('payBasis', e.target.value as Fields['payBasis'])}>
          <MenuItem value="MONTHLY">{optionLabels[language].MONTHLY}</MenuItem><MenuItem value="DAILY">{optionLabels[language].DAILY}</MenuItem>
        </TextField>
        <TextField disabled={locked} select fullWidth size="small" label={t.form} {...feedback('employmentForm')} value={fields.employmentForm}
          onChange={e => change('employmentForm', e.target.value as Fields['employmentForm'])}>
          <MenuItem value="PROBATION">{optionLabels[language].PROBATION}</MenuItem><MenuItem value="PERMANENT">{optionLabels[language].PERMANENT}</MenuItem>
          <MenuItem value="FIXED_TERM">{optionLabels[language].FIXED_TERM}</MenuItem><MenuItem value="TEMPORARY">{optionLabels[language].TEMPORARY}</MenuItem>
        </TextField>
        <TextField disabled={locked} select fullWidth size="small" label={t.site} {...feedback('siteKind')} value={fields.siteKind}
          onChange={e => change('siteKind', e.target.value as Fields['siteKind'])}>
          <MenuItem value="OFFICE">{optionLabels[language].OFFICE}</MenuItem><MenuItem value="SITE">{optionLabels[language].SITE}</MenuItem>
        </TextField>
      </Stack>
      <Stack direction={{ xs: 'column', md: 'row' }} gap={2}>
        <TextField disabled={locked} fullWidth required size="small" type="date" label={t.start} {...feedback('startDate')} value={fields.startDate}
          InputLabelProps={{ shrink: true }} onChange={e => change('startDate', e.target.value)} />
        <TextField disabled={locked} fullWidth size="small" type="date" label={t.end} {...feedback('endDate')} value={fields.endDate}
          InputLabelProps={{ shrink: true }} onChange={e => change('endDate', e.target.value)} />
        <TextField disabled={locked} fullWidth size="small" label={t.project} {...feedback('projectId')} value={fields.projectId} inputProps={{ maxLength: 36 }}
          onChange={e => change('projectId', e.target.value)} />
      </Stack>
      <TextField disabled={locked} fullWidth required size="small" label={t.approval} {...feedback('hiringApprovalReference')}
        value={fields.hiringApprovalReference} inputProps={{ maxLength: 200 }}
        onChange={e => change('hiringApprovalReference', e.target.value)} />
      <TextField disabled={locked} fullWidth required size="small" label={t.reason} {...feedback('reason')} value={fields.reason} inputProps={{ maxLength: 1000 }}
        onChange={e => change('reason', e.target.value)} />
      {!!identitySources.length&&<>
        <Typography variant="subtitle2">{t.predecessor}</Typography>
        <TextField disabled={locked} select fullWidth size="small" label={t.source} {...feedback('predecessorCompanyId')} value={sources.includes(fields.predecessorCompanyId)?fields.predecessorCompanyId:''}
          onChange={e=>change('predecessorCompanyId',e.target.value)}>
          <MenuItem value="">—</MenuItem>{identitySources.map(source=><MenuItem key={source.id} value={source.id}>{source.companyCode} — {source.companyName}</MenuItem>)}
        </TextField>
        {sources.includes(fields.predecessorCompanyId)&&<>
          <TextField disabled={locked} fullWidth size="small" required label={t.priorEmployee} {...feedback('predecessorEmployeeId')} value={fields.predecessorEmployeeId}
            inputProps={{maxLength:36}} onChange={e=>change('predecessorEmployeeId',e.target.value)}/>
          <TextField disabled={locked} fullWidth size="small" required label={t.verification} {...feedback('verificationReason')} value={fields.verificationReason}
            inputProps={{maxLength:1000}} onChange={e=>change('verificationReason',e.target.value)}/>
        </>}
      </>}
      <Stack direction="row" gap={1}>
        <Button variant="contained" disabled={!valid||busy} onClick={()=>void submit()}>{pending?t.retry:t.add}</Button>
        <Button disabled={busy||revalidating} onClick={()=>void discardAndRefresh()}>{t.discard}</Button>
      </Stack>
    </Stack>
  </Paper>;
}
