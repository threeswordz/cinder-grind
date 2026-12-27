import { FormEvent, useEffect, useState } from 'react';
import { Alert, Button, Card, CardContent, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { adminApi, type NumberSequence } from '../api/admin';
import { canEditSequence, prepareSequenceConfig, prepareSequenceCreate, prepareSequenceEdit, resetRules } from './numbering-policy';

const queryKey = ['admin', 'number-sequences'];
const resetLabels = { NONE: 'Never', YEARLY: 'Yearly', MONTHLY: 'Monthly' } as const;

function RuleField({ value, change, disabled }: { value: string; change: (value: string) => void; disabled: boolean }) {
  return <TextField select label="Reset Rule" value={value} onChange={event => change(event.target.value)} disabled={disabled}>
    {resetRules.map(rule => <MenuItem key={rule} value={rule}>{resetLabels[rule]}</MenuItem>)}
  </TextField>;
}

function SequenceEditor({ sequence, busy }: { sequence: NumberSequence; busy: boolean }) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false), [format, setFormat] = useState(sequence.formatTemplate), [reset, setReset] = useState(sequence.resetRule);
  const eligible = canEditSequence(sequence);
  useEffect(() => {
    setFormat(sequence.formatTemplate); setReset(sequence.resetRule);
    if (!eligible) setEditing(false);
  }, [sequence.formatTemplate, sequence.resetRule, eligible]);
  const edit = prepareSequenceEdit(sequence, format, reset, new Date());
  const sample = prepareSequenceConfig(format, reset, '1', new Date());
  const save = useMutation({
    mutationFn: (body: { formatTemplate: string; resetRule: string }) => adminApi.updateNumberSequence(sequence.id, body),
    onSuccess: async () => { setEditing(false); await client.invalidateQueries({ queryKey }); },
    onError: async () => { await client.invalidateQueries({ queryKey }); },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (eligible && !busy && !save.isPending && edit.ok) save.mutate(edit.body);
  }
  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <div>
      <Typography fontWeight={600}>{sequence.sequenceCode} — {sequence.formatTemplate}</Typography>
      <Typography color="text.secondary">{sequence.entityType} · {sequence.resetRule} · next value {sequence.nextValue}</Typography>
    </div>
    {!eligible ? <Typography variant="body2" color="text.secondary">Configuration locked or not confirmed editable. Reserved and previously used sequences cannot be changed.</Typography> : null}
    {save.isError ? <Alert severity="error">Number sequence not saved. The sequence may have been used since it was displayed. Reload the configuration before retrying.</Alert> : null}
    {save.isSuccess && !editing ? <Alert severity="success">Number sequence configuration saved.</Alert> : null}
    {eligible && !editing ? <Button variant="outlined" disabled={busy || save.isPending} onClick={() => { save.reset();setFormat(sequence.formatTemplate);setReset(sequence.resetRule);setEditing(true); }}>Edit unused sequence</Button> : null}
    {eligible && editing ? <Stack component="form" spacing={2} onSubmit={submit}>
      <TextField label="Format Template" required value={format} onChange={event => setFormat(event.target.value)} disabled={busy || save.isPending} />
      <RuleField value={reset} change={setReset} disabled={busy || save.isPending} />
      {sample.ok ? <Typography variant="body2">Illustrative number (UTC today): {sample.preview}. No number is allocated by this preview.</Typography> : <Alert severity="warning">{sample.message}</Alert>}
      <Stack direction="row" spacing={1}>
        <Button type="submit" variant="contained" disabled={busy || save.isPending || !edit.ok}>Save configuration</Button>
        <Button disabled={save.isPending} onClick={() => { setEditing(false); save.reset(); }}>Cancel</Button>
      </Stack>
    </Stack> : null}
  </Stack></CardContent></Card>;
}

export function NumberingPanel() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey, queryFn: adminApi.numberSequences });
  const [entityType, setEntityType] = useState('PURCHASE_ORDER');
  const [sequenceCode, setSequenceCode] = useState('');
  const [formatTemplate, setFormatTemplate] = useState('POYYMM-###');
  const [resetRule, setResetRule] = useState('MONTHLY');
  const [startingValue, setStartingValue] = useState('1');
  const create = prepareSequenceCreate(entityType, sequenceCode, formatTemplate, resetRule, startingValue, new Date());
  const sample = prepareSequenceConfig(formatTemplate, resetRule, startingValue, new Date());
  const mutation = useMutation({
    mutationFn: (body: {entityType: string; sequenceCode: string; formatTemplate: string; resetRule: string; startingValue: number}) => adminApi.createNumberSequence(body),
    onSuccess: async () => { setSequenceCode(''); await queryClient.invalidateQueries({ queryKey }); },
  });
  const busy = mutation.isPending || query.isFetching || query.isError;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.ok && !busy) mutation.mutate(create.body);
  }
  return <Stack spacing={3}>
    {query.isPending ? <Typography>Loading number sequences…</Typography> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>Unable to load number sequences.</Alert> : null}
    <Card variant="outlined"><CardContent><Stack component="form" spacing={2} onSubmit={submit}>
      <Typography variant="h6">Add Number Sequence</Typography>
      {mutation.isError ? <Alert severity="error">Unable to create number sequence. Check the code and approved format.</Alert> : null}
      {mutation.isSuccess ? <Alert severity="success">Number sequence created.</Alert> : null}
      <TextField label="Entity Type" value={entityType} onChange={event => setEntityType(event.target.value)} required disabled={busy} />
      <TextField label="Sequence Code" value={sequenceCode} onChange={event => setSequenceCode(event.target.value)} helperText="Example: PO_DEFAULT" required disabled={busy} />
      <TextField label="Format Template" value={formatTemplate} onChange={event => setFormatTemplate(event.target.value)} helperText="Example: POYYMM-### → PO2604-004" required disabled={busy} />
      <RuleField value={resetRule} change={setResetRule} disabled={busy} />
      <TextField label="Starting Value" type="number" value={startingValue} onChange={event => setStartingValue(event.target.value)} slotProps={{ htmlInput: { min: 1, max: 2147483646, step: 1 } }} required disabled={busy} />
      {sample.ok ? <Typography variant="body2">Illustrative number (UTC today): {sample.preview}. Saving the sequence does not allocate a number.</Typography> : <Alert severity="warning">{sample.message}</Alert>}
      {!create.ok && sequenceCode.trim() && sample.ok ? <Alert severity="warning">{create.message}</Alert> : null}
      <Button type="submit" variant="contained" disabled={busy || !create.ok}>Add Sequence</Button>
    </Stack></CardContent></Card>
    {!query.isPending && !query.isError && !query.data?.data.length ? <Typography color="text.secondary">No number sequences configured.</Typography> : null}
    {!query.isError ? (query.data?.data ?? []).map(sequence => <SequenceEditor key={sequence.id} sequence={sequence} busy={busy} />) : null}
  </Stack>;
}
