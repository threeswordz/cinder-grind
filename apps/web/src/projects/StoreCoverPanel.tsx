import { useContext, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Card, CardContent, MenuItem, Stack, TextField, Typography } from '@mui/material';

import { projectsApi } from '../api/projects';
import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { storeCoverRequest, storeCoverText } from './store-cover-policy';

const emptyForm = { employeeId: '', endDate: '', note: '' };

/** Mount with key={projectId} so a form or confirmation never moves between Projects. */
export function StoreCoverPanel({ projectId }: { projectId: string }) {
  const locale = useContext(MonetaryLocaleContext);
  const t = storeCoverText(locale);
  const queryClient = useQueryClient();
  const [form, setForm] = useState(emptyForm);
  const [ending, setEnding] = useState('');
  const cover = useQuery({
    queryKey: ['projects', projectId, 'store-cover'],
    queryFn: () => projectsApi.storeCover(projectId),
  });
  const view = cover.isSuccess ? cover.data.data : undefined;
  const candidates = useQuery({
    queryKey: ['projects', projectId, 'store-cover', 'candidates'],
    queryFn: () => projectsApi.storeCoverCandidates(projectId),
    enabled: Boolean(view?.canManage),
  });
  const people = candidates.data?.data ?? [];
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['projects', projectId] });
  const assign = useMutation({
    mutationFn: (body: NonNullable<ReturnType<typeof storeCoverRequest>>) =>
      projectsApi.assignStoreCover(projectId, body),
    onSuccess: () => setForm(emptyForm),
    // Refresh after a failure too: the reply may be lost after the change was saved.
    onSettled: refresh,
  });
  const end = useMutation({
    mutationFn: (cover: { id: string; assignmentId: string }) => projectsApi.endStoreCover(projectId, cover.id, cover.assignmentId),
    onSuccess: () => setEnding(''),
    onSettled: refresh,
  });
  const busy = assign.isPending || end.isPending;
  const request = storeCoverRequest(view, people, form);
  const error = assign.error ?? end.error;

  return (
    <Stack spacing={2} lang={locale} data-testid="store-cover">
      <Typography variant="h6">{t.title}</Typography>
      <Typography variant="body2" color="text.secondary">{t.intro}</Typography>
      {cover.isError || candidates.isError ? <Alert severity="error">{t.loadError}</Alert> : null}
      {error ? <Alert severity="error">{error.message}</Alert> : null}
      {view && view.active.length === 0 ? <Typography>{t.none}</Typography> : null}
      {(view?.active ?? []).map((row) => (
        <Card key={row.id} variant="outlined"><CardContent>
          <Stack spacing={1}>
            <Typography fontWeight={600}>{row.employee.employeeCode} · {row.employee.employeeName}</Typography>
            <Typography variant="body2" color="text.secondary">
              {t.since} {row.startDate ?? '-'} · {row.endDate ? t.until + ' ' + row.endDate : t.open}
            </Typography>
            {view?.canManage ? (
              row.assignmentId && ending === row.assignmentId ? (
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
                  <Button color="error" variant="contained" disabled={busy} onClick={() => end.mutate({ id: row.id, assignmentId: row.assignmentId! })}>{t.confirm}</Button>
                  <Button disabled={busy} onClick={() => setEnding('')}>{t.keep}</Button>
                </Stack>
              ) : <Button sx={{ alignSelf: 'flex-start' }} color="error" disabled={busy || !row.assignmentId} onClick={() => setEnding(row.assignmentId!)}>{t.end}</Button>
            ) : null}
          </Stack>
        </CardContent></Card>
      ))}
      {view?.canManage ? (
        <Stack spacing={2}>
          {candidates.isSuccess && !people.some((row) => row.reason === null)
            ? <Alert severity="info">{t.noCandidates}</Alert> : null}
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
            <TextField select fullWidth label={t.person} value={form.employeeId} disabled={busy}
              onChange={(e) => setForm({ ...form, employeeId: e.target.value })}>
              {people.map((row) => (
                <MenuItem key={row.id} value={row.id} disabled={row.reason !== null}>
                  {row.employeeCode} · {row.employeeName}{row.reason ? ' (' + t[row.reason] + ')' : ''}
                </MenuItem>
              ))}
            </TextField>
            <TextField type="date" fullWidth label={t.last} helperText={t.lastHelp} value={form.endDate} disabled={busy}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: view.today } }}
              onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
          </Stack>
          <TextField label={t.note} value={form.note} disabled={busy}
            slotProps={{ htmlInput: { maxLength: 500 } }}
            onChange={(e) => setForm({ ...form, note: e.target.value })} />
          <Button sx={{ alignSelf: 'flex-start' }} variant="outlined" disabled={busy || !request}
            onClick={() => request && assign.mutate(request)}>{t.assign}</Button>
        </Stack>
      ) : null}
      {view && view.history.length > 0 ? (
        <Stack spacing={0.5}>
          <Typography variant="subtitle2">{t.history}</Typography>
          {view.history.map((row) => (
            <Typography key={row.id} variant="body2" color="text.secondary">
              {new Date(row.occurredAt).toLocaleString(locale, { timeZone: 'Asia/Bangkok' })} · {row.employee.employeeName} · {t[row.action]}
              {row.action === 'ASSIGN' && row.endDate ? ' · ' + t.until + ' ' + row.endDate : ''}
              {row.actorName ? ' · ' + row.actorName : ''}{row.note ? ' · ' + row.note : ''}
            </Typography>
          ))}
        </Stack>
      ) : null}
    </Stack>
  );
}
