import { FormEvent, useMemo, useRef, useState } from 'react';
import {
  Alert, Button, Card, CardContent, Checkbox, FormControlLabel, MenuItem, Stack,
  TextField, Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { adminApi } from '../api/admin';
import {
  configurationError, executeStatusWrite, newStatusDraft, nextStatusOrder,
  planStatus, sameStatus, statusDraft, visibleStatuses,
  type StatusRecord, type StatusWrite,
} from './configuration-maintenance-policy';

export function StatusesPanel() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['admin', 'statuses'],
    queryFn: adminApi.statuses,
    retry: false,
  });
  const [draft, setDraft] = useState(newStatusDraft);
  const [editing, setEditing] = useState<StatusRecord | null>(null);
  const [entity, setEntity] = useState('');
  const [active, setActive] = useState<'all' | 'active' | 'inactive'>('all');
  const [search, setSearch] = useState('');
  const [localError, setLocalError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const rows = query.data?.data ?? [];
  const types = useMemo(() => Array.from(new Set(rows.map(row => row.entityType))).sort(), [rows]);
  const visible = visibleStatuses(rows, entity, active, search);
  const current = query.isSuccess && !query.isFetching && !query.isPaused;
  const stale = editing !== null && current && !rows.some(row => sameStatus(row, editing));
  let orderHint = 'Leave blank to place after the final status for this entity.';
  if (!editing && draft.entityType.trim()) {
    try { orderHint = 'Next available order: ' + nextStatusOrder(rows, draft.entityType.trim()); }
    catch (error) { orderHint = configurationError(error); }
  }

  const mutation = useMutation({
    mutationFn: (write: StatusWrite) => executeStatusWrite(write, adminApi),
    onSuccess: async (result, write) => {
      setEditing(null);
      setDraft(newStatusDraft(write.draft.entityType));
      setNotice('Saved ' + result.data.entityType + ' · ' + result.data.statusCode + '.');
      await queryClient.invalidateQueries({ queryKey: ['admin', 'statuses'] });
    },
    onSettled: () => { lock.current = false; },
  });

  function startEdit(row: StatusRecord) {
    if (lock.current) return;
    mutation.reset();
    setLocalError('');
    setNotice('');
    setEditing(row);
    setDraft(statusDraft(row));
  }

  function cancel() {
    if (lock.current) return;
    mutation.reset();
    setLocalError('');
    setNotice('');
    setEditing(null);
    setDraft(newStatusDraft(entity || draft.entityType));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || lock.current || stale) return;
    const write: StatusWrite = editing
      ? { kind: 'edit', before: editing, draft: { ...draft } }
      : { kind: 'create', draft: { ...draft } };
    setLocalError('');
    setNotice('');
    try { planStatus(write, rows); }
    catch (error) { setLocalError(configurationError(error)); return; }
    lock.current = true;
    mutation.mutate(write);
  }

  const busy = mutation.isPending;
  return (
    <Stack spacing={3}>
      {query.isError || query.isPaused ? <Alert severity="error">Unable to load current status definitions. Changes are disabled until a successful refresh.</Alert> : null}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
        <TextField label="Search statuses" value={search} onChange={event => setSearch(event.target.value)} fullWidth />
        <TextField select label="Entity" value={entity} onChange={event => setEntity(event.target.value)} sx={{ minWidth: 160 }}>
          <MenuItem value="">All entities</MenuItem>
          {types.map(type => <MenuItem key={type} value={type}>{type}</MenuItem>)}
        </TextField>
        <TextField select label="State" value={active} onChange={event => setActive(event.target.value as typeof active)} sx={{ minWidth: 140 }}>
          <MenuItem value="all">All</MenuItem><MenuItem value="active">Active</MenuItem><MenuItem value="inactive">Inactive</MenuItem>
        </TextField>
        <Button disabled={busy || query.isFetching} onClick={() => void query.refetch()}>Refresh</Button>
      </Stack>
      <Card variant="outlined">
        <CardContent>
          <Stack component="form" spacing={2} onSubmit={submit}>
            <Typography variant="h6">{editing ? 'Edit Status' : 'Add Status'}</Typography>
            {notice && <Alert severity="success">{notice}</Alert>}
            {localError && <Alert severity="error">{localError}</Alert>}
            {mutation.isError && <Alert severity="error">{configurationError(mutation.error)} Your draft has been kept.</Alert>}
            {stale && <Alert severity="warning">This definition changed. Cancel and reopen the current status before saving.</Alert>}
            <TextField label="Entity Type" value={draft.entityType} disabled={Boolean(editing) || busy} onChange={event => setDraft(old => ({ ...old, entityType: event.target.value }))} required helperText="Example: PROJECT" />
            <TextField label="Status Code" value={draft.statusCode} disabled={Boolean(editing) || busy} onChange={event => setDraft(old => ({ ...old, statusCode: event.target.value }))} required helperText={editing ? 'The stable code cannot be changed.' : 'Example: ACTIVE'} />
            <TextField label="Status Label" value={draft.statusLabel} disabled={busy} onChange={event => setDraft(old => ({ ...old, statusLabel: event.target.value }))} required />
            <TextField label="Sort order" value={draft.sortOrder} disabled={busy} required={Boolean(editing)} onChange={event => setDraft(old => ({ ...old, sortOrder: event.target.value }))} helperText={editing ? 'Integer from -1000000 to 1000000.' : orderHint} />
            {editing && <FormControlLabel label="Active" control={<Checkbox checked={draft.isActive} disabled={busy} onChange={event => setDraft(old => ({ ...old, isActive: event.target.checked }))} />} />}
            {editing && <Typography variant="body2" color="text.secondary">Current: {editing.statusLabel} · order {editing.sortOrder} · {editing.isActive ? 'Active' : 'Inactive'}. Changes affect this definition, not existing transaction states.</Typography>}
            <Stack direction="row" spacing={1}>
              <Button type="submit" variant="contained" disabled={busy || !current || stale}>{editing ? 'Save Changes' : 'Add Status'}</Button>
              {editing && <Button disabled={busy} onClick={cancel}>Cancel</Button>}
            </Stack>
          </Stack>
        </CardContent>
      </Card>
      {query.isFetching && <Typography color="text.secondary">Loading status definitions…</Typography>}
      {current && <Typography variant="body2" color="text.secondary">{visible.length} of {rows.length} status definitions</Typography>}
      {current && visible.length === 0 && <Alert severity="info">No matching status definitions.</Alert>}
      {current && visible.map(status => (
        <Card key={status.id} variant="outlined">
          <CardContent>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }} justifyContent="space-between">
              <div>
                <Typography fontWeight={600}>{status.entityType} · {status.statusCode}</Typography>
                <Typography color="text.secondary">{status.statusLabel} · order {status.sortOrder} · {status.isActive ? 'Active' : 'Inactive'}</Typography>
              </div>
              <Button size="small" disabled={busy} onClick={() => startEdit(status)}>Edit</Button>
            </Stack>
          </CardContent>
        </Card>
      ))}
    </Stack>
  );
}
