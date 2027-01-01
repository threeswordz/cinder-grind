import { useContext, useEffect, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, CircularProgress, GlobalStyles, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiDownload, apiRequest } from '../api/client';
import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { accountantWords, amount, lastMonth, megabytes, sheetTotal, type AccountantFile, type AccountantSheet, type AccountantWords } from './accountant-file-policy';
import { dateShrink, stepMessage, type StepUser } from './finance-step-ui';

export function AccountantFileWorkspace({ user }: { user: StepUser }) {
  const locale = useContext(MonetaryLocaleContext), t = accountantWords[locale], client = useQueryClient(), [month, setMonth] = useState(() => lastMonth()), [printing, setPrinting] = useState(''), queryKey = ['accountant-file', user.companyId, user.id, month];
  const query = useQuery({ queryKey, enabled: /^\d{4}-\d{2}$/.test(month), queryFn: () => apiRequest<{ data: AccountantFile }>('/finance/accountant-file?month=' + month, { cache: 'no-store' }) });
  const download = useMutation({ mutationFn: async ({ path, name }: { path: string; name: string }) => {
    const result = await apiDownload('/finance/accountant-file/' + path, { cache: 'no-store' }), url = URL.createObjectURL(result.blob), link = document.createElement('a');
    link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, onSettled: () => client.invalidateQueries({ queryKey }) });
  const file = query.isError ? undefined : query.data?.data, word = (key: string) => t[key as keyof AccountantWords] ?? key, label = (sheet: AccountantSheet) => locale === 'th' ? sheet.th : sheet.en, chosen = file?.sheets.find(sheet => sheet.key === printing);
  if (file && chosen) return <Report file={file} sheet={chosen} t={t} close={() => setPrinting('')} />;
  const pin = file ? 'month=' + file.month + '&digest=' + file.digest : '', busy = download.isPending || query.isFetching;
  return <Stack spacing={2} lang={locale}><Typography variant="h5" component="h1">{t.title}</Typography><Typography variant="body2" color="text.secondary">{t.intro}</Typography>
    <TextField type="month" label={t.month} value={month} slotProps={dateShrink} sx={{ maxWidth: 260 }} disabled={download.isPending} onChange={event => { setMonth(event.target.value); download.reset(); }} />
    {query.isFetching ? <CircularProgress size={20} aria-label={t.title} /> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>{t.retry}</Button>}>{stepMessage(query.error)}</Alert> : null}
    {download.isError ? <Alert severity="error">{stepMessage(download.error)}</Alert> : null}
    {file ? <>
      {file.monthEnded ? null : <Alert severity="info">{t.running}</Alert>}{file.changed ? <Alert severity="warning">{t.changed}</Alert> : null}
      {file.gaps.length ? <Alert severity="warning"><Typography fontWeight={600}>{t.check}</Typography>{file.gaps.map(gap => <Typography key={gap.key} variant="body2">{word(gap.key)}{gap.key === 'bank-missing' ? '' : ': ' + gap.count}</Typography>)}</Alert> : null}
      {file.omitted.length ? <Alert severity="warning">{t.omitted}: {file.omitted.map(word).join(', ')}</Alert> : null}
      <Card variant="outlined" component="section" aria-label={t.downloads}><CardContent><Stack spacing={1.5} alignItems="flex-start"><Typography variant="h6" component="h2">{t.downloads}</Typography>
        <Button variant="contained" disabled={busy} onClick={() => download.mutate({ path: 'workbook?' + pin, name: 'accountant-' + file.month + '.xlsx' })}>{t.workbook}</Button>
        {file.papers.count ? <Typography variant="body2">{t.papers}: {file.papers.count} {t.files}, {megabytes(file.papers.bytes)}</Typography> : <Typography variant="body2" color="text.secondary">{t.noPapers}</Typography>}
        {file.papers.parts.map((count, i) => <Button key={i} variant="outlined" disabled={busy} onClick={() => download.mutate({ path: 'papers?' + pin + '&part=' + (i + 1), name: 'accountant-' + file.month + '-papers-' + (i + 1) + '.zip' })}>{t.papers} · {t.part} {i + 1} ({count} {t.files})</Button>)}
      </Stack></CardContent></Card>
      <Card variant="outlined" component="section" aria-label={t.lists}><CardContent><Stack spacing={1}><Typography variant="h6" component="h2">{t.lists}</Typography>
        {file.sheets.map(sheet => { const total = sheetTotal(sheet); return <Stack key={sheet.key} direction="row" spacing={1} justifyContent="space-between" alignItems="center" sx={{ borderTop: 1, borderColor: 'divider', pt: 1 }}>
          <Box><Typography variant="body2" fontWeight={600}>{label(sheet)}</Typography><Typography variant="body2" color="text.secondary">{sheet.rows.length} {t.rows}{total === null ? '' : ' · ' + file.currency + ' ' + amount(total)}</Typography></Box>
          <Button size="small" disabled={!sheet.rows.length} aria-label={t.print + ' ' + label(sheet)} onClick={() => setPrinting(sheet.key)}>{t.print}</Button></Stack>; })}</Stack></CardContent></Card>
      {file.history.length ? <Stack><Typography variant="h6" component="h2">{t.history}</Typography>{file.history.map(row => <Typography key={row.id} variant="body2">{new Date(row.at).toLocaleString()} · {row.by} · {word(row.action)}{row.part ? ' · ' + t.part + ' ' + row.part : ''}</Typography>)}</Stack> : null}</> : null}
  </Stack>;
}

