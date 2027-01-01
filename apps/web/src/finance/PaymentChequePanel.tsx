import { useRef, useState } from 'react';
import { Alert, Button, Chip, CircularProgress, Divider, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ApiError, apiRequest } from '../api/client';
import { documentsApi } from '../api/documents';
import { actionEvidence, availableChequeActions, chequeActionBody, chequeActionLabel, chequeStateLabel, evidenceLabel, requestKeys,
  type ChequeAction, type ChequeForm, type ChequeState } from './payment-cheque-policy';

type Cheque = {
  id: string; paymentId: string; bankName: string; accountNumber: string; chequeNumber: string; chequeDate: string; payeeName: string;
  amount: string; currencyCode: string; state: ChequeState; version: number; recipientName: string | null; deliveredOn: string | null;
  clearedOn: string | null; closeReason: string | null; replaces: { chequeNumber: string } | null; replacedBy: Array<{ chequeNumber: string }>;
  events: Array<{ id: string; version: number; state: ChequeState; note: string | null; recordedAt: string; actor: { displayName: string } }>;
};
type Reissuable = { id: string; chequeNumber: string; bankName: string; amount: string; state: ChequeState };
type Data = { data: { cheques: Cheque[]; reissuable: Reissuable[] } };
type Props = { paymentId: string; projectId: string; approved: boolean; permissions: string[]; onPaymentChanged: () => Promise<unknown> };

const emptyForm: ChequeForm = { evidence: {}, reason: '', recipientName: '', date: '' };
const emptyDraft = { bankName: '', accountNumber: '', chequeNumber: '', chequeDate: '', replacesChequeId: '' };
const message = (error: unknown) => error instanceof ApiError || error instanceof Error ? error.message : 'The request could not be completed.';
const dateLabel = { shrink: true };

