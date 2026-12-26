import { useState } from 'react';
import { Alert, Button, Card, CardContent, Stack, TextField, Typography } from '@mui/material';
import { useMutation } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { finishedMonths, monthCsv } from './payroll-month';
import type { SummaryData } from './payroll-policy';
import { say, type Language } from './payroll-words';

/** The approved pay of one whole month for the accountant. ERP records that both halves were opened. */
export function PayrollMonth({ runs, root, language }: { runs: { id: string; periodStart: string; state: string }[]; root: string; language: Language }) {
  const t = say(language), months = finishedMonths(runs), [picked, setPicked] = useState(''), chosen = months.find(item => item.month === picked) ?? months[0];
  const download = useMutation({ mutationFn: async ({ month, halves }: NonNullable<typeof chosen>) => {
    const parts = await Promise.all(halves.map(run => apiRequest<{ data: SummaryData }>(root + '/runs/' + run.id + '/summary', { cache: 'no-store' })));
    const url = URL.createObjectURL(new Blob([monthCsv(month, parts.map(part => part.data), language)], { type: 'text/csv;charset=utf-8' })), link = document.createElement('a');
    link.href = url; link.download = 'Payroll-month-' + month + '.csv'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  } });
  if (!runs.length) return null;
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Typography variant="subtitle1" component="h2">{t('Whole month for the accountant')}</Typography>
    {chosen ? <>
      <Typography variant="body2">{t('One row per person with the approved pay of both halves of the month worked. Days 16 to month end are paid in the next month.')}</Typography>
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="center">
        <TextField select size="small" label={t('Month')} value={chosen.month} slotProps={{ select: { native: true } }} onChange={event => { setPicked(event.target.value); download.reset(); }}>{months.map(item => <option key={item.month} value={item.month}>{item.month}</option>)}</TextField>
        <Button variant="outlined" disabled={download.isPending} onClick={() => download.mutate(chosen)}>{t('Download the month')}</Button></Stack>
    </> : <Typography variant="body2">{t('Available once both halves of a month are approved.')}</Typography>}
    {download.isError ? <Alert severity="error">{t('The month could not be prepared. Nothing was downloaded.')}</Alert> : null}
  </Stack></CardContent></Card>;
}
