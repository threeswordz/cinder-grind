import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Alert, Button, Card, CardContent, Checkbox, Chip, CircularProgress, FormControlLabel, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { requestKeys } from '../finance/payment-cheque-policy';
import { Decide } from './LedgerEntryWorkspace';
import { Statements } from './ledger-book-report-view';
import { blockLabel, calendarMonths, canDecideBooks, canPrepareBooks, kindLabel, money, monthAfter, noteLabel, readAccounts, readOpening, trialBalanceCsv, typeLabel, type NewAccount, type OpeningLine } from './ledger-book-policy';

type Person = { id: string; displayName: string };
type Account = { id: string; code: string; name: string; accountType: string; isActive: boolean };
type Period = { id: string; startDate: string; endDate: string; closedAt: string | null };
type Content = { add?: NewAccount[]; stop?: string[]; resume?: string[]; periods?: Array<{ startDate: string; endDate: string }>; lines?: OpeningLine[]; review?: string };
type Request = { id: string; kind: string; periodId: string | null; period: Period | null; content: Content; digest: string; reference: string; state: string; reason: string | null; preparedBy: Person; decidedBy: Person | null };
type Books = { accounts: Account[]; periods: Period[]; openingRecorded: boolean; requests: Request[] };
type Row = { accountId: string; code: string; name: string; accountType: string; isActive: boolean; opening: string; debit: string; credit: string; closing: string };
type Review = { period: Period; balance: { rows: Row[]; totalDebit: string; totalCredit: string; balanced: boolean }; facts: Record<string, number | boolean>; blocks: string[]; notes: string[]; review: string };
type User = { id: string; companyId: string; permissions: string[] };
type Send = (kind: string, content: Record<string, unknown>, done: () => void) => void;
type Part = { books: Books; may: boolean; busy: boolean; send: Send };

const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';
const span = (row: { startDate: string; endDate: string }) => row.startDate.slice(0, 10) + ' to ' + row.endDate.slice(0, 10);
const stateLabel: Readonly<Record<string, string>> = { PREPARED: 'Waiting for approval', APPROVED: 'Approved', RETURNED: 'Returned' };
const tabs = [['balance', 'Trial balance and closing'], ['statements', 'Profit and loss'], ['accounts', 'Accounts'], ['periods', 'Periods'], ['opening', 'Opening balances'], ['requests', 'Approvals']] as const;

