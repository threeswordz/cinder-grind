import { useRef, useState } from 'react';
import { Alert, Button, CircularProgress, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiDownload, apiRequest } from '../api/client';
import { documentsApi } from '../api/documents';
import { requestKeys } from './payment-cheque-policy';

export type StepUser = { id: string; companyId: string; permissions: string[] };
export type StepSend = (to: string, body: Record<string, unknown>) => void;
export type StepEvent = { id: string; action: string; note: string | null; recordedAt: string; actor: { id: string; displayName: string }; evidence: Array<{ kind: string; documentId: string; fileName: string }> };
type Project = { id: string; projectCode: string; projectName: string };
export const dateShrink = { inputLabel: { shrink: true } }, wrapText = { whiteSpace: 'normal' } as const, decimalInput = { htmlInput: { inputMode: 'decimal' } } as const;
export const stepMessage = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';
export const thb = (value: string) => { const [whole, part = ''] = value.split('.'); return 'THB ' + whole!.replace(/\B(?=(\d{3})+$)/g, ',') + '.' + part.padEnd(2, '0'); };

const stepWords = { project: 'Project', projects: 'Loading projects', records: 'Loading records', retry: 'Retry', uncertain: 'If the outcome is uncertain, send the same details again; it will not be recorded twice.' };
function useStepPost(scope: readonly string[]) {
  const client = useQueryClient(), keyFor = useRef(requestKeys(() => crypto.randomUUID()));
  return useMutation({ mutationFn: ({ to, body }: { to: string; body: Record<string, unknown> }) => apiRequest('/finance' + to, { method: 'POST', body: JSON.stringify({ ...body, requestKey: keyFor.current(to, body) }) }),
    onSettled: () => Promise.all([client.invalidateQueries({ queryKey: scope }), client.invalidateQueries({ queryKey: ['finance'] })]) });
}
/** The whole company's records under /finance/<resource>, for people whose right covers all of them. */
export function useCompanySteps<T>(resource: string, user: StepUser, words: Pick<typeof stepWords, 'records' | 'retry' | 'uncertain'>) {
  const scope = [resource, user.companyId, user.id], post = useStepPost(scope), query = useQuery({ queryKey: scope, queryFn: () => apiRequest<{ data: T }>('/finance/' + resource, { cache: 'no-store' }) });
  const send: StepSend = (to, body) => post.mutate({ to, body });
  const header = <>{post.isError ? <Alert severity="error">{stepMessage(post.error)} {words.uncertain}</Alert> : null}{query.isPending ? <CircularProgress size={20} aria-label={words.records} /> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>{words.retry}</Button>}>{stepMessage(query.error)}</Alert> : null}</>;
  return { data: query.isError ? undefined : query.data?.data, busy: post.isPending || query.isFetching, send, header };
}
/** One project's records under /finance/<resource>; a retried request keeps its key. English unless the screen passes its own language. */
export function useProjectSteps<T>(resource: string, user: StepUser, words = stepWords) {
  const scope = [resource, user.companyId, user.id], [chosen, setChosen] = useState('');
  const projects = useQuery({ queryKey: [...scope, 'projects'], queryFn: () => apiRequest<{ data: Project[] }>('/finance/' + resource + '/projects', { cache: 'no-store' }) }), rows = projects.data?.data ?? [];
  const projectId = rows.some(row => row.id === chosen) ? chosen : rows.length === 1 ? rows[0]!.id : '';
  const query = useQuery({ queryKey: [...scope, projectId], enabled: projectId !== '', queryFn: () => apiRequest<{ data: T }>('/finance/projects/' + projectId + '/' + resource, { cache: 'no-store' }) });
  const post = useStepPost(scope), send: StepSend = (to, body) => post.mutate({ to, body });
  const header = projects.isPending ? <CircularProgress aria-label={words.projects} /> : projects.isError ? <Alert severity="error" action={<Button onClick={() => void projects.refetch()}>{words.retry}</Button>}>{stepMessage(projects.error)}</Alert> : <>
    {post.isError ? <Alert severity="error">{stepMessage(post.error)} {words.uncertain}</Alert> : null}
    <TextField select label={words.project} value={projectId} onChange={event => { setChosen(event.target.value); post.reset(); }}>{rows.map(row => <MenuItem key={row.id} value={row.id} sx={wrapText}>{row.projectCode} · {row.projectName}</MenuItem>)}</TextField>
    {projectId && query.isPending ? <CircularProgress size={20} aria-label={words.records} /> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>{words.retry}</Button>}>{stepMessage(query.error)}</Alert> : null}</>;
  return { projectId, data: query.isError ? undefined : query.data?.data, busy: post.isPending || query.isFetching, send, header };
}

export function StepHistory({ projectId, events, labels, user, actions, store }: { projectId: string; store?: string; events: readonly StepEvent[]; labels: Readonly<Record<string, string>>; user: StepUser; actions?: Readonly<Record<string, string>> }) {
  const download = useMutation({ mutationFn: async (file: StepEvent['evidence'][number]) => {
    const result = await (store ? apiDownload(store + '/' + file.documentId + '/download') : documentsApi.downloadProjectDocument(projectId, file.documentId)), url = URL.createObjectURL(result.blob), link = document.createElement('a');
    link.href = url; link.download = result.fileName ?? file.fileName; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  } });
  return <Stack spacing={0.5}>
    {user.permissions.includes('documents.document.view') ? events.flatMap(event => event.evidence).map((file, i) => <Button key={i} size="small" sx={{ alignSelf: 'flex-start', overflowWrap: 'anywhere' }} disabled={download.isPending} onClick={() => download.mutate(file)}>{labels[file.kind]}: {file.fileName}</Button>) : null}
    {download.isError ? <Alert severity="error">{stepMessage(download.error)}</Alert> : null}
    {events.map(event => <Typography key={event.id} variant="caption" color="text.secondary">{new Date(event.recordedAt).toLocaleString()} · {actions?.[event.action] ?? event.action.toLowerCase()} · {event.actor.displayName}{event.note ? ' · ' + event.note : ''}</Typography>)}
  </Stack>;
}
