import { useRef, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, CircularProgress, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { requestKeys } from '../finance/payment-cheque-policy';
import { balanceText, departureWords, emptyCheck, emptyLine, emptyStart, momentText, startBody, summaryLines, type Language, type Line, type Words } from './hr-departure-policy';

type Person = { id: string; displayName: string };
type Check = { id: string; kind: string; detail: string; state: string; note: string | null; checker: Person };
type Item = { id: string; version: number; state: string; employeeId: string; employeeCode: string; employeeName: string; lastDay: string; endsAt: string; reason: string; accessAt: string | null; accessBy: Person | null; hasLogin: boolean; employmentEnd: string | null; lines: Line[] | null; balance: string | null; note: string | null; decidedBy: Person | null; summaryBy: Person | null;
  history: { outcome: string; lines: Line[]; balance: string; summaryBy: Person; decidedBy: Person; decidedAt: string; note: string | null }[];
  checks: Check[]; held: { equipment: string[]; cash: { place: string | null; balance: string }[]; unpaidClaims: number } | null; steps: string[] };
type Page = { canManage: boolean; staff: { id: string; employeeCode: string; employeeName: string }[]; checkers: (Person & { employeeId: string | null })[]; items: Item[] };
type Send = (path: string, body: Record<string, unknown>, done?: () => void, isNew?: boolean) => void;
const row = { direction: 'row', spacing: 1, flexWrap: 'wrap', useFlexGap: true, alignItems: 'center' } as const, wrap = { overflowWrap: 'anywhere' } as const;

/** Owner queue 14: responsible people confirm returns, HR consolidates, a second person approves, and access ends on time. */
export function HrDepartures({ user, companyId, language }: { user: { id: string; companyId: string }; companyId: string; language: Language }) {
  const t = departureWords[language], client = useQueryClient(), idFor = useRef(requestKeys(() => crypto.randomUUID())), key = ['hr1-a', user.id, user.companyId, companyId, 'departures'], [open, setOpen] = useState(false), [form, setForm] = useState<typeof emptyStart | null>(null), root = '/hr/companies/' + companyId;
  const query = useQuery({ queryKey: key, enabled: open, retry: false, gcTime: 0, queryFn: () => apiRequest<{ data: Page }>(root + '/departures', { cache: 'no-store' }) }), page = query.data?.data;
  const post = useMutation({ mutationFn: ({ path, body, isNew }: { path: string; body: Record<string, unknown>; done?: (() => void) | undefined; isNew: boolean }) => apiRequest(root + path, { method: 'POST', body: JSON.stringify(isNew ? { id: idFor.current(path, [body, page?.items.length, page?.items.map(item => item.checks.length)]), ...body } : body) }),
    onSuccess: (_, { done }) => done?.(), onSettled: () => client.invalidateQueries({ queryKey: key }) });
  if (!open) return <Button sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{t.show}</Button>;
  if (query.isPending) return <CircularProgress size={20} aria-label={t.heading!} />;
  if (query.isError || !page) return <Alert severity="warning" action={<Button onClick={() => void query.refetch()}>{t.retry}</Button>}>{t.failed}</Alert>;
  const busy = post.isPending || query.isFetching, body = form && startBody(form), send: Send = (path, content, done, isNew = false) => post.mutate({ path, body: content, done, isNew });
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <Typography variant="h6" component="h2">{t.heading}</Typography>
    {post.isError ? <Alert severity="error">{post.error instanceof Error ? post.error.message : t.failed} {t.uncertain}</Alert> : null}
    {form ? <Stack spacing={1.5}>
      <TextField select required size="small" label={t.employee} value={form.employeeId} disabled={busy} onChange={event => setForm({ ...form, employeeId: event.target.value })}>{page.staff.map(one => <MenuItem key={one.id} value={one.id}>{one.employeeCode} {one.employeeName}</MenuItem>)}</TextField>
      <TextField required size="small" type="date" label={t.lastDay} value={form.lastDay} disabled={busy} slotProps={{ inputLabel: { shrink: true } }} onChange={event => setForm({ ...form, lastDay: event.target.value })} />
      <TextField required size="small" label={t.endTime} value={form.endTime} disabled={busy} onChange={event => setForm({ ...form, endTime: event.target.value })} />
      <TextField required size="small" label={t.reason} value={form.reason} disabled={busy} onChange={event => setForm({ ...form, reason: event.target.value })} />
      <Stack {...row}><Button variant="contained" disabled={busy || !body} onClick={() => body && send('/departures', body, () => setForm(null), true)}>{t.save}</Button><Button onClick={() => setForm(null)}>{t.close}</Button></Stack></Stack>
      : page.canManage ? <Button sx={{ alignSelf: 'flex-start' }} onClick={() => setForm(emptyStart)}>{t.start}</Button> : null}
    {page.items.length ? page.items.map(item => <Departure key={item.id + item.version} item={item} page={page} t={t} busy={busy} send={send} />) : <Typography color="text.secondary">{t.none}</Typography>}
  </Stack></CardContent></Card>;
}

function Departure({ item, page, t, busy, send }: { item: Item; page: Page; t: Words; busy: boolean; send: Send }) {
  const [check, setCheck] = useState<typeof emptyCheck | null>(null), [lines, setLines] = useState<Line[]>(item.lines ?? []), [note, setNote] = useState(''), can = (step: string) => item.steps.includes(step), ready = summaryLines(lines), live = ['OPEN', 'SENT'].includes(item.state);
  const step = (name: string, extra: Record<string, unknown> = {}) => send('/departures/' + item.id + '/step', { step: name, expectedVersion: item.version, ...extra }), change = (index: number, part: Partial<Line>) => setLines(old => old.map((line, i) => i === index ? { ...line, ...part } : line));
  const held = item.held ? [...item.held.equipment, ...item.held.cash.map(fund => t.cash + ' (' + (fund.place ?? t.mainFund) + ') ' + fund.balance + ' THB'), ...item.held.unpaidClaims ? [item.held.unpaidClaims + ' ' + t.claims] : []] : [];
  return <Card variant="outlined"><CardContent><Stack spacing={1.5}>
    <Stack {...row}><Typography fontWeight={600} sx={wrap}>{item.employeeCode} {item.employeeName}</Typography><Chip size="small" label={t[item.state] ?? item.state} color={item.state === 'APPROVED' ? 'success' : 'default'} /></Stack>
    <Typography variant="body2" sx={wrap}>{t.lastDay}: {item.lastDay} · {item.reason}</Typography>
    {item.state === 'CANCELLED' && !item.accessAt ? null : !item.hasLogin ? <Typography variant="body2">{t.noLogin}</Typography> : item.accessAt ? <Typography variant="body2">{t.accessEnds}: {momentText(item.endsAt)} · {item.accessBy?.displayName}</Typography> : <Alert severity="warning">{t.accessWaiting}</Alert>}
    {can('ACCESS') && item.hasLogin ? <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} disabled={busy} onClick={() => { if (window.confirm(t.accessAsk + ' ' + momentText(item.endsAt) + '?')) step('ACCESS'); }}>{t.access}</Button> : null}
    {live && item.employmentEnd !== item.lastDay ? <Alert severity="info">{t.endDate}</Alert> : null}
    {held.length ? <Alert severity="warning">{t.held}: {held.join('; ')}</Alert> : null}
    {item.checks.length ? <Typography fontWeight={600}>{t.checks}</Typography> : null}
    {item.checks.map(one => <CheckLine key={one.id + one.state} check={one} t={t} busy={busy} remove={can('CHECK') && ['OPEN', 'PROBLEM'].includes(one.state) ? reason => send('/departure-checks/' + one.id, { state: 'REMOVED', note: reason }) : null} />)}
    {can('CHECK') ? check ? <Stack spacing={1.5}>
      <TextField select size="small" label={t.kind} value={check.kind} disabled={busy} onChange={event => setCheck({ ...check, kind: event.target.value })}>{['ASSET', 'HANDOVER', 'DOCUMENT'].map(kind => <MenuItem key={kind} value={kind}>{t[kind]}</MenuItem>)}</TextField>
      <TextField required size="small" label={t.detail} value={check.detail} disabled={busy} onChange={event => setCheck({ ...check, detail: event.target.value })} />
      <TextField select required size="small" label={t.checker} value={check.checkerUserId} disabled={busy} onChange={event => setCheck({ ...check, checkerUserId: event.target.value })}>{page.checkers.filter(one => one.employeeId !== item.employeeId).map(one => <MenuItem key={one.id} value={one.id}>{one.displayName}</MenuItem>)}</TextField>
      <Button variant="contained" disabled={busy || !check.detail.trim() || !check.checkerUserId} onClick={() => send('/departures/' + item.id + '/checks', { ...check, detail: check.detail.trim() }, () => setCheck(null), true)}>{t.add}</Button></Stack>
      : <Button sx={{ alignSelf: 'flex-start' }} onClick={() => setCheck(emptyCheck)}>{t.addCheck}</Button> : null}
    {can('SEND') ? <Stack spacing={1.5}><Typography fontWeight={600}>{t.summary}</Typography><Typography variant="body2" color="text.secondary">{t.summaryHelp}</Typography>
      {lines.map((line, index) => <Stack key={index} spacing={1}><TextField required size="small" label={t.what} value={line.detail} disabled={busy} onChange={event => change(index, { detail: event.target.value })} />
        <Stack {...row}><TextField select size="small" label={t.owedBy} value={line.owedBy} disabled={busy} onChange={event => change(index, { owedBy: event.target.value })}>{['EMPLOYEE', 'COMPANY'].map(who => <MenuItem key={who} value={who}>{t[who]}</MenuItem>)}</TextField>
          <TextField required size="small" label={t.amount} value={line.amount} disabled={busy} slotProps={{ htmlInput: { inputMode: 'decimal' } }} onChange={event => change(index, { amount: event.target.value })} /><Button disabled={busy} onClick={() => setLines(old => old.filter((_, i) => i !== index))}>{t.remove}</Button></Stack></Stack>)}
      <Stack {...row}><Button disabled={busy} onClick={() => setLines(old => [...old, emptyLine])}>{t.addLine}</Button><Button variant="contained" disabled={busy || !ready} onClick={() => ready && step('SEND', { lines: ready })}>{t.send}</Button></Stack></Stack>
      : item.lines ? <Stack><Typography fontWeight={600}>{t.summary}</Typography>{item.lines.map((line, index) => <Typography key={index} variant="body2" sx={wrap}>{line.detail} · {t[line.owedBy]} {line.amount} THB</Typography>)}<Typography>{balanceText(t, item.balance!)}</Typography></Stack> : null}
    {item.history.filter(one => one.outcome === 'RETURNED').map(one => <Stack key={one.decidedAt}><Typography variant="body2" color="text.secondary" sx={wrap}>{t.summary} · {t.RETURN} · {one.decidedBy.displayName} · {one.note}</Typography>
      {one.lines.map((line, index) => <Typography key={index} variant="body2" color="text.secondary" sx={wrap}>{line.detail} · {t[line.owedBy]} {line.amount} THB</Typography>)}</Stack>)}
    {item.note ? <Typography variant="body2" color="text.secondary" sx={wrap}>{t.note}: {item.note} · {item.decidedBy?.displayName}</Typography> : null}
    {can('RETURN') || can('CANCEL') || can('APPROVE') ? <Stack {...row}>
      {can('APPROVE') ? <Button variant="contained" disabled={busy} onClick={() => step('APPROVE')}>{t.approve}</Button> : null}
      <TextField size="small" label={t.note} value={note} disabled={busy} onChange={event => setNote(event.target.value)} />
      {can('RETURN') ? <Button color="error" disabled={busy || !note.trim()} onClick={() => step('RETURN', { note: note.trim() })}>{t.RETURN}</Button> : null}
      {can('CANCEL') ? <Button color="error" disabled={busy || !note.trim()} onClick={() => step('CANCEL', { note: note.trim() })}>{t.cancel}</Button> : null}</Stack> : null}
  </Stack></CardContent></Card>;
}
function CheckLine({ check, t, busy, remove }: { check: Check; t: Words; busy: boolean; remove: ((note: string) => void) | null }) {
  const [reason, setReason] = useState<string | null>(null);
  return <Stack spacing={1}><Stack {...row}><Chip size="small" color={check.state === 'CONFIRMED' ? 'success' : check.state === 'PROBLEM' ? 'error' : 'default'} label={check.state === 'OPEN' ? t.waiting : t[check.state]} />
    <Typography variant="body2" sx={wrap}>{t[check.kind]}: {check.detail} · {check.checker.displayName}{check.note ? ' · ' + check.note : ''}</Typography>{remove && reason === null ? <Button size="small" onClick={() => setReason('')}>{t.remove}</Button> : null}</Stack>
    {remove && reason !== null ? <Stack {...row}><TextField required size="small" label={t.reason} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} /><Button disabled={busy || !reason.trim()} onClick={() => remove(reason.trim())}>{t.remove}</Button></Stack> : null}</Stack>;
}