// Held with the rest of Accounting: no menu opens this screen until the Owner switches Accounting on.
export function LedgerBookWorkspace({ user }: { user: User }) {
  const client = useQueryClient(), idFor = useRef(requestKeys(() => crypto.randomUUID())), scope = ['ledger-books', user.companyId, user.id], [tab, setTab] = useState<(typeof tabs)[number][0]>('balance');
  const query = useQuery({ queryKey: [...scope, 'books'], queryFn: () => apiRequest<{ data: Books }>('/accounting/books', { cache: 'no-store' }) }), books = query.data?.data;
  // Sending the same request again records it once. After a decision the same content is a new request.
  const post = useMutation({ mutationFn: ({ to, body, attempt }: { to: string; body: Record<string, unknown>; attempt: string; done?: () => void }) =>
    apiRequest('/accounting/books' + to, { method: 'POST', body: JSON.stringify(to.endsWith('/decision') ? body : { id: idFor.current(to, [body, attempt]), ...body }) }),
    onSuccess: (_, { done }) => done?.(), onSettled: () => client.invalidateQueries({ queryKey: scope }) });
  if (query.isPending) return <CircularProgress aria-label="Loading the books" />;
  if (query.isError || !books) return <Alert severity="error" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>{message(query.error)}</Alert>;
  const send: Send = (kind, content, done) => post.mutate({ to: '/requests', body: { kind, ...content }, attempt: books.requests.filter(row => row.kind === kind && row.state !== 'PREPARED').map(row => row.id).sort().join(), done });
  const waiting = books.requests.filter(row => row.state === 'PREPARED').length, busy = post.isPending || query.isFetching, part: Part = { books, may: canPrepareBooks(user), busy, send };
  return <Stack spacing={2}>
    <Typography variant="h5" component="h1">Company accounts</Typography>
    <Typography color="text.secondary">One person prepares each change and another person approves it. Use only the accounts and figures the accountant confirmed.</Typography>
    {post.isError ? <Alert severity="error">{message(post.error)} If the outcome is uncertain, send the same details again; it will not be recorded twice.</Alert> : null}
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>{tabs.map(([key, label]) => <Button key={key} variant={tab === key ? 'contained' : 'outlined'} aria-pressed={tab === key} onClick={() => { post.reset(); setTab(key); }}>{label}{key === 'requests' && waiting ? ' (' + waiting + ' waiting)' : ''}</Button>)}</Stack>
    {tab === 'balance' ? <Balance key={JSON.stringify(scope)} {...part} scope={scope} /> : tab === 'statements' ? <Statements key={JSON.stringify(scope)} companyId={user.companyId} periods={books.periods} scope={scope} /> : tab === 'accounts' ? <Accounts {...part} /> : tab === 'periods' ? <Periods {...part} /> : tab === 'opening' ? <Opening {...part} /> : <>
      {!books.requests.length ? <Typography color="text.secondary">Nothing has been prepared yet.</Typography> : null}
      {books.requests.map(row => <RequestCard key={row.id} row={row} books={books} user={user} busy={busy} decide={(body, done) => post.mutate({ to: '/requests/' + row.id + '/decision', body: { ...body, digest: row.digest }, attempt: '', ...(done ? { done } : {}) })} />)}</>}
  </Stack>;
}

/** The reference and the button every request needs. One request of a kind waits at a time. */
function Submit({ kind, books, busy, content, send, done, children }: Omit<Part, 'may'> & { kind: string; content: Record<string, unknown> | null; done?: () => void; children?: ReactNode }) {
  const [reference, setReference] = useState(''), open = books.requests.some(row => row.kind === kind && row.state === 'PREPARED');
  if (open) return <Alert severity="info">A request for this already waits under Approvals.</Alert>;
  return <Stack spacing={2}>{children}
    <TextField required label="Who confirmed it, and where" helperText="For example the accountant’s letter and its date." value={reference} disabled={busy} onChange={event => setReference(event.target.value)} />
    <Button variant="contained" disabled={busy || !content || !reference.trim()} onClick={() => { if (content) send(kind, { ...content, reference: reference.trim() }, () => { setReference(''); done?.(); }); }}>Send for approval</Button></Stack>;
}
const Problems = ({ rows }: { rows: readonly string[] }) => rows.length ? <Alert severity="warning">{rows.slice(0, 10).map(text => <div key={text}>{text}</div>)}{rows.length > 10 ? <div>and {rows.length - 10} more.</div> : null}</Alert> : null;

