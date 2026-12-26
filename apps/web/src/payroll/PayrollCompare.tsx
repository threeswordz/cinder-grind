import { useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { useQueries } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { amountOf, compareLabel, compareMonth, compareTemplate, comparisonCsv, decodeFile, halfText, problemText, readFile, stateText, type ErpRun } from './payroll-compare';
import { money } from './payroll-policy';
import { say, type Language } from './payroll-words';

type Head = { id: string; periodStart: string; version: number };
const row = { direction: 'row', spacing: 1, flexWrap: 'wrap', useFlexGap: true, alignItems: 'center' } as const, thb = (value: bigint) => money(amountOf(value));
const message = (error: unknown, other: string) => error instanceof Error ? error.message : other;

/** Reads ERP payroll and a file chosen here. The file is never sent, and nothing in ERP changes. */
export function PayrollCompare({ runs, root, scope, language }: { runs: Head[]; root: string; scope: readonly unknown[]; language: Language }) {
  const t = say(language), months = [...new Set(runs.map(run => run.periodStart.slice(0, 7)))].sort().reverse(), [picked, setPicked] = useState(''), month = months.includes(picked) ? picked : months[0] ?? '';
  const [text, setText] = useState(''), [loaded, setLoaded] = useState<{ month: string; text: string } | null>(null), [unreadable, setUnreadable] = useState(false);
  const heads = runs.filter(run => run.periodStart.startsWith(month) && month).sort((a, b) => a.periodStart.localeCompare(b.periodStart));
  const details = useQueries({ queries: heads.map(run => ({ queryKey: [...scope, 'compare', run.id, run.version], gcTime: 0, staleTime: 0, queryFn: () => apiRequest<{ data: { employees: ErpRun['employees'] } }>(root + '/runs/' + run.id, { cache: 'no-store' }) })) });
  if (!months.length) return <Alert severity="info">{t('There is no ERP payroll to compare yet.')}</Alert>;
  const failed = details.find(item => item.isError), ready = details.every(item => item.data && !item.isError), erp: ErpRun[] = ready ? heads.map((run, i) => ({ half: run.periodStart.slice(8, 10) === '01' ? 'FIRST' : 'SECOND', employees: details[i]!.data!.data.employees })) : [];
  const read = loaded?.month === month ? readFile(loaded.text) : null, result = read && ready && !read.problems.length ? compareMonth(erp, read.rows) : null;
  const save = (name: string, content: string) => {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' })), link = document.createElement('a');
    link.href = url; link.download = name + '-' + month + '.csv'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const open = async (file: File | undefined) => { if (!file) return; setUnreadable(false); setLoaded(null); try { setLoaded({ month, text: decodeFile(new Uint8Array(await file.arrayBuffer())) }); } catch { setUnreadable(true); } };
  return <Stack spacing={2}>
    <Alert severity="info">{t('Compare one month of ERP payroll with the payroll you use today. The file stays in this browser, and comparing changes nothing in ERP.')}</Alert>
    <TextField select label={t('Month')} value={month} slotProps={{ select: { native: true } }} sx={{ maxWidth: 240 }} onChange={event => { setPicked(event.target.value); setLoaded(null); setText(''); setUnreadable(false); }}>{months.map(item => <option key={item} value={item}>{item}</option>)}</TextField>
    {failed ? <Alert severity="error" action={<Button onClick={() => details.forEach(item => void item.refetch())}>{t('Retry')}</Button>}>{message(failed.error, t('The request could not be completed.'))}</Alert> : !ready ? <CircularProgress size={20} aria-label={t('Loading period')} /> : null}
    {erp.length === 1 ? <Alert severity="warning">{t('Only the {0} of this month has been started in ERP.', t(halfText[erp[0]!.half]).toLowerCase())}</Alert> : null}
    <Typography variant="body2">{t('Enter the net pay for every person. Fill in the other columns you want to check; empty ones are not compared. Deductions may be written with or without a minus sign.')}</Typography>
    <Stack {...row}><Button variant="outlined" disabled={!ready} onClick={() => save('Current-payroll', compareTemplate(erp, language))}>{t('1. Download the blank file')}</Button>
      <Button variant="contained" component="label" disabled={!ready}>{t('2. Load the completed file')}<input hidden type="file" accept=".csv,.tsv,.txt,text/csv" aria-label={t('2. Load the completed file')} onChange={event => { void open(event.target.files?.[0]); event.target.value = ''; }} /></Button></Stack>
    <TextField multiline minRows={2} maxRows={6} label={t('Or paste the rows from a spreadsheet, with the headings')} value={text} onChange={event => setText(event.target.value)} />
    <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={!ready || !text.trim()} onClick={() => { setUnreadable(false); setLoaded({ month, text }); }}>{t('Compare')}</Button>
    {unreadable ? <Alert severity="error">{t('The file could not be opened.')}</Alert> : null}
    {read?.problems.length ? <Alert severity="error"><Typography variant="body2" fontWeight={600}>{t('Nothing was compared. Correct these points and load it again.')}</Typography>
      {read.problems.slice(0, 20).map((item, i) => <Typography key={i} variant="body2">{item.row ? t('Row {0}', item.row) + ': ' : ''}{t(problemText[item.code])}{item.detail ? ' (' + item.detail + ')' : ''}</Typography>)}{read.problems.length > 20 ? <Typography variant="body2">{t('{0} more', read.problems.length - 20)}</Typography> : null}</Alert> : null}
    {result ? <>
      <Alert severity={result.open ? 'warning' : 'success'}>{result.same === result.rows.length ? t('Every person matches.') : t('{0} match, {1} differ with a reason, {2} still need an answer.', result.same, result.explained, result.open)}{result.open ? ' ' + t('Write each reason in the last column of your file and load it again.') : ''}</Alert>
      <Typography fontWeight={600}>{t('Total')}: {t('Current payroll')} {thb(result.otherTotal)} · ERP {thb(result.erpTotal)} · {t('ERP minus current')} {thb(result.erpTotal - result.otherTotal)}</Typography>
      <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => save('Payroll-comparison', comparisonCsv(month, result, language))}>{t('Download the result')}</Button>
      {result.rows.map((item, i) => <Card key={i} variant="outlined"><CardContent><Stack spacing={0.5}>
        <Stack {...row}><Typography fontWeight={600}>{item.employeeCode} · {item.employeeName}</Typography><Typography variant="body2">{t(halfText[item.half])}</Typography><Chip size="small" label={t(stateText[item.state])} color={item.state === 'SAME' && !item.unfinished ? 'success' : item.reason ? 'default' : 'warning'} /></Stack>
        {(item.differences.length ? item.differences : [{ key: 'NET', other: item.otherNet, erp: item.erpNet }]).map(line => <Box key={line.key}><Typography variant="body2">{t(compareLabel[line.key]!)}: {t('Current payroll')} {line.other === null ? '–' : thb(line.other)} · ERP {line.erp === null ? '–' : thb(line.erp)}{line.other !== null && line.erp !== null && line.other !== line.erp ? ' · ' + t('ERP minus current') + ' ' + thb(line.erp - line.other) : ''}</Typography></Box>)}
        {item.unfinished && item.state !== 'NOT_CALCULATED' ? <Typography variant="body2" color="error">{t('ERP still has open points')}</Typography> : null}
        {item.reason ? <Typography variant="body2">{t('Reason for difference')}: {item.reason}</Typography> : null}</Stack></CardContent></Card>)}</> : null}
  </Stack>;
}
