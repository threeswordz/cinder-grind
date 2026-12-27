import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  CardContent,
  CircularProgress,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import {
  DocumentTargetType,
  documentsApi,
} from '../api/documents';
import { WbsActivityDocumentWorkspace } from './WbsActivityDocumentWorkspace';
import { filterTargetChoices, isWbsActivityType, scopeKey, targetWorkspaceState } from './wbs-activity-document-policy';

function formatBytes(value: number): string {
  if (value < 1024) return value + ' B';
  if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
  return (value / (1024 * 1024)).toFixed(1) + ' MB';
}

type DocumentTargetPanelProps = {
  projectId: string;
  canUpload: boolean;
  canArchive: boolean;
  fixedTarget?: { entityType: DocumentTargetType; id: string; title: string };
};

export function DocumentTargetPanel(props: DocumentTargetPanelProps) {
  // A generic project switch must discard the old target and intake draft.
  // Preserve fixed-target and transaction-specific workflows.
  return <DocumentTargetPanelBody key={props.fixedTarget ? 'fixed' : 'generic:' + props.projectId} {...props} />;
}

function DocumentTargetPanelBody({
  projectId,
  canUpload,
  canArchive,
  fixedTarget,
}: DocumentTargetPanelProps) {
  const queryClient = useQueryClient();
  const [selectedType, setEntityType] =
    useState<DocumentTargetType>('WBS');
  const [selectedId, setEntityId] = useState('');
  const entityType = fixedTarget?.entityType ?? selectedType;
  const entityId = fixedTarget?.id ?? selectedId;
  const [targetSearch, setTargetSearch] = useState('');
  const wbsActivityType = !fixedTarget && isWbsActivityType(entityType) ? entityType : null;
  const [documentTypeId, setDocumentTypeId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const downloadRequest = useRef<AbortController | null>(null);
  const [downloadError, setDownloadError] = useState(false);
  useEffect(() => {
    setDownloadError(false);
    return () => {
      downloadRequest.current?.abort();
      downloadRequest.current = null;
    };
  }, [projectId, entityType, entityId]);

  const options = useQuery({
    queryKey: ['documents', 'target-options', projectId],
    queryFn: () => documentsApi.targetOptions(projectId),
    enabled: Boolean(projectId && !fixedTarget),
  });
  const targetDocuments = useQuery({
    queryKey: [
      'documents',
      'target',
      projectId,
      entityType,
      entityId,
    ],
    queryFn: () =>
      documentsApi.targetDocuments(projectId, entityType, entityId),
    enabled: Boolean(projectId && entityId && !wbsActivityType),
    ...(fixedTarget ? { retry: false, gcTime: 0, refetchOnWindowFocus: 'always' as const } : {}),
  });
  const current = targetDocuments.isSuccess && !targetDocuments.isFetching && !targetDocuments.isPaused;
  const rows = !fixedTarget || current ? targetDocuments.data?.data ?? [] : [];
  const typeOptions = useQuery({
    queryKey: ['documents', 'type-options'],
    queryFn: documentsApi.typeOptions,
    enabled: canUpload && !wbsActivityType,
  });

  const targetChoices = useMemo(() => {
    const data = options.data?.data;
    if (!data) return [];
    if(entityType==='BOQ') return (data.boqs??[]).map(row=>({id:row.id,label:row.boqName}));
    if(entityType==='BUDGET_REVISION') return (data.budgetRevisions??[]).map(row=>({id:row.id,label:row.revisionNumber}));
    if(entityType==='CUSTOMER_BOQ') return (data.customerBoqs??[]).map(row=>({id:row.id,label:'Customer BOQ #'+row.versionNo}));
    if (entityType === 'WBS') {
      return data.wbs.map((row) => ({ id: row.id, label: row.wbsCode + ' · ' + row.wbsName }));
    }
    if (entityType === 'ACTIVITY') {
      return data.activities.map((row) => ({ id: row.id, label: row.activityCode + ' · ' + row.activityName }));
    }
    if (entityType === 'PURCHASE_REQUEST') {
      return data.purchaseRequests.map((row) => ({ id: row.id, label: row.prNumber }));
    }
    if (entityType === 'RFQ') {
      return data.rfqs.map((row) => ({ id: row.id, label: row.rfqNumber }));
    }
    if (entityType === 'SUPPLIER_QUOTATION') {
      return data.supplierQuotations.map((row) => ({
        id: row.id,
        label: row.rfq.rfqNumber + ' · ' + row.supplier.supplierCode + ' · ' + (row.supplierReference ?? 'Quotation'),
      }));
    }
    if (entityType === 'PURCHASE_ORDER') {
      return data.purchaseOrders.map((row) => ({
        id: row.id,
        label: row.poNumber + ' · Rev ' + row.revisionNo + ' · ' + row.supplier.supplierCode,
      }));
    }
    if (entityType === 'GOODS_RECEIPT') {
      return data.goodsReceipts.map((row) => ({ id: row.id, label: row.receiptNumber }));
    }
    if (entityType === 'MATERIAL_RESERVATION') {
      return data.materialReservations.map((row) => ({
        id: row.id,
        label: row.reservationNumber + ' · ' + row.status,
      }));
    }
    if (entityType === 'MATERIAL_REQUEST') return (data.materialRequests ?? []).map(row => ({id:row.id,label:row.requestDate.slice(0,10)+' · '+row.id}));
    if (entityType === 'MATERIAL_ISSUE') {
      return data.materialIssues.map((row) => ({ id: row.id, label: row.issueNumber }));
    }
    if (entityType === 'MATERIAL_RETURN') {
      return data.materialReturns.map((row) => ({ id: row.id, label: row.returnNumber }));
    }
    if (entityType === 'STOCK_TRANSFER') {
      return data.stockTransfers.map((row) => ({ id: row.id, label: row.transferNumber }));
    }
    if (entityType === 'SUPPLIER_INVOICE') {
      return data.supplierInvoices.map((row) => ({
        id: row.id,
        label: row.supplierInvoiceNumber + ' · ' + row.supplierReference + ' · ' + row.state,
      }));
    }
    if (entityType === 'CLIENT_INVOICE') {
      return data.clientInvoices.map((row) => ({
        id: row.id,
        label: row.clientInvoiceNumber + ' · ' + row.state,
      }));
    }
    if (entityType === 'PAYMENT') {
      return data.payments.map((row) => ({
        id: row.id,
        label:
          row.paymentNumber +
          ' · ' +
          row.paymentDirection +
          ' · ' +
          row.state +
          (row.reference ? ' · ' + row.reference : ''),
      }));
    }
    if (entityType === 'SUBCONTRACT_AGREEMENT') {
      return data.subcontractAgreements.map((row) => ({
        id: row.id,
        label: row.agreementNumber + ' · ' + row.approvalState,
      }));
    }
    if (entityType === 'SUBCONTRACT_WORK_ORDER') {
      return data.subcontractWorkOrders.map((row) => ({
        id: row.id,
        label: row.workOrderNumber + ' · ' + row.approvalState,
      }));
    }
    if (entityType === 'SUBCONTRACT_CLAIM') {
      return data.subcontractClaims.map((row) => ({
        id: row.id,
        label: row.claimNumber + ' · ' + row.state,
      }));
    }
    if (entityType === 'SUBCONTRACT_CERTIFICATION') {
      return data.subcontractCertifications.map((row) => ({
        id: row.id,
        label: row.certificationNumber + ' · ' + row.state,
      }));
    }
    return data.subcontractVariations.map((row) => ({
      id: row.id,
      label: row.variationNumber + ' · ' + row.state,
    }));
  }, [entityType, options.data?.data]);

  const currentOptions = options.isSuccess && !options.isFetching && !options.isPaused;
  const workspace = wbsActivityType
    ? targetWorkspaceState(projectId, wbsActivityType, entityId, targetChoices, currentOptions)
    : undefined;
  const matchingTarget = workspace?.target;
  const shownChoices = wbsActivityType
    ? filterTargetChoices(currentOptions ? targetChoices : [], targetSearch, entityId)
    : targetChoices;
  const scope = workspace?.scope;
  const [busyScope, setBusyScope] = useState<string | null>(null);
  const workspaceBusy = Boolean(scope && busyScope === scopeKey(scope));

  const upload = useMutation({
    mutationFn: () =>
      documentsApi.uploadTargetDocument(
        projectId,
        entityType,
        entityId,
        documentTypeId,
        file!,
      ),
    onSuccess: async () => {
      setFile(null);
      setDocumentTypeId('');
      if (fileInput.current) fileInput.current.value = '';
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: [
            'documents',
            'target',
            projectId,
            entityType,
            entityId,
          ],
        }),
        queryClient.invalidateQueries({
          queryKey: ['documents', projectId],
        }),
      ]);
    },
  });

  const toggle = useMutation({
    mutationFn: (input: { id: string; active: boolean }) =>
      documentsApi.setTargetDocumentActive(
        projectId,
        entityType,
        entityId,
        input.id,
        input.active,
      ),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: [
            'documents',
            'target',
            projectId,
            entityType,
            entityId,
          ],
        }),
        queryClient.invalidateQueries({
          queryKey: ['documents', projectId],
        }),
      ]);
    },
  });

  async function download(documentId: string, fallbackName: string) {
    downloadRequest.current?.abort();
    const request = new AbortController();
    downloadRequest.current = request;
    setDownloadError(false);
    try {
      const result = await documentsApi.downloadTargetDocument(projectId, entityType, entityId, documentId, request.signal);
      if (request.signal.aborted) return;
      const url = URL.createObjectURL(result.blob);
      const anchor = window.document.createElement('a');
      anchor.href = url;
      anchor.download = result.fileName ?? fallbackName;
      window.document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch {
      if (!request.signal.aborted) setDownloadError(true);
    } finally {
      if (downloadRequest.current === request) downloadRequest.current = null;
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (canUpload && projectId && entityId && documentTypeId && file && (!fixedTarget || current)) {
      upload.mutate();
    }
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    setFile(event.target.files?.[0] ?? null);
  }

  return (
    <Stack spacing={2}>
      <Typography variant="h6">{fixedTarget?.title ?? 'Project / Transaction Documents'}</Typography>
      {!fixedTarget && <>
      <Typography variant="body2" color="text.secondary">
        Documents remain Project-owned for access control while also referencing the selected WBS, Activity, Procurement, Inventory, Finance or Subcontract transaction.
      </Typography>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
        <TextField
          select
          label="Target type"
          value={entityType}
          onChange={(event) => {
            setEntityType(event.target.value as DocumentTargetType);
            setEntityId('');
            setTargetSearch('');
          }}
          sx={{ minWidth: 180 }}
        >
          <MenuItem value="BOQ">Working cost BOQ</MenuItem>
          <MenuItem value="BUDGET_REVISION">Cost revision</MenuItem>
          <MenuItem value="CUSTOMER_BOQ">Customer BOQ</MenuItem>
          <MenuItem value="WBS">WBS</MenuItem>
          <MenuItem value="ACTIVITY">Activity</MenuItem>
          <MenuItem value="PURCHASE_REQUEST">Purchase Request</MenuItem>
          <MenuItem value="RFQ">RFQ</MenuItem>
          <MenuItem value="SUPPLIER_QUOTATION">Supplier Quotation</MenuItem>
          <MenuItem value="PURCHASE_ORDER">Purchase Order</MenuItem>
          <MenuItem value="GOODS_RECEIPT">Goods Receipt</MenuItem>
          <MenuItem value="MATERIAL_RESERVATION">Material Reservation</MenuItem>
          <MenuItem value="MATERIAL_REQUEST">Material Request</MenuItem>
            <MenuItem value="MATERIAL_ISSUE">Material Issue</MenuItem>
          <MenuItem value="MATERIAL_RETURN">Material Return</MenuItem>
          <MenuItem value="STOCK_TRANSFER">Stock Transfer</MenuItem>
          <MenuItem value="SUPPLIER_INVOICE">Supplier Invoice</MenuItem>
          <MenuItem value="CLIENT_INVOICE">Client Invoice</MenuItem>
          <MenuItem value="PAYMENT">Payment</MenuItem>
          <MenuItem value="SUBCONTRACT_AGREEMENT">Subcontract Agreement</MenuItem>
          <MenuItem value="SUBCONTRACT_WORK_ORDER">Subcontract Work Order</MenuItem>
          <MenuItem value="SUBCONTRACT_CLAIM">Subcontract Claim</MenuItem>
          <MenuItem value="SUBCONTRACT_CERTIFICATION">Subcontract Certification</MenuItem>
          <MenuItem value="SUBCONTRACT_VARIATION">Subcontract Variation</MenuItem>
        </TextField>
        {wbsActivityType && <TextField label="Find target by code or name" value={targetSearch} onChange={event => setTargetSearch(event.target.value)} />}
        <TextField
          select
          label={entityType.replaceAll('_', ' ')}
          value={wbsActivityType && !matchingTarget ? '' : entityId}
          disabled={Boolean(wbsActivityType && !currentOptions)}
          onChange={(event) => setEntityId(event.target.value)}
          sx={{ flexGrow: 1 }}
        >
          <MenuItem value="">Select target</MenuItem>
          {shownChoices.map((target) => (
            <MenuItem key={target.id} value={target.id}>
              {target.label}
            </MenuItem>
          ))}
        </TextField>
      </Stack>
      {wbsActivityType && <Stack direction="row" spacing={1} alignItems="center">
        <Button disabled={options.isFetching || workspaceBusy} onClick={() => void options.refetch()}>Refresh targets</Button>
        {options.isFetching && <CircularProgress size={20} aria-label="Loading targets" />}
      </Stack>}
      {wbsActivityType && (options.isError || options.isPaused) && <Alert severity="error">Unable to confirm current project targets. Refresh targets before selecting one.</Alert>}
      {wbsActivityType && currentOptions && entityId && !matchingTarget && <Alert severity="warning">The previous target is no longer available. Select a current target.</Alert>}
      {wbsActivityType && currentOptions && !shownChoices.length && <Alert severity="info">No matching targets.</Alert>}
      </>}

      {wbsActivityType ? (
        scope && workspace ? <WbsActivityDocumentWorkspace
          key={scopeKey(scope)} scope={scope}
          targetLabel={matchingTarget?.label ?? 'Selected target'}
          targetConfirmed={workspace.confirmed} targetUnavailable={workspace.unavailable}
          onBusyChange={busy => setBusyScope(previous => busy ? scopeKey(scope) : previous === scopeKey(scope) ? null : previous)}
          canUpload={canUpload} canArchive={canArchive}
        /> : null
      ) : <>
      {fixedTarget && <Button sx={{ alignSelf: 'flex-start' }} disabled={targetDocuments.isFetching}
        onClick={() => void targetDocuments.refetch()}>Refresh documents</Button>}
      {fixedTarget && targetDocuments.isFetching && <CircularProgress size={20} aria-label="Loading documents" />}
      {targetDocuments.isError || targetDocuments.isPaused ? (
        <Alert severity="error">
          Unable to load documents for the selected target.
        </Alert>
      ) : null}
      {downloadError && <Alert severity="error">Unable to download this document.</Alert>}

      {entityId && (!fixedTarget || current) && rows.length === 0 ? (
        <Alert severity="info">
          No documents are linked to this target.
        </Alert>
      ) : null}

      {rows.map((row) => (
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
              </div>
              <Stack direction="row" spacing={1}>
                <Button
                  size="small"
                  disabled={!row.isActive}
                  onClick={() => void download(row.id, row.fileName)}
                >
                  Download
                </Button>
                {canArchive ? (
                  <Button
                    size="small"
                    onClick={() =>
                      toggle.mutate({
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

      {canUpload && entityId && (!fixedTarget || current) ? (
        <Card variant="outlined">
          <CardContent>
            <Stack component="form" spacing={2} onSubmit={submit}>
              <Typography fontWeight={600}>
                Upload to {entityType.replaceAll('_', ' ')}
              </Typography>
              {upload.isError ? (
                <Alert severity="error">
                  Unable to upload document. Check target access, file
                  type/size and Document Type.
                </Alert>
              ) : null}
              <TextField
                select
                label="Document Type"
                value={documentTypeId}
                onChange={(event) =>
                  setDocumentTypeId(event.target.value)
                }
                required
              >
                {(typeOptions.data?.data ?? []).map((type) => (
                  <MenuItem key={type.id} value={type.id}>
                    {type.documentTypeCode} · {type.documentTypeName}
                  </MenuItem>
                ))}
              </TextField>
              <input
                ref={fileInput}
                aria-label="Document file"
                type="file"
                onChange={chooseFile}
                required
              />
              <Button
                type="submit"
                variant="contained"
                disabled={
                  !file || !documentTypeId || upload.isPending
                }
              >
                Upload
              </Button>
            </Stack>
          </CardContent>
        </Card>
      ) : null}
      </>}
    </Stack>
  );
}
