import { useRef, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, CircularProgress, Divider, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { requestKeys } from '../finance/payment-cheque-policy';
import { canDecide, canPrepare, emptyRule, holdLabel, kindName, movementLabel, ruleBody, statusCount, statusLabel, thb, total, waitsForOther, refusedIds, type Status } from './ledger-entry-policy';

type Person = { id: string; displayName: string };
type Account = { id: string; code: string; name: string; isActive?: boolean };
type Rule = { id: string; kind: string; effectiveFrom: string; reference: string; state: string; reason: string | null; debitAccount: Account; creditAccount: Account; preparedBy: Person; decidedBy: Person | null };
type Period = { id: string; startDate: string; endDate: string; closedAt: string | null };
type Movement = { kind: string; sourceId: string; occurredOn: string; amount: string; detail: string; status: Status; hold: string | null; debitAccount: Account | null; creditAccount: Account | null; project: { projectCode: string } | null };
type Entry = Omit<Movement, 'status' | 'hold' | 'debitAccount' | 'creditAccount'> & { id: string; rule: { debitAccount: Account; creditAccount: Account } };
type Sheet = { id: string; state: string; digest: string; reason: string | null; createdAt: string; preparedBy: Person; decidedBy: Person | null; entries: Entry[] };
type Page = { period: Period; movements: Movement[]; sheets: Sheet[]; digest: string | null; sheetLimit: number };
type Setup = { accounts: Account[]; periods: Period[]; rules: Rule[] };
type User = { id: string; companyId: string; permissions: string[] };
type Send = (to: string, body: Record<string, unknown>, done?: () => void, attempt?: string) => void;

const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';
const accountText = (row: Account) => row.code + ' ' + row.name, sides = (debit: Account, credit: Account) => 'Debit ' + accountText(debit) + ' · credit ' + accountText(credit);
const sheetState: Readonly<Record<string, string>> = { PREPARED: 'Waiting for approval', POSTED: 'In the accounts', RETURNED: 'Returned' }, ruleState: Readonly<Record<string, string>> = { PREPARED: 'Waiting for approval', APPROVED: 'Approved', REJECTED: 'Refused' };

// Held with the rest of Accounting: no menu opens this screen until the Owner switches Accounting on.
export function LedgerEntryWorkspace({ user }: { user: User }) {
  const client = useQueryClient(), idFor = useRef(requestKeys(() => crypto.randomUUID())), scope = ['ledger-entries', user.companyId, user.id], [periodId, setPeriodId] = useState(''), [tab, setTab] = useState<'entries' | 'rules'>('entries');
  const setup = useQuery({ queryKey: [...scope, 'setup'], queryFn: () => apiRequest<{ data: Setup }>('/accounting/entries/setup', { cache: 'no-store' }) });
  const page = useQuery({ queryKey: [...scope, periodId], enabled: periodId !== '', queryFn: () => apiRequest<{ data: Page }>('/accounting/entries/periods/' + periodId, { cache: 'no-store' }) });
  // New rules and sheets carry their own id, so sending the same one again records it once. After a refusal the same content is a new attempt.
  const post = useMutation({ mutationFn: ({ to, body, attempt }: { to: string; body: Record<string, unknown>; attempt: string; done?: () => void }) =>
    apiRequest('/accounting/entries' + to, { method: 'POST', body: JSON.stringify(to.endsWith('/decision') ? body : { id: idFor.current(to, [body, attempt]), ...body }) }),
    onSuccess: (_, { done }) => done?.(), onSettled: () => client.invalidateQueries({ queryKey: scope }) });
  const send: Send = (to, body, done, attempt = '') => post.mutate({ to, body, attempt, ...(done ? { done } : {}) }), data = setup.data?.data, view = page.data?.data;
  if (setup.isPending) return <CircularProgress aria-label="Loading ledger entries" />;
  if (setup.isError || !data) return <Alert severity="error" action={<Button onClick={() => void setup.refetch()}>Retry</Button>}>{message(setup.error)}</Alert>;
  const waiting = data.rules.filter(row => row.state === 'PREPARED').length;
  return <Stack spacing={2}>
    <Typography variant="h5" component="h1">Ledger entries</Typography>
    <Typography color="text.secondary">Petty cash, reimbursements, deposits, subcontractor payments and salaries. Supplier and client invoices have their own route.</Typography>
    {post.isError ? <Alert severity="error">{message(post.error)} If the outcome is uncertain, send the same details again; it will not be recorded twice.</Alert> : null}
    <Stack direction="row" spacing={1}>
      <Button variant={tab === 'entries' ? 'contained' : 'outlined'} aria-pressed={tab === 'entries'} onClick={() => setTab('entries')}>Entries</Button>
      <Button variant={tab === 'rules' ? 'contained' : 'outlined'} aria-pressed={tab === 'rules'} onClick={() => setTab('rules')}>Account rules{waiting ? ' (' + waiting + ' waiting)' : ''}</Button>
    </Stack>
    {tab === 'rules' ? <Rules setup={data} user={user} busy={post.isPending || setup.isFetching} send={send} /> : <>
      {!data.periods.length ? <Alert severity="info">No accounting period has been set up yet.</Alert> : <TextField select label="Accounting period" value={periodId} onChange={event => { post.reset(); setPeriodId(event.target.value); }}>
        {data.periods.map(row => <MenuItem key={row.id} value={row.id}>{row.startDate.slice(0, 10)} to {row.endDate.slice(0, 10)}{row.closedAt ? ' · closed' : ''}</MenuItem>)}</TextField>}
      {periodId && page.isPending ? <CircularProgress size={20} aria-label="Loading period" /> : null}
      {page.isError ? <Alert severity="error" action={<Button onClick={() => void page.refetch()}>Retry</Button>}>{message(page.error)}</Alert> : null}
      {view && !page.isError ? <Entries key={view.period.id} page={view} user={user} busy={post.isPending || page.isFetching} send={send} /> : null}
    </>}
  </Stack>;
}

function Entries({ page, user, busy, send }: { page: Page; user: User; busy: boolean; send: Send }) {
  const ready = page.movements.filter(row => row.status === 'READY'), next = ready.slice(0, page.sheetLimit), open = page.sheets.some(row => row.state === 'PREPARED'), count = (status: Status) => statusCount(page.movements, status);
  return <Stack spacing={2}>
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>{(['POSTED', 'ON_SHEET', 'READY', 'HELD'] as const).map(status => <Chip key={status} color={status === 'HELD' && count(status) ? 'warning' : status === 'POSTED' ? 'success' : 'default'} label={statusLabel[status] + ': ' + count(status)} />)}</Stack>
    {page.sheets.map(sheet => <SheetCard key={sheet.id} sheet={sheet} user={user} busy={busy} send={send} />)}
    {canPrepare(user) && next.length && !open ? <Alert severity="info" action={<Button disabled={busy || !page.digest} onClick={() => send('/periods/' + page.period.id + '/sheets', { digest: page.digest }, undefined, refusedIds(page.sheets, 'RETURNED'))}>Prepare sheet</Button>}>
      {next.length} ready {next.length === 1 ? 'entry' : 'entries'}, {thb(total(next))}.{ready.length > next.length ? ' The other ' + (ready.length - next.length) + ' go on the next sheet.' : ''}</Alert> : null}
    <Typography variant="h6" component="h2">All movements</Typography>
    {!page.movements.length ? <Typography color="text.secondary">No movements in this period.</Typography> : null}
    {page.movements.map(row => <Stack key={row.kind + row.sourceId} spacing={0.5}>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Line row={row} /><Chip size="small" label={statusLabel[row.status]} color={row.status === 'HELD' ? 'warning' : row.status === 'POSTED' ? 'success' : 'default'} /></Stack>
      <Typography variant="body2" color="text.secondary">{row.hold ? holdLabel[row.hold] ?? row.hold : row.debitAccount && row.creditAccount && row.status === 'READY' ? sides(row.debitAccount, row.creditAccount) : ''}</Typography><Divider /></Stack>)}
  </Stack>;
}
function Line({ row }: { row: Pick<Movement, 'kind' | 'occurredOn' | 'amount' | 'detail' | 'project'> }) {
  return <Typography sx={{ overflowWrap: 'anywhere' }}>{row.occurredOn.slice(0, 10)} · {kindName(row.kind)} · <strong>{thb(row.amount)}</strong> · {row.detail}{row.project ? ' · ' + row.project.projectCode : ''}</Typography>;
}

function SheetCard({ sheet, user, busy, send }: { sheet: Sheet; user: User; busy: boolean; send: Send }) {
  const [show, setShow] = useState(sheet.state === 'PREPARED');
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography variant="h6" component="h2">Sheet of {sheet.entries.length}, {thb(total(sheet.entries))}</Typography>
      <Chip size="small" label={sheetState[sheet.state] ?? sheet.state} color={sheet.state === 'POSTED' ? 'success' : 'default'} /></Stack>
    <Typography variant="body2">Prepared by {sheet.preparedBy.displayName}{sheet.decidedBy ? ' · ' + (sheet.state === 'POSTED' ? 'posted' : 'returned') + ' by ' + sheet.decidedBy.displayName : ''}{sheet.reason ? ' · ' + sheet.reason : ''}</Typography>
    <Button size="small" sx={{ alignSelf: 'flex-start' }} aria-expanded={show} onClick={() => setShow(!show)}>{show ? 'Hide entries' : 'Show entries'}</Button>
    {show ? sheet.entries.map(row => <Stack key={row.id}><Line row={row} /><Typography variant="body2" color="text.secondary">{sides(row.rule.debitAccount, row.rule.creditAccount)}</Typography></Stack>) : null}
    {canDecide(user, sheet) ? <Decide accept="Post to the accounts" refuse="Return sheet" warning="Posted entries are permanent." busy={busy} send={(body, done) => send('/sheets/' + sheet.id + '/decision', { ...body, digest: sheet.digest }, done)} /> : null}
    {waitsForOther(user, sheet) ? <Alert severity="info">Someone else must check and post this sheet.</Alert> : null}
  </Stack></CardContent></Card>;
}
export function Decide({ accept, refuse, warning, busy, send }: { accept: string; refuse: string; warning: string; busy: boolean; send: (body: Record<string, unknown>, done?: () => void) => void }) {
  const [reason, setReason] = useState('');
  return <Stack spacing={1}>
    <TextField multiline label={'Reason (only for “' + refuse + '”)'} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} />
    <Stack direction="row" spacing={1}>
      <Button variant="contained" disabled={busy || reason.trim() !== ''} onClick={() => { if (window.confirm(accept + '? ' + warning)) send({ accept: true }); }}>{accept}</Button>
      <Button color="error" disabled={busy || !reason.trim()} onClick={() => send({ accept: false, reason: reason.trim() }, () => setReason(''))}>{refuse}</Button></Stack>
  </Stack>;
}

