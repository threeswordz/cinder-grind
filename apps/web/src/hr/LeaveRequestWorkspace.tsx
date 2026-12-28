import { useRef, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, CircularProgress, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { CorrectionRequests } from './CorrectionRequests';
import { DepartureChecks } from './DepartureChecks';
import { LeaveBalances } from './LeaveBalances';
import { MonthReport } from './MonthReport';
import { requestKeys } from '../finance/payment-cheque-policy';
import { addDays, changeForm, datesBetween, dayText, daysFixed, leaveLabels, newForm, noteLabels, operationLabels, optionText, portionLabels, requestBody, statusText, type RequestForm, type RequestItem, type RequestPerson } from './leave-request-policy';

type User = { id: string; companyId: string; permissions: string[] };
type Send = (path: string, body: Record<string, unknown>, done?: () => void) => void;
const shrink = { inputLabel: { shrink: true } }, wrap = { whiteSpace: 'normal' } as const, row = { direction: 'row', spacing: 1, flexWrap: 'wrap', useFlexGap: true, alignItems: 'center' } as const;
const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';

export function LeaveRequestWorkspace({ user }: { user: User }) {
  const client = useQueryClient(), keyFor = useRef(requestKeys(() => crypto.randomUUID())), scope = ['leave-requests', user.companyId, user.id], [form, setForm] = useState<RequestForm | null>(null), [find, setFind] = useState('');
  const query = useQuery({ queryKey: scope, gcTime: 0, queryFn: () => apiRequest<{ data: { items: RequestItem[]; people: RequestPerson[] } }>('/hr/requests', { cache: 'no-store' }) });
  const post = useMutation({ mutationFn: ({ path, body }: { path: string; body: Record<string, unknown>; done?: () => void }) => apiRequest('/hr/requests' + path, { method: 'POST', body: JSON.stringify({ ...body, requestKey: keyFor.current(path, body) }) }),
    onSuccess: (_, { done }) => done?.(), onSettled: () => client.invalidateQueries({ queryKey: scope }) });
  const send: Send = (path, body, done) => post.mutate({ path, body, ...(done ? { done } : {}) }), busy = post.isPending || query.isFetching;
  if (query.isPending) return <CircularProgress aria-label="Loading requests" />;
  if (query.isError) return <Alert severity="error" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>{message(query.error)}</Alert>;
  const { items, people } = query.data.data, mine = items.filter(item => item.canDecide), word = find.trim().toLowerCase();
  const rest = items.filter(item => !item.canDecide && (!word || (item.employeeCode + ' ' + item.employeeName).toLowerCase().includes(word))), open = (next: RequestForm) => { post.reset(); setForm(next); };
  const card = (item: RequestItem) => <RequestCard key={item.id + ':' + item.version + ':' + item.step + item.state} item={item} busy={busy} send={send} change={operation => open(changeForm(item, operation))} />;
  return <Stack spacing={2}>
    <Typography variant="h5" component="h1">Leave and overtime</Typography>
    {post.isError ? <Alert severity="error">{message(post.error)} If the outcome is uncertain, send the same details again; it will not be recorded twice.</Alert> : null}
    {form ? <FormCard key={form.operation + form.requestId} start={form} item={items.find(item => item.id === form.requestId)} people={people} busy={busy} close={() => setForm(null)} send={send} />
      : people.length ? <Button variant="contained" sx={{ alignSelf: 'flex-start' }} onClick={() => open(newForm)}>New request</Button> : null}
    <DepartureChecks user={user} />
    <CorrectionRequests user={user} />
    <LeaveBalances user={user} />
    <MonthReport user={user} />
    {mine.length ? <><Typography variant="h6" component="h2">Waiting for your decision</Typography>{mine.map(card)}</> : null}
    <Typography variant="h6" component="h2">Requests</Typography>
    {items.length > 5 ? <TextField size="small" label="Find a person" value={find} onChange={event => setFind(event.target.value)} /> : null}
    {rest.length ? rest.map(card) : <Typography color="text.secondary">No requests to show.</Typography>}
  </Stack>;
}

function FormCard({ start, item, people, busy, close, send }: { start: RequestForm; item: RequestItem | undefined; people: RequestPerson[]; busy: boolean; close: () => void; send: Send }) {
  const [form, setForm] = useState(start), set = (part: Partial<RequestForm>) => setForm(old => ({ ...old, ...part })), fresh = form.operation === 'REQUEST', fixed = daysFixed(form, item), leave = form.option?.kind === 'LEAVE';
  const [first, setFirst] = useState(''), [last, setLast] = useState(''), [portion, setPortion] = useState('FULL_DAY'), [minutes, setMinutes] = useState('60');
  const options = people.find(p => p.id === form.employeeId)?.options ?? [], dates = first ? datesBetween(first, leave ? last : first) : [], count = Number(minutes), ready = dates.length > 0 && (leave || Number.isInteger(count) && count >= 1 && count <= 1440), body = requestBody(form);
  return <Card variant="outlined"><CardContent><Stack spacing={1.5}>
    <Typography fontWeight={600}>{fresh ? 'New request' : operationLabels[form.operation]}{item ? ' · ' + item.employeeCode + ' · ' + item.employeeName : ''}</Typography>
    {fresh ? <><TextField select required label="Employee" value={form.employeeId} onChange={event => { const options = people.find(p => p.id === event.target.value)?.options ?? []; set({ employeeId: event.target.value, option: options.length === 1 ? options[0]! : null, days: [], leaveType: '' }); }}>
      {people.map(p => <MenuItem key={p.id} value={p.id} sx={wrap}>{p.employeeCode} · {p.employeeName}</MenuItem>)}</TextField>
      <TextField select required label="Request for" value={form.option ? options.indexOf(form.option) : ''} disabled={!options.length} onChange={event => set({ option: options[Number(event.target.value)]!, days: [], leaveType: '' })}>{options.map((o, i) => <MenuItem key={i} value={i} sx={wrap}>{optionText(o)}</MenuItem>)}</TextField></> : null}
    {leave ? <TextField select required label="Leave type" disabled={fixed} value={form.leaveType} onChange={event => set({ leaveType: event.target.value })}>{Object.entries(leaveLabels).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}</TextField> : null}
    {form.option && !fixed ? <><Stack {...row}><TextField type="date" label={leave ? 'First day' : 'Date'} value={first} slotProps={shrink} onChange={event => setFirst(event.target.value)} />
      {leave ? <><TextField type="date" label="Last day" value={last} slotProps={shrink} onChange={event => setLast(event.target.value)} /><TextField select label="Part of day" value={portion} onChange={event => setPortion(event.target.value)}>{Object.entries(portionLabels).map(([key, label]) => <MenuItem key={key} value={key}>{label}</MenuItem>)}</TextField></>
        : <TextField label="Minutes" value={minutes} slotProps={{ htmlInput: { inputMode: 'numeric' } }} onChange={event => setMinutes(event.target.value)} />}
      <Button disabled={!ready} onClick={() => { set({ days: addDays(form, dates, portion, count) }); setFirst(''); setLast(''); }}>Add to request</Button></Stack>
      {leave ? <Typography variant="body2" color="text.secondary">Remove any day that is not a working day.</Typography> : null}</> : null}
    <Stack {...row}>{form.days.map(d => <Chip key={d.workDate} label={dayText(d)} {...(fixed ? {} : { onDelete: () => set({ days: form.days.filter(x => x !== d) }) })} />)}</Stack>
    <TextField required multiline label="Reason" value={form.reason} onChange={event => set({ reason: event.target.value })} />
    <Stack {...row}><Button variant="contained" disabled={busy || !body} onClick={() => body && send('', body, close)}>{form.operation === 'CANCELLATION' ? 'Ask to cancel' : 'Send for approval'}</Button><Button onClick={close}>Close</Button></Stack>
  </Stack></CardContent></Card>;
}

function RequestCard({ item, busy, send, change }: { item: RequestItem; busy: boolean; send: Send; change: (operation: string) => void }) {
  const [reason, setReason] = useState(''), [all, setAll] = useState(false), last = item.revisions[0]!, shown = all ? item.revisions : [last];
  const decide = (action: string) => send('/' + item.id + '/decision', { expectedVersion: item.version, step: item.step, action, reason: reason.trim() || null });
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Typography fontWeight={600}>{item.employeeCode} · {item.employeeName}</Typography><Typography variant="body2">{statusText(item)}</Typography>
    {shown.map(r => <Stack key={r.id} spacing={0.5}><Typography variant="body2">{operationLabels[r.operation]} · {r.leaveType ? leaveLabels[r.leaveType] ?? r.leaveType : 'Overtime'}{r.project ? ' · ' + r.project.projectCode + ' · ' + r.project.projectName : ''}</Typography>
      <Stack {...row}>{r.days.map(d => <Chip key={d.workDate} size="small" label={dayText(d)} />)}</Stack>{r.notes?.map(note => <Typography key={note} variant="body2" color="warning.main">{noteLabels[note] ?? note}</Typography>)}<Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{r.reason}</Typography>
      <Typography variant="caption" color="text.secondary">Sent by {r.maker.displayName}{r.decisions.map(d => ' · ' + d.action.toLowerCase() + ' by ' + d.actor.displayName + (d.comment ? ': ' + d.comment : '')).join('')}</Typography></Stack>)}
    {item.revisions.length > 1 ? <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => setAll(!all)}>{all ? 'Hide history' : 'Show history'}</Button> : null}
    {item.canDecide ? <><TextField size="small" label="Reason to return or reject" value={reason} onChange={event => setReason(event.target.value)} />
      <Stack {...row}><Button variant="contained" disabled={busy} onClick={() => decide('APPROVE')}>Approve</Button><Button disabled={busy || !reason.trim()} onClick={() => decide('RETURN')}>Return</Button><Button color="error" disabled={busy || !reason.trim()} onClick={() => decide('REJECT')}>Reject</Button></Stack></> : null}
    {item.can.length ? <Stack {...row}>{item.can.map(op => <Button key={op} size="small" disabled={busy} onClick={() => change(op)}>{op === 'RESUBMISSION' ? 'Correct and send again' : op === 'CORRECTION' ? 'Ask to change' : 'Ask to cancel'}</Button>)}</Stack> : null}
  </Stack></CardContent></Card>;
}
