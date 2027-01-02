import {useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Alert,Button,Paper,Stack,Typography} from '@mui/material';
import type {CurrentUser} from '../api/auth';
import {readHr03LeaveYear} from './hr03-request-api';
import {bangkokYear,leaveDays} from './hr-leave-year-policy';
import type {LeaveHold} from './hr-leave-year-policy';

type Language='en'|'th'|'zh-TW';
type Text=Record<'title'|'scope'|'previous'|'next'|'refresh'|'loading'|'error'|'ANNUAL'|'PERSONAL'|'days'|'entitled'|'used'|'remaining'|'excess'|'from'|'pending'|'held'|LeaveHold,string>;
const translations:Record<Language,Text>={
 en:{title:'Leave balance',scope:'For HR review only. Approved entitlement adjustments are not included, and nothing here affects pay.',previous:'Previous year',next:'Next year',refresh:'Refresh balance',
  loading:'Loading leave balance…',error:'Leave balance unavailable. Check your access, then refresh.',ANNUAL:'Annual leave',PERSONAL:'Personal leave',days:'days',entitled:'Entitled',used:'Used',remaining:'Remaining',
  excess:'Over the allowance. Needs a separate unpaid leave request',from:'Eligible from',pending:'Requests awaiting approval, not deducted',held:'No balance is shown until HR resolves:',
  EMPLOYMENT_START_UNRESOLVED:'The employment start date is missing or differs between records.',NOT_EMPLOYED_IN_YEAR:'The employee was not employed in this year.',
  LEAVING_YEAR_RULE_MISSING:'Employment ends this year, and there is no confirmed rule for that year.',LEAVE_TYPE_UNCLASSIFIED:'An approved request has an unrecognized leave type.',
  LEAVE_DAY_CONFLICT:'The same leave time was approved more than once.',LEAVE_OUTSIDE_EMPLOYMENT:'Approved leave falls outside the employment dates.'},
 th:{title:'ยอดวันลาคงเหลือ',scope:'สำหรับ HR ตรวจสอบเท่านั้น ยังไม่รวมการปรับสิทธิ์ที่อนุมัติ และไม่มีผลต่อค่าจ้าง',previous:'ปีก่อนหน้า',next:'ปีถัดไป',refresh:'รีเฟรชยอดวันลา',
  loading:'กำลังโหลดยอดวันลา…',error:'ไม่สามารถแสดงยอดวันลาได้ กรุณาตรวจสอบสิทธิ์แล้วรีเฟรช',ANNUAL:'ลาพักร้อน',PERSONAL:'ลากิจ',days:'วัน',entitled:'สิทธิ์',used:'ใช้แล้ว',remaining:'คงเหลือ',
  excess:'เกินสิทธิ์ ต้องยื่นคำขอลาไม่รับค่าจ้างแยกต่างหาก',from:'มีสิทธิ์ตั้งแต่',pending:'คำขอที่รออนุมัติ ยังไม่หักยอด',held:'ยังไม่แสดงยอดจนกว่า HR จะแก้ไข:',
  EMPLOYMENT_START_UNRESOLVED:'ไม่มีวันที่เริ่มงาน หรือวันที่ในประวัติไม่ตรงกัน',NOT_EMPLOYED_IN_YEAR:'พนักงานไม่ได้ทำงานในปีนี้',
  LEAVING_YEAR_RULE_MISSING:'สิ้นสุดการจ้างในปีนี้ และยังไม่มีกฎที่ยืนยันสำหรับปีที่ออก',LEAVE_TYPE_UNCLASSIFIED:'มีคำขอที่อนุมัติแล้วซึ่งไม่รู้จักประเภทการลา',
  LEAVE_DAY_CONFLICT:'มีการอนุมัติลาในช่วงเวลาเดียวกันซ้ำ',LEAVE_OUTSIDE_EMPLOYMENT:'มีวันลาที่อนุมัติอยู่นอกช่วงการจ้างงาน'},
 'zh-TW':{title:'假期餘額',scope:'僅供人資審核。不包含已核准的額度調整，且不影響薪資。',previous:'上一年',next:'下一年',refresh:'重新整理餘額',
  loading:'正在載入假期餘額…',error:'無法顯示假期餘額，請檢查權限後重新整理。',ANNUAL:'特別休假',PERSONAL:'事假',days:'天',entitled:'額度',used:'已使用',remaining:'剩餘',
  excess:'超出額度，須另行申請無薪假',from:'可使用日期',pending:'待核准申請，尚未扣除',held:'人資處理下列事項前不顯示餘額：',
  EMPLOYMENT_START_UNRESOLVED:'缺少到職日期，或各筆紀錄不一致。',NOT_EMPLOYED_IN_YEAR:'該員工於此年度並未受僱。',
  LEAVING_YEAR_RULE_MISSING:'僱用於本年度結束，離職年度尚無已確認規則。',LEAVE_TYPE_UNCLASSIFIED:'已核准的申請含有無法辨識的假別。',
  LEAVE_DAY_CONFLICT:'同一請假時段被重複核准。',LEAVE_OUTSIDE_EMPLOYMENT:'已核准的請假日期不在僱用期間內。'},
};
type Props={user:CurrentUser;scopeId:string;employeeId:string;language:Language};
/** HR review of one leave year. The server allows only the bound HR checker; this
 * component must be keyed by identity and scope, as its request panel already is. */
