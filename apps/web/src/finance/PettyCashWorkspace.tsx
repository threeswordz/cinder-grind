import { useRef, useState } from 'react';
import { Alert, Button, Card, CardContent, Checkbox, Chip, CircularProgress, Divider, FormControlLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ApiError, apiDownload, apiRequest } from '../api/client';
import { documentsApi } from '../api/documents';
import { EvidencePicker } from './EvidencePicker';
import { VoucherButton } from './VoucherButton';
import { pettyCashVoucher } from './voucher-policy';
import { requestKeys } from './payment-cheque-policy';
import { actionLabel, emptyStep, fundLabel, isMoney, kindLabel, requestActions, requestKinds, requestLabel, stateLabel, stepLabel, stepBody,
  type FundKind, type PettyCashAction, type RequestKind, type RequestState } from './petty-cash-policy';

type Person = { id: string; displayName: string };
type Project = { id: string; projectCode: string; projectName: string };
type Fund = { id: string; kind: FundKind; projectId: string | null; custodianUserId: string; limitAmount: string | null; balance: string; project: Project | null;
  custodian: Person; isCustodian: boolean; version: number };
type FundItem = Fund & { openRequests: number; waitingApproval: number };
type Evidence = { kind: string; documentId: string; fileName: string };
type Request = {
  id: string; kind: RequestKind; projectId: string | null; project: Project | null; amount: string; description: string; needsReview: boolean; state: RequestState;
  version: number; requestedBy: Person; reviewedBy: Person | null; approvedBy: Person | null; settledAmount: string | null; settledOn: string | null;
  recipientName: string | null; receiptMissingReason: string | null; closeReason: string | null; createdAt: string;
  files: Array<{ document: { id: string; fileName: string; isActive: boolean } }>;
  coveredExpenses: Array<{ id: string; description: string; settledAmount: string; settledOn: string; recipientName: string; receiptMissingReason: string | null }>;
  events: Array<{ id: string; action: string; state: string; note: string | null; evidence: Evidence[]; cashDelta: string; balanceAfter: string; recordedAt: string; actor: Person }>;
};
type Detail = Fund & { receiptsAwaitingTopUp: { count: number; amount: string }; requests: Request[]; projects: Project[]; holdsMainFund: boolean;
  handovers: Array<{ id: string; note: string | null; recordedAt: string; actor: Person; evidence: Array<{ from: string; to: string }> }>;
  handedToOtherFunds: { amount: string; transfers: Array<{ id: string; cashDelta: string; transferRequest: { settledOn: string; fund: { kind: FundKind; project: Project | null; custodian: Person } } }> } | null };
type Props = { user: { id: string; companyId: string; permissions: string[] } };
type Send = (to: string, body: Record<string, unknown>) => void;

const root = '/finance/petty-cash', dateLabel = { shrink: true };
const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';
// Amounts stay exact text; nothing is added up in the browser.
const thb = (value: string | number) => { const [whole, part = ''] = String(value).split('.'); return 'THB ' + whole!.replace(/\B(?=(\d{3})+$)/g, ',') + '.' + part.padEnd(2, '0'); };
const noProject = 'NONE';
const projectName = (row: Project) => row.projectCode + ' · ' + row.projectName;

