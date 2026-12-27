import { FormEvent, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, CardContent, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { adminApi, type CompanySettings } from '../api/admin';
import {
  companyCommand, companyDraft, companyDraftDirty, companyIdentityError, companyReceiptMatches,
  reconcileCompanyDraft, sameCompanySource, type CompanyCommand, type CompanyDraft,
} from './company-settings-policy';

const queryKey = ['admin', 'company'] as const;

export function CompanyPanel() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey,
    queryFn: adminApi.company,
    retry: false,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
  });
  const [draft, setDraft] = useState<CompanyDraft | null>(null);
  const [receipt, setReceipt] = useState('');
  const locked = useRef(false);
  const source = query.data?.data;
  const verified = query.isSuccess && query.isFetchedAfterMount && !query.isFetching;

  useEffect(() => {
    if (!verified || !source) return;
    setDraft(previous => reconcileCompanyDraft(previous, source));
  }, [source, verified]);

  const mutation = useMutation({
    mutationFn: async (command: CompanyCommand) => {
      const response = await adminApi.updateCompany(command.patch);
      if (!companyReceiptMatches(command, response.data)) {
        throw new Error('Company update could not be verified from the returned record.');
      }
      return response;
    },
    onSuccess: async (response, command) => {
      const cached = queryClient.getQueryData<{data: CompanySettings}>(queryKey);
      if (cached?.data.id === command.companyId) {
        queryClient.setQueryData(queryKey, response);
        setDraft(companyDraft(response.data));
        setReceipt(command.kind === 'currency' ? 'Operating currency set to THB.' : 'Company identity settings saved.');
      }
      await queryClient.invalidateQueries({ queryKey });
    },
    onError: async () => { await queryClient.invalidateQueries({ queryKey }); },
    onSettled: () => { locked.current = false; },
  });

  const pending = mutation.isPending;
  const visibleDraft = draft && draft.base.id === source?.id ? draft : null;
  const stale = !!visibleDraft && !!source && !sameCompanySource(visibleDraft.base, source);
  const dirty = !!visibleDraft && companyDraftDirty(visibleDraft);
  const editable = verified && !!visibleDraft && !stale && !pending;
  const error = visibleDraft && dirty ? companyIdentityError(visibleDraft) : null;
  const identity = companyCommand('identity', source, draft, verified, pending);
  const currency = companyCommand('currency', source, draft, verified, pending);

  function run(kind: CompanyCommand['kind']) {
    const command = companyCommand(kind, source, draft, verified, pending || locked.current);
    if (!command) return;
    locked.current = true;
    setReceipt('');
    mutation.mutate(command);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    run('identity');
  }

  function reset() {
    if (!verified || !source || pending) return;
    setDraft(companyDraft(source));
    setReceipt('');
    mutation.reset();
  }

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack component="form" spacing={2} onSubmit={submit}>
          <Typography variant="h6">Company Settings</Typography>
          {query.isFetching ? <Alert severity="info">Verifying current company settings…</Alert> : null}
          {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>
            Unable to verify current settings. Changes are disabled.
          </Alert> : null}
          {stale && verified && <Alert severity="warning" action={<Button onClick={reset} disabled={pending}>Load latest</Button>}>
            Company settings changed since this draft was opened. Your changes have not been submitted.
            Load the latest settings before editing again.
          </Alert>}
          {receipt && <Alert severity="success">{receipt}</Alert>}
          {mutation.isError && <Alert severity="error">Unable to verify saved settings. Review the latest record before retrying.</Alert>}
          {error && <Alert severity="warning">{error}</Alert>}
          <TextField
            label="Company Code"
            value={visibleDraft?.companyCode ?? ''}
            onChange={(event) => setDraft(previous => previous ? {...previous, companyCode: event.target.value} : previous)}
            disabled={!editable}
            required
          />
          <TextField
            label="Company Name"
            value={visibleDraft?.companyName ?? ''}
            onChange={(event) => setDraft(previous => previous ? {...previous, companyName: event.target.value} : previous)}
            disabled={!editable}
            required
          />
          <TextField
            label="Base Currency"
            value={source?.baseCurrencyCode ?? ''}
            slotProps={{ input: { readOnly: true } }}
            helperText="Thai baht (THB) is the operating currency. Existing records retain their source currency."
          />
          {source && source.baseCurrencyCode !== 'THB' && <Alert severity="warning">
            New monetary activity is blocked until this Company deliberately uses THB.
            Historical records will keep their original currency.
            {dirty && <Typography variant="body2">Save or discard identity edits before changing operating currency.</Typography>}
            <Button disabled={!currency} onClick={() => run('currency')}>Set operating currency to THB</Button>
          </Alert>}
          <Stack direction="row" spacing={1}>
            <Button type="submit" variant="contained" disabled={!identity}>Save Company Settings</Button>
            <Button disabled={!dirty || !verified || pending} onClick={reset}>Discard edits</Button>
          </Stack>
        </Stack>
      </CardContent>
    </Card>
  );
}
