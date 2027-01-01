import { ChangeEvent, FormEvent, useLayoutEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  CardContent,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  DocumentType,
  documentsApi,
} from '../api/documents';
import { DocumentTargetPanel } from './DocumentTargetPanel';
import { beginProjectDownload, currentProjectRows, emptyRegisterFilter, filterProjectDocuments, isCurrentProjectDownload, projectWorkspaceOpen, type ProjectDownload, type RegisterFilter } from './project-document-policy';

function formatBytes(value: number): string {
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  return (value / (1024 * 1024)).toFixed(1) + ' MB';
}

export function DocumentsPanel({ permissions }: { permissions: string[] }) {
  const queryClient = useQueryClient();
  const canView = permissions.includes('documents.document.view');
  const canUpload =
    permissions.includes('documents.document.upload') &&
    permissions.includes('documents.document.link');
  const canArchive = permissions.includes('documents.document.archive');
  const canManageTypes = permissions.includes('documents.type.manage');

  const [projectId, setProjectId] = useState('');
  const [filter, setFilter] = useState<RegisterFilter>(emptyRegisterFilter);
  const selectedProject = useRef('');
  const downloadRequest = useRef<ProjectDownload | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState(false);
  const [documentTypeId, setDocumentTypeId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [editingType, setEditingType] = useState<DocumentType | null>(null);
  const [typeForm, setTypeForm] = useState({
    documentTypeCode: '',
    documentTypeName: '',
  });

  const projects = useQuery({
    queryKey: ['documents', 'projects'],
    queryFn: documentsApi.projects,
    enabled: canView,
  });
  const projectVerified = Boolean(canView && projectId && projects.isSuccess && !projects.isFetching && !projects.isPaused &&
    projects.data?.data.some(row => row.id === projectId));
  // Verification pauses while the list is read again; work already open must not be lost with it.
  const workspaceOpen = canView && projectWorkspaceOpen(projectId, projects.data?.data, projects.error);
  const documents = useQuery({
    queryKey: ['documents', projectId, 'register'],
    queryFn: async ({ signal }) => ({ projectId, rows: (await documentsApi.projectDocuments(projectId, signal)).data }),
    enabled: projectVerified,
  });
  const documentsCurrent = documents.isSuccess && !documents.isFetching && !documents.isPaused;
  const rows = currentProjectRows(projectId, projectVerified, documentsCurrent, documents.data);
  const visible = filterProjectDocuments(rows, filter);
  const categories = [...new Map(rows.map(row => [row.documentType.id, row.documentType])).values()];
  useLayoutEffect(() => {
    selectedProject.current = projectVerified ? projectId : '';
    if (!projectVerified) { setDownloadingId(null); setDownloadError(false); }
    return () => {
      downloadRequest.current?.controller.abort();
      downloadRequest.current = null;
    };
  }, [projectId, projectVerified]);
  useLayoutEffect(() => {
    if (!canView || !canUpload || (projects.isSuccess && !projects.isFetching && projectId && !projectVerified)) {
      setFile(null); setDocumentTypeId('');
      if (fileInput.current) fileInput.current.value = '';
    }
  }, [canView, canUpload, projects.isSuccess, projects.isFetching, projectId, projectVerified]);
  const typeOptions = useQuery({
    queryKey: ['documents', 'type-options'],
    queryFn: documentsApi.typeOptions,
    enabled: canUpload,
  });
  const types = useQuery({
    queryKey: ['document-types'],
    queryFn: documentsApi.documentTypes,
    enabled: canManageTypes,
  });

  const upload = useMutation({
    mutationFn: (input: {projectId: string; documentTypeId: string; file: File}) =>
      documentsApi.uploadProjectDocument(input.projectId, input.documentTypeId, input.file),
    onSuccess: async (_, input) => {
      if (selectedProject.current === input.projectId) {
        setFile(null); setDocumentTypeId('');
        if (fileInput.current) fileInput.current.value = '';
      }
      await queryClient.invalidateQueries({ queryKey: ['documents', input.projectId] });
    },
  });

  const toggleDocument = useMutation({
    mutationFn: (input: { projectId: string; id: string; active: boolean }) =>
      documentsApi.setProjectDocumentActive(input.projectId, input.id, input.active),
    onSuccess: async (_, input) => {
      await queryClient.invalidateQueries({ queryKey: ['documents', input.projectId] });
    },
  });

  const saveType = useMutation({
    mutationFn: () =>
      editingType
        ? documentsApi.updateDocumentType(editingType.id, typeForm)
        : documentsApi.createDocumentType(typeForm),
    onSuccess: async () => {
      setEditingType(null);
      setTypeForm({ documentTypeCode: '', documentTypeName: '' });
      await queryClient.invalidateQueries({ queryKey: ['document-types'] });
      await queryClient.invalidateQueries({ queryKey: ['documents', 'type-options'] });
    },
  });

  const toggleType = useMutation({
    mutationFn: (input: { id: string; active: boolean }) =>
      documentsApi.setDocumentTypeActive(input.id, input.active),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['document-types'] });
      await queryClient.invalidateQueries({ queryKey: ['documents', 'type-options'] });
    },
  });

  function chooseProject(next: string) {
    downloadRequest.current?.controller.abort();
    downloadRequest.current = null;
    selectedProject.current = '';
    setDownloadingId(null); setDownloadError(false);
    setFilter(emptyRegisterFilter); setFile(null); setDocumentTypeId('');
    if (fileInput.current) fileInput.current.value = '';
    upload.reset(); toggleDocument.reset();
    setProjectId(next);
  }

  async function download(documentId: string, fallbackName: string) {
    if (!projectVerified || !documentsCurrent || !rows.some(row => row.id === documentId && row.isActive)) return;
    const ticket = beginProjectDownload(downloadRequest.current, projectId);
    downloadRequest.current = ticket; setDownloadingId(documentId); setDownloadError(false);
    try {
      const result = await documentsApi.downloadProjectDocument(ticket.projectId, documentId, ticket.controller.signal);
      if (!isCurrentProjectDownload(ticket, downloadRequest.current, selectedProject.current)) return;
      const url = URL.createObjectURL(result.blob);
      try {
        const anchor = window.document.createElement('a');
        anchor.href = url;
        anchor.download = result.fileName ?? fallbackName;
        window.document.body.appendChild(anchor);
        try { anchor.click(); } finally { anchor.remove(); }
      } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch {
      if (isCurrentProjectDownload(ticket, downloadRequest.current, selectedProject.current)) setDownloadError(true);
    } finally {
      if (downloadRequest.current === ticket) { downloadRequest.current = null; setDownloadingId(null); }
    }
  }

  function submitUpload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (projectVerified && documentsCurrent && canUpload && documentTypeId && file && !upload.isPending) {
      upload.mutate({projectId, documentTypeId, file});
    }
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    setFile(event.target.files?.[0] ?? null);
  }

  function editType(row: DocumentType) {
    setEditingType(row);
    setTypeForm({
      documentTypeCode: row.documentTypeCode,
      documentTypeName: row.documentTypeName,
    });
  }

  return (
    <Stack spacing={4}>
      {canView ? (
        <Stack spacing={2}>
          <Typography variant="h6">Project Documents</Typography>
          <TextField
            select
            label="Project"
            value={projectId}
            onChange={(event) => chooseProject(event.target.value)}
            disabled={projects.isFetching || upload.isPending || toggleDocument.isPending}
          >
            <MenuItem value="">Select Project</MenuItem>
            {(projects.data?.data ?? []).map((project) => (
              <MenuItem key={project.id} value={project.id}>
                {project.projectCode} · {project.projectName}
              </MenuItem>
            ))}
          </TextField>

          {projects.isError ? <Alert severity="error" action={<Button onClick={() => void projects.refetch()}>Retry</Button>}>Unable to load Projects.</Alert> : null}
          {projectId && !projectVerified && !projects.isFetching && !projects.isError ? <Alert severity="warning">Project access is not currently confirmed. Select an available Project.</Alert> : null}
          {projectVerified && (documents.isPending || documents.isFetching) ? <Typography>Loading Project documents…</Typography> : null}
          {projectVerified && documents.isError ? <Alert severity="error" action={<Button onClick={() => void documents.refetch()}>Retry</Button>}>Unable to load Project documents.</Alert> : null}
          {downloadError ? <Alert severity="error">Unable to download this document. Check Project access and whether the document is still active.</Alert> : null}
          {toggleDocument.isError ? <Alert severity="error">Unable to change the document status.</Alert> : null}
          {projectVerified && documentsCurrent ? <>
            <Stack direction={{xs:'column',md:'row'}} spacing={1}>
              <TextField label="Search documents" value={filter.keyword} onChange={event => setFilter(old => ({...old,keyword:event.target.value}))} fullWidth />
              <TextField select label="Document category" value={filter.category} onChange={event => setFilter(old => ({...old,category:event.target.value}))} fullWidth>
                <MenuItem value="">All categories</MenuItem>
                {filter.category && !categories.some(category => category.id === filter.category) ? <MenuItem value={filter.category} disabled>Selected category no longer available</MenuItem> : null}
                {categories.map(category => <MenuItem key={category.id} value={category.id}>{category.documentTypeCode} · {category.documentTypeName}</MenuItem>)}
              </TextField>
              <TextField select label="Document status" value={filter.status} onChange={event => setFilter(old => ({...old,status:event.target.value as RegisterFilter['status']}))} fullWidth>
                <MenuItem value="ALL">All statuses</MenuItem><MenuItem value="ACTIVE">Active</MenuItem><MenuItem value="ARCHIVED">Archived</MenuItem>
              </TextField>
              <Button onClick={() => setFilter(emptyRegisterFilter)}>Clear filters</Button>
            </Stack>
            <Typography variant="body2" color="text.secondary">{visible.length} of {rows.length} documents{visible.length === 0 ? ' · No matching documents' : ''}</Typography>
          </> : null}

          {visible.map((row) => (
            <Card key={row.id} variant="outlined">
              <CardContent>
                <Stack
                  direction={{ xs: 'column', md: 'row' }}
                  spacing={2}
                  justifyContent="space-between"
                >
                  <div>
                    <Typography fontWeight={600}>{row.fileName}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {row.documentType.documentTypeName} · {row.mimeType} ·{' '}
                      {formatBytes(row.fileSizeBytes)} ·{' '}
                      {row.isActive ? 'Active' : 'Archived'}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Uploaded by {row.uploadedBy.displayName} ·{' '}
                      {new Date(row.uploadedAt).toLocaleString()}
                    </Typography>
                  </div>
                  <Stack direction="row" spacing={1}>
                    <Button
                      size="small"
                      disabled={!row.isActive || downloadingId !== null}
                      onClick={() => void download(row.id, row.fileName)}
                    >
                      {downloadingId === row.id ? 'Downloading…' : 'Download'}
                    </Button>
                    {canArchive ? (
                      <Button
                        size="small"
                        disabled={toggleDocument.isPending || upload.isPending}
                        onClick={() =>
                          toggleDocument.mutate({
                            projectId,
                            id: row.id,
                            active: !row.isActive,
                          })
                        }
                      >
                        {row.isActive ? 'Archive' : 'Reactivate'}
                      </Button>
                    ) : null}
                  </Stack>
                </Stack>
              </CardContent>
            </Card>
          ))}

          {workspaceOpen ? (
            <DocumentTargetPanel
              key={projectId}
              projectId={projectId}
              canUpload={canUpload}
              canArchive={canArchive}
            />
          ) : null}

          {canUpload && projectVerified ? (
            <Card variant="outlined">
              <CardContent>
                <Stack component="form" spacing={2} onSubmit={submitUpload}>
                  <Typography fontWeight={600}>Upload Document</Typography>
                  {upload.isError ? (
                    <Alert severity="error">
                      Unable to upload document. Check the file type, size,
                      Document Type and Project access.
                    </Alert>
                  ) : null}
                  <TextField
                    select
                    label="Document Type"
                    value={documentTypeId}
                    disabled={upload.isPending}
                    onChange={(event) => setDocumentTypeId(event.target.value)}
                    required
                  >
                    {(typeOptions.data?.data ?? []).map((type) => (
                      <MenuItem key={type.id} value={type.id}>
                        {type.documentTypeCode} · {type.documentTypeName}
                      </MenuItem>
                    ))}
                  </TextField>
                  <input
                    id="document-file"
                    ref={fileInput}
                    type="file"
                    onChange={chooseFile}
                    disabled={upload.isPending}
                    required
                  />
                  <Button
                    type="submit"
                    variant="contained"
                    disabled={!file || !documentTypeId || upload.isPending || toggleDocument.isPending || !documentsCurrent}
                  >
                    Upload
                  </Button>
                </Stack>
              </CardContent>
            </Card>
          ) : null}
        </Stack>
      ) : null}

      {canManageTypes ? (
        <Stack spacing={2}>
          <Typography variant="h6">Document Types</Typography>
          {(types.data?.data ?? []).map((row) => (
            <Card key={row.id} variant="outlined">
              <CardContent>
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={2}
                  justifyContent="space-between"
                  alignItems={{ sm: 'center' }}
                >
                  <div>
                    <Typography fontWeight={600}>
                      {row.documentTypeCode} · {row.documentTypeName}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {row.isActive ? 'Active' : 'Inactive'}
                    </Typography>
                  </div>
                  <Stack direction="row">
                    <Button onClick={() => editType(row)}>Edit</Button>
                    <Button
                      onClick={() =>
                        toggleType.mutate({
                          id: row.id,
                          active: !row.isActive,
                        })
                      }
                    >
                      {row.isActive ? 'Deactivate' : 'Reactivate'}
                    </Button>
                  </Stack>
                </Stack>
              </CardContent>
            </Card>
          ))}

          <Card variant="outlined">
            <CardContent>
              <Stack
                component="form"
                spacing={2}
                onSubmit={(event: FormEvent<HTMLFormElement>) => {
                  event.preventDefault();
                  saveType.mutate();
                }}
              >
                <Typography fontWeight={600}>
                  {editingType ? 'Edit Document Type' : 'Add Document Type'}
                </Typography>
                <TextField
                  label="Type Code"
                  value={typeForm.documentTypeCode}
                  onChange={(event) =>
                    setTypeForm({
                      ...typeForm,
                      documentTypeCode: event.target.value,
                    })
                  }
                  required
                />
                <TextField
                  label="Type Name"
                  value={typeForm.documentTypeName}
                  onChange={(event) =>
                    setTypeForm({
                      ...typeForm,
                      documentTypeName: event.target.value,
                    })
                  }
                  required
                />
                <Stack direction="row" spacing={1}>
                  <Button
                    type="submit"
                    variant="contained"
                    disabled={saveType.isPending}
                  >
                    Save Type
                  </Button>
                  {editingType ? (
                    <Button
                      onClick={() => {
                        setEditingType(null);
                        setTypeForm({
                          documentTypeCode: '',
                          documentTypeName: '',
                        });
                      }}
                    >
                      Cancel
                    </Button>
                  ) : null}
                </Stack>
              </Stack>
            </CardContent>
          </Card>
        </Stack>
      ) : null}
    </Stack>
  );
}
