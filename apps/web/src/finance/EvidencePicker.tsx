import { useState } from 'react';
import { Alert, Button, MenuItem, Stack, TextField } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { documentsApi } from '../api/documents';

type Claim = { id: string; files: Array<{ document: { id: string; fileName: string; isActive: boolean } }> };
/** English unless the screen passes its own language. */
export const pickerWords = { noAccess: 'You need document access to attach', project: 'Choose a project document', claim: 'Choose a document added to this claim', orUpload: 'or upload one below', type: 'Document type for', upload: 'Upload' };
const message = (error: unknown) => error instanceof Error ? error.message : 'The request could not be completed.';

export function EvidencePicker({ projectId, claim, store, label, value, onChange, permissions, disabled, optional = false, words = pickerWords }: { projectId: string | null; claim?: Claim; store?: string; label: string; value: string; onChange: (id: string) => void;
  permissions: string[]; disabled: boolean; optional?: boolean; words?: typeof pickerWords }) {
  const client = useQueryClient(), [type, setType] = useState(''), canView = permissions.includes('documents.document.view');
  const canUpload = canView && permissions.includes('documents.document.upload') && permissions.includes('documents.document.link');
  // A claim without a project keeps its documents on the claim itself.
  // A store is a private set of papers with its own address, seen only by people with that right.
  const queryKey = store ? [store] : projectId ? ['documents', 'project', projectId, 'petty-cash'] : ['petty-cash'];
  const files = useQuery({ queryKey: [...queryKey, 'files'], enabled: canView && (projectId !== null || store !== undefined), queryFn: async (): Promise<{ data: Array<{ id: string; fileName: string; isActive: boolean }> }> => store ? apiRequest(store, { cache: 'no-store' }) : documentsApi.projectDocuments(projectId!) });
  const send = (file: File): Promise<{ data: { id: string } }> => {
    if (projectId && !store) return documentsApi.uploadProjectDocument(projectId, type, file);
    const form = new FormData();
    form.append('documentTypeId', type); form.append('file', file);
    return apiRequest(store ?? '/finance/petty-cash/requests/' + claim!.id + '/files', { method: 'POST', body: form });
  };
  const types = useQuery({ queryKey: ['documents', 'type-options', 'petty-cash'], enabled: canUpload, queryFn: documentsApi.typeOptions });
  const upload = useMutation({ mutationFn: (file: File) => send(file),
    onSuccess: async result => { await client.invalidateQueries({ queryKey }); onChange(result.data.id); } });
  const rows = (projectId || store ? files.data?.data ?? [] : (claim?.files ?? []).map(row => row.document)).filter(file => file.isActive);
  if (!canView) return <Alert severity="warning">{words.noAccess}: {label}.</Alert>;
  return <Stack spacing={1}>
    <TextField select required={!optional} label={label} value={rows.some(file => file.id === value) ? value : ''} disabled={disabled || !rows.length} onChange={event => onChange(event.target.value)}
      helperText={files.isError ? message(files.error) : (projectId || store ? words.project : words.claim) + (canUpload ? ' ' + words.orUpload : '')} error={files.isError}>
      {rows.map(file => <MenuItem key={file.id} value={file.id} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{file.fileName}</MenuItem>)}
    </TextField>
    {canUpload ? <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
      <TextField select size="small" label={words.type + ' ' + label.toLowerCase()} value={type} disabled={disabled || upload.isPending} onChange={event => setType(event.target.value)} sx={{ flex: 1 }}>
        {(types.data?.data ?? []).map(row => <MenuItem key={row.id} value={row.id}>{row.documentTypeName}</MenuItem>)}
      </TextField>
      <Button component="label" variant="outlined" disabled={disabled || !type || upload.isPending}>{words.upload}
        <input hidden type="file" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) upload.mutate(file); }} /></Button>
    </Stack> : null}
    {upload.isError ? <Alert severity="error">{message(upload.error)}</Alert> : null}
  </Stack>;
}
