import { FormEvent, useEffect, useRef, useState } from 'react';
import {
  Alert, Button, Card, CardContent, CircularProgress, MenuItem, Stack, TextField, Typography,
} from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { documentsApi, type ProjectDocument } from '../api/documents';
import {
  executeTargetActivation, executeTargetUploadBatch, makeUploadPlan, visibleTargetDocuments,
  type FileOutcome, type WbsActivityScope,
} from './wbs-activity-document-policy';

function formatBytes(value: number): string {
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  return (value / (1024 * 1024)).toFixed(1) + ' MB';
}

export function WbsActivityDocumentWorkspace({ scope, targetLabel, targetConfirmed, targetUnavailable, onBusyChange, canUpload, canArchive }: {
  scope: WbsActivityScope; targetLabel: string; targetConfirmed: boolean; targetUnavailable: boolean;
  onBusyChange: (busy: boolean) => void; canUpload: boolean; canArchive: boolean;
}) {
  const queryClient = useQueryClient();
  const queryKey = ['documents', 'target', scope.projectId, scope.entityType, scope.entityId];
  const query = useQuery({
    queryKey,
    queryFn: () => documentsApi.targetDocuments(scope.projectId, scope.entityType, scope.entityId),
    enabled: targetConfirmed,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const typeOptions = useQuery({
    queryKey: ['documents', 'type-options'],
    queryFn: documentsApi.typeOptions,
    enabled: canUpload,
    retry: false,
  });
  const current = targetConfirmed && query.isSuccess && !query.isFetching && !query.isPaused;
  const typesCurrent = typeOptions.isSuccess && !typeOptions.isFetching && !typeOptions.isPaused;
  const rows = current ? (query.data?.data ?? []) : [];
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState('');
  const [filterState, setFilterState] = useState<'all' | 'active' | 'archived'>('all');
  const [documentTypeId, setDocumentTypeId] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [results, setResults] = useState<readonly FileOutcome[]>([]);
  const [batchNote, setBatchNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'upload' | 'state' | null>(null);
  const [downloading, setDownloading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const stop = useRef(false);
  const lock = useRef(false);
  const [stopRequested, setStopRequested] = useState(false);
  const downloadRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stop.current = true;
      downloadRequest.current?.abort();
    };
  }, []);
  // Permissions may change without changing target identity. Stop further calls.
  const uploadAllowed = useRef(canUpload);
  uploadAllowed.current = canUpload;
  // A background fetch or connection pause is not a target change.
  // A freshly confirmed missing/ambiguous target stops further writes.
  const unavailable = useRef(targetUnavailable);
  unavailable.current = targetUnavailable;
  const confirmed = useRef(targetConfirmed);
  confirmed.current = targetConfirmed;
  const archiveAllowed = useRef(canArchive);
  archiveAllowed.current = canArchive;

  const listedTypes = Array.from(new Map(rows.map(row => [row.documentTypeId, row.documentType])).values());
  const effectiveFilterType = listedTypes.some(type => type.id === filterType) ? filterType : '';
  const visible = visibleTargetDocuments(rows, search, effectiveFilterType, filterState);
  const selectedType = typesCurrent && (typeOptions.data?.data ?? []).some(type => type.id === documentTypeId);

  async function invalidate() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey }),
      queryClient.invalidateQueries({ queryKey: ['documents', scope.projectId] }),
    ]);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || !current || !selectedType || !canUpload) return;
    setError('');
    setBatchNote('');
    setResults([]);
    let plan;
    try { plan = makeUploadPlan(scope, documentTypeId, files); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Invalid upload selection.'); return; }
    lock.current = true;
    stop.current = false;
    setStopRequested(false);
    setBusy('upload');
    onBusyChange(true);
    try {
      const outcome = await executeTargetUploadBatch(plan, documentsApi,
        () => mounted.current && !stop.current && uploadAllowed.current && !unavailable.current,
        progress => { if (mounted.current) setResults(progress); });
      if (mounted.current) {
        setResults(outcome.files);
        setBatchNote(outcome.reason ?? 'All selected files uploaded.');
        // Preserve selection when *no* request was sent. When any request was
        // sent, do not present a one-click replay of the same batch.
        if (outcome.files.some(result => result.status !== 'not-attempted')) {
          setFiles([]);
          if (input.current) input.current.value = '';
        }
      }
    } catch {
      if (mounted.current) {
        setError('The batch could not be confirmed. Refresh the register before trying again.');
        setFiles([]);
        if (input.current) input.current.value = '';
      }
    } finally {
      try { await invalidate(); }
      finally {
        lock.current = false;
        onBusyChange(false);
        if (mounted.current) setBusy(null);
      }
    }
  }

  async function toggle(row: ProjectDocument) {
    if (lock.current || !current || !canArchive) return;
    lock.current = true;
    setError('');
    setBusy('state');
    onBusyChange(true);
    try {
      await executeTargetActivation(scope, row, documentsApi, () => mounted.current && archiveAllowed.current && confirmed.current);
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : 'Unable to change document state.');
    } finally {
      try { await invalidate(); }
      finally { lock.current = false; onBusyChange(false); if (mounted.current) setBusy(null); }
    }
  }

  async function download(row: ProjectDocument) {
    if (!current || !row.isActive || downloadRequest.current) return;
    const controller = new AbortController();
    downloadRequest.current = controller;
    setError('');
    setDownloading(true);
    try {
      const result = await documentsApi.downloadTargetDocument(scope.projectId, scope.entityType, scope.entityId, row.id, controller.signal);
      if (controller.signal.aborted || !mounted.current || !confirmed.current) return;
      const url = URL.createObjectURL(result.blob);
      const anchor = window.document.createElement('a');
      anchor.download = result.fileName ?? row.fileName;
      anchor.href = url;
      window.document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch {
      if (!controller.signal.aborted && mounted.current) setError('Unable to download this document.');
    } finally {
      if (downloadRequest.current === controller) downloadRequest.current = null;
      if (mounted.current) setDownloading(false);
    }
  }

  return <Stack spacing={2}>
    <Typography variant="h6">{scope.entityType} documents · {targetLabel}</Typography>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
      <TextField label="Search documents" fullWidth value={search} onChange={event => setSearch(event.target.value)} />
      <TextField select label="Document type" value={effectiveFilterType} onChange={event => setFilterType(event.target.value)} sx={{ minWidth: 160 }}>
        <MenuItem value="">All types</MenuItem>
        {listedTypes.map(type => <MenuItem key={type.id} value={type.id}>{type.documentTypeName}</MenuItem>)}
      </TextField>
      <TextField select label="State" value={filterState} onChange={event => setFilterState(event.target.value as typeof filterState)} sx={{ minWidth: 140 }}>
        <MenuItem value="all">All states</MenuItem><MenuItem value="active">Active</MenuItem><MenuItem value="archived">Archived</MenuItem>
      </TextField>
      <Button disabled={!targetConfirmed || Boolean(busy) || query.isFetching} onClick={() => { setFilterType(''); void query.refetch(); }}>Refresh</Button>
    </Stack>
    {!targetConfirmed && <Alert severity="info">Target confirmation is pending or unavailable. Existing batch results are retained; new document actions require a confirmed target.</Alert>}
    {query.isFetching && <CircularProgress size={20} aria-label="Loading target documents" />}
    {(query.isError || query.isPaused) && <Alert severity="error">Unable to confirm current target documents. Refresh before taking any action.</Alert>}
    {error && <Alert severity="error">{error}</Alert>}
    {current && <Typography variant="body2" color="text.secondary">{visible.length} of {rows.length} linked documents</Typography>}
    {current && visible.length === 0 && <Alert severity="info">{rows.length === 0 ? 'No documents are linked to this target.' : 'No documents match the filters.'}</Alert>}
    {current && visible.map(row => <Card key={row.id} variant="outlined">
      <CardContent><Stack direction={{ xs: 'column', md: 'row' }} spacing={1} justifyContent="space-between">
        <div><Typography fontWeight={600}>{row.fileName}</Typography>
          <Typography variant="body2" color="text.secondary">{row.documentType.documentTypeName} · {formatBytes(row.fileSizeBytes)} · {row.mimeType} · {row.isActive ? 'Active' : 'Archived'}</Typography>
          <Typography variant="body2" color="text.secondary">Uploaded by {row.uploadedBy.displayName} · {new Date(row.uploadedAt).toLocaleString()}</Typography>
        </div>
        <Stack direction="row" spacing={1}>
          <Button size="small" disabled={!row.isActive || downloading || Boolean(busy)} onClick={() => void download(row)}>Download</Button>
          {canArchive && <Button size="small" disabled={Boolean(busy) || downloading} onClick={() => void toggle(row)}>{row.isActive ? 'Archive' : 'Reactivate'}</Button>}
        </Stack>
      </Stack></CardContent>
    </Card>)}
    {canUpload && <Card variant="outlined"><CardContent>
      <Stack component="form" spacing={2} onSubmit={submit}>
        <Typography fontWeight={600}>Upload files to {targetLabel}</Typography>
        <Typography variant="body2" color="text.secondary">Files are uploaded individually to this target. A failed or stopped batch does not automatically retry.</Typography>
        {(typeOptions.isError || typeOptions.isPaused) && <Alert severity="error">Document types are unavailable. Refresh types before uploading.</Alert>}
        <TextField select label="Upload document type" value={selectedType ? documentTypeId : ''} disabled={!targetConfirmed || Boolean(busy) || !typesCurrent} onChange={event => setDocumentTypeId(event.target.value)} required>
          {(typesCurrent ? typeOptions.data?.data ?? [] : []).map(type => <MenuItem key={type.id} value={type.id}>{type.documentTypeCode} · {type.documentTypeName}</MenuItem>)}
        </TextField>
        {typesCurrent && documentTypeId && !selectedType && <Alert severity="warning">The previous document type is no longer available. Select a current type.</Alert>}
        <input ref={input} aria-label="Document files" type="file" multiple disabled={!targetConfirmed || Boolean(busy)} onChange={event => { setFiles(Array.from(event.target.files ?? [])); setResults([]); setBatchNote(''); setError(''); }} />
        {files.length > 0 && <Stack spacing={0.5}>
          <Typography variant="body2">{files.length} selected file{files.length === 1 ? '' : 's'}</Typography>
          {files.map((file, index) => <Typography key={index} variant="body2">{file.name} · {formatBytes(file.size)}</Typography>)}
        </Stack>}
        {batchNote && <Alert severity={results.some(result => result.status !== 'uploaded') ? 'warning' : 'success'}>{batchNote}</Alert>}
        {results.map(result => <Typography key={result.index} variant="body2" color={result.status === 'unconfirmed' ? 'error' : 'text.secondary'}>
          {result.fileName} — {result.status === 'uploaded' ? 'Uploaded' : result.status === 'unconfirmed' ? 'Unconfirmed; check register' : 'Not attempted'}
        </Typography>)}
        <Stack direction="row" spacing={1}>
          <Button type="submit" variant="contained" disabled={Boolean(busy) || !current || !selectedType || !files.length}>Upload {files.length || ''} file{files.length === 1 ? '' : 's'}</Button>
          {busy === 'upload' && <Button disabled={stopRequested} onClick={() => { stop.current = true; setStopRequested(true); }}>Stop after current file</Button>}
          <Button disabled={Boolean(busy) || typeOptions.isFetching} onClick={() => void typeOptions.refetch()}>Refresh types</Button>
        </Stack>
      </Stack>
    </CardContent></Card>}
  </Stack>;
}