/** One list on paper. Headings are Thai and English, as in the workbook. */
function Report({ file, sheet, t, close }: { file: AccountantFile; sheet: AccountantSheet; t: AccountantWords; close: () => void }) {
  const total = sheetTotal(sheet), side = (kind: string) => kind === 'money' ? 'right' as const : 'left' as const;
  useEffect(() => { const title = document.title; document.title = 'accountant-' + file.month + '-' + sheet.key; return () => { document.title = title; }; }, [file.month, sheet.key]);
  return <Stack spacing={2}>
    <GlobalStyles styles={{ '@page': { size: 'A4 landscape', margin: '10mm' }, '@media print': { 'body *': { visibility: 'hidden' }, '#accountant-report, #accountant-report *': { visibility: 'visible' }, '#accountant-report': { position: 'absolute', left: 0, top: 0, width: '100%', border: 'none', overflow: 'visible', padding: 0 }, '#accountant-report thead': { display: 'table-header-group' }, '#accountant-report tr': { breakInside: 'avoid' } } }} />
    <Stack direction="row" spacing={1}><Button onClick={close}>{t.back}</Button><Button variant="contained" onClick={() => window.print()}>{t.printNow}</Button></Stack>
    <Box id="accountant-report" lang="th" sx={{ border: 1, borderColor: 'divider', p: 2, bgcolor: '#fff', color: '#000', overflowX: 'auto' }}>
      <Typography variant="h6" component="h2">{sheet.th} / {sheet.en}</Typography><Typography variant="body2">{file.company} · {file.month} · {file.currency}{total === null ? '' : ' · รวม / Total ' + amount(total)}</Typography>
      <Box component="table" sx={{ width: '100%', borderCollapse: 'collapse', mt: 1, '& th, & td': { border: 1, borderColor: '#999', p: 0.5, fontSize: 12, verticalAlign: 'top' }, '& td': { overflowWrap: 'break-word' } }}>
        <thead><tr>{sheet.columns.map((column, i) => <th key={i} style={{ textAlign: side(column.kind) }}>{column.th}<br />{column.en}</th>)}</tr></thead>
        <tbody>{sheet.rows.map((row, r) => <tr key={r}>{row.map((value, i) => <td key={i} style={{ textAlign: side(sheet.columns[i]!.kind), whiteSpace: sheet.columns[i]!.kind === 'text' ? 'normal' : 'nowrap' }}>{value && sheet.columns[i]!.kind === 'money' ? amount(value) : value}</td>)}</tr>)}</tbody></Box></Box>
  </Stack>;
}
