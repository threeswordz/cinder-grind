import { useContext, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, MenuItem, Stack, TextField, Typography } from '@mui/material';

import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { EvidencePicker } from './EvidencePicker';
import { dateShrink, decimalInput, StepHistory, thb, useProjectSteps, type StepEvent, type StepSend, type StepUser } from './finance-step-ui';
import { certificateMissing, emptyIncome, emptyIncomeStep, incomeActions, incomeBody, incomeKinds, incomeMethods, incomePapers, incomeStepBody, incomeWords, netReceived, waitsForOther, type IncomeAction, type IncomeFacts, type IncomeKind, type IncomeMethod, type IncomeWords, type NewIncome } from './other-income-policy';

type Person = { id: string; displayName: string };
type Income = Omit<IncomeFacts, 'preparedBy' | 'events'> & { id: string; projectId: string; version: number; kind: IncomeKind; payerName: string; payerTaxId: string | null; description: string; amount: string; agreedOn: string; dueOn: string | null; rentalFrom: string | null; rentalThrough: string | null;
  receivedOn: string | null; receivedReference: string | null; closeReason: string | null; preparedBy: Person; approvedBy: Person | null; events: StepEvent[] };
type Shared = { t: IncomeWords; user: StepUser; busy: boolean; send: StepSend };
const day = (value: string | null) => value?.slice(0, 10) ?? '';

export function OtherIncomeWorkspace({ user }: { user: StepUser }) {
  const locale = useContext(MonetaryLocaleContext), t = incomeWords[locale], { projectId, data, busy, send, header } = useProjectSteps<Income[]>('other-income', user, t);
  return <Stack spacing={2} lang={locale}><Typography variant="h5" component="h1">{t.title}</Typography><Typography variant="body2" color="text.secondary">{t.intro}</Typography>{header}
    {data ? <>{user.permissions.includes('finance.other_income.prepare') ? <NewRecord key={projectId + ':' + data.length} t={t} projectId={projectId} user={user} busy={busy} send={send} /> : null}
      {!data.length ? <Typography color="text.secondary">{t.none}</Typography> : null}
      {data.map(row => <IncomeCard key={row.id + ':' + row.version} t={t} row={row} user={user} busy={busy} send={send} />)}</> : null}
  </Stack>;
}
const Papers = ({ t, user, busy, projectId, papers, files, set }: Omit<Shared, 'send'> & { projectId: string; papers: ReturnType<typeof incomePapers>; files: NewIncome['files']; set: (files: NewIncome['files']) => void }) => <>{papers.map(({ kind, optional }) =>
  <EvidencePicker key={kind} projectId={projectId} label={t[kind] + (optional ? ' (' + t.optional + ')' : '')} optional={optional} words={{ ...t, project: t.pick, claim: t.pick }} value={files[kind] ?? ''} permissions={user.permissions} disabled={busy} onChange={id => set({ ...files, [kind]: id })} />)}</>;

function NewRecord({ t, projectId, user, busy, send }: Shared & { projectId: string }) {
  const [open, setOpen] = useState(false), [form, setForm] = useState(emptyIncome), set = (change: Partial<NewIncome>) => setForm(old => ({ ...old, ...change })), body = incomeBody(form);
  const field = (key: 'payerName' | 'payerTaxId' | 'payerAddress' | 'description', max: number, required = false) => <TextField required={required} multiline={key === 'description'} label={t[key]} value={form[key]} disabled={busy} slotProps={{ htmlInput: { maxLength: max } }} onChange={event => set({ [key]: event.target.value })} />;
  const date = (key: 'agreedOn' | 'dueOn' | 'rentalFrom' | 'rentalThrough', required = false) => <TextField required={required} type="date" label={t[key]} value={form[key]} disabled={busy} slotProps={dateShrink} onChange={event => set({ [key]: event.target.value })} />;
  if (!open) return <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{t.add}</Button>;
  return <Card variant="outlined"><CardContent><Stack spacing={2}><Typography variant="h6" component="h2">{t.add}</Typography>
    <TextField select required label={t.kind} value={form.kind} disabled={busy} onChange={event => set({ kind: event.target.value as IncomeKind })}>{incomeKinds.map(kind => <MenuItem key={kind} value={kind}>{t[kind]}</MenuItem>)}</TextField>
    {field('payerName', 200, true)}{field('payerTaxId', 20)}{field('payerAddress', 500)}{field('description', 5000, true)}
    <TextField required label={t.amount} value={form.amount} disabled={busy} slotProps={decimalInput} onChange={event => set({ amount: event.target.value.trim() })} />
    {date('agreedOn', true)}{date('dueOn')}{form.kind === 'RENTAL' ? <>{date('rentalFrom', true)}{date('rentalThrough', true)}</> : null}
    <Papers t={t} user={user} busy={busy} projectId={projectId} papers={incomePapers('create', '')} files={form.files} set={files => set({ files })} />
    <Stack direction="row" spacing={1}><Button variant="contained" disabled={busy || !body} onClick={() => { if (body) send('/projects/' + projectId + '/other-income', body); }}>{t.send}</Button><Button disabled={busy} onClick={() => setOpen(false)}>{t.cancelForm}</Button></Stack>
  </Stack></CardContent></Card>;
}

