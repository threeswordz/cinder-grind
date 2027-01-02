import { useRef, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, CircularProgress, Divider, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { actionLabel, bankActions, baht, lateChoices, pastedLines, satang, saveBody, statementCheck, stateLabel, type BankAction, type BankState, type Direction, type LineForm } from './bank-reconciliation-policy';
import { requestKeys } from './payment-cheque-policy';

type Person = { id: string; displayName: string };
type Payment = { id: string; paymentNumber: string; paymentDate: string; paymentDirection: Direction; amount: string; paymentMethod: string | null; reference: string | null; state: string; changedSinceCheck?: boolean; project: { projectCode: string };
  supplier: { supplierName: string } | null; customer: { customerName: string } | null; subcontractor: { subcontractorName: string } | null };
type Summary = { id: string; bankName: string; accountNumber: string; month: string; openingBalance: string; closingBalance: string; state: BankState; version: number; preparedBy: Person; checkedBy: Person | null };
type Due = { bankName: string; accountNumber: string; month: string; dueOn: string; openingBalance: string };
type Detail = Summary & { payments: Payment[]; suggestions: Array<{ lineNumber: number; paymentId: string }>; outstanding: Array<{ id: string; paymentNumber: string; date: string; direction: Direction; amount: string; method: string | null; party: string | null }>;
  lines: Array<{ lineNumber: number; occurredOn: string; direction: Direction; amount: string; reference: string | null; description: string | null; explanation: string | null; matches: Array<{ payment: Payment }>; latePayments: Array<{ note: string; linkedBy: Person; payment: Payment }> }>; latePayments: Payment[];
  events: Array<{ id: string; action: string; note: string | null; recordedAt: string; actor: Person }> };
type User = { id: string; companyId: string; permissions: string[] };
type Send = (to: string, body: Record<string, unknown>, done?: (row: Detail) => void) => void;

const shrink = { shrink: true }, wrap = { whiteSpace: 'normal' } as const;
const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';
const thb = (value: string) => { const exact = satang(value); if (exact === null) return value; const [whole, part] = baht(exact).split('.'); return 'THB ' + whole!.replace(/\B(?=(\d{3})+$)/g, ',') + '.' + part; };
const party = (row: Payment) => row.supplier?.supplierName ?? row.customer?.customerName ?? row.subcontractor?.subcontractorName ?? '';
const paymentText = (row: Payment) => [row.paymentNumber, row.paymentDate.slice(0, 10), thb(row.amount), party(row), row.project.projectCode].filter(Boolean).join(' · ');
const side = (direction: Direction) => direction === 'INBOUND' ? 'Money in' : 'Money out';

export function BankReconciliationWorkspace({ user }: { user: User }) {
  const client = useQueryClient(), keyFor = useRef(requestKeys(() => crypto.randomUUID())), scope = ['bank-reconciliations', user.companyId, user.id], [open, setOpen] = useState('');
  const list = useQuery({ queryKey: [...scope, 'list'], queryFn: () => apiRequest<{ data: { reconciliations: Summary[]; due: Due[] } }>('/finance/bank-reconciliations', { cache: 'no-store' }) });
  const detail = useQuery({ queryKey: [...scope, open], enabled: open !== '', queryFn: () => apiRequest<{ data: Detail }>('/finance/bank-reconciliations/' + open, { cache: 'no-store' }) });
  const post = useMutation({ mutationFn: ({ to, body }: { to: string; body: Record<string, unknown>; done?: (row: Detail) => void }) =>
    apiRequest<{ data: Detail }>('/finance/bank-reconciliations' + to, { method: 'POST', body: JSON.stringify({ ...body, requestKey: keyFor.current(to, body) }) }),
    onSuccess: (result, { done }) => done?.(result.data), onSettled: () => client.invalidateQueries({ queryKey: scope }) });
  const send: Send = (to, body, done) => post.mutate({ to, body, ...(done ? { done } : {}) }), prepare = user.permissions.includes('finance.bank_reconciliation.prepare'), row = detail.data?.data;
  if (list.isPending) return <CircularProgress aria-label="Loading bank reconciliations" />;
  if (list.isError) return <Alert severity="error" action={<Button onClick={() => void list.refetch()}>Retry</Button>}>{message(list.error)}</Alert>;
  const { reconciliations, due } = list.data.data;
  return <Stack spacing={2}>
    <Typography variant="h5" component="h1">Bank reconciliation</Typography>
    {post.isError ? <Alert severity="error">{message(post.error)} If the outcome is uncertain, send the same details again; it will not be recorded twice.</Alert> : null}
    {open ? <>
      <Button sx={{ alignSelf: 'flex-start' }} onClick={() => { setOpen(''); post.reset(); }}>Back to all months</Button>
      {detail.isPending ? <CircularProgress size={20} aria-label="Loading month" /> : null}
      {detail.isError ? <Alert severity="error" action={<Button onClick={() => void detail.refetch()}>Retry</Button>}>{message(detail.error)}</Alert> : null}
      {row && !detail.isError ? <Month key={row.id + ':' + row.version} row={row} user={user} busy={post.isPending || detail.isFetching} send={send} close={() => setOpen('')} /> : null}
    </> : <>
      {due.map(item => <Alert key={item.bankName + item.accountNumber} severity="warning">{item.bankName} {item.accountNumber}: {item.month} is due since {item.dueOn}.</Alert>)}
      {prepare ? <Start due={due} busy={post.isPending} send={send} opened={setOpen} /> : null}
      {!reconciliations.length ? <Typography color="text.secondary">No bank reconciliations yet.</Typography> : null}
      {reconciliations.map(item => <Card key={item.id} variant="outlined"><CardContent><Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        <Typography fontWeight={600}>{item.month.slice(0, 7)} · {item.bankName} {item.accountNumber}</Typography><Chip size="small" label={stateLabel[item.state]} color={item.state === 'CHECKED' ? 'success' : 'default'} />
        <Typography variant="body2">Closing {thb(item.closingBalance)} · prepared by {item.preparedBy.displayName}{item.checkedBy ? ' · checked by ' + item.checkedBy.displayName : ''}</Typography>
        <Button size="small" onClick={() => { post.reset(); setOpen(item.id); }}>Open {item.month.slice(0, 7)}</Button>
      </Stack></CardContent></Card>)}
    </>}
  </Stack>;
}

function Start({ due, busy, send, opened }: { due: Due[]; busy: boolean; send: Send; opened: (id: string) => void }) {
  const next = due[0], [show, setShow] = useState(false), [form, setForm] = useState({ bankName: next?.bankName ?? '', accountNumber: next?.accountNumber ?? '', month: next?.month ?? '', opening: next?.openingBalance ?? '', closing: '' });
  const set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change })), start = satang(form.opening), end = satang(form.closing);
  if (!show) return <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setShow(true)}>Start a month</Button>;
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <Typography variant="h6" component="h2">Start a month</Typography>
    <TextField required label="Bank" value={form.bankName} disabled={busy} onChange={event => set({ bankName: event.target.value })} />
    <TextField required label="Company account number" value={form.accountNumber} disabled={busy} onChange={event => set({ accountNumber: event.target.value })} />
    <TextField required type="month" label="Statement month" value={form.month} disabled={busy} slotProps={{ inputLabel: shrink }} onChange={event => set({ month: event.target.value })} />
    <TextField required label="Opening balance (THB)" value={form.opening} disabled={busy} onChange={event => set({ opening: event.target.value })} />
    <TextField required label="Closing balance (THB)" value={form.closing} disabled={busy} onChange={event => set({ closing: event.target.value })} />
    <Button variant="contained" disabled={busy || !form.bankName.trim() || !form.accountNumber.trim() || !/^\d{4}-\d{2}$/.test(form.month) || start === null || end === null}
      onClick={() => send('', { bankName: form.bankName.trim(), accountNumber: form.accountNumber.trim(), month: form.month, openingBalance: baht(start!), closingBalance: baht(end!) }, row => opened(row.id))}>Start</Button>
  </Stack></CardContent></Card>;
}

