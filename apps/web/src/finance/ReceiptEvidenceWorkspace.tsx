import { useContext, useRef, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, CircularProgress, FormControl, FormControlLabel, FormLabel, MenuItem, Radio, RadioGroup, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { documentsApi } from '../api/documents';
import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { dateShrink, decimalInput, stepMessage, thb, wrapText, type StepUser } from './finance-step-ui';
import { requestKeys } from './payment-cheque-policy';
import { emptyDeduction, papersFor, receiptBody, receiptForm, receiptWords, type Deduction, type Method, type Missing, type PaperKind, type ReceiptAction, type ReceiptDetails, type ReceiptForm, type ReceiptWords } from './receipt-evidence-policy';
import { TaxRecordPanel, type TaxSource } from './TaxRecordPanel';

type List = { allProjects: boolean; count: number; items: Array<TaxSource & { state: string; missing: Missing[] }> };
type Receipt = { source: TaxSource; cancelled: boolean; state: 'NONE' | 'OPEN' | 'COMPLETE'; version: number; details: ReceiptDetails | null; evidence: Array<{ kind: PaperKind; documentId: string; fileName: string; current: boolean }>; missing: Missing[]; allocations: Array<{ invoice: string; amount: string }>; actions: ReceiptAction[];
  events: Array<{ id: string; action: 'SAVE' | 'COMPLETE' | 'REOPEN'; note: string | null; recordedAt: string; actor: string }> };
type Send = (action: ReceiptAction, body: Record<string, unknown>) => void;
const missingText = (t: ReceiptWords, missing: readonly Missing[]) => missing.map(key => t[key]).join(', ');

export function ReceiptEvidenceWorkspace({ user }: { user: StepUser }) {
  const locale = useContext(MonetaryLocaleContext), t = receiptWords[locale], [chosen, setChosen] = useState<TaxSource | null>(null);
  const query = useQuery({ queryKey: ['receipt-evidence', user.companyId, user.id], queryFn: () => apiRequest<{ data: List }>('/finance/receipt-evidence', { cache: 'no-store' }) });
  if (chosen) return <ReceiptPanel key={chosen.id} source={chosen} user={user} close={() => setChosen(null)} />;
  const list = query.isError ? undefined : query.data?.data;
  return <Stack spacing={2} lang={locale}><Typography variant="h5" component="h1">{t.title}</Typography><Typography variant="body2" color="text.secondary">{t.intro}</Typography>
    {query.isFetching ? <CircularProgress size={20} aria-label={t.title} /> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>{t.retry}</Button>}>{stepMessage(query.error)}</Alert> : null}
    {list && !list.allProjects ? <Alert severity="warning">{t.partial}</Alert> : null}
    {list && !list.count ? <Alert severity="success">{t.none}</Alert> : null}
    {list && list.count > list.items.length ? <Typography variant="body2">{t.more} ({list.count})</Typography> : null}
    {list?.items.map(row => <Card key={row.id} variant="outlined"><CardContent sx={{ overflowWrap: 'anywhere' }}><Typography fontWeight={600}>{row.date} · {row.party} · {thb(row.amount)}</Typography><Typography variant="body2" color="text.secondary">{row.number} · {row.projectCode}</Typography>
      {row.missing.length ? <Typography variant="body2">{t.missing}: {missingText(t, row.missing)}</Typography> : <Typography variant="body2">{t.nothingMissing}</Typography>}<Button size="small" aria-label={t.open + ' ' + row.number} onClick={() => setChosen(row)}>{t.open}</Button></CardContent></Card>)}
  </Stack>;
}

