import { useContext, useRef, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, CircularProgress, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { requestKeys } from '../finance/payment-cheque-policy';
import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { askBody, clock, closeBody, correctionWords, emptyAsk, hours, subjects, type AskForm, type Correction, type CorrectionWords, type Subject, type TimeRow } from './hr-correction-policy';

const shrink = { inputLabel: { shrink: true } }, wrap = { overflowWrap: 'anywhere' } as const, row = { direction: 'row', spacing: 1, flexWrap: 'wrap', useFlexGap: true, alignItems: 'center' } as const;
const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.', bangkok = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });

/** Own time and own requests for the employee; everyone's open requests for HR. The server decides who sees what. */
export function CorrectionRequests({ user }: { user: { id: string; companyId: string } }) {
  const locale = useContext(MonetaryLocaleContext), t = correctionWords[locale], client = useQueryClient(), keyFor = useRef(requestKeys(() => crypto.randomUUID())), key = ['leave-requests', user.companyId, user.id, 'corrections'], [form, setForm] = useState<AskForm | null>(null);
  const query = useQuery({ queryKey: key, gcTime: 0, queryFn: () => apiRequest<{ data: { canAsk: boolean; items: Correction[] } }>('/hr/corrections', { cache: 'no-store' }) });
  const post = useMutation({ mutationFn: ({ path, body }: { path: string; body: Record<string, unknown> }) => apiRequest('/hr/corrections' + path, { method: 'POST', body: JSON.stringify(path ? body : { ...body, requestKey: keyFor.current(path, body) }) }),
    onSuccess: (_, { path }) => { if (!path) setForm(null); }, onSettled: () => client.invalidateQueries({ queryKey: key }) });
  if (query.isPending) return <CircularProgress size={20} aria-label={t.title} />;
  if (query.isError) return <Alert severity="warning" action={<Button onClick={() => void query.refetch()}>{t.retry}</Button>}>{message(query.error)}</Alert>;
  const { canAsk, items } = query.data.data, busy = post.isPending || query.isFetching, waiting = items.filter(item => item.canAnswer), mine = items.filter(item => item.own), body = form && askBody(form, bangkok());
  const set = (part: Partial<AskForm>) => setForm(old => old && { ...old, ...part }), open = (next: AskForm) => { post.reset(); setForm(next); };
  if (!canAsk && !waiting.length && !mine.length) return null;
  return <Stack spacing={2} lang={locale}>
    {canAsk ? <MyTime user={user} t={t} ask={workDate => open({ subject: 'ATTENDANCE', workDate, detail: '' })} /> : null}
    <Card variant="outlined" component="section" aria-label={t.title}><CardContent><Stack spacing={1.5}><Typography variant="h6" component="h2">{t.title}</Typography>
      {post.isError ? <Alert severity="error">{message(post.error)} {t.uncertain}</Alert> : null}
      {form ? <><TextField select required label={t.subject} value={form.subject} disabled={busy} onChange={event => set({ subject: event.target.value as Subject })}>{subjects.map(name => <MenuItem key={name} value={name}>{t[name]}</MenuItem>)}</TextField>
        {form.subject === 'ATTENDANCE' ? <TextField required type="date" label={t.date} value={form.workDate} disabled={busy} slotProps={{ ...shrink, htmlInput: { max: bangkok() } }} onChange={event => set({ workDate: event.target.value })} /> : null}
        <TextField required multiline label={t.detail} helperText={t.numbers} value={form.detail} disabled={busy} slotProps={{ htmlInput: { maxLength: 500 } }} onChange={event => set({ detail: event.target.value })} />
        <Stack {...row}><Button variant="contained" disabled={busy || !body} onClick={() => body && post.mutate({ path: '', body })}>{t.send}</Button><Button onClick={() => setForm(null)}>{t.cancel}</Button></Stack></>
        : canAsk ? <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => open(emptyAsk)}>{t.ask}</Button> : null}
      {waiting.length ? <><Typography fontWeight={600}>{t.waiting} ({waiting.length})</Typography><Alert severity="info">{t.fixFirst}</Alert>{waiting.map(item => <Answer key={item.id} t={t} item={item} busy={busy} send={body => post.mutate({ path: '/' + item.id + '/close', body })} />)}</> : null}
      {mine.length ? <><Typography fontWeight={600}>{t.mine}</Typography>{mine.map(item => <Stack key={item.id} spacing={0.5} sx={wrap}><Request t={t} item={item} />
        <Stack {...row}><Chip size="small" color={item.state === 'DONE' ? 'success' : item.state === 'DECLINED' ? 'warning' : 'default'} label={t[item.state]} />{item.canCancel ? <Button size="small" disabled={busy} onClick={() => post.mutate({ path: '/' + item.id + '/close', body: { state: 'CANCELLED' } })}>{t.withdraw}</Button> : null}</Stack>
        {item.closedBy && item.state !== 'CANCELLED' ? <Typography variant="body2" color="text.secondary">{item.closedBy}{item.note ? ': ' + item.note : ''}</Typography> : null}</Stack>)}</> : null}
    </Stack></CardContent></Card>
  </Stack>;
}
const Request = ({ t, item }: { t: CorrectionWords; item: Correction }) => <Typography variant="body2"><strong>{t[item.subject]}{item.workDate ? ' ' + item.workDate : ''}</strong>: {item.detail}</Typography>;