function Balance({ books, may, busy, send, scope }: Part & { scope: string[] }) {
  const [periodId, setPeriodId] = useState(''), page = useQuery({ queryKey: [...scope, periodId], enabled: periodId !== '', queryFn: () => apiRequest<{ data: Review }>('/accounting/books/periods/' + periodId, { cache: 'no-store' }) }), view = page.data?.data;
  const flight = useRef<AbortController | null>(null), [downloading, setDownloading] = useState(false), [exportError, setExportError] = useState('');
  // A scope change (keyed by Company and actor), a different period or a revised snapshot cancels the pending export.
  useLayoutEffect(() => () => { flight.current?.abort(); }, [periodId, view?.review]);
  const download = async () => {
    if (!view || view.period.id !== periodId || page.isError || page.isFetching || flight.current) return;
    const controller = new AbortController(); flight.current = controller; setDownloading(true); setExportError('');
    try {
      const fresh = await apiRequest<{ data: Review }>('/accounting/books/periods/' + encodeURIComponent(periodId), { cache: 'no-store', signal: controller.signal });
      if (controller.signal.aborted) return;
      const csv = trialBalanceCsv(fresh.data, periodId, view.review);
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      try {
        const link = document.createElement('a'); link.href = url; link.download = 'trial-balance-' + fresh.data.period.startDate.slice(0, 10) + '-' + fresh.data.period.endDate.slice(0, 10) + '.csv';
        document.body.appendChild(link);
        try { link.click(); } finally { link.remove(); }
      } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch (error) { if (!controller.signal.aborted) setExportError(message(error)); }
    finally { if (flight.current === controller) { flight.current = null; setDownloading(false); } }
  };
  if (!books.periods.length) return <Alert severity="info">No accounting period has been set up yet.</Alert>;
  return <Stack spacing={2}>
    <TextField select label="Accounting period" value={periodId} onChange={event => { flight.current?.abort(); setExportError(''); setPeriodId(event.target.value); }}>{books.periods.map(row => <MenuItem key={row.id} value={row.id}>{span(row)}{row.closedAt ? ' · closed' : ''}</MenuItem>)}</TextField>
    {periodId && page.isPending ? <CircularProgress size={20} aria-label="Loading period" /> : null}
    {page.isError ? <Alert severity="error" action={<Button onClick={() => void page.refetch()}>Retry</Button>}>{message(page.error)}</Alert> : null}
    {view && !page.isError ? <>
      <TableContainer><Table size="small" aria-label="Trial balance"><TableHead><TableRow><TableCell>Account</TableCell>{['Opening', 'Debit', 'Credit', 'Closing'].map(label => <TableCell key={label} align="right">{label}</TableCell>)}</TableRow></TableHead><TableBody>
        {view.balance.rows.map(row => <TableRow key={row.accountId}><TableCell>{row.code} {row.name}{row.isActive ? '' : ' (not in use)'}</TableCell>{[row.opening, row.debit, row.credit, row.closing].map((amount, i) => <TableCell key={i} align="right">{money(amount)}</TableCell>)}</TableRow>)}
        <TableRow><TableCell><strong>Total</strong></TableCell><TableCell /><TableCell align="right"><strong>{money(view.balance.totalDebit)}</strong></TableCell><TableCell align="right"><strong>{money(view.balance.totalCredit)}</strong></TableCell><TableCell /></TableRow></TableBody></Table></TableContainer>
      <Typography variant="body2" color="text.secondary">All amounts in THB. A credit balance is in brackets.</Typography>
      <Button variant="outlined" disabled={busy || page.isFetching || downloading || view.period.id !== periodId} onClick={() => void download()}>{downloading ? 'Checking current trial balance…' : 'Download trial balance CSV'}</Button>
      {exportError ? <Alert severity="error" action={<Button onClick={() => { setExportError(''); void page.refetch(); }}>Reload period</Button>}>{exportError}</Alert> : null}
      <Typography variant="body2" color="text.secondary">Operational report only. Import account codes and amount columns as text in spreadsheet software to preserve leading zeros and exact satang.</Typography>
      {view.period.closedAt ? <Alert severity="success">This period is closed.</Alert> : <Card variant="outlined"><CardContent><Stack spacing={2}><Typography variant="h6" component="h2">Close this period</Typography>
        {view.blocks.length ? <Alert severity="warning">This period cannot close yet.{view.blocks.map(code => <div key={code}>{blockLabel[code] ?? code}</div>)}</Alert> : <Alert severity="success">Nothing the system knows of is missing.</Alert>}
        {view.notes.length ? <Alert severity="info">For the accountant to judge:{view.notes.map(code => <div key={code}>{noteLabel[code] ?? code}</div>)}</Alert> : null}
        {may && !view.blocks.length ? <Submit kind="CLOSE" books={books} busy={busy || page.isFetching} send={send} content={{ periodId: view.period.id, review: view.review }}><Typography variant="body2">A closed period cannot be opened again.</Typography></Submit> : null}</Stack></CardContent></Card>}
    </> : null}
  </Stack>;
}

function Accounts({ books, may, busy, send }: Part) {
  const [text, setText] = useState(''), [picked, setPicked] = useState<string[]>([]), read = readAccounts(text, books.accounts.map(row => row.code)), chosen = (active: boolean) => books.accounts.filter(row => row.isActive === active && picked.includes(row.id)).map(row => row.id);
  const stop = chosen(true), resume = chosen(false), ready = !read.problems.length && read.rows.length + stop.length + resume.length > 0;
  return <Stack spacing={2}>
    {may ? <Submit kind="ACCOUNTS" books={books} busy={busy} send={send} content={ready ? { add: read.rows, stop, resume } : null} done={() => { setText(''); setPicked([]); }}>
      <TextField multiline minRows={4} label="New accounts" helperText="Copy three columns from your spreadsheet: code, name, type (Asset, Liability, Equity, Revenue or Expense)." value={text} disabled={busy} onChange={event => setText(event.target.value)} />
      <Problems rows={read.problems} />
      <Typography>{read.rows.length} new · {stop.length} to stop using · {resume.length} to use again</Typography></Submit> : null}
    {!books.accounts.length ? <Typography color="text.secondary">No accounts yet.</Typography> : null}
    {books.accounts.map(row => { const label = row.code + ' ' + row.name + ' · ' + (typeLabel[row.accountType] ?? row.accountType) + (row.isActive ? '' : ' · not in use');
      return may ? <FormControlLabel key={row.id} control={<Checkbox size="small" checked={picked.includes(row.id)} disabled={busy} onChange={(_, on) => setPicked(old => on ? [...old, row.id] : old.filter(id => id !== row.id))} />} label={label + (picked.includes(row.id) ? row.isActive ? ' → stop using' : ' → use again' : '')} /> : <Typography key={row.id}>{label}</Typography>; })}
    {books.accounts.length ? <Typography variant="body2" color="text.secondary">A code, name or type never changes, because entries already point to it. Stop using the account and add a new one instead.</Typography> : null}
  </Stack>;
}

function Periods({ books, may, busy, send }: Part) {
  const next = monthAfter(books.periods), [first, setFirst] = useState(''), [count, setCount] = useState('12'), periods = calendarMonths(next || first, Number(count));
  return <Stack spacing={2}>
    {may && books.periods.length && !next ? <Alert severity="info">The last period does not end on a month end, so calendar months cannot follow it here.</Alert> : may ? <Submit kind="PERIODS" books={books} busy={busy} send={send} content={periods.length ? { periods } : null}>
      <TextField required type="month" label="First month" value={next || first} disabled={busy || next !== ''} slotProps={{ inputLabel: { shrink: true } }} helperText={next ? 'Periods continue without a gap.' : 'The first month kept in this system.'} onChange={event => setFirst(event.target.value)} />
      <TextField required type="number" label="Number of months" value={count} disabled={busy} slotProps={{ htmlInput: { min: 1, max: 24 } }} onChange={event => setCount(event.target.value)} />
      {periods.length ? <Typography>{periods[0]!.startDate} to {periods.at(-1)!.endDate}</Typography> : null}</Submit> : null}
    {books.periods.map(row => <Stack key={row.id} direction="row" spacing={1} alignItems="center"><Typography>{span(row)}</Typography><Chip size="small" color={row.closedAt ? 'success' : 'default'} label={row.closedAt ? 'Closed' : 'Open'} /></Stack>)}
  </Stack>;
}

function Opening({ books, may, busy, send }: Part) {
  const [text, setText] = useState(''), read = readOpening(text, books.accounts), first = books.periods[0];
  if (books.openingRecorded) return <Alert severity="success">Opening balances are recorded. They are in the opening column of the trial balance.</Alert>;
  if (!first || !books.accounts.length) return <Alert severity="info">Set up the accounts and the first period before the opening balances.</Alert>;
  if (first.closedAt) return <Alert severity="warning">The first period is closed, so opening balances can no longer be recorded.</Alert>;
  return may ? <Submit kind="OPENING" books={books} busy={busy} send={send} content={!read.problems.length && read.rows.length > 1 ? { periodId: first.id, lines: read.rows } : null} done={() => setText('')}>
    <Alert severity="info">Balances at the start of {first.startDate.slice(0, 10)}. They are recorded once and cannot be changed after approval.</Alert>
    <TextField multiline minRows={4} label="Opening balances" helperText="Copy three columns from your spreadsheet: account code, debit, credit." value={text} disabled={busy} onChange={event => setText(event.target.value)} />
    <Problems rows={read.problems} /><Typography>{read.rows.length} accounts · debit {money(read.debit)} · credit {money(read.credit)}</Typography></Submit> : <Alert severity="info">Opening balances are not recorded yet.</Alert>;
}

function RequestCard({ row, books, user, busy, decide }: { row: Request; books: Books; user: User; busy: boolean; decide: (body: Record<string, unknown>, done?: () => void) => void }) {
  const [show, setShow] = useState(row.state === 'PREPARED'), name = (id: string) => { const found = books.accounts.find(item => item.id === id); return found ? found.code + ' ' + found.name : 'Unknown account'; }, { add = [], stop = [], resume = [], periods = [], lines = [] } = row.content;
  const closing = useQuery({ queryKey: ['ledger-books', user.companyId, user.id, row.periodId], enabled: row.kind === 'CLOSE' && row.state === 'PREPARED', queryFn: () => apiRequest<{ data: Review }>('/accounting/books/periods/' + row.periodId, { cache: 'no-store' }) }), now = closing.data?.data;
  const details = [...add.map(item => item.code + ' ' + item.name + ' · ' + (typeLabel[item.accountType] ?? item.accountType)), ...stop.map(id => 'Stop using ' + name(id)), ...resume.map(id => 'Use again ' + name(id)), ...periods.map(span), ...lines.map(item => name(item.accountId) + ' · ' + (item.side === 'DEBIT' ? 'debit ' : 'credit ') + money(item.amount))];
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography variant="h6" component="h2">{kindLabel[row.kind] ?? row.kind}{row.period ? ' · ' + span(row.period) : ''}</Typography><Chip size="small" label={stateLabel[row.state] ?? row.state} color={row.state === 'APPROVED' ? 'success' : 'default'} /></Stack>
    <Typography variant="body2" color="text.secondary">{row.reference} · prepared by {row.preparedBy.displayName}{row.decidedBy ? ' · ' + (row.state === 'APPROVED' ? 'approved' : 'returned') + ' by ' + row.decidedBy.displayName : ''}{row.reason ? ' · ' + row.reason : ''}</Typography>
    {details.length ? <Button size="small" sx={{ alignSelf: 'flex-start' }} aria-expanded={show} onClick={() => setShow(!show)}>{show ? 'Hide details' : 'Show ' + details.length + ' lines'}</Button> : null}
    {show ? details.map((text, i) => <Typography key={i} variant="body2">{text}</Typography>) : null}
    {now ? now.review === row.content.review ? <Alert severity={now.notes.length ? 'info' : 'success'}>The books are unchanged since this was prepared. Debit {money(now.balance.totalDebit)}, credit {money(now.balance.totalCredit)}.{now.notes.map(code => <div key={code}>{noteLabel[code] ?? code}</div>)}</Alert>
      : <Alert severity="warning">The books changed after this was prepared. Return it so it can be prepared again.</Alert> : null}
    {canDecideBooks(user, row) ? <Decide accept="Approve" refuse="Return" warning="This cannot be undone here." busy={busy || (row.kind === 'CLOSE' && !now)} send={decide} /> : null}
    {row.state === 'PREPARED' && row.preparedBy.id === user.id ? <Alert severity="info">Someone else must approve this.</Alert> : null}
  </Stack></CardContent></Card>;
}
