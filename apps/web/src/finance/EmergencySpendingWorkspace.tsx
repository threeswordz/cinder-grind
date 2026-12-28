import { useContext, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, MenuItem, Stack, TextField, Typography } from '@mui/material';

import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { EvidencePicker } from './EvidencePicker';
import { dateShrink, decimalInput, StepHistory, thb, useProjectSteps, wrapText, type StepEvent, type StepSend, type StepUser } from './finance-step-ui';
import { checkDue, emergencyActions, emergencyStepBody, emergencyWords, emptyEmergencyStep, emptyIncident, incidentBody, incidentTypes, type EmergencyAction, type EmergencyWords, type IncidentFacts } from './emergency-policy';

type Person = { id: string; displayName: string };
type Spend = { id: string; amount: string; spentOn: string; description: string; reason: string; state: string; recordedBy: Person };
type Incident = Omit<IncidentFacts, 'spends' | 'events'> & { id: string; projectId: string; version: number; incidentType: (typeof incidentTypes)[number]; description: string; limitAmount: string; spent: string; remaining: string; createdAt: string;
  authorisedBy: Person; spends: Spend[]; events: StepEvent[] };
type Shared = { t: EmergencyWords; user: StepUser; busy: boolean; send: StepSend };
const picker = (t: EmergencyWords) => ({ noAccess: t.noAccess, project: t.pick, claim: t.pick, orUpload: t.orUpload, type: t.docType, upload: t.upload });

export function EmergencySpendingWorkspace({ user }: { user: StepUser }) {
  const locale = useContext(MonetaryLocaleContext), t = emergencyWords[locale], { projectId, data, busy, send, header } = useProjectSteps<Incident[]>('emergency-incidents', user, t);
  return <Stack spacing={2} lang={locale}><Typography variant="h5" component="h1">{t.title}</Typography><Typography variant="body2" color="text.secondary">{t.intro}</Typography><Alert severity="info">{t.notPaid}</Alert>{header}
    {data ? <>{user.permissions.includes('finance.emergency.authorize') ? <NewIncident key={projectId + ':' + data.length} projectId={projectId} t={t} user={user} busy={busy} send={send} /> : null}
      {!data.length ? <Typography color="text.secondary">{t.none}</Typography> : null}
      {data.map(row => <IncidentCard key={row.id + ':' + row.version} row={row} t={t} user={user} busy={busy} send={send} />)}</> : null}
  </Stack>;
}

function NewIncident({ projectId, t, busy, send }: Shared & { projectId: string }) {
  const [open, setOpen] = useState(false), [form, setForm] = useState(emptyIncident), set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change })), body = incidentBody(form);
  if (!open) return <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{t.add}</Button>;
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <Typography variant="h6" component="h2">{t.add}</Typography>
    <TextField select required label={t.type} value={form.incidentType} disabled={busy} onChange={event => set({ incidentType: event.target.value })}>{incidentTypes.map(kind => <MenuItem key={kind} value={kind} sx={wrapText}>{t[kind]}</MenuItem>)}</TextField>
    <TextField required multiline minRows={2} label={t.what} value={form.description} disabled={busy} onChange={event => set({ description: event.target.value })} />
    <TextField required label={t.limit} value={form.limit} disabled={busy} slotProps={decimalInput} onChange={event => set({ limit: event.target.value.trim() })} />
    <Button variant="contained" disabled={busy || !body} onClick={() => { if (body && window.confirm(t.sure + ': ' + t.send + ' ' + thb(body.limit))) send('/projects/' + projectId + '/emergency-incidents', body); }}>{t.send}</Button>
  </Stack></CardContent></Card>;
}

function IncidentCard({ row, t, user, busy, send }: Shared & { row: Incident }) {
  const actions = emergencyActions(row, user), [action, setAction] = useState<EmergencyAction | ''>(''), [form, setForm] = useState(emptyEmergencyStep), set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change }));
  const chosen = action && actions.includes(action) ? action : '', body = chosen ? emergencyStepBody(chosen, row.version, form) : null;
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Typography fontWeight={600}>{t[row.incidentType]} · {thb(row.limitAmount)}</Typography>
      <Chip size="small" label={t[row.state]} color={row.state === 'FINANCE_CHECKED' ? 'success' : 'default'} /></Stack>
    <Typography sx={{ overflowWrap: 'anywhere' }}>{row.description}</Typography>
    <Typography variant="body2">{t.spent} {thb(row.spent)} · {t.remaining} {thb(row.remaining)} · {t.setBy} {row.authorisedBy.displayName} · {new Date(row.createdAt).toLocaleDateString()}</Typography>
    {row.spends.map(spend => <Typography key={spend.id} variant="body2" sx={{ overflowWrap: 'anywhere', textDecoration: spend.state === 'WITHDRAWN' ? 'line-through' : 'none' }}>{spend.spentOn.slice(0, 10)} · {thb(spend.amount)} · {spend.description} · {spend.reason} · {t.recordedBy} {spend.recordedBy.displayName}{spend.state === 'WITHDRAWN' ? ' · ' + t.WITHDRAWN : ''}</Typography>)}
    <StepHistory projectId={row.projectId} events={row.events} labels={t} actions={t} user={user} />
    {checkDue(row, user).own ? <Alert severity="info">{t.own}</Alert> : null}
    {actions.length ? <TextField select label={t.next} value={chosen} disabled={busy} onChange={event => { setAction(event.target.value as EmergencyAction); setForm(emptyEmergencyStep); }}>{actions.map(name => <MenuItem key={name} value={name}>{t[name]}</MenuItem>)}</TextField> : null}
    {chosen === 'record' ? <><TextField required label={t.amount} value={form.amount} disabled={busy} slotProps={decimalInput} onChange={event => set({ amount: event.target.value.trim() })} />
      <TextField required type="date" label={t.date} value={form.spentOn} disabled={busy} slotProps={dateShrink} onChange={event => set({ spentOn: event.target.value })} />
      <TextField required multiline label={t.item} value={form.description} disabled={busy} onChange={event => set({ description: event.target.value })} />
      <TextField required multiline label={t.reason} value={form.reason} disabled={busy} onChange={event => set({ reason: event.target.value })} />
      <EvidencePicker projectId={row.projectId} label={t.PROOF} words={picker(t)} value={form.proof} permissions={user.permissions} disabled={busy} onChange={id => set({ proof: id })} />
      <EvidencePicker projectId={row.projectId} optional label={t.PHOTO + ' (' + t.optional + ')'} words={picker(t)} value={form.photo} permissions={user.permissions} disabled={busy} onChange={id => set({ photo: id })} /></> : null}
    {chosen === 'withdraw' ? <TextField select required label={t.which} value={form.spendId} disabled={busy} onChange={event => set({ spendId: event.target.value })}>{row.spends.filter(spend => spend.state === 'RECORDED').map(spend => <MenuItem key={spend.id} value={spend.id} sx={wrapText}>{thb(spend.amount)} · {spend.description}</MenuItem>)}</TextField> : null}
    {chosen && chosen !== 'record' ? <TextField required={chosen !== 'close'} multiline label={t.note} value={form.note} disabled={busy} onChange={event => set({ note: event.target.value })} /> : null}
    {chosen ? <Button variant="contained" disabled={busy || !body} onClick={() => { if (body && window.confirm(t.sure + ': ' + t[chosen])) send('/emergency-incidents/' + row.id + '/' + chosen, body); }}>{t[chosen]}</Button> : null}
  </Stack></CardContent></Card>;
}
