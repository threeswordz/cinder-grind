import { useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, MenuItem, Stack, TextField, Typography } from '@mui/material';

import { EvidencePicker } from './EvidencePicker';
import { dateShrink, decimalInput, StepHistory, thb, useProjectSteps, type StepEvent, type StepSend, type StepUser } from './finance-step-ui';
import { isMoney } from './petty-cash-policy';
import { VoucherButton } from './VoucherButton';
import { claimVoucher } from './voucher-policy';
import { claimActionLabel, claimActions, claimEvidence, claimStatus, claimStepBody, emptyClaimStep, stepFiles, type ClaimAction, type ClaimFacts } from './reimbursement-policy';

type Person = { id: string; displayName: string };
type Claim = Omit<ClaimFacts, 'claimant' | 'reviewedBy'> & { id: string; projectId: string; version: number; amount: string; spentOn: string; description: string; advanceReason: string; claimant: Person; reviewedBy: Person | null; approvedBy: Person | null;
  paidOn: string | null; paymentReference: string | null; closeReason: string | null; events: StepEvent[] };

export function ReimbursementWorkspace({ user }: { user: StepUser }) {
  const { projectId, data, busy, send, header } = useProjectSteps<Claim[]>('reimbursements', user);
  return <Stack spacing={2}><Typography variant="h5" component="h1">Reimbursements</Typography>{header}
    {data ? <><NewClaim key={projectId + ':' + data.length} projectId={projectId} user={user} busy={busy} send={send} />
      {!data.length ? <Typography color="text.secondary">No claims for this project.</Typography> : null}
      {data.map(row => <ClaimCard key={row.id + ':' + row.version} row={row} user={user} busy={busy} send={send} />)}</> : null}
  </Stack>;
}

function NewClaim({ projectId, user, busy, send }: { projectId: string; user: StepUser; busy: boolean; send: StepSend }) {
  const [open, setOpen] = useState(false), [form, setForm] = useState({ amount: '', spentOn: '', description: '', advanceReason: '' }), [files, setFiles] = useState<Record<string, string>>({}), set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change }));
  const kinds = ['RECEIPT', 'PAYMENT_PROOF', 'PRIOR_APPROVAL'], ready = isMoney(form.amount) && form.spentOn && form.description.trim() && form.advanceReason.trim() && files.RECEIPT && files.PAYMENT_PROOF;
  if (!open) return <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>Claim money back</Button>;
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <Typography variant="h6" component="h2">Claim money back</Typography>
    <TextField required label="Amount you paid (THB)" value={form.amount} disabled={busy} slotProps={decimalInput} onChange={event => set({ amount: event.target.value.trim() })} />
    <TextField required type="date" label="Date you paid" value={form.spentOn} disabled={busy} slotProps={dateShrink} onChange={event => set({ spentOn: event.target.value })} />
    <TextField required multiline minRows={2} label="What was bought, and for which work" value={form.description} disabled={busy} onChange={event => set({ description: event.target.value })} />
    <TextField required multiline label="Why you paid with your own money" value={form.advanceReason} disabled={busy} onChange={event => set({ advanceReason: event.target.value })} />
    {kinds.map(kind => <EvidencePicker key={kind} projectId={projectId} label={claimEvidence[kind]!} value={files[kind] ?? ''} permissions={user.permissions} disabled={busy} onChange={id => setFiles(old => ({ ...old, [kind]: id }))} />)}
    <Button variant="contained" disabled={busy || !ready} onClick={() => send('/projects/' + projectId + '/reimbursements', { amount: form.amount, spentOn: form.spentOn, description: form.description.trim(), advanceReason: form.advanceReason.trim(),
      evidence: kinds.filter(kind => files[kind]).map(kind => ({ kind, documentId: files[kind] })) })}>Send claim</Button>
  </Stack></CardContent></Card>;
}

function ClaimCard({ row, user, busy, send }: { row: Claim; user: StepUser; busy: boolean; send: StepSend }) {
  const actions = claimActions(row, user), [action, setAction] = useState<ClaimAction | ''>(''), [form, setForm] = useState(emptyClaimStep), set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change }));
  const chosen = action && actions.includes(action) ? action : '', body = chosen ? claimStepBody(chosen, row.version, form) : null, done = row.state === 'RECEIVED' || row.state === 'PAID' && row.paymentMethod === 'CASH';
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography fontWeight={600}>{row.claimant.displayName} · {thb(row.amount)}</Typography>
      <Chip size="small" label={claimStatus(row)} color={done ? 'success' : ['REJECTED', 'CANCELLED'].includes(row.state) ? 'warning' : 'default'} /></Stack>
    <Typography sx={{ overflowWrap: 'anywhere' }}>{row.description}</Typography>
    <Typography variant="body2">Paid on {row.spentOn.slice(0, 10)} · own money used because: {row.advanceReason}</Typography>
    {row.paidOn ? <Typography variant="body2">{row.paymentMethod === 'CASH' ? 'Cash' : 'Transfer ' + row.paymentReference} on {row.paidOn.slice(0, 10)}</Typography> : null}
    {row.closeReason ? <Typography variant="body2">Closed: {row.closeReason}</Typography> : null}
    <StepHistory projectId={row.projectId} events={row.events} labels={claimEvidence} user={user} />
    <VoucherButton voucher={claimVoucher(row)} companyId={user.companyId} />
    {actions.length ? <TextField select label="Next step" value={chosen} disabled={busy} onChange={event => { setAction(event.target.value as ClaimAction); setForm(emptyClaimStep); }}>{actions.map(name => <MenuItem key={name} value={name}>{claimActionLabel[name]}</MenuItem>)}</TextField> : null}
    {chosen === 'pay' ? <><TextField select required label="Paid by" value={form.method} disabled={busy} onChange={event => set({ method: event.target.value as 'TRANSFER' | 'CASH', files: {} })}><MenuItem value="TRANSFER">Bank transfer</MenuItem><MenuItem value="CASH">Cash</MenuItem></TextField>
      <TextField required type="date" label="Payment date" value={form.date} disabled={busy} slotProps={dateShrink} onChange={event => set({ date: event.target.value })} />
      {form.method === 'TRANSFER' ? <TextField required label="Bank transfer reference" value={form.reference} disabled={busy} onChange={event => set({ reference: event.target.value })} /> : null}</> : null}
    {chosen === 'fail' ? <Alert severity="info">The claim will be owed again and can be paid again.</Alert> : null}
    {chosen ? stepFiles(chosen, form.method).map(kind => <EvidencePicker key={kind} projectId={row.projectId} label={claimEvidence[kind]!} value={form.files[kind] ?? ''} permissions={user.permissions} disabled={busy} onChange={id => setForm(old => ({ ...old, files: { ...old.files, [kind]: id } }))} />) : null}
    {chosen && ['reject', 'cancel', 'fail'].includes(chosen) ? <TextField required multiline label="Reason" value={form.reason} disabled={busy} onChange={event => set({ reason: event.target.value })} /> : null}
    {chosen ? <Button variant="contained" color={['reject', 'cancel'].includes(chosen) ? 'error' : 'primary'} disabled={busy || !body} onClick={() => { if (body && window.confirm(claimActionLabel[chosen] + ' for ' + thb(row.amount) + '?')) send('/reimbursements/' + row.id + '/' + chosen, body); }}>{claimActionLabel[chosen]}</Button> : null}
  </Stack></CardContent></Card>;
}