export function PaymentChequePanel({ paymentId, projectId, approved, permissions, onPaymentChanged }: Props) {
  const client = useQueryClient(), path = '/finance/payments/' + paymentId + '/cheques', queryKey = ['finance', 'payment-cheques', paymentId];
  const keyFor = useRef(requestKeys(() => crypto.randomUUID()));
  const [draft, setDraft] = useState(emptyDraft), [form, setForm] = useState(emptyForm), [action, setAction] = useState<ChequeAction | ''>('');
  const query = useQuery({ queryKey, queryFn: () => apiRequest<Data>(path, { cache: 'no-store' }) });
  const canReadFiles = permissions.includes('documents.document.view');
  const files = useQuery({ queryKey: ['documents', 'target', projectId, 'PAYMENT', paymentId, 'cheque-evidence'], enabled: canReadFiles && action !== '' && action !== 'sign',
    queryFn: () => documentsApi.targetDocuments(projectId, 'PAYMENT', paymentId) });
  const send = useMutation({
    mutationFn: ({ to, body }: { to: string; body: Record<string, unknown> }) => apiRequest<{ data: Cheque }>(to, {
      method: 'POST', body: JSON.stringify({ ...body, requestKey: keyFor.current(to, body) }) }),
    onSuccess: () => { setDraft(emptyDraft); setForm(emptyForm); setAction(''); },
    onSettled: () => Promise.all([client.invalidateQueries({ queryKey }), onPaymentChanged()]),
  });
  if (query.isPending) return <CircularProgress size={20} aria-label="Loading cheques" />;
  if (query.isError) return <Alert severity="error" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>{message(query.error)}</Alert>;

  const { cheques, reissuable } = query.data.data, live = cheques.find(c => !['RETURNED', 'CANCELLED'].includes(c.state));
  const actions = live ? availableChequeActions(live.state, permissions) : [];
  const chosen = action && actions.includes(action) ? action : '', busy = send.isPending || query.isFetching;
  const body = live && chosen ? chequeActionBody(chosen, live.version, form) : null;
  const canPrepare = !live && approved && permissions.includes('finance.cheque.track');
  const draftReady = !!(draft.bankName.trim() && draft.accountNumber.trim() && /^\d+$/.test(draft.chequeNumber.trim()) && draft.chequeDate);
  const rows = files.data?.data.filter(file => file.isActive) ?? [];

  return <Stack spacing={2} component="section" aria-label="Cheque">
    <Divider />
    <Typography variant="subtitle1">Cheque</Typography>
    {!cheques.length && !canPrepare ? <Typography color="text.secondary">No cheque is recorded for this payment.</Typography> : null}
    {cheques.map(cheque => <Stack key={cheque.id} spacing={0.5}>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        <Typography fontWeight={600}>No. {cheque.chequeNumber}</Typography>
        <Chip size="small" label={chequeStateLabel[cheque.state]} color={cheque.state === 'CLEARED' ? 'success' : ['RETURNED', 'CANCELLED'].includes(cheque.state) ? 'warning' : 'default'} />
        <Typography>{cheque.currencyCode} {cheque.amount}</Typography>
      </Stack>
      <Typography variant="body2">{cheque.bankName} · account {cheque.accountNumber} · dated {cheque.chequeDate.slice(0, 10)} · payee {cheque.payeeName}</Typography>
      {cheque.deliveredOn ? <Typography variant="body2">Delivered {cheque.deliveredOn.slice(0, 10)} to {cheque.recipientName}{cheque.clearedOn ? ' · cleared ' + cheque.clearedOn.slice(0, 10) : ''}</Typography> : null}
      {cheque.closeReason ? <Typography variant="body2">Reason: {cheque.closeReason}</Typography> : null}
      {cheque.replaces ? <Typography variant="body2">Replaces cheque {cheque.replaces.chequeNumber}</Typography> : null}
      {cheque.replacedBy[0] ? <Typography variant="body2">Replaced by cheque {cheque.replacedBy[0].chequeNumber}</Typography> : null}
      {cheque.events.map(event => <Typography key={event.id} variant="caption" color="text.secondary">
        {new Date(event.recordedAt).toLocaleString()} · {chequeStateLabel[event.state]} · {event.actor.displayName}
      </Typography>)}
    </Stack>)}

    {live && actions.length ? <Stack spacing={2}>
      <TextField select label="Next cheque step" value={chosen} disabled={busy}
        onChange={event => { setAction(event.target.value as ChequeAction); setForm(emptyForm); send.reset(); }}>
        {actions.map(name => <MenuItem key={name} value={name}>{chequeActionLabel[name]}</MenuItem>)}
      </TextField>
      {chosen && actionEvidence[chosen].length ? <>
        {!canReadFiles ? <Alert severity="warning">You need document access to attach the required evidence.</Alert>
          : files.isError ? <Alert severity="error" action={<Button onClick={() => void files.refetch()}>Retry</Button>}>{message(files.error)}</Alert>
          : files.isSuccess && !rows.length ? <Alert severity="info">Upload the evidence under payment documents first.</Alert> : null}
        {actionEvidence[chosen].map(kind => <TextField key={kind} select required label={evidenceLabel[kind]} disabled={busy || !rows.length}
          value={rows.some(file => file.id === form.evidence[kind]) ? form.evidence[kind] : ''}
          onChange={event => setForm(old => ({ ...old, evidence: { ...old.evidence, [kind]: event.target.value } }))}>
          {rows.map(file => <MenuItem key={file.id} value={file.id}>{file.fileName}</MenuItem>)}
        </TextField>)}
      </> : null}
      {chosen === 'deliver' ? <TextField required label="Received by" value={form.recipientName} disabled={busy}
        onChange={event => setForm(old => ({ ...old, recipientName: event.target.value }))} /> : null}
      {chosen === 'deliver' || chosen === 'clear' ? <TextField required type="date" label={chosen === 'clear' ? 'Clearance date' : 'Delivery date'} value={form.date}
        disabled={busy} slotProps={{ inputLabel: dateLabel }} onChange={event => setForm(old => ({ ...old, date: event.target.value }))} /> : null}
      {chosen === 'return' || chosen === 'cancel' ? <>
        <Alert severity="warning">This also cancels the payment, so the amount becomes unpaid again.</Alert>
        <TextField required multiline minRows={2} label="Cheque reason" value={form.reason} disabled={busy}
          onChange={event => setForm(old => ({ ...old, reason: event.target.value }))} />
      </> : null}
      {chosen ? <Button variant="contained" color={chosen === 'return' || chosen === 'cancel' ? 'error' : 'primary'} disabled={busy || !body}
        onClick={() => { if (body && window.confirm(chequeActionLabel[chosen] + ' for cheque ' + live.chequeNumber + '?')) send.mutate({ to: '/finance/cheques/' + live.id + '/' + chosen, body }); }}>
        {chequeActionLabel[chosen]}
      </Button> : null}
    </Stack> : null}

    {canPrepare ? <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">The payee and amount come from this approved payment.</Typography>
      <TextField required label="Bank" value={draft.bankName} disabled={busy} onChange={event => setDraft(old => ({ ...old, bankName: event.target.value }))} />
      <TextField required label="Company account number" value={draft.accountNumber} disabled={busy} onChange={event => setDraft(old => ({ ...old, accountNumber: event.target.value }))} />
      <TextField required label="Cheque number" value={draft.chequeNumber} disabled={busy} onChange={event => setDraft(old => ({ ...old, chequeNumber: event.target.value }))} />
      <TextField required type="date" label="Cheque date" value={draft.chequeDate} disabled={busy} slotProps={{ inputLabel: dateLabel }}
        onChange={event => setDraft(old => ({ ...old, chequeDate: event.target.value }))} />
      {reissuable.length ? <TextField select label="Replaces a returned or cancelled cheque" value={reissuable.some(c => c.id === draft.replacesChequeId) ? draft.replacesChequeId : ''}
        disabled={busy} onChange={event => setDraft(old => ({ ...old, replacesChequeId: event.target.value }))}>
        <MenuItem value="">No</MenuItem>
        {reissuable.map(c => <MenuItem key={c.id} value={c.id}>{c.bankName} {c.chequeNumber} · THB {c.amount} · {chequeStateLabel[c.state]}</MenuItem>)}
      </TextField> : null}
      <Button variant="contained" disabled={busy || !draftReady} onClick={() => send.mutate({ to: path, body: { bankName: draft.bankName.trim(), accountNumber: draft.accountNumber.trim(),
        chequeNumber: draft.chequeNumber.trim(), chequeDate: draft.chequeDate, ...(draft.replacesChequeId ? { replacesChequeId: draft.replacesChequeId } : {}) } })}>Prepare cheque</Button>
    </Stack> : null}
    {send.isError ? <Alert severity="error">{message(send.error)} If the outcome is uncertain, send the same details again; it will not be recorded twice.</Alert> : null}
  </Stack>;
}
