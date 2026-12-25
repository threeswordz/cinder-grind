import { useRef, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, CircularProgress, Divider, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { documentsApi } from '../api/documents';
import { EvidencePicker } from './EvidencePicker';
import { requestKeys } from './payment-cheque-policy';
import { isMoney } from './petty-cash-policy';
import { actionLabel, advanceActions, advanceBody, advanceStatus, emptyStep, evidenceKinds, evidenceLabel, recoveryLabel, type AdvanceAction, type AdvanceFacts, type Recovery } from './supplier-advance-policy';

type Person = { id: string; displayName: string };
type Project = { id: string; projectCode: string; projectName: string };
type Supplier = { id: string; supplierCode: string; supplierName: string };
type Evidence = { kind: string; documentId: string; fileName: string };
type Advance = Omit<AdvanceFacts, 'payment'> & {
  id: string; projectId: string; version: number; amount: string; reason: string; recoveryTerms: string; supplier: Supplier; purchaseOrder: { id: string; poNumber: string } | null;
  requestedBy: Person; confirmedBy: Person | null; deductedAmount: string; refundedAmount: string; closeReason: string | null;
  payment: { id: string; paymentNumber: string; state: string; paymentDate: string; supplierAllocations: Array<{ allocatedAmount: string; supplierInvoice: { id: string; supplierInvoiceNumber: string; supplierReference: string } }> } | null;
  events: Array<{ id: string; action: string; amount: string | null; note: string | null; evidence: Evidence[]; recordedAt: string; actor: Person; supplierInvoice: { supplierInvoiceNumber: string } | null }>;
};
type Bill = { id: string; supplierId: string; supplierInvoiceNumber: string; supplierReference: string; availableAmount: string };
type Data = { advances: Advance[]; bills: Bill[]; suppliers: Supplier[]; purchaseOrders: Array<{ id: string; supplierId: string; poNumber: string }> };
type User = { id: string; companyId: string; permissions: string[] };
type Send = (to: string, body: Record<string, unknown>) => void;

const dateLabel = { shrink: true }, wrap = { whiteSpace: 'normal' } as const, decimal = { htmlInput: { inputMode: 'decimal' } } as const;
const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';
const thb = (value: string) => { const [whole, part = ''] = value.split('.'); return 'THB ' + whole!.replace(/\B(?=(\d{3})+$)/g, ',') + '.' + part.padEnd(2, '0'); };

export function SupplierAdvanceWorkspace({ user }: { user: User }) {
  const client = useQueryClient(), keyFor = useRef(requestKeys(() => crypto.randomUUID())), scope = ['supplier-advances', user.companyId, user.id];
  const [chosen, setChosen] = useState('');
  const projects = useQuery({ queryKey: [...scope, 'projects'], queryFn: () => apiRequest<{ data: Project[] }>('/finance/advances/projects', { cache: 'no-store' }) });
  const projectId = projects.data?.data.some(row => row.id === chosen) ? chosen : projects.data?.data.length === 1 ? projects.data.data[0]!.id : '';
  const query = useQuery({ queryKey: [...scope, projectId], enabled: projectId !== '', queryFn: () => apiRequest<{ data: Data }>('/finance/projects/' + projectId + '/advances', { cache: 'no-store' }) });
  const send = useMutation({ mutationFn: ({ to, body }: { to: string; body: Record<string, unknown> }) => apiRequest('/finance' + to, { method: 'POST', body: JSON.stringify({ ...body, requestKey: keyFor.current(to, body) }) }),
    onSettled: () => Promise.all([client.invalidateQueries({ queryKey: scope }), client.invalidateQueries({ queryKey: ['finance'] })]) });
  const busy = send.isPending || query.isFetching, submit: Send = (to, body) => send.mutate({ to, body }), data = query.data?.data;
  if (projects.isPending) return <CircularProgress aria-label="Loading supplier deposits" />;
  if (projects.isError) return <Alert severity="error" action={<Button onClick={() => void projects.refetch()}>Retry</Button>}>{message(projects.error)}</Alert>;
  return <Stack spacing={2}>
    <Typography variant="h5" component="h1">Supplier deposits</Typography>
    {send.isError ? <Alert severity="error">{message(send.error)} If the outcome is uncertain, send the same details again; it will not be recorded twice.</Alert> : null}
    <TextField select label="Project" value={projectId} onChange={event => { setChosen(event.target.value); send.reset(); }}>
      {projects.data.data.map(row => <MenuItem key={row.id} value={row.id} sx={wrap}>{row.projectCode} · {row.projectName}</MenuItem>)}
    </TextField>
    {projectId && query.isPending ? <CircularProgress size={20} aria-label="Loading deposits" /> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>{message(query.error)}</Alert> : null}
    {data && !query.isError ? <>
      {user.permissions.includes('finance.advance.request') ? <NewDeposit key={projectId + ':' + data.advances.length} projectId={projectId} data={data} user={user} busy={busy} send={submit} /> : null}
      {!data.advances.length ? <Typography color="text.secondary">No deposits for this project.</Typography> : null}
      {data.advances.map(row => <DepositCard key={row.id + ':' + row.version + ':' + (row.payment?.state ?? '')} row={row} bills={data.bills} user={user} busy={busy} send={submit} />)}
    </> : null}
  </Stack>;
}

function NewDeposit({ projectId, data, user, busy, send }: { projectId: string; data: Data; user: User; busy: boolean; send: Send }) {
  const [open, setOpen] = useState(false), [supplierId, setSupplier] = useState(''), [purchaseOrderId, setOrder] = useState(''), [amount, setAmount] = useState('');
  const [reason, setReason] = useState(''), [recovery, setRecovery] = useState<Recovery | ''>(''), [terms, setTerms] = useState(''), [files, setFiles] = useState<Record<string, string>>({});
  const orders = data.purchaseOrders.filter(row => row.supplierId === supplierId), kinds = evidenceKinds(purchaseOrderId !== '');
  const ready = supplierId && isMoney(amount) && reason.trim() && recovery && terms.trim() && kinds.every(kind => files[kind]);
  if (!open) return <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>Request a deposit</Button>;
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <Typography variant="h6" component="h2">Request a deposit</Typography>
    <TextField select required label="Supplier" value={supplierId} disabled={busy} onChange={event => { setSupplier(event.target.value); setOrder(''); }}>
      {data.suppliers.map(row => <MenuItem key={row.id} value={row.id} sx={wrap}>{row.supplierCode} · {row.supplierName}</MenuItem>)}
    </TextField>
    <TextField select label="Purchase order" value={purchaseOrderId} disabled={busy || !supplierId} onChange={event => setOrder(event.target.value)} slotProps={{ inputLabel: dateLabel, select: { displayEmpty: true } }}>
      <MenuItem value="">No purchase order yet</MenuItem>{orders.map(row => <MenuItem key={row.id} value={row.id}>{row.poNumber}</MenuItem>)}
    </TextField>
    {!purchaseOrderId ? <Alert severity="info">Without a purchase order, the agreement must be confirmed before payment.</Alert> : null}
    <TextField required label="Deposit amount (THB)" value={amount} disabled={busy} slotProps={decimal} onChange={event => setAmount(event.target.value.trim())} />
    <TextField required multiline minRows={2} label="Why a deposit is needed, and for which work" value={reason} disabled={busy} onChange={event => setReason(event.target.value)} />
    <TextField select required label="How it is deducted" value={recovery} disabled={busy} onChange={event => setRecovery(event.target.value as Recovery)}>
      {Object.entries(recoveryLabel).map(([value, label]) => <MenuItem key={value} value={value} sx={wrap}>{label}</MenuItem>)}
    </TextField>
    <TextField required multiline label="Agreed deduction terms" value={terms} disabled={busy} onChange={event => setTerms(event.target.value)} />
    {kinds.map(kind => <EvidencePicker key={kind} projectId={projectId} label={evidenceLabel[kind]!} value={files[kind] ?? ''} permissions={user.permissions} disabled={busy} onChange={id => setFiles(old => ({ ...old, [kind]: id }))} />)}
    <Button variant="contained" disabled={busy || !ready} onClick={() => send('/projects/' + projectId + '/advances', { supplierId, ...(purchaseOrderId ? { purchaseOrderId } : {}), amount, reason: reason.trim(), recovery,
      recoveryTerms: terms.trim(), evidence: kinds.map(kind => ({ kind, documentId: files[kind] })) })}>Send deposit request</Button>
  </Stack></CardContent></Card>;
}

function DepositCard({ row, bills, user, busy, send }: { row: Advance; bills: Bill[]; user: User; busy: boolean; send: Send }) {
  const actions = advanceActions(row, user), [action, setAction] = useState<AdvanceAction | ''>(''), [form, setForm] = useState(emptyStep);
  const chosen = action && actions.includes(action) ? action : '', body = chosen ? advanceBody(chosen, row, form) : null, set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change }));
  const linked = row.payment?.supplierAllocations ?? [], choices = bills.filter(bill => bill.supplierId === row.supplier.id && !linked.some(item => item.supplierInvoice.id === bill.id)).map(bill => ({ id: bill.id, text: bill.supplierInvoiceNumber + ' · ' + bill.supplierReference + ' · ' + thb(bill.availableAmount) + ' unpaid' }));
  const download = useMutation({ mutationFn: async (file: Evidence) => {
    const result = await documentsApi.downloadProjectDocument(row.projectId, file.documentId), url = URL.createObjectURL(result.blob), link = document.createElement('a');
    link.href = url; link.download = result.fileName ?? file.fileName; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  } });
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
      <Typography fontWeight={600}>{row.supplier.supplierName} · {thb(row.amount)}</Typography><Chip size="small" label={advanceStatus(row)} color={row.state === 'CANCELLED' ? 'warning' : row.paid ? 'success' : 'default'} />
    </Stack>
    <Typography sx={{ overflowWrap: 'anywhere' }}>{row.reason}</Typography>
    <Typography variant="body2">{row.purchaseOrder ? 'Purchase order ' + row.purchaseOrder.poNumber : 'No purchase order'} · {recoveryLabel[row.recovery]}: {row.recoveryTerms}</Typography>
    <Typography variant="body2">Requested by {row.requestedBy.displayName}{row.confirmedBy ? ' · agreement confirmed by ' + row.confirmedBy.displayName : ''}{row.payment ? ' · payment ' + row.payment.paymentNumber : ''}</Typography>
    {row.paid ? <Typography variant="body2" fontWeight={600}>Deducted {thb(row.deductedAmount)} · refunded {thb(row.refundedAmount)} · left {thb(row.remainingAmount)}</Typography> : null}
    {row.paid ? linked.map(item => <Typography key={item.supplierInvoice.id} variant="body2">Bill {item.supplierInvoice.supplierInvoiceNumber}: {thb(item.allocatedAmount)}</Typography>) : null}
    {row.refundDueReason ? <Typography variant="body2">Refund requested: {row.refundDueReason}</Typography> : null}{row.closeReason ? <Typography variant="body2">Closed: {row.closeReason}</Typography> : null}
    {user.permissions.includes('documents.document.view') ? row.events.flatMap(event => event.evidence).map((file, i) => <Button key={i} size="small" sx={{ alignSelf: 'flex-start', overflowWrap: 'anywhere' }} disabled={download.isPending} onClick={() => download.mutate(file)}>{evidenceLabel[file.kind]}: {file.fileName}</Button>) : null}
    {download.isError ? <Alert severity="error">{message(download.error)}</Alert> : null}
    {row.events.map(event => <Typography key={event.id} variant="caption" color="text.secondary">{new Date(event.recordedAt).toLocaleString()} · {event.action.toLowerCase().replace('_', ' ')}{event.amount ? ' ' + thb(event.amount) : ''}{event.supplierInvoice ? ' · bill ' + event.supplierInvoice.supplierInvoiceNumber : ''} · {event.actor.displayName}{event.note ? ' · ' + event.note : ''}</Typography>)}
    {actions.length ? <><Divider /><TextField select label="Next step" value={chosen} disabled={busy} onChange={event => { setAction(event.target.value as AdvanceAction); setForm(emptyStep); }}>
      {actions.map(name => <MenuItem key={name} value={name}>{actionLabel[name]}</MenuItem>)}</TextField>
      {chosen === 'pay' ? <><Alert severity="info">This creates a draft in Payments. It still needs payment approval there.</Alert><TextField required label="Payment method" value={form.method} disabled={busy} onChange={event => set({ method: event.target.value })} /></> : null}
      {chosen === 'apply' ? <TextField select required label="Bill" value={choices.some(item => item.id === form.invoiceId) ? form.invoiceId : ''} disabled={busy || !choices.length} helperText={choices.length ? '' : 'No approved unpaid bill from this supplier.'} onChange={event => set({ invoiceId: event.target.value })}>
        {choices.map(item => <MenuItem key={item.id} value={item.id} sx={wrap}>{item.text}</MenuItem>)}</TextField> : null}
      {chosen === 'apply' && row.recovery === 'FIRST_BILL' ? <Typography variant="body2">As much as possible is deducted automatically.</Typography> : null}
      {chosen === 'apply' ? <Alert severity="warning">Check the bill first. A deduction cannot be undone.</Alert> : null}
      {chosen === 'refund' || chosen === 'apply' && row.recovery === 'INSTALMENTS' ? <TextField required label={chosen === 'refund' ? 'Refund amount (THB)' : 'Instalment to deduct (THB)'} value={form.amount} disabled={busy} slotProps={decimal} onChange={event => set({ amount: event.target.value.trim() })} /> : null}
      {chosen === 'pay' || chosen === 'refund' ? <TextField required type="date" label={chosen === 'pay' ? 'Payment date' : 'Refund date'} value={form.date} disabled={busy} slotProps={{ inputLabel: dateLabel }} onChange={event => set({ date: event.target.value })} /> : null}
      {chosen === 'refund' ? <EvidencePicker projectId={row.projectId} label={evidenceLabel.REFUND_PROOF!} value={form.proof} permissions={user.permissions} disabled={busy} onChange={proof => set({ proof })} /> : null}
      {chosen === 'cancel' || chosen === 'refund-due' ? <TextField required multiline label="Reason" value={form.reason} disabled={busy} onChange={event => set({ reason: event.target.value })} /> : null}
      {chosen ? <Button variant="contained" color={chosen === 'cancel' ? 'error' : 'primary'} disabled={busy || !body} onClick={() => { if (body && window.confirm(actionLabel[chosen] + ' for ' + row.supplier.supplierName + '?')) send('/advances/' + row.id + '/' + chosen, body); }}>{actionLabel[chosen]}</Button> : null}
    </> : null}
  </Stack></CardContent></Card>;
}
