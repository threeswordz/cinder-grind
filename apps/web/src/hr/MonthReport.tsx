import { useState } from 'react';
import { Alert, Button, Card, CardContent, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { clockText, formName, leaveText, monthCsv, placeName, reportRights, totalPeople, type MonthReportData } from './hr-report-policy';

/** HR source section 18: people, hours, overtime and leave of one month. The server decides who is included. */
export function MonthReport({ user }: { user: { id: string; companyId: string; permissions: string[] } }) {
  const [month, setMonth] = useState(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }).slice(0, 7)), [open, setOpen] = useState(false), allowed = reportRights.some(right => user.permissions.includes(right)), valid = /^2\d{3}-\d{2}$/.test(month);
  const query = useQuery({ queryKey: ['leave-requests', user.companyId, user.id, 'report', month], enabled: open && allowed && valid, gcTime: 0, queryFn: () => apiRequest<{ data: MonthReportData }>('/hr/requests/report?month=' + month, { cache: 'no-store' }) });
  if (!allowed) return null;
  if (!open) return <Button sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>Show monthly people and time report</Button>;
  const report = valid && !query.isError ? query.data?.data : undefined;
  const download = (data: MonthReportData) => {
    const url = URL.createObjectURL(new Blob([monthCsv(data)], { type: 'text/csv;charset=utf-8' })), link = document.createElement('a');
    link.href = url; link.download = 'People-and-time-' + data.month + '.csv'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <Card variant="outlined"><CardContent><Stack spacing={1.5}>
    <Typography variant="h6" component="h2">People and time</Typography>
    <TextField type="month" size="small" label="Month" value={month} slotProps={{ inputLabel: { shrink: true } }} sx={{ maxWidth: 220 }} onChange={event => setMonth(event.target.value)} />
    {valid && query.isPending ? <CircularProgress size={20} aria-label="Loading report" /> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>{query.error instanceof Error ? query.error.message : 'The report could not be loaded.'}</Alert> : null}
    {report ? <>
      {report.sheetsWaiting ? <Alert severity="warning">{report.sheetsWaiting} time {report.sheetsWaiting === 1 ? 'sheet is' : 'sheets are'} not submitted yet, so those hours are not included.</Alert> : null}
      <Typography fontWeight={600}>{totalPeople(report)} {totalPeople(report) === 1 ? 'person' : 'people'} {report.wholeCompany ? 'in this company' : 'at your sites'}</Typography>
      {report.headcount.map(row => <Typography key={row.place + row.employmentForm} variant="body2">{placeName(report, row.place)} · {formName(row.employmentForm)}: {row.count}</Typography>)}
      {report.rows.map(row => <Stack key={row.id}><Typography fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>{row.employeeCode} · {row.employeeName}</Typography>
        <Typography variant="body2">{row.days} {row.days === 1 ? 'day' : 'days'} with time · {clockText(row.minutes)} hours · overtime {clockText(row.overtimeMinutes)}{row.overtimeEstimated ? ' (requested; actual not recorded)' : ''}{leaveText(row) ? ' · leave days: ' + leaveText(row) : ''}</Typography></Stack>)}
      {report.wholeCompany ? <Typography variant="body2" color="text.secondary">Lateness and absence are decided in payroll; download them from the payroll period.</Typography> : null}
      {report.rows.length ? <Button sx={{ alignSelf: 'flex-start' }} onClick={() => download(report)}>Download for Excel</Button> : null}
    </> : null}
  </Stack></CardContent></Card>;
}