export function PettyCashWorkspace({ user }: Props) {
  const client = useQueryClient(), keyFor = useRef(requestKeys(() => crypto.randomUUID()));
  const scope = ['petty-cash', user.companyId, user.id], [chosen, setChosen] = useState('');
  const funds = useQuery({ queryKey: [...scope, 'funds'], queryFn: () => apiRequest<{ data: FundItem[] }>(root + '/funds', { cache: 'no-store' }) });
  const fundId = funds.data?.data.some(row => row.id === chosen) ? chosen : funds.data?.data.length === 1 ? funds.data.data[0]!.id : '';
  const detail = useQuery({ queryKey: [...scope, 'fund', fundId], enabled: fundId !== '', queryFn: () => apiRequest<{ data: Detail }>(root + '/funds/' + fundId, { cache: 'no-store' }) });
  const send = useMutation({
    mutationFn: ({ to, body }: { to: string; body: Record<string, unknown> }) => apiRequest<{ data: { id: string } }>(root + to, {
      method: 'POST', body: JSON.stringify({ ...body, requestKey: keyFor.current(to, body) }) }),
    onSettled: () => client.invalidateQueries({ queryKey: scope }),
  });
  const busy = send.isPending || detail.isFetching || funds.isFetching, submit: Send = (to, body) => send.mutate({ to, body });
  if (funds.isPending) return <CircularProgress aria-label="Loading petty cash" />;
  if (funds.isError) return <Alert severity="error" action={<Button onClick={() => void funds.refetch()}>Retry</Button>}>{message(funds.error)}</Alert>;
  const fund = detail.data?.data;
  return <Stack spacing={2}>
    <Typography variant="h5" component="h1">Petty cash</Typography>
    {send.isError ? <Alert severity="error">{message(send.error)}{send.error instanceof ApiError && send.error.status < 500 ? '' : ' If the outcome is uncertain, send the same details again; it will not be recorded twice.'}</Alert> : null}
    {!funds.data.data.length ? <Alert severity="info">No petty cash fund is available to you.</Alert> : <TextField select label="Fund" value={fundId} onChange={event => { setChosen(event.target.value); send.reset(); }}>
      {funds.data.data.map(row => <MenuItem key={row.id} value={row.id} sx={{ whiteSpace: 'normal' }}>{fundLabel[row.kind]}{row.project ? ' · ' + projectName(row.project) : ''} · {row.custodian.displayName}{row.openRequests ? ' · ' + row.openRequests + ' open' : ''}</MenuItem>)}
    </TextField>}
    {fundId && detail.isPending ? <CircularProgress size={20} aria-label="Loading fund" /> : null}
    {detail.isError ? <Alert severity="error" action={<Button onClick={() => void detail.refetch()}>Retry</Button>}>{message(detail.error)}</Alert> : null}
    {fund && !detail.isError ? <>
      <Card variant="outlined"><CardContent><Stack spacing={0.5}>
        <Typography variant="h6" component="h2">{fundLabel[fund.kind]}{fund.project ? ' · ' + projectName(fund.project) : ''}</Typography>
        <Typography>Held by {fund.custodian.displayName}</Typography>
        <Typography fontWeight={600}>Cash in hand {thb(fund.balance)}</Typography>
        <Typography>{fund.limitAmount ? 'Limit ' + thb(fund.limitAmount) : 'No approved limit yet, so this fund cannot be used.'}</Typography>
        <Typography>Receipts not yet topped up: {fund.receiptsAwaitingTopUp.count} ({thb(fund.receiptsAwaitingTopUp.amount)})</Typography>
        {fund.handedToOtherFunds ? <Typography>Handed to other funds since the last top-up, less returns: {thb(fund.handedToOtherFunds.amount)}</Typography> : null}
        {fund.handedToOtherFunds?.transfers.map(({ id, cashDelta, transferRequest: to }) => <Typography key={id} variant="body2">{to.settledOn.slice(0, 10)} · {thb(cashDelta.replace('-', ''))} {cashDelta.startsWith('-') ? 'to' : 'returned by'} {to.fund.custodian.displayName} ({fundLabel[to.fund.kind]}{to.fund.project ? ' · ' + to.fund.project.projectCode : ''})</Typography>)}
        {fund.handovers.map(item => <Typography key={item.id} variant="body2">{new Date(item.recordedAt).toLocaleDateString()} · holder changed from {item.evidence[0]?.from} to {item.evidence[0]?.to} by {item.actor.displayName}: {item.note}</Typography>)}
        {user.permissions.includes('finance.petty_cash.approve') ? <ChangeHolder key={fund.id + ':' + fund.version} fund={fund} scope={scope} busy={busy} send={submit} /> : null}
      </Stack></CardContent></Card>
      <NewRequest key={fund.id + ':' + fund.requests.length} fund={fund} user={user} busy={busy} send={submit} />
      <Typography variant="h6" component="h2">Requests</Typography>
      {!fund.requests.length ? <Typography color="text.secondary">No requests yet.</Typography> : null}
      {fund.requests.map(row => <RequestCard key={row.id + ':' + row.version} row={row} fund={fund} user={user} busy={busy} send={submit} />)}
    </> : null}
    {user.permissions.includes('finance.petty_cash.approve') ? <OpenFund key={'open:' + funds.data.data.length} scope={scope} busy={busy} send={submit} /> : null}
  </Stack>;
}

