import { useLayoutEffect, useRef, useState } from 'react';
import { Alert, Button, CircularProgress, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';

import { apiDownload, apiRequest } from '../api/client';
import { blockLabel, checkStatements, limitationLabel, money, noteLabel, statementsCsv, type ReportLine, type Statements as View } from './ledger-book-policy';

type Period = { id: string; startDate: string; endDate: string; closedAt: string | null };
const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';
const span = (row: Period) => row.startDate.slice(0, 10) + ' to ' + row.endDate.slice(0, 10);

function Rows({ title, lines, total }: { title: string; lines: ReportLine[]; total: string }) {
  return <>
    <TableRow><TableCell colSpan={2}><strong>{title}</strong></TableCell></TableRow>
    {lines.map(line => <TableRow key={line.accountId}><TableCell>{line.code} {line.name}{line.isActive ? '' : ' (not in use)'}</TableCell><TableCell align="right">{money(line.amount)}</TableCell></TableRow>)}
    <TableRow><TableCell>Total {title.toLowerCase()}</TableCell><TableCell align="right"><strong>{money(total)}</strong></TableCell></TableRow>
  </>;
}
const Line = ({ label, amount }: { label: string; amount: string }) => <TableRow><TableCell>{label}</TableCell><TableCell align="right"><strong>{money(amount)}</strong></TableCell></TableRow>;
const Schedule = ({ label, children }: { label: string; children: React.ReactNode }) => <TableContainer><Table size="small" aria-label={label}>
  <TableHead><TableRow><TableCell>{label}</TableCell><TableCell align="right">THB</TableCell></TableRow></TableHead><TableBody>{children}</TableBody></Table></TableContainer>;

/** Period profit and loss and balances for the accountant. Read only; nothing here changes the books. */
export function Statements({ companyId, periods, scope }: { companyId: string; periods: Period[]; scope: string[] }) {
  const [periodId, setPeriodId] = useState(''), [downloading, setDownloading] = useState(false), [exportError, setExportError] = useState(''), flight = useRef<AbortController | null>(null);
  const read = async (id: string, signal?: AbortSignal) => checkStatements((await apiRequest<{ data: View }>('/accounting/books/periods/' + encodeURIComponent(id) + '/statements', { cache: 'no-store', ...(signal ? { signal } : {}) })).data, companyId, id);
  const page = useQuery({ queryKey: [...scope, 'statements', periodId], enabled: periodId !== '', queryFn: ({ signal }) => read(periodId, signal) }), view = page.data;
  // Another period, a newer reading or leaving the screen cancels a download in progress.
  useLayoutEffect(() => () => { flight.current?.abort(); }, [periodId, view?.review]);
  const save = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = name; document.body.appendChild(link);
    try { link.click(); } finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
  };
  const download = async (kind: 'csv' | 'xlsx') => {
    if (!view || view.period.id !== periodId || page.isError || page.isFetching || flight.current) return;
    const controller = new AbortController(), name = 'ledger-' + view.period.startDate.slice(0, 10) + '-' + view.period.endDate.slice(0, 10); flight.current = controller; setDownloading(true); setExportError('');
    try {
      if (kind === 'csv') {
        const fresh = await read(periodId, controller.signal);
        if (!controller.signal.aborted) save(new Blob([statementsCsv(fresh, companyId, periodId, view.review)], { type: 'text/csv;charset=utf-8' }), name + '.csv');
      } else {
        // The server builds the file only if the books still match the figures on screen.
        const file = await apiDownload('/accounting/books/periods/' + encodeURIComponent(periodId) + '/statements/workbook?review=' + view.review, { cache: 'no-store', signal: controller.signal });
        if (!controller.signal.aborted) save(file.blob, name + '.xlsx');
      }
    } catch (error) { if (!controller.signal.aborted) setExportError(message(error)); }
    finally { if (flight.current === controller) { flight.current = null; setDownloading(false); } }
  };
  if (!periods.length) return <Alert severity="info">No accounting period has been set up yet.</Alert>;
  const pl = view?.profitAndLoss, at = view?.position, blocked = downloading || page.isFetching || !view || view.period.id !== periodId;
  return <Stack spacing={2}>
    <TextField select label="Period to report" value={periodId} onChange={event => { flight.current?.abort(); flight.current = null; setDownloading(false); setExportError(''); setPeriodId(event.target.value); }}>{periods.map(row => <MenuItem key={row.id} value={row.id}>{span(row)}{row.closedAt ? ' · closed' : ''}</MenuItem>)}</TextField>
    {periodId && page.isPending ? <CircularProgress size={20} aria-label="Loading figures" /> : null}
    {page.isError ? <Alert severity="error" action={<Button onClick={() => void page.refetch()}>Retry</Button>}>{message(page.error)}</Alert> : null}
    {view && pl && at && !page.isError ? <>
      <Alert severity="info">{view.limitations.map(code => <div key={code}>{limitationLabel[code]}</div>)}</Alert>
      {view.blocks.length ? <Alert severity="warning">These figures are not complete.{view.blocks.map(code => <div key={code}>{blockLabel[code]}</div>)}</Alert> : <Alert severity="success">Nothing the system knows of is missing from this period.</Alert>}
      {view.notes.length ? <Alert severity="info">For the accountant to judge:{view.notes.map(code => <div key={code}>{noteLabel[code]}</div>)}</Alert> : null}
      <Typography variant="h6" component="h2">Profit and loss, {span(view.period)}</Typography>
      <Schedule label="Profit and loss"><Rows title="Revenue" lines={pl.revenue} total={pl.revenueTotal} /><Rows title="Expense" lines={pl.expense} total={pl.expenseTotal} /><Line label="Revenue less expense" amount={pl.result} /></Schedule>
      <Typography variant="h6" component="h2">Balances at {view.period.endDate.slice(0, 10)}</Typography>
      {at.tied ? null : <Alert severity="error">The two sides differ by {money(at.difference)} THB. Do not send these figures until this is explained.</Alert>}
      <Schedule label="Balance schedule"><Rows title="Assets" lines={at.assets} total={at.assetTotal} /><Rows title="Liabilities" lines={at.liabilities} total={at.liabilityTotal} /><Rows title="Equity" lines={at.equity} total={at.equityTotal} />
        <Line label="Revenue less expense not transferred: brought forward" amount={at.broughtForward} /><Line label="Revenue less expense not transferred: this period" amount={at.periodResult} /><Line label="Liabilities, equity and not transferred" amount={at.otherSideTotal} /></Schedule>
      <Typography variant="body2" color="text.secondary">All amounts in THB. A negative amount is in brackets.</Typography>
      <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
        <Button variant="contained" disabled={blocked} onClick={() => void download('xlsx')}>Download Excel for the accountant</Button>
        <Button variant="outlined" disabled={blocked} onClick={() => void download('csv')}>Download CSV</Button></Stack>
      {downloading ? <Typography variant="body2" role="status">Checking the current books…</Typography> : null}
      {exportError ? <Alert severity="error" action={<Button onClick={() => { setExportError(''); void page.refetch(); }}>Reload figures</Button>}>{exportError}</Alert> : null}
    </> : null}
  </Stack>;
}
