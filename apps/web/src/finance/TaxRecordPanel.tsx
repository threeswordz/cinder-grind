import { useContext, useRef, useState } from 'react';
import { Alert, Button, Card, CardContent, CircularProgress, FormControlLabel, MenuItem, Radio, RadioGroup, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { documentsApi } from '../api/documents';
import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { dateShrink, decimalInput, stepMessage, thb, wrapText, type StepUser } from './finance-step-ui';
import { requestKeys } from './payment-cheque-policy';
import { emptyLine, formOf, forms, isVat, lineTotals, taxBody, taxFile, taxTarget, taxWords, vatDifference, type TaxAction, type TaxDetails, type TaxForm, type TaxKind, type TaxLine, type TaxWords } from './tax-record-policy';
import { WithholdingCertificate } from './WithholdingCertificate';

export type TaxSource = { id: string; projectId: string; projectCode: string; number: string; reference: string | null; date: string; amount: string; party: string; partyTaxId: string | null; partyAddress: string | null };
export type TaxRecord = { source: TaxSource; company: { name: string; taxId: string | null; address: string | null }; state: 'NONE' | 'RECORDED' | 'REMOVED'; version: number; details: TaxDetails | null; actions: TaxAction[];
  events: Array<{ id: string; action: 'RECORD' | 'CORRECT' | 'REMOVE'; note: string | null; details: TaxDetails | null; recordedAt: string; actor: { displayName: string }; evidence: Array<{ kind: string; documentId: string; fileName: string }> }> };

export function TaxRecordPanel({ kind, source, month, user, close }: { kind: TaxKind; source: TaxSource; month: string; user: StepUser; close: () => void }) {
  const locale = useContext(MonetaryLocaleContext), t = taxWords[locale], client = useQueryClient(), path = '/finance/tax-records/' + kind + '/' + source.id, queryKey = ['tax-record', user.companyId, user.id, kind, source.id];
  const keyFor = useRef(requestKeys(() => crypto.randomUUID())), [printing, setPrinting] = useState(false), query = useQuery({ queryKey, queryFn: () => apiRequest<{ data: TaxRecord }>(path, { cache: 'no-store' }) });
  const send = useMutation({ mutationFn: ({ action, body }: { action: TaxAction; body: Record<string, unknown> }) => apiRequest(path + '/' + action, { method: 'POST', body: JSON.stringify({ ...body, requestKey: keyFor.current(path + '/' + action, body) }) }),
    onSettled: () => Promise.all([client.invalidateQueries({ queryKey }), client.invalidateQueries({ queryKey: ['tax-report'] })]) });
  const record = query.isError ? undefined : query.data?.data, back = <Button sx={{ alignSelf: 'flex-start' }} onClick={close}>{t.back}</Button>;
  if (record && printing && record.details?.applies) return <WithholdingCertificate record={record} details={record.details} t={t} close={() => setPrinting(false)} />;
  return <Stack spacing={2} lang={locale}>{back}<Typography variant="h5" component="h1">{t[kind]}</Typography>
    <Typography sx={{ overflowWrap: 'anywhere' }}>{t.source}: {source.number}{source.reference ? ' / ' + source.reference : ''} · {source.date} · {source.party} · {thb(source.amount)}</Typography>
    {query.isPending ? <CircularProgress size={20} aria-label={t[kind]} /> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>{t.retry}</Button>}>{stepMessage(query.error)}</Alert> : null}
    {send.isError ? <Alert severity="error">{stepMessage(send.error)} {t.uncertain}</Alert> : null}
    {record ? <>
      {record.details ? <Details t={t} details={record.details} /> : null}
      {kind === 'wht-paid' && record.details?.applies ? <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setPrinting(true)}>{t.print}</Button> : null}
      {record.actions.length ? <Editor key={record.version} t={t} kind={kind} record={record} month={month} user={user} busy={send.isPending || query.isFetching} send={(action, body) => send.mutate({ action, body })} /> : null}
      {record.events.length ? <><Typography variant="h6" component="h2">{t.history}</Typography>{record.events.map(event => <Stack key={event.id} sx={{ overflowWrap: 'anywhere' }}>
        <Typography variant="body2">{t[event.action]} {new Date(event.recordedAt).toLocaleString()} · {event.actor.displayName}{event.note ? ' · ' + event.note : ''}</Typography>
        <Typography variant="body2" color="text.secondary">{!event.details ? '' : event.details.applies ? [event.details.documentNumber, event.details.reportMonth, thb(event.details.base), thb(event.details.tax)].join(' · ') : t.no}{event.evidence.map(file => ' · ' + file.fileName)}</Typography></Stack>)}</> : null}</> : null}
  </Stack>;
}