function NewRequest({ fund, user, busy, send }: { fund: Detail; user: Props['user']; busy: boolean; send: Send }) {
  const kinds = requestKinds(fund, { userId: user.id, permissions: user.permissions });
  const [kind, setKind] = useState<RequestKind | ''>(''), [amount, setAmount] = useState(''), [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState(fund.projectId ?? ''), [file, setFile] = useState('');
  if (!kinds.length) return null;
  const office = projectId === noProject;
  const chosen = kind && kinds.includes(kind) ? kind : '', ready = chosen && isMoney(amount) && description.trim() && (chosen !== 'EXPENSE' || projectId);
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <TextField select label="New request" value={chosen} disabled={busy} onChange={event => setKind(event.target.value as RequestKind)}>
      {kinds.map(name => <MenuItem key={name} value={name}>{requestLabel(fund.kind, name)}</MenuItem>)}
    </TextField>
    {chosen ? <>
      {chosen === 'TOP_UP' ? <Alert severity="info">{fund.receiptsAwaitingTopUp.count} paid claims ({thb(fund.receiptsAwaitingTopUp.amount)}) will support this top-up. It cannot take the fund above its limit.</Alert> : null}
      {chosen === 'RETURN' ? <Alert severity="info">{fund.kind === 'MAIN' ? 'Pay the cash into the company account, then record the deposit date here. The bank statement will confirm it.' : 'The fund balance changes when the main fund holder confirms receiving the cash.'}</Alert> : null}
      <TextField required label={chosen === 'LIMIT' ? 'New limit (THB)' : 'Amount (THB)'} value={amount} disabled={busy} slotProps={{ htmlInput: { inputMode: 'decimal' } }} onChange={event => setAmount(event.target.value.trim())} />
      {chosen === 'EXPENSE' ? <TextField select required label="Project" value={projectId} disabled={busy || fund.projectId !== null} onChange={event => { setProjectId(event.target.value); setFile(''); }}>
        {fund.kind === 'MAIN' ? <MenuItem value={noProject}>No project (office cost)</MenuItem> : null}
        {fund.projects.map(row => <MenuItem key={row.id} value={row.id} sx={{ whiteSpace: 'normal' }}>{projectName(row)}</MenuItem>)}
      </TextField> : null}
      <TextField required multiline minRows={2} label={chosen === 'EXPENSE' ? 'What it is for' : 'Reason'} value={description} disabled={busy} onChange={event => setDescription(event.target.value)} />
      {chosen === 'EXPENSE' && office ? <Typography variant="body2" color="text.secondary">Add its documents when you record the payment.</Typography> : null}
      {chosen === 'EXPENSE' && projectId && !office ? <EvidencePicker key={projectId} projectId={projectId} label="Supporting document (optional)" value={file} onChange={setFile} permissions={user.permissions} disabled={busy} /> : null}
      <Button variant="contained" disabled={busy || !ready} onClick={() => send('/funds/' + fund.id + '/requests', { kind: chosen, amount, description: description.trim(),
        ...(chosen === 'EXPENSE' ? { projectId: office ? null : projectId, evidence: file && !office ? [{ kind: 'SUPPORTING', documentId: file }] : [] } : {}) })}>Send request</Button>
    </> : null}
  </Stack></CardContent></Card>;
}

function RequestCard({ row, fund, user, busy, send }: { row: Request; fund: Detail; user: Props['user']; busy: boolean; send: Send }) {
  const actions = requestActions(fund, row, { userId: user.id, permissions: user.permissions });
  const [action, setAction] = useState<PettyCashAction | ''>(''), [form, setForm] = useState({ ...emptyStep, amount: row.amount });
  const chosen = action && actions.includes(action) ? action : '', body = chosen ? stepBody(chosen, row.version, form) : null;
  const set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change }));
  // Show documents already added to an open office claim, so the approver can check them first.
  const evidence: Evidence[] = row.projectId || row.state === 'PAID' ? row.events.flatMap(event => event.evidence)
    : row.files.map(({ document }) => ({ kind: 'CLAIM', documentId: document.id, fileName: document.fileName }));
  const download = useMutation({ mutationFn: async (file: Evidence) => {
    const result = await (row.projectId ? documentsApi.downloadProjectDocument(row.projectId, file.documentId)
      : apiDownload(root + '/requests/' + row.id + '/files/' + file.documentId + '/download', { cache: 'no-store' })), url = URL.createObjectURL(result.blob), link = document.createElement('a');
    link.href = url; link.download = result.fileName ?? file.fileName; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  } });
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
      <Typography fontWeight={600}>{requestLabel(fund.kind, row.kind)} {thb(row.amount)}</Typography>
      <Chip size="small" label={stateLabel(row, fund.kind)} color={['PAID', 'RECEIVED'].includes(row.state) || row.kind === 'LIMIT' && row.state === 'APPROVED' ? 'success' : ['REJECTED', 'CANCELLED'].includes(row.state) ? 'warning' : 'default'} />
    </Stack>
    <Typography sx={{ overflowWrap: 'anywhere' }}>{row.description}</Typography>
    <Typography variant="body2">Requested by {row.requestedBy.displayName}{row.project ? ' · ' + projectName(row.project) : row.kind === 'EXPENSE' ? ' · office cost, no project' : ''}</Typography>
    {row.settledAmount ? <Typography variant="body2">{row.state === 'PAID' ? 'Paid ' : row.kind === 'RETURN' ? fund.kind === 'MAIN' ? 'Banked ' : 'Returned ' : 'Received '}{thb(row.settledAmount)} on {row.settledOn?.slice(0, 10)}{row.recipientName ? ' to ' + row.recipientName : ''}</Typography> : null}
    {row.receiptMissingReason ? <Typography variant="body2">No receipt: {row.receiptMissingReason}</Typography> : null}
    {row.closeReason ? <Typography variant="body2">Reason: {row.closeReason}</Typography> : null}
    {row.coveredExpenses.map(item => <Typography key={item.id} variant="body2">Supported by: {item.description} · {thb(item.settledAmount)} · {item.recipientName}{item.receiptMissingReason ? ' · no receipt' : ''}</Typography>)}
    {user.permissions.includes('documents.document.view') ? evidence.map(file => <Button key={file.kind + file.documentId} size="small" sx={{ alignSelf: 'flex-start', overflowWrap: 'anywhere' }}
      disabled={download.isPending} onClick={() => download.mutate(file)}>Download {file.fileName}</Button>) : null}
    {download.isError ? <Alert severity="error">{message(download.error)}</Alert> : null}
    <VoucherButton voucher={pettyCashVoucher(row, fundLabel[fund.kind])} companyId={user.companyId} />
    {row.events.map(event => <Typography key={event.id} variant="caption" color="text.secondary">{new Date(event.recordedAt).toLocaleString()} · {event.action.toLowerCase()} · {event.actor.displayName}
      {/[1-9]/.test(event.cashDelta) ? ' · fund balance ' + thb(event.balanceAfter) : ''}</Typography>)}
    {actions.length ? <><Divider />
      <TextField select label="Next step" value={chosen} disabled={busy} onChange={event => { setAction(event.target.value as PettyCashAction); setForm({ ...emptyStep, amount: row.amount }); }}>
        {actions.map(name => <MenuItem key={name} value={name}>{stepLabel(fund.kind, row.kind, name)}</MenuItem>)}
      </TextField>
      {chosen === 'pay' ? <>
        <TextField required label="Amount actually paid (THB)" value={form.amount} disabled={busy} slotProps={{ htmlInput: { inputMode: 'decimal' } }} onChange={event => set({ amount: event.target.value.trim() })} />
        <TextField required label="Paid to" value={form.recipientName} disabled={busy} onChange={event => set({ recipientName: event.target.value })} />
        <EvidencePicker projectId={row.projectId} claim={row} label="Signed payment voucher" value={form.voucher} onChange={voucher => set({ voucher })} permissions={user.permissions} disabled={busy} />
        <FormControlLabel label="The recipient could not give a receipt" control={<Checkbox checked={form.noReceipt} disabled={busy} onChange={event => set({ noReceipt: event.target.checked, receipt: '', missingReason: '' })} />} />
        {form.noReceipt ? <TextField required multiline label="Why there is no receipt" value={form.missingReason} disabled={busy} onChange={event => set({ missingReason: event.target.value })} /> : null}
        <EvidencePicker key={String(form.noReceipt)} projectId={row.projectId} claim={row} label={form.noReceipt ? 'Expense certificate' : 'Recipient receipt'} value={form.receipt} onChange={receipt => set({ receipt })} permissions={user.permissions} disabled={busy} />
      </> : null}
      {chosen === 'pay' || chosen === 'receive' ? <TextField required type="date" label={chosen === 'pay' ? 'Payment date' : fund.kind === 'MAIN' && row.kind === 'RETURN' ? 'Deposit date' : 'Date received'} value={form.date} disabled={busy}
        slotProps={{ inputLabel: dateLabel }} onChange={event => set({ date: event.target.value })} /> : null}
      {chosen === 'reject' || chosen === 'cancel' ? <TextField required multiline label="Reason for closing" value={form.reason} disabled={busy} onChange={event => set({ reason: event.target.value })} /> : null}
      {chosen ? <Button variant="contained" color={chosen === 'reject' || chosen === 'cancel' ? 'error' : 'primary'} disabled={busy || !body}
        onClick={() => { if (body && window.confirm(stepLabel(fund.kind, row.kind, chosen) + ': ' + requestLabel(fund.kind, row.kind).toLowerCase() + ' of ' + thb(chosen === 'pay' ? form.amount : row.amount) + '?')) send('/requests/' + row.id + '/' + chosen, body); }}>{stepLabel(fund.kind, row.kind, chosen)}</Button> : null}
    </> : null}
  </Stack></CardContent></Card>;
}

