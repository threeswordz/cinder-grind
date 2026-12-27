import { useContext, useRef, useState } from 'react';
import { Alert, Button, Chip, CircularProgress, Divider, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { documentsApi } from '../api/documents';
import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { dateShrink, stepMessage, thb, wrapText } from './finance-step-ui';
import { requestKeys } from './payment-cheque-policy';
import { emptyProofForm, proofBody, proofFiles, proofWords, type ProofAction, type ProofForm } from './payment-proof-policy';

type Proof = { version: number; state: 'NONE' | 'SENT' | 'COMPLETED' | 'FAILED'; amount: string; payee: string | null; actions: ProofAction[];
  events: Array<{ id: string; action: 'SEND' | 'CASH' | 'CONFIRM' | 'FAIL'; note: string | null; date: string | null; reference: string | null; recipientName: string | null; recordedAt: string; actor: { displayName: string }; evidence: Array<{ kind: string; fileName: string }> }> };
type Props = { paymentId: string; projectId: string; permissions: string[]; onPaymentChanged: () => Promise<unknown> };

export function PaymentProofPanel({ paymentId, projectId, permissions, onPaymentChanged }: Props) {
  const locale = useContext(MonetaryLocaleContext), t = proofWords[locale], client = useQueryClient(), path = '/finance/payments/' + paymentId + '/proof', queryKey = ['finance', 'payment-proof', paymentId];
  const keyFor = useRef(requestKeys(() => crypto.randomUUID())), [action, setAction] = useState<ProofAction | ''>(''), [form, setForm] = useState<ProofForm>(emptyProofForm), set = (change: Partial<ProofForm>) => setForm(old => ({ ...old, ...change }));
  const query = useQuery({ queryKey, queryFn: () => apiRequest<{ data: Proof }>(path, { cache: 'no-store' }) }), canReadFiles = permissions.includes('documents.document.view');
  const files = useQuery({ queryKey: ['documents', 'target', projectId, 'PAYMENT', paymentId, 'proof-evidence'], enabled: canReadFiles && action !== '', queryFn: () => documentsApi.targetDocuments(projectId, 'PAYMENT', paymentId) });
  const send = useMutation({ mutationFn: ({ to, body }: { to: string; body: Record<string, unknown> }) => apiRequest(to, { method: 'POST', body: JSON.stringify({ ...body, requestKey: keyFor.current(to, body) }) }),
    onSuccess: () => { setAction(''); setForm(emptyProofForm); }, onSettled: () => Promise.all([client.invalidateQueries({ queryKey }), client.invalidateQueries({ queryKey: ['finance', 'payment-cheques', paymentId] }), onPaymentChanged()]) });
  if (query.isPending) return <CircularProgress size={20} aria-label={t.title} />;
  if (query.isError) return <Alert severity="error" action={<Button onClick={() => void query.refetch()}>{t.retry}</Button>}>{stepMessage(query.error)}</Alert>;
  const proof = query.data.data, busy = send.isPending || query.isFetching, chosen = action && proof.actions.includes(action) ? action : '', body = chosen ? proofBody(chosen, form, proof.version) : null, rows = files.data?.data.filter(file => file.isActive) ?? [];
  return <Stack spacing={2} component="section" aria-label={t.title} lang={locale}>
    <Divider /><Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography variant="subtitle1">{t.title}</Typography>
      {proof.state === 'NONE' ? null : <Chip size="small" label={t[proof.state]} color={proof.state === 'COMPLETED' ? 'success' : proof.state === 'FAILED' ? 'warning' : 'info'} />}</Stack>
    {proof.state === 'NONE' ? <Typography color="text.secondary">{t.none}</Typography> : null}
    {proof.events.map(event => <Stack key={event.id} sx={{ overflowWrap: 'anywhere' }}>
      <Typography variant="body2">{[t[event.action], event.date, event.reference, event.recipientName, event.note].filter(Boolean).join(' · ')}</Typography>
      {event.evidence.map(file => <Typography key={file.kind} variant="body2" color="text.secondary">{t[file.kind as keyof typeof t] ?? file.kind}: {file.fileName}</Typography>)}
      <Typography variant="caption" color="text.secondary">{new Date(event.recordedAt).toLocaleString()} · {event.actor.displayName}</Typography></Stack>)}
    {proof.actions.length ? <TextField select label={t.nextStep} value={chosen} disabled={busy} onChange={event => { setAction(event.target.value as ProofAction); setForm(emptyProofForm); send.reset(); }}>{proof.actions.map(name => <MenuItem key={name} value={name}>{t[name]}</MenuItem>)}</TextField> : null}
    {chosen ? <>
      {chosen === 'fail' ? <Alert severity="warning">{t.failWarning}</Alert> : null}
      {!canReadFiles ? <Alert severity="warning">{t.noAccess}</Alert> : files.isError ? <Alert severity="error" action={<Button onClick={() => void files.refetch()}>{t.retry}</Button>}>{stepMessage(files.error)}</Alert> : files.isSuccess && !rows.length ? <Alert severity="info">{t.upload}</Alert> : null}
      {proofFiles[chosen].map(kind => <TextField key={kind} select required label={t[kind]} disabled={busy || !rows.length} value={rows.some(file => file.id === form.files[kind]) ? form.files[kind] : ''} onChange={event => set({ files: { ...form.files, [kind]: event.target.value } })}>
        {rows.map(file => <MenuItem key={file.id} value={file.id} sx={wrapText}>{file.fileName}</MenuItem>)}</TextField>)}
      {chosen === 'fail' ? null : <TextField required type="date" label={chosen === 'send' ? t.sendDate : chosen === 'cash' ? t.cashDate : t.confirmDate} value={form.date} disabled={busy} slotProps={dateShrink} onChange={event => set({ date: event.target.value })} />}
      {chosen === 'send' ? <TextField required label={t.reference} value={form.reference} disabled={busy} slotProps={{ htmlInput: { maxLength: 200 } }} onChange={event => set({ reference: event.target.value })} /> : null}
      {chosen === 'cash' ? <TextField required label={t.recipientName} value={form.recipientName} disabled={busy} slotProps={{ htmlInput: { maxLength: 200 } }} onChange={event => set({ recipientName: event.target.value })} /> : null}
      <TextField required={chosen === 'cash' || chosen === 'fail'} multiline label={chosen === 'cash' ? t.cashNote : chosen === 'fail' ? t.failNote : t.note} value={form.note} disabled={busy} slotProps={{ htmlInput: { maxLength: 5000 } }} onChange={event => set({ note: event.target.value })} />
      <Button variant="contained" color={chosen === 'fail' ? 'error' : 'primary'} disabled={busy || !body} onClick={() => { if (body && window.confirm(t[chosen] + ' · ' + (proof.payee ?? '') + ' · ' + thb(proof.amount) + '?')) send.mutate({ to: path + '/' + chosen, body }); }}>{t[chosen]}</Button></> : null}
    {send.isError ? <Alert severity="error">{stepMessage(send.error)} {t.uncertain}</Alert> : null}
  </Stack>;
}
