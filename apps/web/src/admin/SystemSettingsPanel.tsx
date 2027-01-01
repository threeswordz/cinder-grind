import { FormEvent, useRef, useState } from 'react';
import {
  Alert, Button, Card, CardContent, Stack, TextField, Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { adminApi } from '../api/admin';
import {
  configurationError, executeSettingWrite, planSetting, sameSetting,
  settingJson, visibleSettings, type SettingRecord, type SettingWrite,
} from './configuration-maintenance-policy';

export function SystemSettingsPanel() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['admin', 'system-settings'],
    queryFn: adminApi.systemSettings,
    retry: false,
  });
  const [key, setKey] = useState('');
  const [jsonValue, setJsonValue] = useState('true');
  const [editing, setEditing] = useState<SettingRecord | null>(null);
  const [preview, setPreview] = useState<SettingWrite | null>(null);
  const [search, setSearch] = useState('');
  const [localError, setLocalError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const rows = query.data?.data ?? [];
  const current = query.isSuccess && !query.isFetching && !query.isPaused;
  const stale = Boolean(editing && current && !rows.some(row => sameSetting(row, editing)));
  const visible = visibleSettings(rows, search);

  const mutation = useMutation({
    mutationFn: (write: SettingWrite) => executeSettingWrite(write, adminApi),
    onSuccess: async result => {
      setNotice('Saved ' + result.data.settingKey + '.');
      setEditing(result.data);
      setKey(result.data.settingKey);
      setJsonValue(settingJson(result.data.settingValue));
      setPreview(null);
      await queryClient.invalidateQueries({ queryKey: ['admin', 'system-settings'] });
    },
    onSettled: () => { lock.current = false; },
  });

  function resetFeedback() {
    setPreview(null);
    setLocalError('');
    setNotice('');
    mutation.reset();
  }

  function edit(row: SettingRecord) {
    if (lock.current) return;
    resetFeedback();
    setEditing(row);
    setKey(row.settingKey);
    setJsonValue(settingJson(row.settingValue));
  }

  function create() {
    if (lock.current) return;
    resetFeedback();
    setEditing(null);
    setKey('');
    setJsonValue('true');
  }

  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!current || stale || lock.current) return;
    setLocalError('');
    setNotice('');
    setPreview(null);
    const write: SettingWrite = editing
      ? { kind: 'edit', before: editing, json: jsonValue }
      : { kind: 'create', key, json: jsonValue };
    try { planSetting(write, rows); }
    catch (error) { setLocalError(configurationError(error)); return; }
    setPreview(write);
  }

  function confirm() {
    if (!preview || !current || stale || lock.current) return;
    lock.current = true;
    mutation.mutate(preview);
  }

  const busy = mutation.isPending;
  return (
    <Stack spacing={3}>
      {query.isError || query.isPaused ? <Alert severity="error">Unable to load current settings. Saving is disabled until a successful refresh.</Alert> : null}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
        <TextField label="Search setting keys" fullWidth value={search} onChange={event => setSearch(event.target.value)} />
        <Button disabled={busy || query.isFetching} onClick={() => void query.refetch()}>Refresh</Button>
        <Button disabled={busy} onClick={create}>New setting</Button>
      </Stack>
      <Card variant="outlined">
        <CardContent>
          <Stack component="form" spacing={2} onSubmit={prepare}>
            <Typography variant="h6">{editing ? 'Edit System Setting' : 'New System Setting'}</Typography>
            <Alert severity="info">Secrets, passwords, API keys and tokens are intentionally blocked from this configuration store. Do not paste credentials as values.</Alert>
            {notice && <Alert severity="success">{notice}</Alert>}
            {localError && <Alert severity="error">{localError}</Alert>}
            {mutation.isError && <Alert severity="error">{configurationError(mutation.error)} Your draft has been kept.</Alert>}
            {stale && <Alert severity="warning">This setting changed. Reopen it from the current list before saving.</Alert>}
            <TextField label="Setting Key" value={key} disabled={busy || Boolean(editing)} onChange={event => { resetFeedback(); setKey(event.target.value); }} helperText="Example: ui.default_page_size" required />
            {editing && <TextField label="Current value (JSON)" value={settingJson(editing.settingValue)} multiline slotProps={{ input: { readOnly: true } }} />}
            <TextField label="Proposed Value (JSON)" value={jsonValue} disabled={busy} onChange={event => { resetFeedback(); setJsonValue(event.target.value); }} multiline minRows={3} required />
            <Button type="submit" variant="contained" disabled={busy || !current || stale}>Review change</Button>
            {preview && <Card variant="outlined">
              <CardContent><Stack spacing={1}>
                <Typography fontWeight={600}>{preview.kind === 'create' ? 'Create' : 'Update'} {preview.kind === 'create' ? preview.key : preview.before.settingKey}</Typography>
                <Typography component="pre" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{settingJson(JSON.parse(preview.json))}</Typography>
                <Typography variant="body2" color="text.secondary">The current settings will be checked again before saving.</Typography>
                <Stack direction="row" spacing={1}>
                  <Button variant="contained" disabled={busy || !current || stale} onClick={confirm}>Confirm Save</Button>
                  <Button disabled={busy} onClick={() => setPreview(null)}>Cancel review</Button>
                </Stack>
              </Stack></CardContent>
            </Card>}
          </Stack>
        </CardContent>
      </Card>
      {query.isFetching && <Typography color="text.secondary">Loading system settings…</Typography>}
      {current && <Typography variant="body2" color="text.secondary">{visible.length} of {rows.length} settings</Typography>}
      {current && visible.length === 0 && <Alert severity="info">No matching settings.</Alert>}
      {current && visible.map(setting => (
        <Card key={setting.id} variant="outlined">
          <CardContent><Stack spacing={1}>
            <Stack direction="row" justifyContent="space-between" alignItems="center">
              <Typography fontWeight={600}>{setting.settingKey}</Typography>
              <Button disabled={busy} size="small" onClick={() => edit(setting)}>Edit</Button>
            </Stack>
            <Typography component="pre" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{settingJson(setting.settingValue)}</Typography>
          </Stack></CardContent>
        </Card>
      ))}
    </Stack>
  );
}
