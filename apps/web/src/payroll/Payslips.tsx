import { useEffect, useState } from 'react';
import { Alert, Box, Button, GlobalStyles, MenuItem, Stack, TextField, Typography } from '@mui/material';

import { money, thaiLine } from './payroll-policy';

type Slip = { fileName: string; employeeCode: string; employeeName: string; jobTitle: string | null; bankName: string | null; accountNumber: string | null; identityNumber: string | null; adjustments: { amount: string; note: string }[];
  result: { eligibleDays: number; workedMinutes: number | null; lateMinutes: number; absentMinutes: number; unpaidLeaveMinutes: number; paidLeaveMinutes: number; overtime: { kind: string; minutes: number }[]; hourlyRate: string; lines: { code: string; amount: string }[]; net: string;
    fund: { employee: string; company: string; total: string; complete: boolean } } };
export type SlipData = { companyName: string; periodStart: string; periodEnd: string; payDate: string; slips: Slip[] };
const hours = (minutes: number) => (minutes / 60).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' ชม.', day = (value: string) => value.split('-').reverse().join('/');

/** One slip at a time: the browser uses the page title as the PDF file name. */
export function Payslips({ data, close }: { data: SlipData; close: () => void }) {
  const [code, setCode] = useState(data.slips[0]?.employeeCode ?? ''), slip = data.slips.find(item => item.employeeCode === code);
  useEffect(() => { const title = document.title; if (slip) document.title = slip.fileName; return () => { document.title = title; }; }, [slip]);
  if (!slip) return <Alert severity="info" action={<Button onClick={close}>Back</Button>}>No payslips.</Alert>;
  const { result } = slip, notes = slip.adjustments.map(item => item.note); let adjustment = 0;
  const lines = result.lines.map(line => ({ ...line, label: line.code === 'ADJUSTMENT' ? thaiLine.ADJUSTMENT + ': ' + (notes[adjustment++] ?? '') : thaiLine[line.code] ?? line.code })), list = (minus: boolean) => lines.filter(line => line.amount.startsWith('-') === minus);
  const pair = (label: string, value: string, strong = false) => <Box key={label + value} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}><Typography variant="body2" fontWeight={strong ? 700 : 400}>{label}</Typography><Typography variant="body2" fontWeight={strong ? 700 : 400}>{value}</Typography></Box>;
  return <Stack spacing={2}>
    <GlobalStyles styles={{ '@media print': { 'body *': { visibility: 'hidden' }, '#payslip, #payslip *': { visibility: 'visible' }, '#payslip': { position: 'absolute', left: 0, top: 0, width: '100%', border: 'none' } } }} />
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap><Button onClick={close}>Back to payroll</Button><TextField select size="small" sx={{ minWidth: 240 }} label="Employee" value={code} onChange={event => setCode(event.target.value)}>{data.slips.map(item => <MenuItem key={item.employeeCode} value={item.employeeCode}>{item.employeeCode} · {item.employeeName}</MenuItem>)}</TextField>
      <Button variant="contained" onClick={() => window.print()}>Print or save as PDF</Button></Stack>
    <Box id="payslip" lang="th" sx={{ border: 1, borderColor: 'divider', p: 3, bgcolor: '#fff', color: '#000' }}><Stack spacing={1}>
      <Typography variant="h6" component="h2">{data.companyName}</Typography><Typography fontWeight={700}>ใบแจ้งเงินเดือน/ค่าจ้าง</Typography>
      {pair('รหัสพนักงาน', slip.employeeCode)}{pair('ชื่อ', slip.employeeName)}{slip.jobTitle ? pair('ตำแหน่ง', slip.jobTitle) : null}{pair('เลขประจำตัว', slip.identityNumber ?? '-')}{pair('บัญชีรับเงิน', [slip.bankName, slip.accountNumber].filter(Boolean).join(' ') || '-')}
      {pair('งวดทำงาน', day(data.periodStart) + ' – ' + day(data.periodEnd))}{pair('วันที่จ่าย', day(data.payDate))}
      {result.workedMinutes === null ? pair('จำนวนวันในงวด', result.eligibleDays + ' วัน') : pair('ชั่วโมงทำงาน', hours(result.workedMinutes))}
      {pair('ขาดงาน', hours(result.absentMinutes))}{pair('มาสาย (หลังปัด)', hours(result.lateMinutes))}{pair('ลาได้รับค่าจ้าง', hours(result.paidLeaveMinutes))}{pair('ลาไม่ได้รับค่าจ้าง', hours(result.unpaidLeaveMinutes))}
      {result.overtime.map(item => pair(thaiLine[item.kind] ?? item.kind, hours(item.minutes)))}{result.overtime.length ? pair('อัตราฐานต่อชั่วโมง', money(result.hourlyRate)) : null}
      <Typography fontWeight={700} sx={{ pt: 1 }}>รายได้</Typography>{list(false).map(line => pair(line.label, money(line.amount)))}
      <Typography fontWeight={700} sx={{ pt: 1 }}>รายการหัก</Typography>{list(true).map(line => pair(line.label, money(line.amount.slice(1))))}
      <Box sx={{ borderTop: 1, pt: 1 }}>{pair('ยอดสุทธิ (บาท)', money(result.net), true)}</Box>
      <Typography fontWeight={700} sx={{ pt: 1 }}>กองทุนสงเคราะห์ลูกจ้าง ยอดสะสม</Typography>{pair('ลูกจ้าง', money(result.fund.employee))}{pair('บริษัท', money(result.fund.company))}{pair('รวม', money(result.fund.total))}
      {result.fund.complete ? null : <Typography variant="caption">ยอดสะสมนับตั้งแต่เริ่มใช้ ERP ไม่รวมยอดก่อนหน้า</Typography>}
    </Stack></Box>
  </Stack>;
}