function ChangeHolder({ fund, scope, busy, send }: { fund: Detail; scope: string[]; busy: boolean; send: Send }) {
  const [open, setOpen] = useState(false), [custodian, setCustodian] = useState(''), [reason, setReason] = useState(''), query = fund.projectId ? '?projectId=' + fund.projectId : '';
  const options = useQuery({ queryKey: [...scope, 'custodians', query], enabled: open, queryFn: () => apiRequest<{ data: { custodians: Person[] } }>(root + '/custodians' + query, { cache: 'no-store' }) });
  const people = (options.data?.data.custodians ?? []).filter(row => row.id !== fund.custodianUserId), next = people.find(row => row.id === custodian);
  if (!open) return <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>Change holder</Button>;
  if (/[1-9]/.test(fund.balance)) return <Alert severity="info">{fund.kind === 'MAIN' ? 'The holder must pay the remaining cash into the bank before the main fund changes hands.' : 'The holder must return the remaining cash to the main fund before the fund changes hands.'}</Alert>;
  return <Stack spacing={1.5}>
    {options.isError ? <Alert severity="error">{message(options.error)}</Alert> : null}
    <TextField select required label="New holder" value={next ? custodian : ''} disabled={busy || options.isFetching} onChange={event => setCustodian(event.target.value)}>{people.map(row => <MenuItem key={row.id} value={row.id}>{row.displayName}</MenuItem>)}</TextField>
    <TextField required multiline label="Reason for the change" value={reason} disabled={busy} onChange={event => setReason(event.target.value)} />
    <Button variant="contained" sx={{ alignSelf: 'flex-start' }} disabled={busy || !next || !reason.trim()} onClick={() => { if (window.confirm('Make ' + next!.displayName + ' the holder of this fund?')) send('/funds/' + fund.id + '/custodian', { expectedVersion: fund.version, custodianUserId: custodian, reason: reason.trim() }); }}>Confirm new holder</Button>
  </Stack>;
}