function Answer({ t, item, busy, send }: { t: CorrectionWords; item: Correction; busy: boolean; send: (body: Record<string, unknown>) => void }) {
  const [note, setNote] = useState(''), done = closeBody('DONE', note), declined = closeBody('DECLINED', note);
  return <Stack spacing={1} sx={{ ...wrap, borderTop: 1, borderColor: 'divider', pt: 1 }} role="group" aria-label={item.employeeCode + ' ' + t[item.subject]}><Typography variant="body2" fontWeight={600}>{item.employeeCode} · {item.employeeName}</Typography><Request t={t} item={item} />
    <TextField size="small" multiline label={t.answer} value={note} disabled={busy} slotProps={{ htmlInput: { maxLength: 500 } }} onChange={event => setNote(event.target.value)} />
    <Stack {...row}><Button variant="contained" disabled={busy || !done} onClick={() => done && send(done)}>{t.done}</Button><Button disabled={busy || !declined} onClick={() => declined && send(declined)}>{t.decline}</Button></Stack></Stack>;
}

function MyTime({ user, t, ask }: { user: { id: string; companyId: string }; t: CorrectionWords; ask: (workDate: string) => void }) {
  const [open, setOpen] = useState(false), [month, setMonth] = useState(() => bangkok().slice(0, 7));
  const query = useQuery({ queryKey: ['leave-requests', user.companyId, user.id, 'attendance', month], enabled: open && /^\d{4}-\d{2}$/.test(month), gcTime: 0, queryFn: () => apiRequest<{ data: { rows: TimeRow[]; minutes: number; days: number } }>('/hr/corrections/attendance?month=' + month, { cache: 'no-store' }) });
  if (!open) return <Button sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{t.time}</Button>;
  const data = query.isError ? undefined : query.data?.data, dates = [...new Set(data?.rows.map(item => item.workDate) ?? [])];
  return <Card variant="outlined" component="section" aria-label={t.time}><CardContent><Stack spacing={1}><Typography variant="h6" component="h2">{t.time}</Typography>
    <TextField type="month" label={t.month} value={month} slotProps={shrink} sx={{ maxWidth: 240 }} onChange={event => setMonth(event.target.value)} />
    {query.isFetching ? <CircularProgress size={20} aria-label={t.time} /> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>{t.retry}</Button>}>{message(query.error)}</Alert> : null}
    {data ? data.rows.length ? <Typography fontWeight={600}>{t.total} {hours(data.minutes)} · {data.days} {t.days}</Typography> : <Typography color="text.secondary">{t.none}</Typography> : null}
    {dates.map(date => <Stack key={date} direction="row" spacing={1} justifyContent="space-between" alignItems="flex-start" sx={{ borderTop: 1, borderColor: 'divider', pt: 1 }}><Stack sx={wrap}><Typography variant="body2" fontWeight={600}>{date}</Typography>
      {data!.rows.filter(item => item.workDate === date).map((item, i) => <Typography key={i} variant="body2">{clock(item.startMinute)} – {clock(item.endMinute)} · {item.project?.projectCode ?? t.office} · {item.workType}{item.submitted ? '' : ' · ' + t.draft}</Typography>)}</Stack>
      <Button size="small" sx={{ flexShrink: 0, maxWidth: 140 }} aria-label={t.askTime + ' ' + date} onClick={() => ask(date)}>{t.askTime}</Button></Stack>)}
  </Stack></CardContent></Card>;
}
