import { useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, MenuItem, Stack, TextField, Typography } from '@mui/material';

import { EvidencePicker } from './EvidencePicker';
import { dateShrink, decimalInput, StepHistory, thb, useProjectSteps, wrapText, type StepEvent, type StepSend, type StepUser } from './finance-step-ui';
import { canPay, instalmentStatus, partsProblem, planActionLabel, planActions, planEvidence, planStatus, type PlanAction, type PlanFacts } from './payment-plan-policy';

type Bill = { kind: 'SUPPLIER' | 'SUBCONTRACT'; id: string; number: string; reference: string; party: string; unpaidAmount: string };
const billName = (bill: Pick<Bill, 'kind' | 'number'>) => (bill.kind === 'SUPPLIER' ? 'bill ' : 'certificate ') + bill.number;
type Instalment = { id: string; number: number; amount: string; dueDate: string; payment: { id: string; paymentNumber: string; state: string } | null };
type Plan = Omit<PlanFacts, 'instalments'> & { id: string; projectId: string; version: number; amount: string; conditions: string; closeReason: string | null; bill: Omit<Bill, 'unpaidAmount'>; instalments: Instalment[]; events: StepEvent[] };
type Data = { plans: Plan[]; bills: Bill[] };
const kinds = ['CONTRACT', 'CREDITOR_CONFIRMATION'], blank = { amount: '', dueDate: '' };

export function PaymentPlanWorkspace({ user }: { user: StepUser }) {
  const { projectId, data, busy, send, header } = useProjectSteps<Data>('payment-plans', user);
  return <Stack spacing={2}><Typography variant="h5" component="h1">Instalment plans</Typography>{header}
    {data ? <>{user.permissions.includes('finance.payment_plan.manage') ? <NewPlan key={projectId + ':' + data.plans.length} projectId={projectId} bills={data.bills} user={user} busy={busy} send={send} /> : null}
      {!data.plans.length ? <Typography color="text.secondary">No instalment plans for this project.</Typography> : null}
      {data.plans.map(row => <PlanCard key={row.id + ':' + row.version} row={row} user={user} busy={busy} send={send} />)}</> : null}
  </Stack>;
}

function NewPlan({ projectId, bills, user, busy, send }: { projectId: string; bills: Bill[]; user: StepUser; busy: boolean; send: StepSend }) {
  const [open, setOpen] = useState(false), [billId, setBill] = useState(''), [conditions, setConditions] = useState(''), [parts, setParts] = useState([blank, blank]), [files, setFiles] = useState<Record<string, string>>({});
  const bill = bills.find(row => row.id === billId), problem = bill ? partsProblem(parts, bill.unpaidAmount) : null, change = (at: number, part: Partial<typeof blank>) => setParts(old => old.map((row, i) => i === at ? { ...row, ...part } : row));
  if (!open) return <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>Prepare an instalment plan</Button>;
  if (!bills.length) return <Alert severity="info">No approved unpaid bill or subcontractor certificate is available. One with an open payment must be settled first.</Alert>;
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <Typography variant="h6" component="h2">Prepare an instalment plan</Typography>
    <TextField select required label="Supplier bill or subcontractor certificate" value={billId} disabled={busy} onChange={event => setBill(event.target.value)}>{bills.map(row => <MenuItem key={row.id} value={row.id} sx={wrapText}>{row.party} · {billName(row)} · {thb(row.unpaidAmount)} unpaid</MenuItem>)}</TextField>
    {parts.map((part, i) => <Stack key={i} direction="row" spacing={1} flexWrap="wrap" useFlexGap><TextField required label={'Instalment ' + (i + 1) + ' (THB)'} value={part.amount} disabled={busy} slotProps={decimalInput} onChange={event => change(i, { amount: event.target.value.trim() })} />
      <TextField required type="date" label={'Due date ' + (i + 1)} value={part.dueDate} disabled={busy} slotProps={dateShrink} onChange={event => change(i, { dueDate: event.target.value })} />
      {parts.length > 2 ? <Button color="error" onClick={() => setParts(old => old.filter((_, at) => at !== i))}>Remove {i + 1}</Button> : null}</Stack>)}
    <Button size="small" sx={{ alignSelf: 'flex-start' }} disabled={busy || parts.length >= 60} onClick={() => setParts(old => [...old, blank])}>Add instalment</Button>
    {problem ? <Alert severity="info">{problem}</Alert> : null}
    <TextField required multiline minRows={2} label="Agreed conditions" value={conditions} disabled={busy} onChange={event => setConditions(event.target.value)} />
    {kinds.map(kind => <EvidencePicker key={kind} projectId={projectId} label={planEvidence[kind]!} value={files[kind] ?? ''} permissions={user.permissions} disabled={busy} onChange={id => setFiles(old => ({ ...old, [kind]: id }))} />)}
    <Button variant="contained" disabled={busy || !bill || problem !== null || !conditions.trim() || kinds.some(kind => !files[kind])} onClick={() => send('/projects/' + projectId + '/payment-plans', { [bill!.kind === 'SUPPLIER' ? 'supplierInvoiceId' : 'certificationId']: billId, conditions: conditions.trim(), instalments: parts,
      evidence: kinds.map(kind => ({ kind, documentId: files[kind] })) })}>Send plan for confirmation</Button>
  </Stack></CardContent></Card>;
}

