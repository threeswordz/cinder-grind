import { useState } from 'react';
import { Alert, Button, Card, CardContent, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';

type Item = { id: string; kind: string; detail: string; state: string; note: string | null; employeeCode: string; employeeName: string; lastDay: string };
/** What this person must confirm for a leaving employee. Hidden when nothing is assigned. */
export function DepartureChecks({ user }: { user: { id: string; companyId: string } }) {
  const client = useQueryClient(), key = ['leave-requests', user.companyId, user.id, 'departure-checks'], query = useQuery({ queryKey: key, gcTime: 0, retry: false, queryFn: () => apiRequest<{ data: { items: Item[] } }>('/hr/departure-checks', { cache: 'no-store' }) }), items = query.data?.data.items ?? [];
  const post = useMutation({ mutationFn: ({ id, ...body }: { id: string; state: string; note: string | null }) => apiRequest('/hr/departure-checks/' + id, { method: 'POST', body: JSON.stringify(body) }), onSettled: () => client.invalidateQueries({ queryKey: key }) });
  if (query.isError) return <Alert severity="warning" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>The return checks could not be loaded.</Alert>;
  if (!items.length) return null;
  return <Card variant="outlined"><CardContent><Stack spacing={1.5}><Typography variant="h6" component="h2">Leaving employees: please check ({items.length})</Typography>
    {post.isError ? <Alert severity="error">{post.error instanceof Error ? post.error.message : 'The answer was not saved.'}</Alert> : null}
    {items.map(item => <Answer key={item.id + item.state + item.note} item={item} busy={post.isPending || query.isFetching} send={(state, note) => post.mutate({ id: item.id, state, note })} />)}</Stack></CardContent></Card>;
}
function Answer({ item, busy, send }: { item: Item; busy: boolean; send: (state: string, note: string | null) => void }) {
  const [note, setNote] = useState(''), text = note.trim();
  return <Stack spacing={1}><Typography sx={{ overflowWrap: 'anywhere' }}><strong>{item.employeeCode} {item.employeeName}</strong>, final day {item.lastDay}: {item.detail}{item.state === 'PROBLEM' ? ' (problem reported: ' + item.note + ')' : ''}</Typography>
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap><Button variant="contained" disabled={busy} onClick={() => send('CONFIRMED', text || null)}>Returned and in order</Button><TextField size="small" label="What is missing or wrong" value={note} disabled={busy} onChange={event => setNote(event.target.value)} /><Button color="error" disabled={busy || !text} onClick={() => send('PROBLEM', text)}>Report a problem</Button></Stack></Stack>;
}
