import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, CircularProgress, FormControlLabel, Paper, Stack, Switch, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';

import { apiDownload, apiRequest } from '../api/client';
import { money } from './ledger-book-policy';
import { bridgeLines, checkReport, issueLabel, limitationText, needsLooking, otherMonth, type Report, type Row, type VatRow } from './tax-ledger-policy';

const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';
const Sheet = ({ label, head, children }: { label: string; head: string[]; children: ReactNode }) => <TableContainer><Table size="small" aria-label={label}>
  <TableHead><TableRow>{head.map(text => <TableCell key={text}>{text}</TableCell>)}</TableRow></TableHead><TableBody>{children}</TableBody></Table></TableContainer>;
const Todo = ({ row }: { row: Row | VatRow }) => <>
  {row.issues.map(code => <div key={code}><strong>{issueLabel[code]![0]}</strong> {issueLabel[code]![1]}</div>)}
  {'posted' in row && typeof row.posted === 'object' && otherMonth(row) ? <div>Reported and posted in different months. This may be right; the accountant decides.</div> : null}
  {needsLooking(row) ? null : 'Agrees'}</>;
/** One entry per document rather than a table, so the next step stays readable on a phone. */
function Documents<T extends Row | VatRow>({ title, rows, all, figures }: { title: string; rows: T[]; all: boolean; figures: (row: T) => string }) {
  const shown = all ? rows : rows.filter(needsLooking);
  return <><Typography variant="h6" component="h2">{title}</Typography>
    {shown.length ? <Stack component="ul" spacing={1} aria-label={title} sx={{ listStyle: 'none', p: 0, m: 0 }}>{shown.map(row => <Paper component="li" variant="outlined" key={row.id} sx={{ p: 1.5 }}>
      <Typography variant="subtitle2">{row.number} · {row.party}</Typography>
      <Typography variant="body2" color="text.secondary">{row.projectCode} · {row.date} · {money(row.amount)}</Typography>
      <Typography variant="body2">{figures(row)}</Typography>
      <Typography variant="body2" component="div" sx={{ mt: 1 }}><Todo row={row} /></Typography></Paper>)}</Stack>
      : <Typography color="text.secondary">{rows.length ? 'All ' + rows.length + ' agree.' : 'Nothing for this month.'}</Typography>}</>;
}
const vatFigures = (row: VatRow) => 'Recorded VAT: ' + (!row.record ? 'not recorded' : !row.record.applies ? 'no VAT' : money(row.record.tax)) + ' · Posted VAT: ' + (!row.posted ? 'not posted' : row.posted.tax === null ? 'no VAT line' : money(row.posted.tax));
const certificate = (row: Row) => 'Certificate: ' + (!row.record ? 'not recorded' : !row.record.applies ? 'none withheld' : row.record.documentNumber + ' · ' + money(row.record.tax));