function PlanCard({ row, user, busy, send }: { row: Plan; user: StepUser; busy: boolean; send: StepSend }) {
  const actions = planActions(row, user), [reason, setReason] = useState(''), [closing, setClosing] = useState(false), [paying, setPaying] = useState(''), [date, setDate] = useState(''), [method, setMethod] = useState('');
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }), act = (action: PlanAction, extra = {}) => { if (window.confirm(planActionLabel[action] + ' for ' + thb(row.amount) + '?')) send('/payment-plans/' + row.id + '/' + action, { expectedVersion: row.version, ...extra }); };
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography fontWeight={600}>{row.bill.party} · {billName(row.bill)} · {thb(row.amount)}</Typography>
      <Chip size="small" label={planStatus[row.state]} color={row.state === 'APPROVED' ? 'success' : row.state === 'CANCELLED' ? 'warning' : 'default'} /></Stack>
    <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{row.conditions}</Typography>{row.closeReason ? <Typography variant="body2">Closed: {row.closeReason}</Typography> : null}
    {row.instalments.map(item => <Stack key={item.id} direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography variant="body2">{item.number}. {thb(item.amount)} due {item.dueDate.slice(0, 10)}{row.state === 'APPROVED' || item.payment ? ' · ' + instalmentStatus(item, today) : ''}{item.payment ? ' (' + item.payment.paymentNumber + ')' : ''}</Typography>
      {canPay(row, item, user) ? <Button size="small" disabled={busy} onClick={() => setPaying(item.id)}>Pay instalment {item.number}</Button> : null}</Stack>)}
    {paying ? <><Alert severity="info">This creates a draft in Payments. It still needs payment approval there.</Alert><TextField required type="date" label="Payment date" value={date} disabled={busy} slotProps={dateShrink} onChange={event => setDate(event.target.value)} />
      <TextField required label="Payment method" value={method} disabled={busy} onChange={event => setMethod(event.target.value)} /><Button variant="contained" disabled={busy || !date || !method.trim()} onClick={() => send('/payment-plans/' + row.id + '/pay', { expectedVersion: row.version, instalmentId: paying, date, paymentMethod: method.trim() })}>Draft payment for instalment {row.instalments.find(item => item.id === paying)?.number}</Button></> : null}
    <StepHistory projectId={row.projectId} events={row.events} labels={planEvidence} user={user} />
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>{actions.filter(name => name !== 'cancel').map(name => <Button key={name} variant="contained" disabled={busy} onClick={() => act(name)}>{planActionLabel[name]}</Button>)}
      {actions.includes('cancel') && !closing ? <Button color="error" disabled={busy} onClick={() => setClosing(true)}>Close plan</Button> : null}</Stack>
    {closing && actions.includes('cancel') ? <><TextField required multiline label="Reason to close" value={reason} disabled={busy} onChange={event => setReason(event.target.value)} /><Button variant="contained" color="error" disabled={busy || !reason.trim()} onClick={() => act('cancel', { reason: reason.trim() })}>Confirm closing the plan</Button></> : null}
  </Stack></CardContent></Card>;
}