function Details({ t, details }: { t: TaxWords; details: TaxDetails }) {
  if (!details.applies) return <Alert severity="info">{t.no}</Alert>;
  return <Card variant="outlined"><CardContent sx={{ overflowWrap: 'anywhere' }}><Typography fontWeight={600}>{details.documentNumber} · {details.documentDate}{details.form ? ' · ' + details.form : ''}</Typography><Typography variant="body2">{t.reportMonth}: {details.reportMonth}</Typography>
    {details.lines.map((line, i) => <Typography key={i} variant="body2">{line.incomeType}: {thb(line.base)} · {t.tax} {thb(line.tax)}</Typography>)}
    <Typography variant="body2">{t.base} {thb(details.base)} · {t.tax} {thb(details.tax)}{details.untaxed && details.untaxed !== '0.00' ? ' · ' + t.untaxed + ' ' + thb(details.untaxed) : ''}</Typography></CardContent></Card>;
}

function Editor({ t, kind, record, month, user, busy, send }: { t: TaxWords; kind: TaxKind; record: TaxRecord; month: string; user: StepUser; busy: boolean; send: (action: TaxAction, body: Record<string, unknown>) => void }) {
  const first = record.actions.length === 1 && record.actions[0] === 'record', [action, setAction] = useState<TaxAction | ''>(first ? 'record' : '');
  const [form, setForm] = useState<TaxForm>(() => ({ ...formOf(record.details, record.events.at(-1)?.evidence[0]?.documentId), ...(record.details?.applies ? {} : { documentDate: record.source.date, reportMonth: record.source.date.slice(0, 7) || month }) }));
  const set = (change: Partial<TaxForm>) => setForm(old => ({ ...old, ...change })), setLine = (index: number, change: Partial<TaxLine>) => set({ lines: form.lines.map((line, i) => i === index ? { ...line, ...change } : line) });
  const body = action ? taxBody(kind, action, form, record.version, record.source.amount) : null, gap = isVat(kind) ? vatDifference(form, record.source.amount) : null, totals = lineTotals(form.lines), editing = action !== '' && action !== 'remove';
  const amount = (label: string, value: string, change: (value: string) => void) => <TextField required label={label} value={value} disabled={busy} slotProps={decimalInput} onChange={event => change(event.target.value)} />;
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    {first ? null : <TextField select label={t.change} value={action} disabled={busy} onChange={event => setAction(event.target.value as TaxAction)}>{record.actions.map(name => <MenuItem key={name} value={name}>{name === 'correct' ? t.fix : t[name]}</MenuItem>)}</TextField>}
    {editing ? <RadioGroup row aria-label={t.change} value={form.applies ? 'yes' : 'no'} onChange={event => set({ applies: event.target.value === 'yes' })}><FormControlLabel value="yes" disabled={busy} control={<Radio />} label={t.yes} /><FormControlLabel value="no" disabled={busy} control={<Radio />} label={t.no} /></RadioGroup> : null}
    {editing && form.applies ? <>
      <TextField required label={t.number} value={form.documentNumber} disabled={busy} slotProps={{ htmlInput: { maxLength: 100 } }} onChange={event => set({ documentNumber: event.target.value })} />
      <TextField required type="date" label={t.date} value={form.documentDate} disabled={busy} slotProps={dateShrink} onChange={event => set({ documentDate: event.target.value })} />
      <TextField required type="month" label={t.reportMonth} value={form.reportMonth} disabled={busy} slotProps={dateShrink} onChange={event => set({ reportMonth: event.target.value })} />
      {isVat(kind) ? <>{amount(t.base, form.base, base => set({ base }))}{amount(t.tax, form.tax, tax => set({ tax }))}{amount(t.untaxed, form.untaxed, untaxed => set({ untaxed }))}{gap ? <Alert severity="warning">{t.gap}: {gap} THB</Alert> : null}</> : <>
        {kind === 'wht-paid' ? <TextField select required label={t.form} value={form.form} disabled={busy} onChange={event => set({ form: event.target.value })}>{forms.map(item => <MenuItem key={item} value={item}>{item}</MenuItem>)}</TextField> : null}
        {form.lines.map((line, i) => <Stack key={i} spacing={1} role="group" aria-label={t.incomeType + ' ' + (i + 1)}><TextField required label={t.incomeType} value={line.incomeType} disabled={busy} slotProps={{ htmlInput: { maxLength: 200 } }} onChange={event => setLine(i, { incomeType: event.target.value })} />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>{amount(t.base, line.base, base => setLine(i, { base }))}{amount(t.tax, line.tax, tax => setLine(i, { tax }))}{form.lines.length > 1 ? <Button disabled={busy} onClick={() => set({ lines: form.lines.filter((_, index) => index !== i) })}>{t.dropLine}</Button> : null}</Stack></Stack>)}
        <Button sx={{ alignSelf: 'flex-start' }} disabled={busy || form.lines.length >= 10} onClick={() => set({ lines: [...form.lines, emptyLine] })}>{t.addLine}</Button><Typography variant="body2">{t.base} {thb(totals.base)} · {t.tax} {thb(totals.tax)}</Typography></>}
      <Paper t={t} kind={kind} source={record.source} user={user} busy={busy} value={form.documentId} choose={documentId => set({ documentId })} />
    </> : null}
    {action ? <><TextField multiline required={action !== 'record' || !form.applies} label={action !== 'record' || !form.applies ? t.note : t.optionalNote} value={form.note} disabled={busy} slotProps={{ htmlInput: { maxLength: 5000 } }} onChange={event => set({ note: event.target.value })} />
      <Button variant="contained" color={action === 'remove' ? 'error' : 'primary'} disabled={busy || !body} onClick={() => { if (body) send(action, body); }}>{t[action]}</Button></> : null}
  </Stack></CardContent></Card>;
}