function Rules({ setup, user, busy, send }: { setup: Setup; user: User; busy: boolean; send: Send }) {
  const [form, setForm] = useState(emptyRule), body = ruleBody(form), set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change }));
  const missing = Object.keys(movementLabel).filter(kind => !setup.rules.some(row => row.kind === kind && row.state === 'APPROVED'));
  return <Stack spacing={2}>
    {missing.length ? <Alert severity="warning">No approved rule yet: {missing.map(kindName).join('; ')}.</Alert> : <Alert severity="success">Every kind of movement has an approved rule.</Alert>}
    {canPrepare(user) ? <Card variant="outlined"><CardContent><Stack spacing={2}><Typography variant="h6" component="h2">Propose a rule</Typography>
      <TextField select required label="Kind of movement" value={form.kind} disabled={busy} onChange={event => set({ kind: event.target.value })}>{Object.keys(movementLabel).map(kind => <MenuItem key={kind} value={kind}>{kindName(kind)}</MenuItem>)}</TextField>
      <TextField required type="date" label="Applies from" value={form.effectiveFrom} disabled={busy} slotProps={{ inputLabel: { shrink: true } }} onChange={event => set({ effectiveFrom: event.target.value })} />
      {(['debitAccountId', 'creditAccountId'] as const).map(side => <TextField key={side} select required label={side === 'debitAccountId' ? 'Debit account' : 'Credit account'} value={form[side]} disabled={busy} onChange={event => set({ [side]: event.target.value })}>
        {setup.accounts.map(row => <MenuItem key={row.id} value={row.id}>{accountText(row)}</MenuItem>)}</TextField>)}
      <TextField required label="Who confirmed it, and where" helperText="For example the accountant’s letter and its date." value={form.reference} disabled={busy} onChange={event => set({ reference: event.target.value })} />
      <Button variant="contained" disabled={busy || !body} onClick={() => { if (body) send('/rules', body, () => setForm(emptyRule), refusedIds(setup.rules, 'REJECTED')); }}>Send for approval</Button></Stack></CardContent></Card> : null}
    {setup.rules.map(row => <Card key={row.id} variant="outlined"><CardContent><Stack spacing={1}>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography fontWeight={600}>{kindName(row.kind)} · from {row.effectiveFrom.slice(0, 10)}</Typography><Chip size="small" label={ruleState[row.state] ?? row.state} color={row.state === 'APPROVED' ? 'success' : 'default'} /></Stack>
      <Typography variant="body2">{sides(row.debitAccount, row.creditAccount)}</Typography>
      <Typography variant="body2" color="text.secondary">{row.reference} · proposed by {row.preparedBy.displayName}{row.decidedBy ? ' · decided by ' + row.decidedBy.displayName : ''}{row.reason ? ' · ' + row.reason : ''}</Typography>
      {canDecide(user, row) ? <Decide accept="Approve rule" refuse="Refuse rule" warning="It applies from its start date." busy={busy} send={(answer, done) => send('/rules/' + row.id + '/decision', answer, done)} /> : null}
      {waitsForOther(user, row) ? <Alert severity="info">Someone else must approve this rule.</Alert> : null}
    </Stack></CardContent></Card>)}
  </Stack>;
}