function ReceiptPanel({ source, user, close }: { source: TaxSource; user: StepUser; close: () => void }) {
  const locale = useContext(MonetaryLocaleContext), t = receiptWords[locale], client = useQueryClient(), path = '/finance/receipt-evidence/' + source.id, queryKey = ['receipt-evidence', user.companyId, user.id, source.id], [tax, setTax] = useState(false);
  const keyFor = useRef(requestKeys(() => crypto.randomUUID())), query = useQuery({ queryKey, queryFn: () => apiRequest<{ data: Receipt }>(path, { cache: 'no-store' }) });
  const send = useMutation({ mutationFn: ({ action, body }: { action: ReceiptAction; body: Record<string, unknown> }) => apiRequest(path + '/' + action, { method: 'POST', body: JSON.stringify({ ...body, requestKey: keyFor.current(path + '/' + action, body) }) }), onSettled: () => client.invalidateQueries({ queryKey: ['receipt-evidence'] }) });
  const taxPanel = tax ? <TaxRecordPanel kind="wht-received" source={source} month={source.date.slice(0, 7)} user={user} close={() => { setTax(false); void client.invalidateQueries({ queryKey: ['receipt-evidence'] }); }} /> : null;
  const receipt = query.isError ? undefined : query.data?.data, busy = send.isPending || query.isFetching;
  // Hidden, not removed, so what was typed is still there after the tax record is closed.
  return <>{taxPanel}<Stack spacing={2} lang={locale} sx={{ display: tax ? 'none' : 'flex' }}><Button sx={{ alignSelf: 'flex-start' }} onClick={close}>{t.back}</Button><Typography variant="h5" component="h1">{source.party} · {thb(source.amount)}</Typography><Typography sx={{ overflowWrap: 'anywhere' }}>{source.number}{source.reference ? ' / ' + source.reference : ''} · {source.date} · {source.projectCode}</Typography>
    {query.isPending ? <CircularProgress size={20} aria-label={t.title} /> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>{t.retry}</Button>}>{stepMessage(query.error)}</Alert> : null}
    {send.isError ? <Alert severity="error">{stepMessage(send.error)} {t.uncertain}</Alert> : null}
    {receipt ? <>
      {receipt.cancelled ? <Alert severity="warning">{t.cancelled}</Alert> : receipt.missing.length ? <Alert severity="info">{t.missing}: {missingText(t, receipt.missing)}</Alert> : receipt.state === 'COMPLETE' ? <Chip color="success" label={t.COMPLETE} sx={{ alignSelf: 'flex-start' }} /> : <Alert severity="success">{t.nothingMissing}</Alert>}
      {receipt.allocations.length ? <Typography variant="body2">{t.matched}: {receipt.allocations.map(row => row.invoice + ' ' + thb(row.amount)).join(', ')}</Typography> : null}
      <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setTax(true)}>{t.tax}</Button>
      {receipt.actions.includes('save') ? <Editor key={receipt.version} t={t} receipt={receipt} user={user} busy={busy} send={(action, body) => send.mutate({ action, body })} /> : <Kept t={t} receipt={receipt} />}
      {receipt.actions.includes('reopen') ? <Reopen t={t} version={receipt.version} busy={busy} send={(action, body) => send.mutate({ action, body })} /> : null}
      {receipt.events.length ? <><Typography variant="h6" component="h2">{t.history}</Typography>{receipt.events.map(event => <Typography key={event.id} variant="body2" sx={{ overflowWrap: 'anywhere' }}>{t[event.action]} {new Date(event.recordedAt).toLocaleString()} · {event.actor}{event.note ? ' · ' + event.note : ''}</Typography>)}</> : null}</> : null}
  </Stack></>;
}

function Kept({ t, receipt }: { t: ReceiptWords; receipt: Receipt }) {
  const { details } = receipt, line = (label: string, value: string | null) => value ? <Typography variant="body2">{label}: {value}</Typography> : null;
  return details ? <Card variant="outlined"><CardContent sx={{ overflowWrap: 'anywhere' }}>{line(t.method, details.method && t[details.method])}{line(t.chequeNumber, details.chequeNumber)}{line(t.chequeClearedOn, details.chequeClearedOn)}{line(t.receiptNumber, details.receiptNumber)}{line(t.receiptDate, details.receiptDate)}
    {details.deductions?.map((row, i) => <Typography key={i} variant="body2">{row.kind === 'RETENTION' ? t.RETENTION : t.deductionOther}: {thb(row.amount)} · {row.reason}</Typography>)}{receipt.evidence.map(row => <Typography key={row.kind} variant="body2" color="text.secondary">{t[row.kind]}: {row.fileName}{row.current ? '' : ' · ' + t.notCurrent}</Typography>)}</CardContent></Card> : null;
}
function Reopen({ t, version, busy, send }: { t: ReceiptWords; version: number; busy: boolean; send: Send }) {
  const [note, setNote] = useState('');
  return <Stack spacing={1}><TextField multiline required label={t.note} value={note} disabled={busy} slotProps={{ htmlInput: { maxLength: 5000 } }} onChange={event => setNote(event.target.value)} /><Button variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={busy || !note.trim()} onClick={() => send('reopen', { expectedVersion: version, note: note.trim() })}>{t.reopen}</Button></Stack>;
}