function Month({ row, user, busy, send, close }: { row: Detail; user: User; busy: boolean; send: Send; close: () => void }) {
  const saved = row.lines.map((line): LineForm => ({ date: line.occurredOn.slice(0, 10), direction: line.direction, amount: line.amount, reference: line.reference ?? '', description: line.description ?? '', explanation: line.explanation ?? '', paymentIds: line.matches.map(m => m.payment.id) }));
  const [opening, setOpening] = useState(row.openingBalance), [closing, setClosing] = useState(row.closingBalance), [lines, setLines] = useState(saved), [paste, setPaste] = useState(''), [errors, setErrors] = useState<string[]>([]), [dirty, setDirty] = useState(false);
  const [action, setAction] = useState<BankAction | ''>(''), [reason, setReason] = useState('');
  const edit = row.state === 'DRAFT' && user.permissions.includes('finance.bank_reconciliation.prepare'), actions = bankActions(row, user), month = row.month.slice(0, 7);
  const payments = new Map([...row.payments, ...row.lines.flatMap(line => line.matches.map(m => m.payment))].map(item => [item.id, item])), used = new Set(lines.flatMap(line => line.paymentIds));
  const check = statementCheck(opening, closing, lines, new Map([...payments].filter(([, item]) => item.state === 'APPROVED').map(([id, item]) => [id, item.amount]))), body = saveBody(row.version, opening, closing, lines);
  const change = (next: LineForm[]) => { setLines(next); setDirty(true); }, update = (i: number, part: Partial<LineForm>) => change(lines.map((line, at) => at === i ? { ...line, ...part } : line));
  const suggested = dirty ? [] : row.suggestions.filter(item => !used.has(item.paymentId)), reasoned = action === 'cancel' || action === 'return', chosen = action && actions.includes(action) ? action : '';
  return <Stack spacing={2}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography variant="h6" component="h2">{month} · {row.bankName} {row.accountNumber}</Typography><Chip size="small" label={stateLabel[row.state]} color={row.state === 'CHECKED' ? 'success' : 'default'} /></Stack>
    {edit ? <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
      <TextField fullWidth label="Opening balance (THB)" value={opening} disabled={busy} onChange={event => { setOpening(event.target.value); setDirty(true); }} />
      <TextField fullWidth label="Closing balance (THB)" value={closing} disabled={busy} onChange={event => { setClosing(event.target.value); setDirty(true); }} />
    </Stack> : <Typography>Opening {thb(row.openingBalance)} · closing {thb(row.closingBalance)}</Typography>}
    <Alert severity={check.difference === 0n && !check.open.length ? 'success' : 'info'}>{check.difference === null ? 'Enter exact balances and amounts.' : check.difference === 0n ? 'The statement adds up.' : 'The statement does not add up. Difference: ' + thb(baht(check.difference)) + '.'}
      {check.open.length ? ' Still to match or explain: ' + check.open.length + ' of ' + lines.length + ' lines.' : lines.length ? ' Every line is matched or explained.' : ''}</Alert>
    {edit ? <><TextField multiline minRows={3} label="Paste statement rows from Excel" value={paste} disabled={busy} onChange={event => setPaste(event.target.value)}
      helperText="Column order: date (day/month/year), money in, money out, reference, description. Do not include headings." />
      <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={busy || !paste.trim()} onClick={() => { const result = pastedLines(paste, month); setErrors(result.errors); if (!result.errors.length && result.lines.length) { change([...lines, ...result.lines]); setPaste(''); } }}>Add rows</Button>
      {errors.length ? <Alert severity="error">Nothing was added. {errors.slice(0, 5).join(' ')}</Alert> : null}
      {suggested.length ? <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => change(lines.map((line, i) => { const hit = suggested.find(item => item.lineNumber === i + 1); return hit ? { ...line, paymentIds: [hit.paymentId] } : line; }))}>Fill {suggested.length} suggested matches (same amount)</Button> : null}</> : null}
    {lines.map((line, i) => <Card key={i} variant="outlined"><CardContent><Stack spacing={1}>
      <Typography fontWeight={600}>{i + 1}. {line.date} · {side(line.direction)} {thb(line.amount)}</Typography>
      {line.reference || line.description ? <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{[line.reference, line.description].filter(Boolean).join(' · ')}</Typography> : null}
      {edit ? <>
        <TextField select label={'Payments for line ' + (i + 1)} value={line.paymentIds} disabled={busy || line.explanation.trim() !== ''} slotProps={{ select: { multiple: true } }} onChange={event => update(i, { paymentIds: event.target.value as unknown as string[] })}>
          {[...payments.values()].filter(item => item.paymentDirection === line.direction && (line.paymentIds.includes(item.id) || !used.has(item.id) && item.state === 'APPROVED')).map(item => <MenuItem key={item.id} value={item.id} sx={wrap}>{paymentText(item)}{item.state === 'APPROVED' ? '' : ' · no longer valid'}</MenuItem>)}
        </TextField>
        <TextField label={'Explanation for line ' + (i + 1)} helperText="For items not listed above, such as bank fees or interest." value={line.explanation} disabled={busy || line.paymentIds.length > 0} onChange={event => update(i, { explanation: event.target.value })} />
        <Button size="small" color="error" sx={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => change(lines.filter((_, at) => at !== i))}>Remove line {i + 1}</Button>
      </> : <>{line.paymentIds.map(id => <Typography key={id} variant="body2">{paymentText(payments.get(id)!)}{payments.get(id)!.state !== 'APPROVED' ? ' · payment no longer valid' : payments.get(id)!.changedSinceCheck ? ' · changed after this month was checked' : ''}</Typography>)}{line.explanation ? <Typography variant="body2">Explained: {line.explanation}</Typography> : null}
        {row.lines[i]?.latePayments.map(item => <Typography key={item.payment.id} variant="body2">Recorded later: {paymentText(item.payment)}{item.payment.state === 'APPROVED' ? '' : ' · payment no longer valid'} · {item.note} ({item.linkedBy.displayName})</Typography>)}
        <LinkLate row={row} index={i} busy={busy} send={send} /></>}
    </Stack></CardContent></Card>)}
    {edit ? <Button variant="contained" disabled={busy || !dirty || !body} onClick={() => { if (body) send('/' + row.id + '/save', body); }}>Save</Button> : null}
    <Typography variant="subtitle1" component="h3">In the ERP but not on a statement ({row.outstanding.length})</Typography>
    {row.outstanding.slice(0, 100).map(item => <Typography key={item.id} variant="body2">{[item.paymentNumber, item.date, side(item.direction), thb(item.amount), item.party, item.method].filter(Boolean).join(' · ')}</Typography>)}
    {row.outstanding.length > 100 ? <Typography variant="body2">Showing the latest 100.</Typography> : null}
    {actions.length ? <><Divider /><TextField select label="Next step" value={chosen} disabled={busy || dirty} helperText={dirty ? 'Save your changes first.' : ''} onChange={event => { setAction(event.target.value as BankAction); setReason(''); }}>
      {actions.map(name => <MenuItem key={name} value={name}>{actionLabel[name]}</MenuItem>)}</TextField>
      {chosen && reasoned ? <TextField required multiline label="Reason" value={reason} disabled={busy} onChange={event => setReason(event.target.value)} /> : null}
      {chosen === 'submit' && (check.difference !== 0n || check.open.length) ? <Alert severity="warning">Finish every line and balance the statement first.</Alert> : null}
      {chosen ? <Button variant="contained" color={chosen === 'cancel' ? 'error' : 'primary'} disabled={busy || dirty || reasoned && !reason.trim() || chosen === 'submit' && (check.difference !== 0n || check.open.length > 0)}
        onClick={() => { if (window.confirm(actionLabel[chosen] + '?')) send('/' + row.id + '/' + chosen, { expectedVersion: row.version, ...(reasoned ? { reason: reason.trim() } : {}) }, next => { if (next.state === 'CANCELLED') close(); }); }}>{actionLabel[chosen]}</Button> : null}</> : null}
    <Divider />{row.events.map(event => <Typography key={event.id} variant="caption" color="text.secondary">{new Date(event.recordedAt).toLocaleString()} · {event.action.toLowerCase()} · {event.actor.displayName}{event.note ? ' · ' + event.note : ''}</Typography>)}
  </Stack>;
}

