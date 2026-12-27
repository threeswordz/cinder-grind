import { useRef, useState } from 'react';
import { z } from 'zod';
import { apiRequest } from '../api/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert, Box, Button, CircularProgress, MenuItem, Paper, Stack,
  Table, TableBody, TableCell, TableContainer, TableHead, TableRow,
  TextField, Typography,
} from '@mui/material';
import type { CurrentUser } from '../api/auth';
import { getHrCompanies, getHrEmployees, getHrEmploymentHistory } from './hr-api';
import { employmentCompanies, selectedHrCompany, selectedHrEmployee, filterHrEmployeePage } from './hr-ui-policy';
import { HrDeadlines } from './HrDeadlines';
import { HrDepartures } from './HrDepartures';
import { HrCreateEmployee } from './HrCreateEmployee';
import { HrIdentityLink } from './HrIdentityLink';
import { identityLinkSources } from './hr-lifecycle-policy';
import {recordedEmploymentFacts,bangkokCalendarDay} from './hr-recorded-employment';
import { HrEmploymentRevision } from './HrEmploymentRevision';
import { HrEmploymentEvidence } from './HrEmploymentEvidence';
import { hasLocalAttendanceOverlap } from './hr-attendance-correction-policy';
import {assertAttendanceReviewReadback,matchesAttendanceReviewScope} from './hr-attendance-readback';
import {attendanceRevisionDiff,sameAttendanceBatch} from './hr-attendance-revision-diff';
import { HrPrivatePanel } from './HrPrivatePanel';
import { HrDocumentsPanel } from './HrDocumentsPanel';
import { HrOfficeAttendancePanel } from './HrOfficeAttendancePanel';
import { HrAttendanceAllocationsPanel } from './HrAttendanceAllocationsPanel';

type Language = 'en' | 'th' | 'zh-TW';
const labels = {
  en: {
    heading: 'Employees', language: 'Language', company: 'HR Company', employeeCode: 'Employee code',
    employeeName: 'Employee', job: 'Job title', status: 'Employee master', recorded:'Recorded employment dates', UNAVAILABLE:'Unavailable', UNRECORDED:'No recorded revision', START_NOT_REACHED:'Recorded start not reached', END_PASSED:'Recorded end passed', WITHIN_RECORDED_DATES:'Within recorded dates', active: 'Active',
    inactive: 'Inactive', history: 'Employment history', version: 'Version',
    form: 'Employment form', basis: 'Pay basis (no salary)', site: 'Work type',
    start: 'Start', end: 'End', project: 'Project ID', created: 'Recorded',
    clearFilters:'Clear filters', pageNumber:'Page', statusFilter:'Employee master status (this page)', allStatuses:'All statuses', pageCount: 'Matching / loaded employees', search: 'Search this page by code, name or job', noMatch: 'No matching employees on this page.', next: 'Next page', previous: 'Previous page', reload: 'Refresh',
    empty: 'No employee records in this page.', noHistory: 'No recorded employment history.',
    choose: 'Select an employee to view their recorded history.',
    unavailable: 'HR data is unavailable or your access has changed.',
    noCompany: 'No authorized HR employment Company is available.',
    chooseCompany: 'Previous HR Company access is no longer available. Select another authorized Company.',
    scope: 'Read-only employee and employment-history view. Financial details and private documents are excluded.',
  },
  th: {
    heading: 'ข้อมูลพนักงาน', language: 'ภาษา', company: 'บริษัทฝ่ายบุคคล', employeeCode: 'รหัสพนักงาน',
    employeeName: 'ชื่อพนักงาน', job: 'ตำแหน่ง', status: 'สถานะทะเบียนพนักงาน', recorded:'วันที่การจ้างที่บันทึก', UNAVAILABLE:'ไม่พร้อมใช้งาน', UNRECORDED:'ยังไม่มีข้อมูลการจ้าง', START_NOT_REACHED:'ยังไม่ถึงวันเริ่มที่บันทึก', END_PASSED:'ผ่านวันสิ้นสุดที่บันทึก', WITHIN_RECORDED_DATES:'อยู่ในช่วงวันที่ที่บันทึก', active: 'ใช้งาน',
    inactive: 'ไม่ใช้งาน', history: 'ประวัติการจ้างงาน', version: 'รุ่น',
    form: 'ประเภทการจ้าง', basis: 'เกณฑ์ค่าจ้าง (ไม่แสดงจำนวนเงิน)', site: 'ประเภทงาน',
    start: 'เริ่มต้น', end: 'สิ้นสุด', project: 'รหัสโครงการ', created: 'วันที่บันทึก',
    clearFilters:'ล้างตัวกรอง', pageNumber:'หน้า', statusFilter:'สถานะทะเบียนพนักงาน (หน้านี้)', allStatuses:'ทุกสถานะ', pageCount: 'พนักงานที่ตรงกัน / ในหน้านี้', search: 'ค้นหาในหน้านี้ด้วยรหัส ชื่อ หรือตำแหน่ง', noMatch: 'ไม่พบพนักงานที่ตรงกันในหน้านี้', next: 'หน้าถัดไป', previous: 'หน้าก่อนหน้า', reload: 'รีเฟรช',
    empty: 'ไม่พบข้อมูลพนักงานในหน้านี้', noHistory: 'ยังไม่มีประวัติการจ้างงาน',
    choose: 'เลือกพนักงานเพื่อดูประวัติการจ้างงาน',
    unavailable: 'ไม่สามารถเข้าถึงข้อมูลฝ่ายบุคคลหรือสิทธิ์การเข้าถึงเปลี่ยนแปลง',
    noCompany: 'ไม่มีบริษัทที่ได้รับสิทธิ์ดูข้อมูลการจ้างงาน',
    chooseCompany: 'สิทธิ์เข้าถึงบริษัทเดิมไม่พร้อมใช้งาน กรุณาเลือกบริษัทที่ได้รับอนุญาต',
    scope: 'ดูข้อมูลพนักงานและประวัติการจ้างงานเท่านั้น ไม่แสดงข้อมูลการเงินหรือเอกสารส่วนตัว',
  },
  'zh-TW': {
    heading: '員工資料', language: '語言', company: '人事公司', employeeCode: '員工編號',
    employeeName: '員工', job: '職稱', status: '員工主檔狀態', recorded:'已記錄的聘僱日期', UNAVAILABLE:'無法取得', UNRECORDED:'尚無聘僱修訂', START_NOT_REACHED:'未達記錄開始日', END_PASSED:'已過記錄結束日', WITHIN_RECORDED_DATES:'在記錄日期範圍內', active: '在職',
    inactive: '停用', history: '聘僱歷史', version: '版本',
    form: '聘僱形式', basis: '薪資類型（不顯示金額）', site: '工作類型',
    start: '開始', end: '結束', project: '專案代碼', created: '記錄日期',
    clearFilters:'清除篩選', pageNumber:'頁次', statusFilter:'員工主檔狀態（本頁）', allStatuses:'所有狀態', pageCount: '符合／本頁員工數', search: '依編號、姓名或職稱搜尋本頁', noMatch: '本頁沒有符合的員工。', next: '下一頁', previous: '上一頁', reload: '重新整理',
    empty: '本頁沒有員工資料', noHistory: '尚無聘僱歷史',
    choose: '請選擇員工查看聘僱記錄',
    unavailable: '人事資料無法使用，或您的存取權限已變更',
    noCompany: '沒有獲授權檢視聘僱資料的公司',
    chooseCompany: '原選定公司已無存取權限，請另選有權限的公司',
    scope: '僅供檢視員工和聘僱歷史，不包含財務資料或私人文件',
  },
} satisfies Record<Language, Record<string, string>>;

