import { useContext, useState } from 'react';
import { Alert, Button, Card, CardContent, Checkbox, Chip, FormControlLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';

import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { EvidencePicker } from './EvidencePicker';
import { StepHistory, thb, useProjectSteps, wrapText, type StepEvent, type StepSend, type StepUser } from './finance-step-ui';
import { correctionKinds, emptyHoldForm, holdBody, holdStepBody, holdWords, type HoldAction, type HoldDifference, type HoldForm, type HoldLine, type HoldWords } from './invoice-hold-policy';

type Hold = { invoiceId: string; projectId: string; version: number; state: 'HELD' | 'CORRECTED' | 'RELEASED'; number: string; reference: string; supplier: string; invoiceState: string; amount: string;
  lines: HoldLine[]; reviewPin: string; differences: HoldDifference[]; actions: HoldAction[]; events: StepEvent[] };
type Choice = { id: string; number: string; reference: string; supplier: string; amount: string; version: number };
type Holds = { canHold: boolean; truncated: boolean; holds: Hold[]; invoices: Choice[] };

export function InvoiceHoldWorkspace({ user }: { user: StepUser }) {
  const locale = useContext(MonetaryLocaleContext), t = holdWords[locale], { projectId, data, busy, send, header } = useProjectSteps<Holds>('invoice-holds', user);
  return <Stack spacing={2} lang={locale}><Typography variant="h5" component="h1">{t.title}</Typography><Typography variant="body2" color="text.secondary">{t.intro}</Typography>{header}
    {data ? <>{data.canHold ? <NewHold key={projectId + ':' + data.holds.map(row => row.version).join()} t={t} projectId={projectId} invoices={data.invoices} user={user} busy={busy} send={send} /> : null}
      {data.truncated ? <Alert severity="info">{t.truncated}</Alert> : null}
      {!data.holds.length ? <Typography color="text.secondary">{t.none}</Typography> : null}
      {data.holds.map(row => <HoldCard key={row.invoiceId + ':' + row.version} t={t} row={row} user={user} busy={busy} send={send} />)}</> : null}
  </Stack>;
}

function NewHold({ t, projectId, invoices, user, busy, send }: { t: HoldWords; projectId: string; invoices: Choice[]; user: StepUser; busy: boolean; send: StepSend }) {
  const [open, setOpen] = useState(false), [id, setId] = useState(''), [form, setForm] = useState<HoldForm>(emptyHoldForm), chosen = invoices.find(row => row.id === id), body = chosen ? holdBody(form, chosen.version) : null;
  if (!open) return <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{t.place}</Button>;
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <Typography variant="h6" component="h2">{t.place}</Typography>
    <TextField select required label={t.invoice} value={chosen ? id : ''} disabled={busy} onChange={event => setId(event.target.value)}>{invoices.map(row => <MenuItem key={row.id} value={row.id} sx={wrapText}>{row.number} · {row.supplier} · {row.reference} · {thb(row.amount)}</MenuItem>)}</TextField>
    <Stack role="group" aria-label={t.difference}><Typography variant="body2">{t.difference}</Typography>{(['QUANTITY', 'PRICE'] as const).map(kind => <FormControlLabel key={kind} label={t[kind]} control={<Checkbox checked={form.differences.includes(kind)} disabled={busy}
      onChange={event => setForm(old => ({ ...old, differences: event.target.checked ? [...old.differences, kind] : old.differences.filter(row => row !== kind) }))} />} />)}</Stack>
    <TextField required multiline minRows={2} label={t.reason} value={form.note} disabled={busy} slotProps={{ htmlInput: { maxLength: 5000 } }} onChange={event => setForm(old => ({ ...old, note: event.target.value }))} />
    <Files kinds={['ORIGINAL_INVOICE']} t={t} projectId={projectId} form={form} setForm={setForm} user={user} busy={busy} />
    <Stack direction="row" spacing={1}><Button variant="contained" color="warning" disabled={busy || !body} onClick={() => { if (body) send('/invoice-holds/' + id + '/hold', body); }}>{t.hold}</Button><Button disabled={busy} onClick={() => { setOpen(false); setForm(emptyHoldForm); setId(''); }}>{t.cancel}</Button></Stack>
  </Stack></CardContent></Card>;
}

function Files({ kinds, t, projectId, form, setForm, user, busy }: { kinds: readonly ('ORIGINAL_INVOICE' | typeof correctionKinds[number])[]; t: HoldWords; projectId: string; form: HoldForm; setForm: (change: (old: HoldForm) => HoldForm) => void; user: StepUser; busy: boolean }) {
  return <>{kinds.map(kind => <EvidencePicker key={kind} projectId={projectId} label={t[kind]} value={form.files[kind] ?? ''} permissions={user.permissions} disabled={busy} onChange={id => setForm(old => ({ ...old, files: { ...old.files, [kind]: id } }))} />)}</>;
}

function Lines({ t, lines }: { t: HoldWords; lines: HoldLine[] }) {
  return <>{lines.map(line => <Stack key={line.lineNo} sx={{ overflowWrap: 'anywhere' }}>
    <Typography variant="body2" fontWeight={600}>{t.line} {line.lineNo}: {line.description} · {thb(line.amount)}</Typography>
    {line.order ? <Typography variant="body2">{t.order} {line.order.number}: {line.order.quantity} {line.order.uom} × {line.order.unitPrice} = {thb(line.order.amount)}</Typography> : null}
    {line.receipt ? <><Typography variant="body2">{t.receipt} {line.receipt.number}: {line.receipt.quantity} {line.receipt.uom}</Typography>
      {line.receipt.amountAtOrderPrice === null ? <Typography variant="body2">{t.noFigure}</Typography> : <Typography variant="body2" color={/^-?0\.00$/.test(line.receipt.difference!) ? undefined : 'warning.main'}>{t.expected}: {thb(line.receipt.amountAtOrderPrice)} · {t.gap}: {line.receipt.difference}</Typography>}</> : null}
    {!line.order && !line.receipt ? <Typography variant="body2" color="text.secondary">{t.noSource}</Typography> : null}
  </Stack>)}</>;
}

function HoldCard({ t, row, user, busy, send }: { t: HoldWords; row: Hold; user: StepUser; busy: boolean; send: StepSend }) {
  const [action, setAction] = useState<HoldAction | ''>(''), [form, setForm] = useState<HoldForm>(emptyHoldForm), chosen = action && row.actions.includes(action) ? action : '', body = chosen ? holdStepBody(chosen, form, row.version, row.reviewPin) : null;
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography fontWeight={600}>{row.number} · {row.supplier} · {thb(row.amount)}</Typography>
      <Chip size="small" label={t[row.state]} color={row.state === 'RELEASED' ? 'success' : row.state === 'HELD' ? 'warning' : 'info'} />{row.differences.map(kind => <Chip key={kind} size="small" variant="outlined" label={t[kind]} />)}</Stack>
    <Typography variant="body2">{row.reference}</Typography><Lines t={t} lines={row.lines} />
    <StepHistory projectId={row.projectId} events={row.events.map(event => ({ ...event, action: t[event.action as 'HOLD' | 'CORRECT' | 'RETURN' | 'RELEASE'] ?? event.action }))} labels={t} user={user} />
    {row.actions.length ? <TextField select label={t.nextStep} value={chosen} disabled={busy} onChange={event => { setAction(event.target.value as HoldAction); setForm(emptyHoldForm); }}>{row.actions.map(name => <MenuItem key={name} value={name}>{t[name]}</MenuItem>)}</TextField> : null}
    {chosen === 'release' ? <Alert severity="warning">{t.releaseWarning}{row.invoiceState === 'APPROVED' ? ' ' + t.approvedWarning : ''}</Alert> : null}
    {chosen === 'correct' ? <Files kinds={correctionKinds} t={t} projectId={row.projectId} form={form} setForm={setForm} user={user} busy={busy} /> : null}
    {chosen ? <><TextField required={chosen !== 'release'} multiline label={chosen === 'correct' ? t.correctNote : chosen === 'return' ? t.returnNote : t.releaseNote} value={form.note} disabled={busy} slotProps={{ htmlInput: { maxLength: 5000 } }} onChange={event => setForm(old => ({ ...old, note: event.target.value }))} />
      <Button variant="contained" disabled={busy || !body} onClick={() => { if (body) send('/invoice-holds/' + row.invoiceId + '/' + chosen, body); }}>{t[chosen]}</Button></> : null}
  </Stack></CardContent></Card>;
}