/** Money that a checked month could only explain, recorded in the ERP in a later month. */
function LinkLate({ row, index, busy, send }: { row: Detail; index: number; busy: boolean; send: Send }) {
  const line = row.lines[index], [paymentId, setPaymentId] = useState(''), [note, setNote] = useState(''), choices = line?.explanation ? lateChoices(line, row.latePayments) : [], payment = choices.find(item => item.id === paymentId);
  if (!line || !choices.length) return null;
  return <>
    <TextField select label={'Payment recorded later for line ' + (index + 1)} value={payment ? paymentId : ''} disabled={busy} onChange={event => setPaymentId(event.target.value)}>{choices.map(item => <MenuItem key={item.id} value={item.id} sx={wrap}>{paymentText(item)}</MenuItem>)}</TextField>
    {payment ? <><TextField required label="Why it was recorded later" value={note} disabled={busy} onChange={event => setNote(event.target.value)} />
      <Button variant="contained" sx={{ alignSelf: 'flex-start' }} disabled={busy || !note.trim()} onClick={() => { if (window.confirm('Link ' + payment.paymentNumber + ' to this line? This cannot be undone.')) send('/' + row.id + '/late-payments', { paymentId, lineNumber: line.lineNumber, note: note.trim() }); }}>Link payment</Button></> : null}
  </>;
}