function OpenFund({ scope, busy, send }: { scope: string[]; busy: boolean; send: Send }) {
  const [kind, setKind] = useState<FundKind | ''>(''), [projectId, setProjectId] = useState(''), [custodian, setCustodian] = useState('');
  const query = kind === 'SITE' && projectId ? '?projectId=' + projectId : '';
  const options = useQuery({ queryKey: [...scope, 'custodians', query], enabled: kind !== '', queryFn: () => apiRequest<{ data: { custodians: Person[]; projects: Project[] } }>(root + '/custodians' + query, { cache: 'no-store' }) });
  const people = options.data?.data.custodians ?? [];
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <Typography variant="h6" component="h2">Open a fund</Typography>
    <TextField select label="Fund type" value={kind} disabled={busy} onChange={event => { setKind(event.target.value as FundKind); setProjectId(''); setCustodian(''); }}>
      {Object.entries(fundLabel).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
    </TextField>
    {kind === 'SITE' ? <TextField select required label="Site project" value={projectId} disabled={busy} onChange={event => { setProjectId(event.target.value); setCustodian(''); }}>
      {(options.data?.data.projects ?? []).map(row => <MenuItem key={row.id} value={row.id} sx={{ whiteSpace: 'normal' }}>{projectName(row)}</MenuItem>)}
    </TextField> : null}
    {options.isError ? <Alert severity="error">{message(options.error)}</Alert> : null}
    {kind && (kind !== 'SITE' || projectId) ? <>
      <TextField select required label="Person holding the cash" value={people.some(row => row.id === custodian) ? custodian : ''} disabled={busy || options.isFetching} onChange={event => setCustodian(event.target.value)}>
        {people.map(row => <MenuItem key={row.id} value={row.id}>{row.displayName}</MenuItem>)}
      </TextField>
      <Button variant="contained" disabled={busy || !people.some(row => row.id === custodian)} onClick={() => send('/funds', { kind, custodianUserId: custodian, ...(kind === 'SITE' ? { projectId } : {}) })}>Open fund</Button>
    </> : null}
  </Stack></CardContent></Card>;
}