/** Tax records compared with the accounts for one month. Read only; nothing here changes a record or the books. */
export function TaxLedgerReconciliation({ user }: { user: { id: string; companyId: string } }) {
  const [month, setMonth] = useState(''), [all, setAll] = useState(false), [downloading, setDownloading] = useState(false), [exportError, setExportError] = useState(''), flight = useRef<AbortController | null>(null);
  const chosen = /^2\d{3}-(0[1-9]|1[0-2])$/.test(month);
  const page = useQuery({ queryKey: ['tax-ledger', user.companyId, user.id, month], enabled: chosen, queryFn: async ({ signal }) => checkReport((await apiRequest<{ data: Report }>('/accounting/tax-reconciliation?month=' + month, { cache: 'no-store', signal })).data, user.companyId, month) }), view = page.data;
  // Another month, newer figures or leaving the screen cancels a download in progress.
  useLayoutEffect(() => () => { flight.current?.abort(); flight.current = null; setDownloading(false); setExportError(''); }, [month, view?.digest]);
  const download = async () => {
    if (!view || view.month !== month || page.isFetching || page.isError || flight.current) return;
    const controller = new AbortController(); flight.current = controller; setDownloading(true); setExportError('');
    try {
      // The server builds the file only if the records and accounts still match the figures on screen.
      const file = await apiDownload('/accounting/tax-reconciliation/workbook?month=' + month + '&digest=' + view.digest, { cache: 'no-store', signal: controller.signal });
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(file.blob), link = document.createElement('a'); link.href = url; link.download = 'tax-ledger-' + month + '.xlsx'; document.body.appendChild(link);
      try { link.click(); } finally { link.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch (error) { if (!controller.signal.aborted) setExportError(message(error)); }
    finally { if (flight.current === controller) { flight.current = null; setDownloading(false); } }
  };
  return <Stack spacing={2}>
    <Typography variant="h5" component="h1">Tax records against the accounts</Typography>
    <TextField type="month" label="Month" value={month} onChange={event => setMonth(event.target.value)} slotProps={{ inputLabel: { shrink: true } }} />
    {chosen && page.isPending ? <CircularProgress size={20} aria-label="Loading figures" /> : null}
    {page.isError ? <Alert severity="error" action={<Button onClick={() => void page.refetch()}>Retry</Button>}>{message(page.error)}</Alert> : null}
    {view && !page.isError ? <>
      {view.monthEnded ? null : <Alert severity="info">This month has not ended. The figures can still change.</Alert>}
      {view.issues ? <Alert severity="warning">{view.issues === 1 ? '1 document needs' : view.issues + ' documents need'} attention.</Alert> : <Alert severity="success">Every document the system knows of for this month agrees.</Alert>}
      <Alert severity="info">{view.limitations.map(code => <div key={code}>{limitationText[code]}</div>)}</Alert>
      <Sheet label="VAT summary" head={['THB', 'Purchases', 'Sales']}>{bridgeLines.map(([key, label]) => <TableRow key={key}><TableCell>{label}</TableCell>{view.vat.map(part => <TableCell key={part.treatment}>{money(part.bridge[key])}</TableCell>)}</TableRow>)}</Sheet>
      <FormControlLabel control={<Switch checked={all} onChange={event => setAll(event.target.checked)} />} label="Show documents that agree too" />
      {view.vat.map(part => <Documents key={part.treatment} title={part.treatment === 'VAT_INPUT' ? 'Purchase VAT' : 'Sales VAT'} rows={part.rows} all={all} figures={vatFigures} />)}
      <Typography variant="h6" component="h2">VAT accounts</Typography>
      {view.accounts.length ? <Sheet label="VAT accounts" head={['Account', 'Line', 'Debit', 'Credit']}>{view.accounts.flatMap(account => [
        <TableRow key={account.accountId}><TableCell>{account.code} {account.name}</TableCell><TableCell>From invoice VAT</TableCell><TableCell>{money(account.invoiceDebit)}</TableCell><TableCell>{money(account.invoiceCredit)}</TableCell></TableRow>,
        ...account.other.map(line => <TableRow key={line.journalId + account.accountId + line.side}><TableCell>{account.code}</TableCell><TableCell>Other entry on {line.date} ({line.sourceType.replaceAll('_', ' ').toLowerCase()}). Ask the accountant what it is.</TableCell><TableCell>{line.side === 'DEBIT' ? money(line.amount) : ''}</TableCell><TableCell>{line.side === 'CREDIT' ? money(line.amount) : ''}</TableCell></TableRow>),
      ])}</Sheet> : <Typography color="text.secondary">No invoice VAT has been posted to any account yet.</Typography>}
      <Documents title="Tax we withheld" rows={view.withholding.paid.rows} all={all} figures={certificate} />
      <Documents title="Tax withheld from our receipts" rows={view.withholding.received.rows} all={all} figures={certificate} />
      <Documents title="Tax withheld from other income" rows={view.otherIncome.rows} all={all} figures={row => 'Kept by payer: ' + money(row.withheld) + ' · In the accounts: ' + money(row.posted)} />
      <Button variant="contained" disabled={downloading || page.isFetching} onClick={() => void download()}>Download Excel for the accountant</Button>
      {downloading ? <Typography variant="body2" role="status">Checking the current records…</Typography> : null}
      {exportError ? <Alert severity="error" action={<Button onClick={() => { setExportError(''); void page.refetch(); }}>Reload figures</Button>}>{exportError}</Alert> : null}
    </> : null}
  </Stack>;
}