/** Papers stay on the invoice or payment itself, so only people who may open that record can open them. */
function Paper({ t, kind, source, user, busy, value, choose }: { t: TaxWords; kind: TaxKind; source: TaxSource; user: StepUser; busy: boolean; value: string; choose: (id: string) => void }) {
  const client = useQueryClient(), [type, setType] = useState(''), may = (code: string) => user.permissions.includes('documents.document.' + code), canUpload = may('view') && may('upload') && may('link'), target = taxTarget[kind], queryKey = ['documents', 'target', source.projectId, target, source.id];
  const files = useQuery({ queryKey, enabled: may('view'), queryFn: () => documentsApi.targetDocuments(source.projectId, target, source.id) }), types = useQuery({ queryKey: ['documents', 'type-options'], enabled: canUpload, queryFn: documentsApi.typeOptions });
  const upload = useMutation({ mutationFn: (file: File) => documentsApi.uploadTargetDocument(source.projectId, target, source.id, type, file), onSuccess: async result => { await client.invalidateQueries({ queryKey }); choose(result.data.id); } });
  const rows = files.data?.data.filter(file => file.isActive) ?? [], { kind: name, required } = taxFile[kind];
  if (!may('view')) return <Alert severity="warning">{t.noAccess}</Alert>;
  return <Stack spacing={1}><TextField select required={required} label={t[name]} value={rows.some(file => file.id === value) ? value : ''} disabled={busy || !rows.length} error={files.isError} helperText={files.isError ? stepMessage(files.error) : rows.length ? '' : t.noFile} onChange={event => choose(event.target.value)}>
    {required ? null : <MenuItem value="">{t.noFile}</MenuItem>}{rows.map(file => <MenuItem key={file.id} value={file.id} sx={wrapText}>{file.fileName}</MenuItem>)}</TextField>
    {canUpload ? <Stack direction="row" spacing={1}><TextField select size="small" label={t.fileType} value={type} disabled={busy || upload.isPending} sx={{ flex: 1 }} onChange={event => setType(event.target.value)}>{(types.data?.data ?? []).map(row => <MenuItem key={row.id} value={row.id}>{row.documentTypeName}</MenuItem>)}</TextField>
      <Button component="label" variant="outlined" disabled={busy || !type || upload.isPending}>{t.upload}<input hidden type="file" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) upload.mutate(file); }} /></Button></Stack> : null}
    {upload.isError ? <Alert severity="error">{stepMessage(upload.error)}</Alert> : null}</Stack>;
}
