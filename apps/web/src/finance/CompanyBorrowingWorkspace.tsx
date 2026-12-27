import { useContext, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, MenuItem, Stack, TextField, Typography } from '@mui/material';

import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { EvidencePicker } from './EvidencePicker';
import { dateShrink, decimalInput, StepHistory, thb, useCompanySteps, type StepEvent, type StepSend, type StepUser } from './finance-step-ui';
import { borrowingActions, borrowingBody, borrowingMethods, borrowingPapers, borrowingStepBody, borrowingWords, emptyBorrowing, emptyBorrowingStep, lenderKinds, needsReason, receiptActions, waitsForOther, type BorrowingAction, type BorrowingFacts, type BorrowingMethod, type BorrowingWords, type LenderKind, type NewBorrowing, type ReceiptFacts } from './company-borrowing-policy';

type Person = { id: string; displayName: string };
type Receipt = ReceiptFacts & { id: string; amount: string; receivedOn: string; reference: string | null; recordedBy: Person; decidedBy: Person | null };
type Borrowing = Omit<BorrowingFacts, 'receipts'> & { id: string; version: number; lenderKind: LenderKind; lenderName: string; lenderTaxId: string | null; agreementReference: string; agreedOn: string; purpose: string; principal: string; interestTerms: string | null; closeReason: string | null; received: string;
  preparedBy: Person; approvedBy: Person | null; receipts: Receipt[]; events: StepEvent[] };
type Shared = { t: BorrowingWords; user: StepUser; busy: boolean; send: StepSend };
const day = (value: string) => value.slice(0, 10), STORE = '/finance/borrowings/files';

export function CompanyBorrowingWorkspace({ user }: { user: StepUser }) {
  const locale = useContext(MonetaryLocaleContext), t = borrowingWords[locale], { data, busy, send, header } = useCompanySteps<Borrowing[]>('borrowings', user, t);
  return <Stack spacing={2} lang={locale}><Typography variant="h5" component="h1">{t.title}</Typography><Typography variant="body2" color="text.secondary">{t.intro}</Typography><Alert severity="info">{t.notYet}</Alert>{header}
    {data ? <>{user.permissions.includes('finance.borrowing.prepare') ? <NewRecord key={data.length} t={t} user={user} busy={busy} send={send} /> : null}
      {!data.length ? <Typography color="text.secondary">{t.none}</Typography> : null}
      {data.map(row => <BorrowingCard key={row.id + ':' + row.version} t={t} row={row} user={user} busy={busy} send={send} />)}</> : null}
  </Stack>;
}
const Papers = ({ t, user, busy, papers, files, set }: Omit<Shared, 'send'> & { papers: ReturnType<typeof borrowingPapers>; files: NewBorrowing['files']; set: (files: NewBorrowing['files']) => void }) => <>{papers.map(({ kind, optional }) =>
  <EvidencePicker key={kind} projectId={null} store={STORE} label={t[kind] + (optional ? ' (' + t.optional + ')' : '')} optional={optional} words={{ ...t, project: t.pick, claim: t.pick }} value={files[kind] ?? ''} permissions={user.permissions} disabled={busy} onChange={id => set({ ...files, [kind]: id })} />)}</>;

function NewRecord({ t, user, busy, send }: Shared) {
  const [open, setOpen] = useState(false), [form, setForm] = useState(emptyBorrowing), set = (change: Partial<NewBorrowing>) => setForm(old => ({ ...old, ...change })), body = borrowingBody(form);
  const field = (key: 'lenderName' | 'lenderTaxId' | 'lenderAddress' | 'agreementReference' | 'purpose' | 'interestTerms', max: number, required = false) => <TextField required={required} multiline={key === 'purpose' || key === 'interestTerms'} label={t[key]} value={form[key]} disabled={busy} slotProps={{ htmlInput: { maxLength: max } }} onChange={event => set({ [key]: event.target.value })} />;
  if (!open) return <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{t.add}</Button>;
  return <Card variant="outlined"><CardContent><Stack spacing={2}><Typography variant="h6" component="h2">{t.add}</Typography>
    <TextField select required label={t.lenderKind} value={form.lenderKind} disabled={busy} onChange={event => set({ lenderKind: event.target.value as LenderKind })}>{lenderKinds.map(kind => <MenuItem key={kind} value={kind}>{t[kind]}</MenuItem>)}</TextField>
    {field('lenderName', 200, true)}{field('lenderTaxId', 20)}{field('lenderAddress', 500)}{field('agreementReference', 100, true)}
    <TextField required type="date" label={t.agreedOn} value={form.agreedOn} disabled={busy} slotProps={dateShrink} onChange={event => set({ agreedOn: event.target.value })} />
    {field('purpose', 5000, true)}
    <TextField required label={t.principal} value={form.principal} disabled={busy} slotProps={decimalInput} onChange={event => set({ principal: event.target.value.trim() })} />
    <TextField select required label={t.interest} value={form.interest} disabled={busy} onChange={event => set({ interest: event.target.value as 'yes' | 'no' })}><MenuItem value="yes">{t.yes}</MenuItem><MenuItem value="no">{t.no}</MenuItem></TextField>
    {form.interest === 'yes' ? field('interestTerms', 5000, true) : null}
    <Papers t={t} user={user} busy={busy} papers={borrowingPapers('create', '')} files={form.files} set={files => set({ files })} />
    <Stack direction="row" spacing={1}><Button variant="contained" disabled={busy || !body} onClick={() => { if (body) send('/borrowings', body); }}>{t.send}</Button><Button disabled={busy} onClick={() => setOpen(false)}>{t.cancelForm}</Button></Stack>
  </Stack></CardContent></Card>;
}

