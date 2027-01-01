import { useRef, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, CircularProgress, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { requestKeys } from '../finance/payment-cheque-policy';
import { dayText, deadlineBody, emptyDeadline, recordable, stageColor, words, type Language, type Stage } from './hr-deadline-policy';

type Who = { employeeCode: string; employeeName: string };
type Row = Who & { id: string | null; employeeId: string; kind: string; dueOn: string; detail: string | null; stage: Stage; days: number };
type Page = { today: string; canManage: boolean; due: Row[]; later: Row[]; missingEnd: Array<Who & { id: string }>; people: Array<Who & { id: string }>; closed: Array<Who & { id: string; kind: string; dueOn: string; detail: string; outcome: string }> };
const name = (row: Who) => row.employeeCode + ' ' + row.employeeName;

/** HR source section 16: probation, contract, document, insurance and one-year dates, 10, 7 and 3 days ahead. */
export function HrDeadlines({ user, companyId, language }: { user: { id: string; companyId: string }; companyId: string; language: Language }) {
  const t = words[language], client = useQueryClient(), idFor = useRef(requestKeys(() => crypto.randomUUID())), key = ['hr1-a', user.id, user.companyId, companyId, 'deadlines'], [form, setForm] = useState(emptyDeadline), [adding, setAdding] = useState(false), path = '/hr/companies/' + companyId + '/deadlines';
  const query = useQuery({ queryKey: key, retry: false, gcTime: 0, queryFn: () => apiRequest<{ data: Page }>(path, { cache: 'no-store' }) }), page = query.data?.data;
  const post = useMutation({ mutationFn: async ({ to, body, record }: { to: string; body: Record<string, unknown>; record?: Record<string, unknown>; done: () => void }) => {
    const send = (at: string, content: unknown) => apiRequest(path + at, { method: 'POST', body: JSON.stringify(content) }), keyed = (content: Record<string, unknown>) => ({ id: idFor.current(path, [content, page?.closed.map(row => row.id)]), ...content });
    // A date read from the employment record is first recorded, then marked done.
    if (record) { const saved = keyed(record); await send('', saved); return send('/' + saved.id + '/close', body); }
    return send(to, to ? body : keyed(body));
  },
    onSuccess: (_, { done }) => done(), onSettled: () => client.invalidateQueries({ queryKey: key }) });
  if (query.isPending) return <CircularProgress size={20} aria-label={t.heading!} />;
  if (query.isError || !page) return <Alert severity="warning" action={<Button onClick={() => void query.refetch()}>{t.retry}</Button>}>{t.failed}</Alert>;
  const busy = post.isPending || query.isFetching, body = deadlineBody(form), set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change }));
  const line = (row: Row) => <DeadlineRow key={row.id ?? row.employeeId + row.kind} row={row} t={t} busy={busy} close={page.canManage && (row.id || recordable.some(kind => kind === row.kind)) ? (answer, done) => post.mutate(row.id ? { to: '/' + row.id + '/close', body: answer, done }
    : { to: '', body: answer, record: { employeeId: row.employeeId, kind: row.kind, dueOn: row.dueOn, detail: t[row.kind] ?? row.kind }, done }) : null} />;
  return <Card variant="outlined"><CardContent><Stack spacing={1.5}>
    <Typography variant="h6" component="h2">{t.heading}{page.due.length ? ' (' + page.due.length + ')' : ''}</Typography>
    {post.isError ? <Alert severity="error">{post.error instanceof Error ? post.error.message : t.failed} {t.uncertain}</Alert> : null}
    {page.due.length ? page.due.map(line) : <Typography color="text.secondary">{t.none}</Typography>}
    {page.missingEnd.length ? <Alert severity="warning">{t.missing} {page.missingEnd.map(name).join('; ')}</Alert> : null}
    {page.canManage ? adding ? <Stack spacing={1.5}>
      <TextField select required size="small" label={t.employee} value={form.employeeId} disabled={busy} onChange={event => set({ employeeId: event.target.value })}>{page.people.map(row => <MenuItem key={row.id} value={row.id}>{name(row)}</MenuItem>)}</TextField>
      <TextField select required size="small" label={t.kind} value={form.kind} disabled={busy} onChange={event => set({ kind: event.target.value })}>{recordable.map(kind => <MenuItem key={kind} value={kind}>{t[kind]}</MenuItem>)}</TextField>
      <TextField required size="small" type="date" label={t.due} value={form.dueOn} disabled={busy} slotProps={{ inputLabel: { shrink: true } }} onChange={event => set({ dueOn: event.target.value })} />
      <TextField required size="small" label={t.detail} helperText={t.detailHelp} value={form.detail} disabled={busy} onChange={event => set({ detail: event.target.value })} />
      <Button variant="contained" disabled={busy || !body} onClick={() => { if (body) post.mutate({ to: '', body, done: () => { setForm(emptyDeadline); setAdding(false); } }); }}>{t.save}</Button></Stack>
      : <Button sx={{ alignSelf: 'flex-start' }} onClick={() => setAdding(true)}>{t.add}</Button> : null}
    {page.later.length ? <><Typography fontWeight={600}>{t.later}</Typography>{page.later.map(line)}</> : null}
    {page.closed.length ? <><Typography fontWeight={600}>{t.closed}</Typography>{page.closed.map(row => <Typography key={row.id} variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>{row.dueOn} · {name(row)} · {row.detail} · {row.outcome}</Typography>)}</> : null}
  </Stack></CardContent></Card>;
}
function DeadlineRow({ row, t, busy, close }: { row: Row; t: Readonly<Record<string, string>>; busy: boolean; close: ((body: Record<string, unknown>, done: () => void) => void) | null }) {
  const [open, setOpen] = useState(false), [outcome, setOutcome] = useState(''), send = (state: string) => close?.({ state, outcome: outcome.trim() }, () => setOpen(false));
  return <Stack spacing={1}>
    <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap><Chip size="small" color={row.stage === 'LATER' ? 'default' : stageColor(row.stage)} label={dayText(t, row.days)} />
      <Typography sx={{ overflowWrap: 'anywhere' }}>{row.dueOn} · <strong>{name(row)}</strong> · {t[row.kind] ?? row.kind} · {row.detail ?? t.auto}</Typography>
      {close && !open ? <Button size="small" onClick={() => setOpen(true)}>{t.close}</Button> : null}</Stack>
    {close && open ? <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap><TextField required size="small" label={t.outcome} value={outcome} disabled={busy} onChange={event => setOutcome(event.target.value)} />
      <Button variant="contained" disabled={busy || !outcome.trim()} onClick={() => send('DONE')}>{t.done}</Button>{row.id ? <Button disabled={busy || !outcome.trim()} onClick={() => send('CANCELLED')}>{t.cancel}</Button> : null}</Stack> : null}
  </Stack>;
}