function IncomeCard({ t, row, user, busy, send }: Shared & { row: Income }) {
  const actions = incomeActions(row, user), [action, setAction] = useState<IncomeAction | ''>(''), [form, setForm] = useState(emptyIncomeStep), set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change }));
  const chosen = action && actions.includes(action) ? action : '', body = chosen ? incomeStepBody(chosen, row.version, row.amount, form) : null, net = netReceived(row.amount, form.withheld);
  return <Card variant="outlined"><CardContent sx={{ overflowWrap: 'anywhere' }}><Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography fontWeight={600}>{row.payerName} · {thb(row.amount)}</Typography><Chip size="small" label={t[row.state]} color={row.state === 'RECEIVED' ? 'success' : ['REJECTED', 'CANCELLED'].includes(row.state) ? 'warning' : 'default'} /></Stack>
    <Typography variant="body2">{t[row.kind]} · {row.description}</Typography>
    <Typography variant="body2" color="text.secondary">{t.agreedOn}: {day(row.agreedOn)}{row.dueOn ? ' · ' + t.dueOn + ': ' + day(row.dueOn) : ''}{row.rentalFrom ? ' · ' + t.RENTAL + ': ' + day(row.rentalFrom) + ' – ' + day(row.rentalThrough) : ''}{row.payerTaxId ? ' · ' + t.payerTaxId + ': ' + row.payerTaxId : ''}</Typography>
    {row.receivedMethod ? <Typography variant="body2">{t[row.receivedMethod]}{row.receivedReference ? ' ' + row.receivedReference : ''} · {day(row.receivedOn)} · {t.net}: {thb(netReceived(row.amount, row.withheldAmount ?? '') ?? row.amount)}{Number(row.withheldAmount) > 0 ? ' · ' + t.WHT_CERTIFICATE + ': ' + thb(row.withheldAmount!) : ''}</Typography> : null}
    {certificateMissing(row) ? <Alert severity="warning">{t.certificate}</Alert> : null}
    {row.closeReason ? <Typography variant="body2">{t.reason}: {row.closeReason}</Typography> : null}
    <StepHistory projectId={row.projectId} events={row.events} labels={t} actions={t} user={user} />
    {waitsForOther(row, user) ? <Alert severity="info">{t.ownRecord}</Alert> : null}
    {actions.length ? <TextField select label={t.next} value={chosen} disabled={busy} onChange={event => { setAction(event.target.value as IncomeAction); setForm(emptyIncomeStep); }}>{actions.map(name => <MenuItem key={name} value={name}>{t[name]}</MenuItem>)}</TextField> : null}
    {chosen === 'receive' ? <><TextField select required label={t.method} value={form.method} disabled={busy} onChange={event => set({ method: event.target.value as IncomeMethod, files: {} })}>{incomeMethods.map(name => <MenuItem key={name} value={name}>{t[name]}</MenuItem>)}</TextField>
      <TextField required type="date" label={t.date} value={form.date} disabled={busy} slotProps={dateShrink} onChange={event => set({ date: event.target.value })} />
      <TextField required={form.method !== 'CASH'} label={t.reference} value={form.reference} disabled={busy} slotProps={{ htmlInput: { maxLength: 200 } }} onChange={event => set({ reference: event.target.value })} />
      <TextField required label={t.withheld} value={form.withheld} disabled={busy} slotProps={decimalInput} helperText={net ? t.net + ': ' + thb(net) : ' '} onChange={event => set({ withheld: event.target.value.trim() })} /></> : null}
    {chosen === 'return' ? <Alert severity="info">{t.backInfo}</Alert> : null}
    {chosen ? <Papers t={t} user={user} busy={busy} projectId={row.projectId} papers={incomePapers(chosen, form.method)} files={form.files} set={files => set({ files })} /> : null}
    {chosen && ['reject', 'cancel', 'return'].includes(chosen) ? <TextField required multiline label={t.reason} value={form.reason} disabled={busy} slotProps={{ htmlInput: { maxLength: 5000 } }} onChange={event => set({ reason: event.target.value })} /> : null}
    {chosen ? <Button variant="contained" sx={{ alignSelf: 'flex-start' }} color={['reject', 'cancel', 'return'].includes(chosen) ? 'error' : 'primary'} disabled={busy || !body} onClick={() => { if (body && window.confirm(t.confirm + ': ' + t[chosen] + ' · ' + thb(chosen === 'receive' && net ? net : row.amount))) send('/other-income/' + row.id + '/' + chosen, body); }}>{t[chosen]}</Button> : null}
  </Stack></CardContent></Card>;
}