function BorrowingCard({ t, row, user, busy, send }: Shared & { row: Borrowing }) {
  const step = { t, user, busy, send, row };
  return <Card variant="outlined"><CardContent sx={{ overflowWrap: 'anywhere' }}><Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography fontWeight={600}>{row.lenderName} · {thb(row.principal)}</Typography><Chip size="small" label={t[row.state]} color={row.state === 'APPROVED' ? 'success' : row.state === 'SUBMITTED' ? 'default' : 'warning'} /></Stack>
    <Typography variant="body2">{t[row.lenderKind]} · {row.agreementReference} · {row.purpose}</Typography>
    <Typography variant="body2" color="text.secondary">{t.agreedOn}: {day(row.agreedOn)}{row.lenderTaxId ? ' · ' + t.lenderTaxId + ': ' + row.lenderTaxId : ''}</Typography>
    <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{row.interestTerms === null ? t.no : t.interestTerms + ': ' + row.interestTerms}</Typography>
    {row.state === 'APPROVED' ? <Typography variant="body2">{t.received}: {thb(row.received)} · {t.remaining}: {thb(row.remaining)}</Typography> : null}
    {row.closeReason ? <Typography variant="body2">{t.reason}: {row.closeReason}</Typography> : null}
    {waitsForOther(row.state, row.preparedBy, user) ? <Alert severity="info">{t.ownRecord}</Alert> : null}
    <NextStep {...step} receipt={null} actions={borrowingActions(row, user)} />
    {row.receipts.map(item => <Card key={item.id} variant="outlined"><CardContent><Stack spacing={1}>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography variant="body2" fontWeight={600}>{thb(item.amount)} · {t[item.method]}{item.reference ? ' ' + item.reference : ''} · {day(item.receivedOn)}</Typography><Chip size="small" label={t[item.state]} color={item.state === 'CONFIRMED' ? 'success' : item.state === 'RECORDED' ? 'default' : 'warning'} /></Stack>
      {waitsForOther(item.state, item.recordedBy, user) ? <Alert severity="info">{t.ownRecord}</Alert> : null}
      <NextStep {...step} receipt={item} actions={receiptActions(item, user)} />
    </Stack></CardContent></Card>)}
    <StepHistory projectId="" store={STORE} events={row.events} labels={t} actions={t} user={user} />
  </Stack></CardContent></Card>;
}
function NextStep({ t, user, busy, send, row, receipt, actions }: Shared & { row: Borrowing; receipt: Receipt | null; actions: readonly BorrowingAction[] }) {
  const [action, setAction] = useState<BorrowingAction | ''>(''), [form, setForm] = useState(emptyBorrowingStep), set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change }));
  const chosen = action && actions.includes(action) ? action : '', body = chosen ? borrowingStepBody(chosen, row.version, row.remaining, receipt?.id ?? null, form) : null;
  if (!actions.length) return null;
  return <><TextField select label={t.next} value={chosen} disabled={busy} onChange={event => { setAction(event.target.value as BorrowingAction); setForm(emptyBorrowingStep); }}>{actions.map(name => <MenuItem key={name} value={name}>{t[name]}</MenuItem>)}</TextField>
    {chosen === 'receive' ? <><TextField required label={t.amount} value={form.amount} disabled={busy} slotProps={decimalInput} helperText={t.remaining + ': ' + thb(row.remaining)} onChange={event => set({ amount: event.target.value.trim() })} />
      <TextField select required label={t.method} value={form.method} disabled={busy} onChange={event => set({ method: event.target.value as BorrowingMethod, files: {} })}>{borrowingMethods.map(name => <MenuItem key={name} value={name}>{t[name]}</MenuItem>)}</TextField>
      <TextField required type="date" label={t.date} value={form.date} disabled={busy} slotProps={dateShrink} onChange={event => set({ date: event.target.value })} />
      <TextField required={form.method !== 'CASH'} label={t.reference} value={form.reference} disabled={busy} slotProps={{ htmlInput: { maxLength: 200 } }} onChange={event => set({ reference: event.target.value })} /></> : null}
    {chosen ? <Papers t={t} user={user} busy={busy} papers={borrowingPapers(chosen, form.method)} files={form.files} set={files => set({ files })} /> : null}
    {chosen && needsReason(chosen) ? <TextField required multiline label={t.reason} value={form.reason} disabled={busy} slotProps={{ htmlInput: { maxLength: 5000 } }} onChange={event => set({ reason: event.target.value })} /> : null}
    {chosen ? <Button variant="contained" sx={{ alignSelf: 'flex-start' }} color={needsReason(chosen) ? 'error' : 'primary'} disabled={busy || !body} onClick={() => { if (body && window.confirm(t.sure + ': ' + t[chosen] + ' · ' + thb(chosen === 'receive' ? form.amount : receipt?.amount ?? row.principal))) send('/borrowings/' + row.id + '/' + chosen, body); }}>{t[chosen]}</Button> : null}</>;
}