export function HrLeaveYearPanel({user,scopeId,employeeId,language}:Props){
 const t=translations[language],[year,setYear]=useState(()=>bangkokYear());
 const query=useQuery({queryKey:['hr03-leave-year',user.id,user.companyId,scopeId,employeeId,year],
  queryFn:()=>readHr03LeaveYear(scopeId,{employeeId,year}),retry:false,gcTime:0,refetchOnWindowFocus:true,refetchInterval:15000});
 // A failed refresh must not leave figures on screen after access is withdrawn.
 const data=query.isError?undefined:query.data;
 return <Paper variant="outlined" component="section" aria-label={t.title} sx={{p:2}} data-testid="hr03-leave-year" data-year={year}><Stack spacing={1}>
  <Typography variant="subtitle1" component="h3">{t.title} — {year}</Typography>
  <Typography variant="body2" color="text.secondary">{t.scope}</Typography>
  <Stack direction="row" gap={1} flexWrap="wrap">
   <Button size="small" disabled={year<=2000} onClick={()=>setYear(y=>y-1)}>{t.previous}</Button>
   <Button size="small" disabled={year>=2999} onClick={()=>setYear(y=>y+1)}>{t.next}</Button>
   <Button size="small" disabled={query.isFetching} onClick={()=>void query.refetch()}>{t.refresh}</Button>
  </Stack>
  {query.isError&&<Alert severity="warning" data-testid="hr03-leave-year-unavailable">{t.error}</Alert>}
  {!data&&!query.isError&&<Typography role="status">{t.loading}</Typography>}
  {data?.status==='HELD'&&<Alert severity="warning" data-testid="hr03-leave-year-held">{t.held}
   <ul style={{margin:0,paddingInlineStart:20}}>{data.holds.map(hold=><li key={hold}>{t[hold]}</li>)}</ul></Alert>}
  {data?.balances?.map(b=><Stack key={b.kind} data-testid="hr03-leave-balance" data-kind={b.kind} spacing={0.5}>
   <Typography variant="subtitle2" component="h4">{t[b.kind]}</Typography>
   <Typography variant="body2">{t.entitled}: {leaveDays(b.halfDays)} {t.days} · {t.used}: {leaveDays(b.usedHalfDays)} {t.days} · <strong>{t.remaining}: {leaveDays(b.remainingHalfDays)} {t.days}</strong></Typography>
   <Typography variant="caption">{t.from}: {b.eligibleFrom}</Typography>
   {b.excessNeedsUnpaidRequest&&<Alert severity="warning">{t.excess}: {leaveDays(b.excessHalfDays)} {t.days}</Alert>}
  </Stack>)}
  {data&&data.pendingRequests>0&&<Typography variant="body2" data-testid="hr03-leave-pending">{t.pending}: {data.pendingRequests}</Typography>}
 </Stack></Paper>;
}