function Editor({ t, receipt, user, busy, send }: { t: ReceiptWords; receipt: Receipt; user: StepUser; busy: boolean; send: Send }) {
  const [form, setForm] = useState<ReceiptForm>(() => receiptForm(receipt.details, receipt.evidence)), set = (change: Partial<ReceiptForm>) => setForm(old => ({ ...old, ...change })), body = receiptBody(form, receipt.version);
  const setRow = (index: number, change: Partial<Deduction>) => set({ deductions: form.deductions.map((row, i) => i === index ? { ...row, ...change } : row) });
  const field = (label: string, key: 'receiptNumber' | 'chequeNumber' | 'receiptDate' | 'chequeClearedOn', date = false) => <TextField label={label} value={form[key]} disabled={busy} {...(date ? { type: 'date', slotProps: dateShrink } : { slotProps: { htmlInput: { maxLength: 100 } } })} onChange={event => set({ [key]: event.target.value })} />;
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <TextField select label={t.method} value={form.method} disabled={busy} onChange={event => set({ method: event.target.value as Method })}>{(['TRANSFER', 'CHEQUE', 'OTHER'] as const).map(name => <MenuItem key={name} value={name}>{t[name]}</MenuItem>)}</TextField>
    {form.method === 'CHEQUE' ? <>{field(t.chequeNumber, 'chequeNumber')}{field(t.chequeClearedOn, 'chequeClearedOn', true)}</> : null}
    {field(t.receiptNumber, 'receiptNumber')}{field(t.receiptDate, 'receiptDate', true)}
    <FormControl disabled={busy}><FormLabel id="deducted">{t.deducted}</FormLabel><RadioGroup row aria-labelledby="deducted" value={form.deducted} onChange={event => set({ deducted: event.target.value as 'yes' | 'no' })}><FormControlLabel value="yes" control={<Radio />} label={t.yes} /><FormControlLabel value="no" control={<Radio />} label={t.no} /></RadioGroup></FormControl>
    {form.deducted === 'yes' ? <>{form.deductions.map((row, i) => <Stack key={i} spacing={1} role="group" aria-label={t.kind + ' ' + (i + 1)}><TextField select label={t.kind} value={row.kind} disabled={busy} onChange={event => setRow(i, { kind: event.target.value as Deduction['kind'] })}><MenuItem value="RETENTION">{t.RETENTION}</MenuItem><MenuItem value="OTHER">{t.deductionOther}</MenuItem></TextField>
      <TextField required label={t.amount} value={row.amount} disabled={busy} slotProps={decimalInput} onChange={event => setRow(i, { amount: event.target.value })} /><TextField required multiline label={t.reason} value={row.reason} disabled={busy} slotProps={{ htmlInput: { maxLength: 500 } }} onChange={event => setRow(i, { reason: event.target.value })} />
      {form.deductions.length > 1 ? <Button disabled={busy} onClick={() => set({ deductions: form.deductions.filter((_, index) => index !== i) })}>{t.drop}</Button> : null}</Stack>)}
      <Button sx={{ alignSelf: 'flex-start' }} disabled={busy || form.deductions.length >= 10} onClick={() => set({ deductions: [...form.deductions, emptyDeduction] })}>{t.add}</Button></> : null}
    <Papers t={t} source={receipt.source} user={user} busy={busy} form={form} choose={(kind, id) => setForm(old => ({ ...old, files: { ...old.files, [kind]: id } }))} />
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap><Button variant="contained" disabled={busy || !body} onClick={() => body && send('complete', body)}>{t.complete}</Button><Button variant="outlined" disabled={busy || !body} onClick={() => body && send('save', body)}>{t.save}</Button></Stack>
  </Stack></CardContent></Card>;
}

/** Papers stay on the receipt itself, so only people who may open that record can open them. */
function Papers({ t, source, user, busy, form, choose }: { t: ReceiptWords; source: TaxSource; user: StepUser; busy: boolean; form: ReceiptForm; choose: (kind: PaperKind, id: string) => void }) {
  const client = useQueryClient(), [type, setType] = useState(''), may = (code: string) => user.permissions.includes('documents.document.' + code), canUpload = may('view') && may('upload') && may('link'), queryKey = ['documents', 'target', source.projectId, 'PAYMENT', source.id];
  const files = useQuery({ queryKey, enabled: may('view'), queryFn: () => documentsApi.targetDocuments(source.projectId, 'PAYMENT', source.id) }), types = useQuery({ queryKey: ['documents', 'type-options'], enabled: canUpload, queryFn: documentsApi.typeOptions });
  const upload = useMutation({ mutationFn: (file: File) => documentsApi.uploadTargetDocument(source.projectId, 'PAYMENT', source.id, type, file), onSettled: () => client.invalidateQueries({ queryKey }) }), rows = files.data?.data.filter(file => file.isActive) ?? [];
  if (!may('view')) return <Alert severity="warning">{t.noAccess}</Alert>;
  return <>{papersFor(form).map(kind => <TextField key={kind} select label={t[kind]} value={rows.some(file => file.id === form.files[kind]) ? form.files[kind] : ''} disabled={busy || !rows.length} error={files.isError} helperText={files.isError ? stepMessage(files.error) : rows.length ? '' : t.noFile} onChange={event => choose(kind, event.target.value)}>
    <MenuItem value="">{t.noFile}</MenuItem>{rows.map(file => <MenuItem key={file.id} value={file.id} sx={wrapText}>{file.fileName}</MenuItem>)}</TextField>)}
    {canUpload ? <Stack direction="row" spacing={1}><TextField select size="small" label={t.fileType} value={type} disabled={busy || upload.isPending} sx={{ flex: 1 }} onChange={event => setType(event.target.value)}>{(types.data?.data ?? []).map(row => <MenuItem key={row.id} value={row.id}>{row.documentTypeName}</MenuItem>)}</TextField>
      <Button component="label" disabled={busy || upload.isPending || !type}>{t.upload}<input hidden type="file" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) upload.mutate(file); }} /></Button></Stack> : null}
    {upload.isError ? <Alert severity="error">{stepMessage(upload.error)}</Alert> : null}</>;
}