const dateOnly = (value: string | null) => value ? value.slice(0, 10) : '—';

export function HrWorkspace({ user }: { user: CurrentUser }) {
  return <HrWorkspaceScope key={JSON.stringify([user.id,user.companyId])} user={user}/>;
}
function HrWorkspaceScope({ user }: { user: CurrentUser }) {
  const [language, setLanguage] = useState<Language>('en');
  const [requestedCompany, setRequestedCompany] = useState('');
  const [requestedEmployee, setRequestedEmployee] = useState('');
  const [directoryStatus, setDirectoryStatus] = useState<'all'|'active'|'inactive'>('all');
  const [directorySearch, setDirectorySearch] = useState('');
  const [pageCursors, setPageCursors] = useState<string[]>(['']);
  const queryClient = useQueryClient();
  const t = labels[language];
  const canView = user.permissions.includes('hr.employment.view');

  const companiesQuery = useQuery({
    queryKey: ['hr1-a', user.id, user.companyId, 'companies'],
    queryFn: getHrCompanies, enabled: canView, retry: false,
    refetchOnWindowFocus: true, refetchInterval: 15000, gcTime: 0,
  });
  const companies = employmentCompanies(companiesQuery.data ?? []);
  const companyId = selectedHrCompany(requestedCompany, companies);
  const linkSources=identityLinkSources(user.permissions,companiesQuery.data??[],companyId);
  const after = pageCursors[pageCursors.length - 1] ?? '';
  const employeesQuery = useQuery({
    queryKey: ['hr1-a', user.id, user.companyId, companyId, 'employees', after],
    queryFn: () => getHrEmployees(companyId, after),
    enabled: canView && Boolean(companyId) && !companiesQuery.isError,
    retry: false, refetchOnWindowFocus: true, refetchInterval: 15000, gcTime: 0,
  });
  // A stale employee selection from a different Company/page is never reused.
  const visibleEmployees = filterHrEmployeePage(employeesQuery.isSuccess ? employeesQuery.data.items : [], directorySearch, directoryStatus);
  const employeeId = selectedHrEmployee(requestedEmployee, visibleEmployees);
  const historyQuery = useQuery({
    queryKey: ['hr1-a', user.id, user.companyId, companyId, 'employment', employeeId],
    queryFn: () => getHrEmploymentHistory(companyId, employeeId),
    enabled: canView && Boolean(companyId && employeeId) &&
      !companiesQuery.isError && !employeesQuery.isError,
    retry: false, refetchOnWindowFocus: true, refetchInterval: 15000, gcTime: 0,
  });

  const changeCompany = (id: string) => {
    setDirectorySearch('');
    setDirectoryStatus('all');
    setRequestedEmployee('');
    setPageCursors(['']);
    setRequestedCompany(id);
    // Do not preserve old target-Company employee/history responses on a switch.
    queryClient.removeQueries({ queryKey: ['hr1-a', user.id, user.companyId] });
  };
  const movePage = (direction: 'next' | 'previous') => {
    setDirectorySearch('');
    setDirectoryStatus('all');
    setRequestedEmployee('');
    setPageCursors(current => direction === 'previous'
      ? (current.length > 1 ? current.slice(0, -1) : current)
      : [...current, employeesQuery.data?.nextCursor ?? '']);
  };

  if (!canView) return null;
  return <Stack spacing={2}>
    <Stack direction={{ xs: 'column', sm: 'row' }} gap={2} alignItems={{ sm: 'center' }}>
      <Typography variant="h5" sx={{ flexGrow: 1 }}>{t.heading}</Typography>
      <TextField select size="small" label={t.language} value={language}
        onChange={event => setLanguage(event.target.value as Language)} sx={{ minWidth: 145 }}>
        <MenuItem value="en">English</MenuItem>
        <MenuItem value="th">ไทย</MenuItem>
        <MenuItem value="zh-TW">繁體中文</MenuItem>
      </TextField>
      <TextField select size="small" label={t.company} value={companyId}
        disabled={!companies.length || companiesQuery.isError}
        onChange={event => changeCompany(event.target.value)} sx={{ minWidth: 220 }}>
        <MenuItem disabled value="">—</MenuItem>
        {companies.map(company => <MenuItem key={company.id} value={company.id}>
          {company.companyCode} — {company.companyName}
        </MenuItem>)}
      </TextField>
    </Stack>
    <Alert severity="info">{t.scope}</Alert>
    {companiesQuery.isPending ? <CircularProgress size={24}/> : companiesQuery.isError ?
      <Alert severity="warning">{t.unavailable}</Alert> : !companies.length ?
      <Alert severity="info">{t.noCompany}</Alert> : !companyId ?
      <Alert severity="warning">{t.chooseCompany}</Alert> : <>
        <HrDeadlines key={'deadlines:'+user.id+':'+companyId} user={user} companyId={companyId} language={language} />
        <HrDepartures key={'departures:'+user.id+':'+companyId} user={user} companyId={companyId} language={language} />
        {user.permissions.includes('hr.employment.manage') &&
          companies.some(company => company.id === companyId &&
            company.permissions.includes('hr.employment.manage')) &&
          <HrCreateEmployee key={companyId} userId={user.id} companyId={companyId} language={language}
            employeeListReady={employeesQuery.isSuccess}
            revalidating={companiesQuery.isFetching || employeesQuery.isFetching}
            identitySources={user.permissions.includes('hr.identity.manage') && companies.some(c=>c.id===companyId&&c.categories.includes('identity')&&c.permissions.includes('hr.identity.manage'))
              ? (companiesQuery.data??[]).filter(c=>c.categories.includes('identity')&&c.permissions.includes('hr.identity.manage')) : []}
            refreshAuthority={async()=>{const results=await Promise.all([companiesQuery.refetch(),employeesQuery.refetch()]);return results.every(result=>result.isSuccess);}}
            onCreated={() => {
              setDirectorySearch('');
              setDirectoryStatus('all');
              setRequestedEmployee('');
              setPageCursors(['']);
              void queryClient.invalidateQueries({
                queryKey: ['hr1-a', user.id, user.companyId, companyId, 'employees'],
              });
            }} />}
        {/* These conditional sibling panels must have distinct keys while retaining user/Company scope.
            A shared key can leave duplicate mounted panels and query observers after reconciliation. */}
        {!companiesQuery.isError && user.permissions.includes('hr.attendance.office.manage') &&
          <HrOfficeAttendancePanel key={'office-attendance:'+user.id+':'+companyId} user={user} companyId={companyId} language={language} />}
        {user.permissions.includes('hr.attendance.review') &&
          companies.some(company => company.id === companyId && company.permissions.includes('hr.employment.view')) &&
          <HrAttendanceReview key={'site-attendance-review:'+user.id+':'+companyId} user={user} companyId={companyId} language={language}/>}
        {user.permissions.includes('hr.attendance.allocation.manage') && companies.some(c=>c.id===companyId&&c.permissions.includes('hr.employment.view')) &&
          <HrAttendanceAllocationsPanel key={'attendance-allocations:'+user.id+':'+companyId} user={user} sourceCompanyId={companyId} companies={companies} language={language}/>}
        <Paper variant="outlined">
          <Box sx={{ display: 'flex', flexDirection:{xs:'column',md:'row'}, gap:1, alignItems:{md:'center'}, p:1 }}>
            <TextField size="small" fullWidth label={t.search} value={directorySearch} disabled={!employeesQuery.isSuccess} inputProps={{maxLength:200}} onChange={event=>{setRequestedEmployee('');setDirectorySearch(event.target.value);}} />
            <TextField select size="small" label={t.statusFilter} value={directoryStatus} disabled={!employeesQuery.isSuccess} sx={{minWidth:180}} onChange={event=>{setRequestedEmployee('');setDirectoryStatus(event.target.value as typeof directoryStatus);}}><MenuItem value="all">{t.allStatuses}</MenuItem><MenuItem value="active">{t.active}</MenuItem><MenuItem value="inactive">{t.inactive}</MenuItem></TextField>
            <Button disabled={!employeesQuery.isSuccess||(!directorySearch&&directoryStatus==='all')} onClick={()=>{setRequestedEmployee('');setDirectorySearch('');setDirectoryStatus('all');}}>{t.clearFilters}</Button>
            <Button onClick={() => void employeesQuery.refetch()} disabled={employeesQuery.isFetching}>{t.reload}</Button>
          </Box>
          {employeesQuery.isPending ? <Box sx={{ p: 2 }}><CircularProgress size={24}/></Box> :
            employeesQuery.isError ? <Alert severity="warning">{t.unavailable}</Alert> :
            <TableContainer><Table size="small">
              <TableHead><TableRow>
                <TableCell>{t.employeeCode}</TableCell><TableCell>{t.employeeName}</TableCell>
                <TableCell>{t.job}</TableCell><TableCell>{t.status}</TableCell><TableCell>{t.recorded}</TableCell>
              </TableRow></TableHead>
              <TableBody>{visibleEmployees.map(employee => {const facts=recordedEmploymentFacts(employee.hrEmployment,bangkokCalendarDay(new Date()));return <TableRow key={employee.id}
                hover selected={employee.id === employeeId}
                onClick={() => setRequestedEmployee(employee.id)}
                sx={{ cursor: 'pointer' }}>
                <TableCell><Button size="small" aria-pressed={employee.id === employeeId} onClick={event=>{event.stopPropagation();setRequestedEmployee(employee.id);}}>{employee.employeeCode}</Button></TableCell><TableCell>{employee.employeeName}</TableCell>
                <TableCell>{employee.jobTitle ?? '—'}</TableCell>
                <TableCell>{employee.isActive ? t.active : t.inactive}</TableCell>
                <TableCell>{t[facts.state]}{facts.version!==null&&<Typography variant="caption" display="block">#{facts.version} · {facts.start} — {facts.end??'—'}</Typography>}</TableCell>
              </TableRow>;})}</TableBody>
            </Table></TableContainer>}
          {employeesQuery.isSuccess && <Typography role="status" variant="body2" sx={{px:2,pt:1}}>{t.pageCount}: {visibleEmployees.length} / {employeesQuery.data.items.length}</Typography>}
          {employeesQuery.isSuccess && !!employeesQuery.data.items.length && !visibleEmployees.length && <Typography sx={{p:2}}>{t.noMatch}</Typography>}
          {employeesQuery.isSuccess && !employeesQuery.data.items.length &&
            <Typography sx={{ p: 2 }}>{t.empty}</Typography>}
          <Stack direction="row" gap={1} alignItems="center" sx={{ p: 1 }}>
            <Typography variant="body2">{t.pageNumber}: {pageCursors.length}</Typography>
            <Button disabled={pageCursors.length <= 1 || employeesQuery.isFetching}
              onClick={() => movePage('previous')}>{t.previous}</Button>
            <Button disabled={!employeesQuery.data?.nextCursor || employeesQuery.isFetching}
              onClick={() => movePage('next')}>{t.next}</Button>
          </Stack>
        </Paper>
        <Paper variant="outlined" sx={{ p: 2 }}>
          <Typography variant="h6" sx={{ mb: 2 }}>{t.history}</Typography>
          {!employeeId ? <Typography>{t.choose}</Typography> : historyQuery.isPending ?
            <CircularProgress size={24}/> : historyQuery.isError ?
            <Alert severity="warning">{t.unavailable}</Alert> : !historyQuery.data.employment?.revisions.length ?
            <Typography>{t.noHistory}</Typography> :
            <TableContainer><Table size="small">
              <TableHead><TableRow>
                <TableCell>{t.version}</TableCell><TableCell>{t.form}</TableCell>
                <TableCell>{t.basis}</TableCell><TableCell>{t.site}</TableCell>
                <TableCell>{t.start}</TableCell><TableCell>{t.end}</TableCell>
                <TableCell>{t.project}</TableCell><TableCell>{t.created}</TableCell>
              </TableRow></TableHead>
              <TableBody>{historyQuery.data.employment.revisions.map(revision =>
                <TableRow key={revision.id}>
                  <TableCell>{revision.version}</TableCell><TableCell>{revision.employmentForm}</TableCell>
                  <TableCell>{revision.payBasis}</TableCell><TableCell>{revision.siteKind}</TableCell>
                  <TableCell>{dateOnly(revision.startDate)}</TableCell>
                  <TableCell>{dateOnly(revision.endDate)}</TableCell>
                  <TableCell>{revision.projectId ?? '—'}</TableCell>
                  <TableCell>{dateOnly(revision.createdAt)}</TableCell>
                </TableRow>)}</TableBody>
            </Table></TableContainer>}
        </Paper>
        {companiesQuery.isSuccess && employeesQuery.isSuccess && historyQuery.isSuccess && employeeId &&
          user.permissions.includes('hr.employment.manage') &&
          companies.some(company => company.id === companyId && company.permissions.includes('hr.employment.manage')) &&
          <HrEmploymentRevision key={JSON.stringify([user.id, companyId, employeeId])}
            companyId={companyId} employeeId={employeeId} history={historyQuery.data} language={language}
            revalidating={companiesQuery.isFetching || employeesQuery.isFetching || historyQuery.isFetching}
            onRefresh={() => { void Promise.all([companiesQuery.refetch(), employeesQuery.refetch(), historyQuery.refetch()]); }} />}
        {companiesQuery.isSuccess && employeesQuery.isSuccess && historyQuery.isSuccess && employeeId &&
          user.permissions.includes('hr.identity.view') &&
          companies.some(company => company.id===companyId && company.categories.includes('identity') && company.permissions.includes('hr.identity.view')) &&
          <HrEmploymentEvidence userId={user.id} companyId={companyId} employeeId={employeeId} history={historyQuery.data}
            language={language} revalidating={companiesQuery.isFetching || employeesQuery.isFetching || historyQuery.isFetching}
            refreshAuthority={()=>{void Promise.all([companiesQuery.refetch(),employeesQuery.refetch(),historyQuery.refetch()]);}}/>}
        {companiesQuery.isSuccess && employeesQuery.isSuccess && historyQuery.isSuccess && employeeId && linkSources.length>0 &&
          <HrIdentityLink key={JSON.stringify([user.id,user.companyId,companyId,employeeId])}
            userId={user.id} homeCompanyId={user.companyId} actorPermissions={user.permissions}
            companyId={companyId} employeeId={employeeId} language={language}
            sources={(companiesQuery.data??[]).filter(c=>linkSources.some(source=>source.id===c.id))}
            revalidating={companiesQuery.isFetching||employeesQuery.isFetching||historyQuery.isFetching}
            refresh={()=>{void Promise.all([companiesQuery.refetch(),employeesQuery.refetch(),historyQuery.refetch()]);}}/>}
        {!companiesQuery.isError && !employeesQuery.isError && employeeId &&
          (['identity', 'bank'] as const)
            .filter(kind => user.permissions.includes('hr.' + kind + '.view') &&
              companies.some(company => company.id === companyId &&
                company.categories.includes(kind) &&
                company.permissions.includes('hr.' + kind + '.view')))
            .map(kind => <HrPrivatePanel key={companyId + ':' + employeeId + ':' + kind}
              userId={user.id} companyId={companyId} employeeId={employeeId} category={kind} language={language}
              refreshAuthority={() => { void Promise.all([companiesQuery.refetch(), employeesQuery.refetch()]); }}
              revalidating={companiesQuery.isFetching || employeesQuery.isFetching}
              canRevealReason={user.permissions.includes('hr.identity.view')&&companies.some(c=>c.id===companyId&&c.categories.includes('identity')&&c.permissions.includes('hr.identity.view'))}
              canManage={user.permissions.includes('hr.' + kind + '.manage') &&
                companies.some(company => company.id === companyId &&
                  company.permissions.includes('hr.' + kind + '.manage'))} />)}
        {!companiesQuery.isError && !employeesQuery.isError && employeeId &&
          user.permissions.includes('hr.documents.view') &&
          companies.some(company => company.id === companyId &&
            company.categories.includes('documents') &&
            company.permissions.includes('hr.documents.view')) &&
          <HrDocumentsPanel key={companyId + ':' + employeeId} userId={user.id}
            companyId={companyId} employeeId={employeeId} language={language}
            refreshAuthority={() => { void Promise.all([companiesQuery.refetch(), employeesQuery.refetch()]); }}
            revalidating={companiesQuery.isFetching || employeesQuery.isFetching}
            canManage={user.permissions.includes('hr.documents.manage') &&
              companies.some(company => company.id === companyId &&
                company.permissions.includes('hr.documents.manage'))} />}
      </>}
  </Stack>;
}

/** Bounded HR review: existing scoped endpoints; no role grants or salary data. */
const reviewVersion=z.number().int().positive();
const reviewMeta=z.object({version:reviewVersion,state:z.enum(['DRAFT','SUBMITTED','RETURNED']),
  action:z.enum(['CREATE','EDIT','SUBMIT','RETURN','RESUBMIT','HR_CORRECT']),reason:z.string().nullable(),createdAt:z.string()});
const reviewSnapshot=reviewMeta.extend({id:z.string().uuid(),projectId:z.string().uuid(),periodStart:z.string(),lines:z.array(z.object({
  employeeId:z.string().uuid(),allocationId:z.string().uuid().nullable(),
  employee:z.object({employeeCode:z.string(),employeeName:z.string()}),workDate:z.string(),
  startMinute:z.number().int().min(0).max(1439),endMinute:z.number().int().min(1).max(1440),workType:z.string(),
  allocation:z.object({targetCompanyId:z.string().uuid(),targetProjectId:z.string().uuid()}).nullable()
})).max(1000)});
const reviewHistory=z.object({items:z.array(reviewMeta).max(50),nextBefore:reviewVersion.nullable()});
const reviewLabels={
  en:{title:'Site attendance review',project:'Project',period:'Period start (1st or 16th)',open:'Open',refresh:'Refresh',history:'Revision history',current:'Current version',older:'Older versions',newest:'Newest versions',none:'No attendance recorded.',error:'Attendance unavailable or access changed.',reason:'Return reason',send:'Return to site for correction',returned:'Return recorded.',worker:'Employee',day:'Date',start:'In',end:'Out',work:'Work type',destination:'Allocated destination',version:'Version',state:'State'},
  th:{title:'ตรวจสอบเวลาทำงานไซต์',project:'โครงการ',period:'วันเริ่มงวด (วันที่ 1 หรือ 16)',open:'เปิด',refresh:'รีเฟรช',history:'ประวัติการแก้ไข',current:'รุ่นปัจจุบัน',older:'รุ่นเก่ากว่า',newest:'รุ่นล่าสุด',none:'ยังไม่มีข้อมูลเวลาทำงาน',error:'ไม่สามารถเข้าถึงข้อมูลหรือสิทธิ์เปลี่ยนแปลง',reason:'เหตุผลที่ส่งคืน',send:'ส่งคืนไซต์เพื่อแก้ไข',returned:'บันทึกการส่งคืนแล้ว',worker:'พนักงาน',day:'วันที่',start:'เข้า',end:'ออก',work:'ประเภทงาน',destination:'โครงการที่จัดสรร',version:'รุ่น',state:'สถานะ'},
  'zh-TW':{title:'工地出勤審查',project:'專案',period:'期間開始日（1 日或 16 日）',open:'開啟',refresh:'重新整理',history:'修訂歷史',current:'目前版本',older:'較早版本',newest:'最新版本',none:'尚無出勤記錄。',error:'出勤資料無法使用或存取權限已變更。',reason:'退回原因',send:'退回工地更正',returned:'已記錄退回。',worker:'員工',day:'日期',start:'上班',end:'下班',work:'工作類型',destination:'分配目的地',version:'版本',state:'狀態'},
} satisfies Record<Language,Record<string,string>>;
const revisionDiffLabels={
 en:{history:'Selected revision to current revision',draft:'Recorded revision to proposed correction',added:'Added',removed:'Removed',unchanged:'Unchanged',minutes:'Raw minutes before → after',note:'Changed intervals count as a removal and addition. Raw time is not payable time.'},
 th:{history:'เปรียบเทียบรุ่นที่เลือกกับรุ่นปัจจุบัน',draft:'เปรียบเทียบข้อมูลเดิมกับรายการแก้ไข',added:'เพิ่ม',removed:'ลบ',unchanged:'ไม่เปลี่ยนแปลง',minutes:'นาทีดิบ ก่อน → หลัง',note:'ช่วงเวลาที่เปลี่ยนแปลงนับเป็นการลบและเพิ่ม ไม่ใช่เวลาที่ใช้คำนวณค่าจ้าง'},
 'zh-TW':{history:'所選版本與目前版本比較',draft:'已記錄版本與擬更正版本比較',added:'新增',removed:'移除',unchanged:'未變更',minutes:'原始分鐘數 更正前 → 後',note:'變更時段計為移除及新增各一筆。原始時間並非計薪時間。'}
} satisfies Record<Language,Record<string,string>>;
function AttendanceRevisionImpact({diff,language,kind}:{diff:ReturnType<typeof attendanceRevisionDiff>;language:Language;kind:'history'|'draft'}){
 const t=revisionDiffLabels[language];
 return <Paper variant="outlined" sx={{p:1.5}}><Stack spacing={0.5}><Typography fontWeight={600}>{t[kind]}</Typography><Typography>{t.added}: {diff.added} · {t.removed}: {diff.removed} · {t.unchanged}: {diff.unchanged}</Typography><Typography>{t.minutes}: {diff.beforeMinutes} → {diff.afterMinutes}</Typography><Typography variant="caption" color="text.secondary">{t.note}</Typography></Stack></Paper>;
}
const reviewProjectPage=z.object({data:z.object({items:z.array(z.object({id:z.string().uuid(),projectCode:z.string(),projectName:z.string()})).max(100),nextAfter:z.string().uuid().nullable()})});
function HrAttendanceReview({user,companyId,language}:{user:CurrentUser;companyId:string;language:Language}){
  const t=reviewLabels[language];
  const [project,setProject]=useState('');
  const [period,setPeriod]=useState('');
  const [after,setAfter]=useState<string|null>(null);
  const [target,setTarget]=useState<{project:string;period:string}|null>(null);
  const projects=useQuery({queryKey:['hr02-review-projects',user.id,user.companyId,companyId,after],
    queryFn:async()=>reviewProjectPage.parse(await apiRequest<unknown>('/hr/companies/'+encodeURIComponent(companyId)+'/attendance-review-projects'+(after?'?after='+encodeURIComponent(after):''))).data,
    retry:false,gcTime:0,refetchInterval:15000,refetchOnWindowFocus:true});
  const selected=projects.data?.items.some(p=>p.id===project)===true;
  const page=(cursor:string|null)=>{setAfter(cursor);setProject('');setTarget(null);};
  return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}>
    <Typography variant="h6">{t.title}</Typography>
    {projects.isError||projects.isPaused?<Alert severity="warning">{t.error}</Alert>:<>
      <Stack direction={{xs:'column',sm:'row'}} gap={1}>
        <TextField select fullWidth size="small" label={t.project} value={selected?project:''} disabled={!projects.isSuccess||projects.isFetching} onChange={e=>{setProject(e.target.value);setTarget(null);}}>
          <MenuItem value="">—</MenuItem>{projects.data?.items.map(p=><MenuItem key={p.id} value={p.id}>{p.projectCode} — {p.projectName}</MenuItem>)}
        </TextField>
        <TextField size="small" type="date" label={t.period} slotProps={{inputLabel:{shrink:true}}} value={period} onChange={e=>{setPeriod(e.target.value);setTarget(null);}}/>
        <Button disabled={!selected||!projects.isSuccess||projects.isFetching||!/^\d{4}-\d{2}-(01|16)$/.test(period)} onClick={()=>setTarget({project,period})}>{t.open}</Button>
      </Stack>
      <Stack direction="row" gap={1}><Button disabled={!after||projects.isFetching} onClick={()=>page(null)}>{labels[language].previous}</Button><Button disabled={!projects.data?.nextAfter||projects.isFetching} onClick={()=>page(projects.data?.nextAfter??null)}>{labels[language].next}</Button></Stack>
      {target&&selected&&target.project===project&&<HrAttendanceReviewPeriod key={companyId+':'+target.project+':'+target.period} user={user} companyId={companyId} projectId={target.project} period={target.period} language={language} projectRevalidating={projects.isFetching}/>}
    </>}
  </Stack></Paper>;
}
function HrAttendanceReviewPeriod({user,companyId,projectId,period,language,projectRevalidating}:{user:CurrentUser;companyId:string;projectId:string;period:string;language:Language;projectRevalidating:boolean}){
  const t=reviewLabels[language];
  const [version,setVersion]=useState<number|null>(null);
  const [before,setBefore]=useState<number|null>(null);
  const [reason,setReason]=useState('');
  const [reasonVersion,setReasonVersion]=useState<number|null>(null);
  const [requestId,setRequestId]=useState(()=>crypto.randomUUID());
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [returned,setReturned]=useState(false);
  const [correctionVersion,setCorrectionVersion]=useState<number|null>(null);
  const returnLock=useRef(false);
  const route='/hr/companies/'+encodeURIComponent(companyId)+'/projects/'+encodeURIComponent(projectId)+'/attendance/'+encodeURIComponent(period);
  const key=['hr02-review',user.id,user.companyId,companyId,projectId,period];
  const readSnapshot=async(path:string,selectedVersion?:number)=>{
    const data=z.object({data:reviewSnapshot.nullable()}).parse(await apiRequest<unknown>(path,{cache:'no-store'})).data;
    if(!matchesAttendanceReviewScope(data,projectId,period,selectedVersion))throw Error('HR_ATTENDANCE_REVIEW_SCOPE_MISMATCH');
    return data;
  };
  const current=useQuery({queryKey:[...key,'current'],queryFn:()=>readSnapshot(route),
    retry:false,gcTime:0,refetchInterval:15000,refetchOnWindowFocus:true});
  const history=useQuery({queryKey:[...key,'history',before],queryFn:async()=>z.object({data:reviewHistory}).parse(await apiRequest<unknown>(route+'/history'+(before===null?'':'?before='+before))).data,
    enabled:current.isSuccess&&current.data!==null,retry:false,gcTime:0,refetchOnWindowFocus:true});
  const previous=useQuery({queryKey:[...key,'version',version],queryFn:()=>readSnapshot(route+'/history/'+version,version??undefined),
    enabled:version!==null&&current.isSuccess&&current.data!==null,retry:false,gcTime:0,refetchOnWindowFocus:true});
  const clock=(m:number)=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
  const historicalMismatch=!!(version!==null&&current.data&&previous.data&&!sameAttendanceBatch(previous.data,current.data));
  const snapshot=version===null?current.data:!historicalMismatch&&previous.isSuccess&&!previous.isFetching?previous.data:null;
  const comparison=version!==null&&snapshot&&current.data&&!current.isFetching&&!projectRevalidating?attendanceRevisionDiff(snapshot.lines,current.data.lines):null;
  const selectVersion=(v:number|null)=>{setCorrectionVersion(null);setVersion(v);setReason('');setRequestId(crypto.randomUUID());setError(false);setReturned(false);};
  const submitReturn=async()=>{
    if(returnLock.current||busy||projectRevalidating||correctionVersion!==null||version!==null||!current.isSuccess||current.isFetching||current.isPaused||current.data?.state!=='SUBMITTED'||reasonVersion!==current.data.version||!reason.trim())return;
    returnLock.current=true;setBusy(true);setError(false);setReturned(false);
    try{
      const receipt=z.object({data:z.object({id:z.string().uuid(),version:reviewVersion})}).parse(await apiRequest<unknown>(route,{method:'POST',body:JSON.stringify({requestId,expectedVersion:current.data.version,action:'RETURN',reason:reason.trim()})}));
      const recorded=await readSnapshot(route);
      assertAttendanceReviewReadback(current.data,receipt.data,recorded,'RETURN',reason.trim(),current.data.lines);
      setReason('');setRequestId(crypto.randomUUID());setReturned(true);setBefore(null);
      await Promise.all([current.refetch(),history.refetch()]);
    }catch{setError(true);await current.refetch();}
    finally{returnLock.current=false;setBusy(false);}
  };
  if(current.isError||history.isError||previous.isError||current.isPaused||history.isPaused||previous.isPaused)return <Stack spacing={1}><Alert severity="warning">{t.error}</Alert><Button disabled={busy} onClick={()=>{void current.refetch();void history.refetch();if(version!==null)void previous.refetch();}}>{t.refresh}</Button></Stack>;
  if(!current.isSuccess)return <CircularProgress size={24}/>;
  if(!current.data)return <Typography>{t.none}</Typography>;
  return <Stack spacing={2}>
    <Stack direction="row" gap={1}><Button disabled={busy} onClick={()=>selectVersion(null)}>{t.current}</Button>
      <Button disabled={busy} onClick={()=>{void current.refetch();void history.refetch();if(version!==null)void previous.refetch();}}>{t.refresh}</Button></Stack>
    <Typography variant="subtitle2">{t.history}</Typography>
    {history.data?.items.map(r=><Stack direction="row" gap={1} key={r.version} alignItems="center">
      <Button disabled={busy} onClick={()=>selectVersion(r.version)}>{t.version} {r.version}</Button><Typography variant="body2">{r.state} · {r.action} · {r.createdAt.slice(0,10)}</Typography>
    </Stack>)}
    <Stack direction="row" gap={1}><Button disabled={before===null||busy} onClick={()=>setBefore(null)}>{t.newest}</Button>
      <Button disabled={!history.data?.nextBefore||busy} onClick={()=>setBefore(history.data?.nextBefore??null)}>{t.older}</Button></Stack>
    {historicalMismatch&&<Alert severity="warning">{t.error}</Alert>}
    {comparison&&<AttendanceRevisionImpact diff={comparison} language={language} kind="history"/>}
    {snapshot&&<><Typography>{t.version} {snapshot.version} · {t.state}: {snapshot.state}</Typography>
      {snapshot.reason&&<Typography variant="body2">{snapshot.reason}</Typography>}
      <TableContainer><Table size="small"><TableHead><TableRow>{[t.worker,t.day,t.start,t.end,t.work,t.destination].map(v=><TableCell key={v}>{v}</TableCell>)}</TableRow></TableHead>
      <TableBody>{snapshot.lines.map((r,i)=><TableRow key={i}><TableCell>{r.employee.employeeCode} — {r.employee.employeeName}</TableCell>
        <TableCell>{r.workDate.slice(0,10)}</TableCell><TableCell>{clock(r.startMinute)}</TableCell><TableCell>{clock(r.endMinute)}</TableCell><TableCell>{r.workType}</TableCell>
        <TableCell>{r.allocation?r.allocation.targetCompanyId+' / '+r.allocation.targetProjectId:'—'}</TableCell></TableRow>)}</TableBody></Table></TableContainer></>}
    {error&&<Alert severity="warning">{t.error}</Alert>}{returned&&<Alert severity="success">{t.returned}</Alert>}
    {version===null&&current.data.state==='SUBMITTED'&&correctionVersion===null&&<><TextField label={t.reason} value={reason} disabled={busy} inputProps={{maxLength:1000}} onChange={e=>{setReason(e.target.value);setReasonVersion(current.data?.version??null);setRequestId(crypto.randomUUID());setError(false);}}/>
      <Button variant="contained" disabled={busy||projectRevalidating||current.isFetching||reasonVersion!==current.data.version||!reason.trim()} onClick={()=>void submitReturn()}>{t.send}</Button></>}
    {version===null&&current.data.state==='SUBMITTED'&&user.permissions.includes('hr.attendance.correct')&&correctionVersion===null&&
      <Button variant="outlined" disabled={busy||projectRevalidating||current.isFetching} onClick={()=>{setReason('');setReturned(false);setCorrectionVersion(current.data?.version??null);}}>{correctionLabels[language].open}</Button>}
    {version===null&&correctionVersion!==null&&user.permissions.includes('hr.attendance.correct')&&
      (current.data.version!==correctionVersion||current.data.state!=='SUBMITTED'?
        <Alert severity="warning" action={<Button onClick={()=>setCorrectionVersion(null)}>{correctionLabels[language].cancel}</Button>}>{correctionLabels[language].stale}</Alert>:
        <HrDirectCorrection key={correctionVersion} snapshot={current.data} route={route} language={language} revalidating={current.isFetching||projectRevalidating}
          onCancel={()=>setCorrectionVersion(null)} onSaved={async()=>{await Promise.all([current.refetch(),history.refetch()]);setCorrectionVersion(null);}}/>)}

  </Stack>;
}

const correctionLabels={
  en:{open:'Direct HR correction',notice:'Replace this entire submitted snapshot with a reasoned correction. Previous revisions remain recorded. No payroll calculation.',stale:'The submitted version changed. Close and review the new version.',cancel:'Close correction',remove:'Remove line',add:'Duplicate line for same employee',save:'Confirm corrected snapshot',reason:'Correction reason',invalid:'Check dates, time intervals, work types and duplicate lines.',failed:'Correction rejected or response uncertain. Refresh and verify before changing the request.',day:'Date',start:'Start (minutes)',end:'End (minutes)',work:'Work type',destination:'Allocation',worker:'Employee',noChange:'Change at least one line before saving.'},
  th:{open:'แก้ไขโดยฝ่ายบุคคล',notice:'แทนที่ข้อมูลทั้งงวดที่ส่งแล้วพร้อมเหตุผล ประวัติเดิมยังคงอยู่ ไม่คำนวณค่าจ้าง',stale:'รุ่นข้อมูลเปลี่ยน กรุณาปิดและตรวจรุ่นใหม่',cancel:'ปิดการแก้ไข',remove:'ลบรายการ',add:'เพิ่มรายการของพนักงานคนเดิม',save:'ยืนยันข้อมูลที่แก้ไข',reason:'เหตุผลการแก้ไข',invalid:'ตรวจสอบวันที่ ช่วงเวลา ประเภทงาน และรายการซ้ำ',failed:'การแก้ไขถูกปฏิเสธหรือผลไม่แน่นอน กรุณารีเฟรชตรวจสอบก่อนเปลี่ยนคำขอ',day:'วันที่',start:'เริ่ม (นาที)',end:'สิ้นสุด (นาที)',work:'ประเภทงาน',destination:'การจัดสรร',worker:'พนักงาน',noChange:'แก้ไขอย่างน้อยหนึ่งรายการก่อนบันทึก'},
  'zh-TW':{open:'人事直接更正',notice:'以附理由的更正取代整份已提交快照，舊版本保留。不計算薪資。',stale:'已提交版本變更，請關閉並檢視新版本。',cancel:'關閉更正',remove:'移除項目',add:'新增同一員工項目',save:'確認更正快照',reason:'更正原因',invalid:'請檢查日期、時間區間、工作類型與重複項目。',failed:'更正遭拒或結果不明，請重新整理並確認後再更改請求。',day:'日期',start:'開始（分鐘）',end:'結束（分鐘）',work:'工作類型',destination:'分配',worker:'員工',noChange:'儲存前至少更改一個項目。'}
} satisfies Record<Language,Record<string,string>>;
type ReviewSnapshot=z.infer<typeof reviewSnapshot>;
type CorrectionLine={employeeId:string;allocationId:string|null;workDate:string;startMinute:string;endMinute:string;workType:string;employeeLabel:string};
export function HrDirectCorrection({snapshot,route,language,revalidating,onCancel,onSaved}:{snapshot:ReviewSnapshot;route:string;language:Language;revalidating:boolean;onCancel:()=>void;onSaved:()=>Promise<void>}){
  const t=correctionLabels[language];
  const initial=()=>snapshot.lines.map(r=>({employeeId:r.employeeId,allocationId:r.allocationId,workDate:r.workDate.slice(0,10),
    startMinute:String(r.startMinute),endMinute:String(r.endMinute),workType:r.workType,employeeLabel:r.employee.employeeCode+' — '+r.employee.employeeName}));
  const [rows,setRows]=useState<CorrectionLine[]>(initial);
  const [reason,setReason]=useState('');
  const [requestId,setRequestId]=useState(()=>crypto.randomUUID());
  const [busy,setBusy]=useState(false);
  const [failed,setFailed]=useState(false);
  const lock=useRef(false);
  const change=(next:CorrectionLine[])=>{setRows(next);setRequestId(crypto.randomUUID());setFailed(false);};
  const patch=(index:number,value:Partial<CorrectionLine>)=>change(rows.map((r,i)=>i===index?{...r,...value}:r));
  const dayOK=(value:string)=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
    const d=new Date(value+'T00:00:00.000Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value&&
      value.slice(0,7)===snapshot.periodStart.slice(0,7)&&(Number(value.slice(8))<=15)===(snapshot.periodStart.slice(8,10)==='01');};
  const lines=rows.map(r=>({employeeId:r.employeeId,allocationId:r.allocationId,workDate:r.workDate,
    startMinute:Number(r.startMinute),endMinute:Number(r.endMinute),workType:r.workType.trim()}));
  const valid=rows.length>0&&rows.length<=1000&&rows.every(r=>dayOK(r.workDate)&&/^\d{1,4}$/.test(r.startMinute)&&/^\d{1,4}$/.test(r.endMinute)&&r.workType.trim().length>0&&r.workType.trim().length<=100)&&
    lines.every(r=>r.startMinute>=0&&r.endMinute<=1440&&r.startMinute<r.endMinute)&&
    !hasLocalAttendanceOverlap(lines);
  const changed=JSON.stringify(rows)!==JSON.stringify(initial());
  const save=async()=>{
    if(lock.current||busy||revalidating||!valid||!changed||!reason.trim())return;
    lock.current=true;setBusy(true);setFailed(false);
    try{
      const result=z.object({data:z.object({id:z.string().uuid(),version:z.number().int().positive()})}).parse(await apiRequest<unknown>(route,{method:'POST',
        body:JSON.stringify({requestId,expectedVersion:snapshot.version,action:'HR_CORRECT',reason:reason.trim(),lines})}));
      const recorded=z.object({data:reviewSnapshot.nullable()}).parse(await apiRequest<unknown>(route,{cache:'no-store'})).data;
      assertAttendanceReviewReadback(snapshot,result.data,recorded,'HR_CORRECT',reason.trim(),lines);
      await onSaved();
    }catch{setFailed(true);}
    finally{lock.current=false;setBusy(false);}
  };
  return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}>
    <Typography variant="subtitle1">{t.open} · {snapshot.version}</Typography><Alert severity="info">{t.notice}</Alert>
    {rows.map((r,i)=><Stack key={i} spacing={1} sx={{borderBottom:'1px solid',borderColor:'divider',pb:1}}>
      <Typography variant="body2">{r.employeeLabel} · {t.destination}: {r.allocationId??'—'}</Typography>
      <Stack direction={{xs:'column',md:'row'}} gap={1}>
        <TextField size="small" type="date" slotProps={{inputLabel:{shrink:true}}} label={t.day} value={r.workDate} disabled={busy} onChange={e=>patch(i,{workDate:e.target.value})}/>
        <TextField size="small" type="number" label={t.start} value={r.startMinute} disabled={busy} onChange={e=>patch(i,{startMinute:e.target.value})}/>
        <TextField size="small" type="number" label={t.end} value={r.endMinute} disabled={busy} onChange={e=>patch(i,{endMinute:e.target.value})}/>
        <TextField size="small" label={t.work} value={r.workType} disabled={busy} inputProps={{maxLength:100}} onChange={e=>patch(i,{workType:e.target.value})}/>
      </Stack>
      <Stack direction="row" gap={1}><Button disabled={busy||rows.length<=1} onClick={()=>change(rows.filter((_,j)=>i!==j))}>{t.remove}</Button>
        <Button disabled={busy||rows.length>=1000} onClick={()=>change([...rows,{...r}])}>{t.add}</Button></Stack>
    </Stack>)}
    {valid&&changed&&!revalidating&&<AttendanceRevisionImpact diff={attendanceRevisionDiff(snapshot.lines,lines)} language={language} kind="draft"/>}
    {!valid&&<Alert severity="warning">{t.invalid}</Alert>}{!changed&&<Typography variant="body2">{t.noChange}</Typography>}
    {failed&&<Alert severity="warning">{t.failed}</Alert>}
    <TextField label={t.reason} disabled={busy} value={reason} inputProps={{maxLength:1000}} onChange={e=>{setReason(e.target.value);setRequestId(crypto.randomUUID());setFailed(false);}}/>
    <Stack direction="row" gap={1}><Button disabled={busy} onClick={onCancel}>{t.cancel}</Button>
      <Button variant="contained" disabled={busy||revalidating||!valid||!changed||!reason.trim()} onClick={()=>void save()}>{t.save}</Button></Stack>
  </Stack></Paper>;
}
