import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import {
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

import { ApiError } from '../api/client';
import {freshPaymentRead} from './payment-action-context';
import {canRetryInvoiceAction,discardInvoiceAction,pendingInvoiceAction,sendInvoiceAction,subscribeInvoiceActions,type InvoiceAction,type InvoiceActionContext,type InvoiceScope} from './invoice-workflow-command';
import {currentSupplierInvoice,currentSupplierInvoiceRegister,sameSupplierInvoiceReview} from './supplier-invoice-scope';
import {
  financeApi,
  SupplierInvoiceItem,
  SupplierInvoiceDetail,
  SupplierInvoiceLineInput,
} from '../api/finance';
import {
  canOpenSourceLink,
  consumeSourceLinkKey,
  resolveLinkedProjectId,
  resolveLinkedRecordId,
  sourceLinkTarget,
  type SourceLinkTarget,
} from '../role-ui/source-link-policy';

type Props = {
  permissions: string[];
  initialProjectId?: string | undefined;
  initialInvoiceId?: string | undefined;
  onOpenSource?: ((target: SourceLinkTarget) => void) | undefined;
};

type LineDraft = {
  description: string;
  amount: string;
  purchaseOrderLineId: string;
  goodsReceiptItemId: string;
  wbsId: string;
  costCodeId: string;
};

const emptyLine = (): LineDraft => ({
  description: '',
  amount: '',
  purchaseOrderLineId: '',
  goodsReceiptItemId: '',
  wbsId: '',
  costCodeId: '',
});

function key() {
  return crypto.randomUUID();
}

function message(error: unknown) {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'The request could not be completed.';
}

function dateValue(value: string | null | undefined) {
  return value ? value.slice(0, 10) : '';
}

function asInput(line: LineDraft): SupplierInvoiceLineInput {
  return {
    description: line.description.trim(),
    amount: line.amount,
    purchaseOrderLineId: line.purchaseOrderLineId || null,
    goodsReceiptItemId: line.goodsReceiptItemId || null,
    wbsId: line.wbsId || null,
    costCodeId: line.costCodeId || null,
  };
}

function editDraft(line: SupplierInvoiceItem): LineDraft {
  return {
    description: line.description,
    amount: line.amount,
    purchaseOrderLineId: line.purchaseOrderLineId ?? '',
    goodsReceiptItemId: line.goodsReceiptItemId ?? '',
    wbsId: line.wbsId ?? '',
    costCodeId: line.costCodeId ?? '',
  };
}

export function FinanceWorkspace({ permissions, initialProjectId, initialInvoiceId, onOpenSource }: Props) {
  const queryClient = useQueryClient();

  const canView = permissions.includes('finance.supplier_invoice.view');
  const canCreate = permissions.includes('finance.supplier_invoice.create');
  const canEdit = permissions.includes('finance.supplier_invoice.edit');
  const canSubmit = permissions.includes('finance.supplier_invoice.submit');
  const canApprove = permissions.includes('finance.supplier_invoice.approve');
  const canReject = permissions.includes('finance.supplier_invoice.reject');

  const [projectId, setProjectId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const appliedProjectSourceLink = useRef('');
  const appliedInvoiceSourceLink = useRef('');

  const [createSupplierId, setCreateSupplierId] = useState('');
  const [createSupplierReference, setCreateSupplierReference] = useState('');
  const [createInvoiceDate, setCreateInvoiceDate] = useState(
    new Date().toISOString().slice(0, 10),
  );
  const [createDueDate, setCreateDueDate] = useState('');
  const [createKey, setCreateKey] = useState(key);
  const [createLines, setCreateLines] = useState<LineDraft[]>([emptyLine()]);

  const [reviewedDraft,setReviewedDraft]=useState<SupplierInvoiceDetail|null>(null);
  const [headerReference, setHeaderReference] = useState('');
  const [headerInvoiceDate, setHeaderInvoiceDate] = useState('');
  const [headerDueDate, setHeaderDueDate] = useState('');
  const [lineDrafts, setLineDrafts] = useState<Record<string, LineDraft>>({});
  const [newLine, setNewLine] = useState<LineDraft>(emptyLine);

  const [workflowCode, setWorkflowCode] = useState('');
  const [actionComment, setActionComment] = useState('');

  const projects = useQuery({
    queryKey: ['finance-projects'],
    queryFn: financeApi.projects,
    enabled: canView,
    retry:false, refetchOnMount:'always', refetchOnWindowFocus: 'always',
  });

  useEffect(() => {
    if (!initialProjectId || !projects.isSuccess || projects.isFetching) return;
    const sourceLinkKey = `${initialProjectId}:${initialInvoiceId ?? ''}`;
    if (!consumeSourceLinkKey(appliedProjectSourceLink, sourceLinkKey)) return;
    setProjectId(
      resolveLinkedProjectId(initialProjectId, projects.data?.data ?? []),
    );
  }, [
    initialProjectId,
    initialInvoiceId,
    projects.isSuccess,
    projects.isFetching,
    projects.data,
  ]);

  useEffect(() => {
    if (initialProjectId) return;
    const values = projects.data?.data ?? [];
    if (!projectId && values[0]) setProjectId(values[0].id);
    if (projectId && !values.some((project) => project.id === projectId)) {
      setProjectId(values[0]?.id ?? '');
    }
  }, [initialProjectId, projectId, projects.data]);

  useEffect(() => {
    setInvoiceId('');
    setCreateSupplierId('');
  }, [projectId]);

  const options = useQuery({
    queryKey: ['finance-supplier-invoice-options', projectId],
    queryFn: () => financeApi.options(projectId),
    enabled: canView && Boolean(projectId),
  });

  const editOptions = useQuery({
    queryKey: ['finance-supplier-invoice-edit-options', invoiceId],
    queryFn: () => financeApi.invoiceOptions(invoiceId),
    enabled: canView && Boolean(invoiceId),
  });

  const invoices = useQuery({
    queryKey: ['finance-supplier-invoices', projectId],
    queryFn: () => financeApi.list(projectId),
    enabled: canView && Boolean(projectId),
    retry:false, refetchOnMount:'always', refetchOnWindowFocus: 'always',
  });

  useEffect(() => {
    if (
      !initialProjectId ||
      projectId !== initialProjectId ||
      !initialInvoiceId ||
      !invoices.isSuccess ||
      invoices.isFetching
    ) {
      return;
    }
    const sourceLinkKey = `${initialProjectId}:${initialInvoiceId}`;
    if (!consumeSourceLinkKey(appliedInvoiceSourceLink, sourceLinkKey)) return;
    setInvoiceId(
      resolveLinkedRecordId(
        initialInvoiceId,
        projectId,
        invoices.data?.data ?? [],
      ),
    );
  }, [
    initialProjectId,
    initialInvoiceId,
    projectId,
    invoices.isSuccess,
    invoices.isFetching,
    invoices.data,
  ]);

  useEffect(() => {
    if (initialInvoiceId || invoices.isFetching) return;
    const values = invoices.data?.data ?? [];
    if (!invoiceId && values[0]) setInvoiceId(values[0].id);
    if (invoiceId && !values.some((invoice) => invoice.id === invoiceId)) {
      setInvoiceId(values[0]?.id ?? '');
    }
  }, [initialInvoiceId, invoiceId, invoices.data, invoices.isFetching]);

  const detail = useQuery({
    queryKey: ['finance-supplier-invoice', invoiceId],
    queryFn: () => financeApi.detail(invoiceId),
    enabled: canView && Boolean(invoiceId),
    retry:false, refetchOnMount:'always', refetchOnWindowFocus: 'always',
  });

  const workflows = useQuery({
    queryKey: ['finance-supplier-invoice-workflows'],
    queryFn: financeApi.workflows,
    enabled: canView&&canSubmit,retry:false,refetchOnMount:'always',refetchOnWindowFocus:'always',
  });
  const workflowRows=freshPaymentRead(workflows,canView&&canSubmit);
  useEffect(() => {
    if(workflowRows&&!workflowRows.some(w=>w.workflowCode===workflowCode))setWorkflowCode(workflowRows[0]?.workflowCode??'');
  }, [workflowCode, workflowRows]);

  const projectReadable=canView&&projects.isSuccess&&!projects.isFetching&&!projects.isPaused&&!!projects.data?.data.some(p=>p.id===projectId);
  const currentRegister=currentSupplierInvoiceRegister(invoices,projectReadable,projectId);
  const listedInvoice=currentRegister?.find(row=>row.id===invoiceId);
  const current=currentSupplierInvoice(detail,projectReadable,projectId,invoiceId,listedInvoice);
  const workflowScope:InvoiceScope={kind:'supplier',companyId:current?.companyId??'',projectId,invoiceId,partyId:current?.supplierId??''};
  const workflowContext:InvoiceActionContext={...workflowScope,fresh:!!current,reviewed:sameSupplierInvoiceReview(reviewedDraft,current),state:current?.state,reviewPin:current?.reviewPin,approvalId:current?.approvalInstance?.id??null,permissions};
  const subscribeWorkflow=useCallback((notify:()=>void)=>subscribeInvoiceActions(queryClient,notify),[queryClient]);
  const snapshotWorkflow=useCallback(()=>pendingInvoiceAction(queryClient,{kind:'supplier',companyId:current?.companyId??'',projectId,invoiceId,partyId:current?.supplierId??''}),[queryClient,current?.companyId,projectId,invoiceId,current?.supplierId]);
  const outstandingWorkflow=useSyncExternalStore(subscribeWorkflow,snapshotWorkflow);
  useEffect(()=>{setReviewedDraft(null);setNewLine(emptyLine());setActionComment('');},[projectId,invoiceId]);
  useEffect(() => {
    if (!current || reviewedDraft===current || sameSupplierInvoiceReview(reviewedDraft,current)) return;
    setReviewedDraft(current);
    setHeaderReference(current.supplierReference);
    setHeaderInvoiceDate(dateValue(current.invoiceDate));
    setHeaderDueDate(dateValue(current.dueDate));
    setLineDrafts(
      Object.fromEntries(
        current.items.map((line) => [line.id, editDraft(line)]),
      ),
    );
  }, [current,reviewedDraft]);

  const refreshProject = async () => {
    await queryClient.invalidateQueries({
      queryKey: ['finance-supplier-invoices', projectId],
    });
  };

  const refreshInvoice = async (id = invoiceId,scope=projectId) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['finance-projects'], exact:true }),
      queryClient.invalidateQueries({
        queryKey: ['finance-supplier-invoice', id],
      }),
      queryClient.invalidateQueries({
        queryKey: ['finance-supplier-invoices', scope],
      }),
      queryClient.invalidateQueries({
        queryKey: ['finance-supplier-invoice-options', scope],
      }),
      queryClient.invalidateQueries({
        queryKey: ['finance-supplier-invoice-edit-options', id],
      }),
    ]);
  };

  const createInvoice = useMutation({
    mutationFn: () =>
      financeApi.create(projectId, {
        supplierId: createSupplierId,
        supplierReference: createSupplierReference,
        invoiceDate: createInvoiceDate,
        dueDate: createDueDate || null,
        createKey,
        lines: createLines.map(asInput),
      }),
    onSuccess: async (result) => {
      await refreshProject();
      setInvoiceId(result.data.id);
      setCreateSupplierReference('');
      setCreateDueDate('');
      setCreateLines([emptyLine()]);
      setCreateKey(key());
    },
  });

  const requireDraftEdit=()=>{
    if(outstandingWorkflow||!canEdit||!current||current.state!=='DRAFT'||!sameSupplierInvoiceReview(reviewedDraft,current))throw Error('Refresh and review the current supplier invoice before editing.');
    return current;
  };
  const saveHeader = useMutation({
    mutationFn: () => {
      const row=requireDraftEdit();
      return financeApi.update(invoiceId, {
        supplierReference: headerReference,
        invoiceDate: headerInvoiceDate,
        dueDate: headerDueDate || null,
        expectedReviewPin:row.reviewPin!,
      });
    },
    onSuccess: () => refreshInvoice(),
  });

  const saveLine = useMutation({
    mutationFn: ({
      itemId,
      draft,
    }: {
      itemId: string;
      draft: LineDraft;
    }) => {
      const row=requireDraftEdit();
      if(!row.items.some(item=>item.id===itemId))throw Error('Invoice line is unavailable.');
      return financeApi.updateLine(itemId,{...asInput(draft),expectedReviewPin:row.reviewPin!});
    },
    onSuccess: () => refreshInvoice(),
  });

  const addLine = useMutation({
    mutationFn: () => {const row=requireDraftEdit();return financeApi.addLine(invoiceId,{...asInput(newLine),expectedReviewPin:row.reviewPin!});},
    onSuccess: async () => {
      setNewLine(emptyLine());
      await refreshInvoice();
    },
  });

  const deleteLine = useMutation({
    mutationFn: (itemId:string) => {
      const row=requireDraftEdit();
      if(!row.items.some(item=>item.id===itemId))throw Error('Invoice line is unavailable.');
      return financeApi.deleteLine(itemId,row.reviewPin);
    },
    onSuccess: () => refreshInvoice(),
  });

  const reviewReady = !outstandingWorkflow&&sameSupplierInvoiceReview(reviewedDraft,current);
  const workflowAction=useMutation({
    mutationFn:(action:InvoiceAction|null)=>{
      if(action==='submit'&&!workflowRows?.some(w=>w.workflowCode===workflowCode))throw Error('Current approval workflow is unavailable.');
      const input=action===null?null:{...workflowScope,action,argument:action==='submit'?workflowCode:actionComment||null,expectedReviewPin:current?.reviewPin??'',approvalId:workflowContext.approvalId};
      return sendInvoiceAction(queryClient,workflowContext,input,key,command=>{
        if(command.action==='submit')return financeApi.submit(command.invoiceId,command.argument!,command.actionKey,command.expectedReviewPin);
        if(command.action==='approve')return financeApi.approve(command.invoiceId,command.actionKey,command.argument,command.expectedReviewPin);
        return financeApi.reject(command.invoiceId,command.actionKey,command.argument,command.expectedReviewPin);
      });
    },
    onSuccess:async result=>{
      if(result.data.id===invoiceId&&result.data.projectId===projectId)setActionComment('');
      await refreshInvoice(result.data.id,result.data.projectId);
    },
  });

  const createPoOptions = useMemo(
    () =>
      (options.data?.data.purchaseOrderLines ?? []).filter(
        (line) =>
          !createSupplierId ||
          line.purchaseOrder.supplierId === createSupplierId,
      ),
    [createSupplierId, options.data],
  );

  const createGrOptions = useMemo(
    () =>
      (options.data?.data.goodsReceiptItems ?? []).filter(
        (line) =>
          !createSupplierId ||
          line.goodsReceipt.supplierId === createSupplierId,
      ),
    [createSupplierId, options.data],
  );

  const invoicePoOptions = useMemo(
    () =>
      (editOptions.data?.data.purchaseOrderLines ?? []).filter(
        (line) =>
          !current?.supplierId ||
          line.purchaseOrder.supplierId === current.supplierId,
      ),
    [current?.supplierId, editOptions.data],
  );

  const invoiceGrOptions = useMemo(
    () =>
      (editOptions.data?.data.goodsReceiptItems ?? []).filter(
        (line) =>
          !current?.supplierId ||
          line.goodsReceipt.supplierId === current.supplierId,
      ),
    [current?.supplierId, editOptions.data],
  );

  const updateCreateLine = (
    index: number,
    patch: Partial<LineDraft>,
  ) => {
    setCreateLines((current) =>
      current.map((line, lineIndex) =>
        lineIndex === index ? { ...line, ...patch } : line,
      ),
    );
  };

  const linkCreateReceipt = (index: number, receiptId: string) => {
    const receipt = createGrOptions.find((item) => item.id === receiptId);
    updateCreateLine(index, {
      goodsReceiptItemId: receiptId,
      ...(receipt?.purchaseOrderLineId
        ? { purchaseOrderLineId: receipt.purchaseOrderLineId }
        : {}),
    });
  };

  const linkEditReceipt = (
    current: LineDraft,
    receiptId: string,
  ): LineDraft => {
    const receipt = invoiceGrOptions.find((item) => item.id === receiptId);
    return {
      ...current,
      goodsReceiptItemId: receiptId,
      ...(receipt?.purchaseOrderLineId
        ? { purchaseOrderLineId: receipt.purchaseOrderLineId }
        : {}),
    };
  };

  const draft = current?.state === 'DRAFT';
  const submitted = current?.state === 'SUBMITTED';

  const busy =
    createInvoice.isPending ||
    saveHeader.isPending ||
    saveLine.isPending ||
    addLine.isPending ||
    deleteLine.isPending ||
    workflowAction.isPending || outstandingWorkflow?.sending===true;

  const mutationError =
    createInvoice.error ||
    saveHeader.error ||
    saveLine.error ||
    addLine.error ||
    deleteLine.error ||
    workflowAction.error;

  if (!canView) {
    return (
      <Alert severity="warning">
        Finance Supplier Invoice workspace requires
        finance.supplier_invoice.view in addition to any action-specific
        permission.
      </Alert>
    );
  }

  if (projects.isPending) {
    return (
      <Box sx={{ display: 'grid', placeItems: 'center', minHeight: 240 }}>
        <CircularProgress />
      </Box>
    );
  }

  return (
    <Stack spacing={3}>
      <Box>
        <Typography variant="h5">Finance · Supplier Invoices</Typography>
        <Typography color="text.secondary">
          Project-scoped Supplier Invoice control with PO/GR lineage,
          base-currency values, approval history and immutable approved records.
        </Typography>
      </Box>

      {projects.isError ? (
        <Alert severity="error">{message(projects.error)}</Alert>
      ) : null}
      {options.isError ? (
        <Alert severity="error">{message(options.error)}</Alert>
      ) : null}
      {mutationError ? (
        <Alert severity="error">{message(mutationError)}</Alert>
      ) : null}

      <TextField
        select
        label="Project"
        value={projectId}
        onChange={(event) => setProjectId(event.target.value)}
        fullWidth
      >
        {(projects.data?.data ?? []).map((project) => (
          <MenuItem key={project.id} value={project.id}>
            {project.projectCode} · {project.projectName}
          </MenuItem>
        ))}
      </TextField>

      {options.data ? (
        <Alert severity="info">
          Finance currency: {options.data.data.baseCurrencyCode}. V0.6-A does
          not perform FX, tax/VAT calculation or automatic PO/GR matching.
        </Alert>
      ) : null}

      {canCreate && projectId ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={2}>
              <Typography variant="h6">Create Draft Supplier Invoice</Typography>
              <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
                <TextField
                  select
                  label="Supplier"
                  value={createSupplierId}
                  onChange={(event) => {
                    setCreateSupplierId(event.target.value);
                    setCreateLines((lines) =>
                      lines.map((line) => ({
                        ...line,
                        purchaseOrderLineId: '',
                        goodsReceiptItemId: '',
                      })),
                    );
                  }}
                  sx={{ flex: 2 }}
                >
                  {(options.data?.data.suppliers ?? []).map((supplier) => (
                    <MenuItem key={supplier.id} value={supplier.id}>
                      {supplier.supplierCode} · {supplier.supplierName}
                    </MenuItem>
                  ))}
                </TextField>
                <TextField
                  label="Supplier reference"
                  value={createSupplierReference}
                  onChange={(event) =>
                    setCreateSupplierReference(event.target.value)
                  }
                  sx={{ flex: 2 }}
                />
                <TextField
                  type="date"
                  label="Invoice date"
                  value={createInvoiceDate}
                  onChange={(event) => setCreateInvoiceDate(event.target.value)}
                  InputLabelProps={{ shrink: true }}
                  sx={{ flex: 1 }}
                />
                <TextField
                  type="date"
                  label="Due date"
                  value={createDueDate}
                  onChange={(event) => setCreateDueDate(event.target.value)}
                  InputLabelProps={{ shrink: true }}
                  sx={{ flex: 1 }}
                />
              </Stack>

              <Divider />
              <Typography variant="subtitle1">Invoice lines</Typography>
              {createLines.map((line, index) => (
                <Stack
                  key={index}
                  spacing={1}
                  sx={{
                    border: 1,
                    borderColor: 'divider',
                    borderRadius: 1,
                    p: 2,
                  }}
                >
                  <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
                    <TextField
                      label="Description"
                      value={line.description}
                      onChange={(event) =>
                        updateCreateLine(index, {
                          description: event.target.value,
                        })
                      }
                      sx={{ flex: 3 }}
                    />
                    <TextField
                      label="Amount"
                      value={line.amount}
                      onChange={(event) =>
                        updateCreateLine(index, { amount: event.target.value })
                      }
                      sx={{ flex: 1 }}
                    />
                  </Stack>
                  <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
                    <TextField
                      select
                      label="PO line (optional)"
                      value={line.purchaseOrderLineId}
                      onChange={(event) =>
                        updateCreateLine(index, {
                          purchaseOrderLineId: event.target.value,
                          goodsReceiptItemId: '',
                        })
                      }
                      sx={{ flex: 1 }}
                    >
                      <MenuItem value="">No PO source</MenuItem>
                      {createPoOptions.map((item) => (
                        <MenuItem key={item.id} value={item.id}>
                          {item.purchaseOrder.poNumber} · L{item.lineNo} ·{' '}
                          {item.description}
                        </MenuItem>
                      ))}
                    </TextField>
                    <TextField
                      select
                      label="Goods Receipt item (optional)"
                      value={line.goodsReceiptItemId}
                      onChange={(event) =>
                        linkCreateReceipt(index, event.target.value)
                      }
                      sx={{ flex: 1 }}
                    >
                      <MenuItem value="">No GR source</MenuItem>
                      {createGrOptions.map((item) => (
                        <MenuItem key={item.id} value={item.id}>
                          {item.goodsReceipt.receiptNumber} · L{item.lineNo} ·{' '}
                          {item.description}
                        </MenuItem>
                      ))}
                    </TextField>
                  </Stack>
                  <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
                    <TextField
                      select
                      label="WBS (optional)"
                      value={line.wbsId}
                      onChange={(event) =>
                        updateCreateLine(index, { wbsId: event.target.value })
                      }
                      sx={{ flex: 1 }}
                    >
                      <MenuItem value="">No WBS</MenuItem>
                      {(options.data?.data.wbs ?? []).map((wbs) => (
                        <MenuItem key={wbs.id} value={wbs.id}>
                          {wbs.wbsCode} · {wbs.wbsName}
                        </MenuItem>
                      ))}
                    </TextField>
                    <TextField
                      select
                      label="Cost Code (optional)"
                      value={line.costCodeId}
                      onChange={(event) =>
                        updateCreateLine(index, {
                          costCodeId: event.target.value,
                        })
                      }
                      sx={{ flex: 1 }}
                    >
                      <MenuItem value="">No Cost Code</MenuItem>
                      {(options.data?.data.costCodes ?? []).map((cost) => (
                        <MenuItem key={cost.id} value={cost.id}>
                          {cost.costCode} · {cost.costName}
                        </MenuItem>
                      ))}
                    </TextField>
                  </Stack>
                  {createLines.length > 1 ? (
                    <Button
                      color="error"
                      onClick={() =>
                        setCreateLines((currentLines) =>
                          currentLines.filter(
                            (_row, rowIndex) => rowIndex !== index,
                          ),
                        )
                      }
                    >
                      Remove draft line
                    </Button>
                  ) : null}
                </Stack>
              ))}
              <Stack direction="row" spacing={1}>
                <Button
                  variant="outlined"
                  onClick={() =>
                    setCreateLines((lines) => [...lines, emptyLine()])
                  }
                >
                  Add line
                </Button>
                <Button
                  variant="contained"
                  disabled={
                    busy ||
                    !createSupplierId ||
                    !createSupplierReference.trim() ||
                    !createInvoiceDate ||
                    createLines.some(
                      (line) => !line.description.trim() || !line.amount,
                    )
                  }
                  onClick={() => createInvoice.mutate()}
                >
                  Create Draft Supplier Invoice
                </Button>
              </Stack>
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {projectId ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={2}>
              <Typography variant="h6">Supplier Invoice Register</Typography>
              {invoices.isPending ? <CircularProgress size={24} /> : null}
              {invoices.isError ? (
                <Alert severity="error">{message(invoices.error)}</Alert>
              ) : null}
              <TextField
                select
                label="Supplier Invoice"
                value={invoiceId}
                onChange={(event) => setInvoiceId(event.target.value)}
                fullWidth
              >
                {(currentRegister ?? []).map((invoice) => (
                  <MenuItem key={invoice.id} value={invoice.id}>
                    {invoice.supplierInvoiceNumber} ·{' '}
                    {invoice.supplier.supplierCode} ·{' '}
                    {invoice.supplierReference} · {invoice.state} ·{' '}
                    {invoice.currencyCode} {invoice.totalAmount}
                  </MenuItem>
                ))}
              </TextField>
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {invoiceId && detail.isPending ? (
        <Box sx={{ display: 'grid', placeItems: 'center', minHeight: 180 }}>
          <CircularProgress />
        </Box>
      ) : null}
      {detail.isError ? (
        <Alert severity="error">{message(detail.error)}</Alert>
      ) : null}

      {current ? (
        <Stack spacing={3}>
          <Card variant="outlined">
            <CardContent>
              <Stack spacing={2}>
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  justifyContent="space-between"
                  spacing={1}
                >
                  <Box>
                    <Typography variant="h6">
                      {current.supplierInvoiceNumber}
                    </Typography>
                    <Typography color="text.secondary">
                      {current.project.projectCode} ·{' '}
                      {current.supplier.supplierCode} ·{' '}
                      {current.supplier.supplierName}
                    </Typography>
                  </Box>
                  <Stack direction="row" spacing={1}>
                    <Chip label={current.state} />
                    <Chip
                      variant="outlined"
                      label={
                        current.currencyCode + ' ' + current.totalAmount
                      }
                    />
                  </Stack>
                </Stack>

                <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
                  <TextField
                    label="Supplier reference"
                    value={headerReference}
                    disabled={!canEdit || !draft || !reviewReady}
                    onChange={(event) =>
                      setHeaderReference(event.target.value)
                    }
                    sx={{ flex: 2 }}
                  />
                  <TextField
                    type="date"
                    label="Invoice date"
                    value={headerInvoiceDate}
                    disabled={!canEdit || !draft || !reviewReady}
                    onChange={(event) =>
                      setHeaderInvoiceDate(event.target.value)
                    }
                    InputLabelProps={{ shrink: true }}
                    sx={{ flex: 1 }}
                  />
                  <TextField
                    type="date"
                    label="Due date"
                    value={headerDueDate}
                    disabled={!canEdit || !draft || !reviewReady}
                    onChange={(event) => setHeaderDueDate(event.target.value)}
                    InputLabelProps={{ shrink: true }}
                    sx={{ flex: 1 }}
                  />
                </Stack>
                {canEdit && draft ? (
                  <Button
                    variant="outlined"
                    disabled={busy || !reviewReady}
                    onClick={() => saveHeader.mutate()}
                  >
                    Save Invoice Header
                  </Button>
                ) : null}

                <Divider />
                <Typography variant="subtitle1">Retained invoice lines</Typography>

                {current.items.map((line) => {
                  const values = lineDrafts[line.id] ?? editDraft(line);
                  return (
                    <Stack
                      key={line.id}
                      spacing={1}
                      sx={{
                        border: 1,
                        borderColor: 'divider',
                        borderRadius: 1,
                        p: 2,
                      }}
                    >
                      <Typography variant="body2" color="text.secondary">
                        Line {line.lineNo}
                        {line.purchaseOrderLine
                          ? ' · PO ' +
                            line.purchaseOrderLine.purchaseOrder.poNumber +
                            ' / L' +
                            line.purchaseOrderLine.lineNo
                          : ''}
                        {line.goodsReceiptItem
                          ? ' · GR ' +
                            line.goodsReceiptItem.goodsReceipt.receiptNumber +
                            ' / L' +
                            line.goodsReceiptItem.lineNo
                          : ''}
                      </Typography>
                      {onOpenSource ? (
                        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                          {line.purchaseOrderLine &&
                          canOpenSourceLink('purchase-orders', permissions) ? (
                            <Button
                              size="small"
                              variant="outlined"
                              onClick={() => {
                                const target = sourceLinkTarget(
                                  'purchase-orders',
                                  current.projectId,
                                  line.purchaseOrderLine!.purchaseOrder.id,
                                );
                                if (target) onOpenSource(target);
                              }}
                            >
                              Open PO {line.purchaseOrderLine.purchaseOrder.poNumber}
                            </Button>
                          ) : null}
                          {line.goodsReceiptItem &&
                          canOpenSourceLink('inventory', permissions) ? (
                            <Button
                              size="small"
                              variant="outlined"
                              onClick={() => {
                                const target = sourceLinkTarget(
                                  'inventory',
                                  current.projectId,
                                  line.goodsReceiptItem!.goodsReceipt.id,
                                );
                                if (target) onOpenSource(target);
                              }}
                            >
                              Open GR {line.goodsReceiptItem.goodsReceipt.receiptNumber}
                            </Button>
                          ) : null}
                        </Stack>
                      ) : null}
                      <Stack
                        direction={{ xs: 'column', md: 'row' }}
                        spacing={1}
                      >
                        <TextField
                          label="Description"
                          value={values.description}
                          disabled={!canEdit || !draft || !reviewReady}
                          onChange={(event) =>
                            setLineDrafts((all) => ({
                              ...all,
                              [line.id]: {
                                ...values,
                                description: event.target.value,
                              },
                            }))
                          }
                          sx={{ flex: 3 }}
                        />
                        <TextField
                          label="Amount"
                          value={values.amount}
                          disabled={!canEdit || !draft || !reviewReady}
                          onChange={(event) =>
                            setLineDrafts((all) => ({
                              ...all,
                              [line.id]: {
                                ...values,
                                amount: event.target.value,
                              },
                            }))
                          }
                          sx={{ flex: 1 }}
                        />
                      </Stack>
                      <Stack
                        direction={{ xs: 'column', md: 'row' }}
                        spacing={1}
                      >
                        <TextField
                          select
                          label="PO line"
                          value={values.purchaseOrderLineId}
                          disabled={!canEdit || !draft || !reviewReady}
                          onChange={(event) =>
                            setLineDrafts((all) => ({
                              ...all,
                              [line.id]: {
                                ...values,
                                purchaseOrderLineId: event.target.value,
                                goodsReceiptItemId: '',
                              },
                            }))
                          }
                          sx={{ flex: 1 }}
                        >
                          <MenuItem value="">No PO source</MenuItem>
                          {invoicePoOptions.map((item) => (
                            <MenuItem key={item.id} value={item.id}>
                              {item.purchaseOrder.poNumber} · L{item.lineNo} ·{' '}
                              {item.description}
                            </MenuItem>
                          ))}
                        </TextField>
                        <TextField
                          select
                          label="Goods Receipt item"
                          value={values.goodsReceiptItemId}
                          disabled={!canEdit || !draft || !reviewReady}
                          onChange={(event) =>
                            setLineDrafts((all) => ({
                              ...all,
                              [line.id]: linkEditReceipt(
                                values,
                                event.target.value,
                              ),
                            }))
                          }
                          sx={{ flex: 1 }}
                        >
                          <MenuItem value="">No GR source</MenuItem>
                          {invoiceGrOptions.map((item) => (
                            <MenuItem key={item.id} value={item.id}>
                              {item.goodsReceipt.receiptNumber} · L{item.lineNo}{' '}
                              · {item.description}
                            </MenuItem>
                          ))}
                        </TextField>
                      </Stack>
                      <Stack
                        direction={{ xs: 'column', md: 'row' }}
                        spacing={1}
                      >
                        <TextField
                          select
                          label="WBS"
                          value={values.wbsId}
                          disabled={!canEdit || !draft || !reviewReady}
                          onChange={(event) =>
                            setLineDrafts((all) => ({
                              ...all,
                              [line.id]: {
                                ...values,
                                wbsId: event.target.value,
                              },
                            }))
                          }
                          sx={{ flex: 1 }}
                        >
                          <MenuItem value="">No WBS</MenuItem>
                          {(options.data?.data.wbs ?? []).map((wbs) => (
                            <MenuItem key={wbs.id} value={wbs.id}>
                              {wbs.wbsCode} · {wbs.wbsName}
                            </MenuItem>
                          ))}
                        </TextField>
                        <TextField
                          select
                          label="Cost Code"
                          value={values.costCodeId}
                          disabled={!canEdit || !draft || !reviewReady}
                          onChange={(event) =>
                            setLineDrafts((all) => ({
                              ...all,
                              [line.id]: {
                                ...values,
                                costCodeId: event.target.value,
                              },
                            }))
                          }
                          sx={{ flex: 1 }}
                        >
                          <MenuItem value="">No Cost Code</MenuItem>
                          {(options.data?.data.costCodes ?? []).map((cost) => (
                            <MenuItem key={cost.id} value={cost.id}>
                              {cost.costCode} · {cost.costName}
                            </MenuItem>
                          ))}
                        </TextField>
                      </Stack>
                      {canEdit && draft ? (
                        <Stack direction="row" spacing={1}>
                          <Button
                            variant="outlined"
                            disabled={busy || !reviewReady}
                            onClick={() =>
                              saveLine.mutate({
                                itemId: line.id,
                                draft: values,
                              })
                            }
                          >
                            Save line
                          </Button>
                          <Button
                            color="error"
                            disabled={busy || !reviewReady}
                            onClick={() => deleteLine.mutate(line.id)}
                          >
                            Remove line
                          </Button>
                        </Stack>
                      ) : null}
                    </Stack>
                  );
                })}

                {canEdit && draft ? (
                  <>
                    <Divider />
                    <Typography variant="subtitle2">Add another line</Typography>
                    <Stack
                      direction={{ xs: 'column', md: 'row' }}
                      spacing={1}
                    >
                      <TextField
                        label="Description"
                        value={newLine.description}
                        onChange={(event) =>
                          setNewLine((line) => ({
                            ...line,
                            description: event.target.value,
                          }))
                        }
                        sx={{ flex: 3 }}
                      />
                      <TextField
                        label="Amount"
                        value={newLine.amount}
                        onChange={(event) =>
                          setNewLine((line) => ({
                            ...line,
                            amount: event.target.value,
                          }))
                        }
                        sx={{ flex: 1 }}
                      />
                    </Stack>
                    <Stack
                      direction={{ xs: 'column', md: 'row' }}
                      spacing={1}
                    >
                      <TextField
                        select
                        label="PO line"
                        value={newLine.purchaseOrderLineId}
                        onChange={(event) =>
                          setNewLine((line) => ({
                            ...line,
                            purchaseOrderLineId: event.target.value,
                            goodsReceiptItemId: '',
                          }))
                        }
                        sx={{ flex: 1 }}
                      >
                        <MenuItem value="">No PO source</MenuItem>
                        {invoicePoOptions.map((item) => (
                          <MenuItem key={item.id} value={item.id}>
                            {item.purchaseOrder.poNumber} · L{item.lineNo} ·{' '}
                            {item.description}
                          </MenuItem>
                        ))}
                      </TextField>
                      <TextField
                        select
                        label="Goods Receipt item"
                        value={newLine.goodsReceiptItemId}
                        onChange={(event) =>
                          setNewLine((line) =>
                            linkEditReceipt(line, event.target.value),
                          )
                        }
                        sx={{ flex: 1 }}
                      >
                        <MenuItem value="">No GR source</MenuItem>
                        {invoiceGrOptions.map((item) => (
                          <MenuItem key={item.id} value={item.id}>
                            {item.goodsReceipt.receiptNumber} · L{item.lineNo} ·{' '}
                            {item.description}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Stack>
                    <Stack
                      direction={{ xs: 'column', md: 'row' }}
                      spacing={1}
                    >
                      <TextField
                        select
                        label="WBS"
                        value={newLine.wbsId}
                        onChange={(event) =>
                          setNewLine((line) => ({
                            ...line,
                            wbsId: event.target.value,
                          }))
                        }
                        sx={{ flex: 1 }}
                      >
                        <MenuItem value="">No WBS</MenuItem>
                        {(options.data?.data.wbs ?? []).map((wbs) => (
                          <MenuItem key={wbs.id} value={wbs.id}>
                            {wbs.wbsCode} · {wbs.wbsName}
                          </MenuItem>
                        ))}
                      </TextField>
                      <TextField
                        select
                        label="Cost Code"
                        value={newLine.costCodeId}
                        onChange={(event) =>
                          setNewLine((line) => ({
                            ...line,
                            costCodeId: event.target.value,
                          }))
                        }
                        sx={{ flex: 1 }}
                      >
                        <MenuItem value="">No Cost Code</MenuItem>
                        {(options.data?.data.costCodes ?? []).map((cost) => (
                          <MenuItem key={cost.id} value={cost.id}>
                            {cost.costCode} · {cost.costName}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Stack>
                    <Button
                      variant="outlined"
                      disabled={
                        busy || !reviewReady ||
                        !newLine.description.trim() ||
                        !newLine.amount
                      }
                      onClick={() => addLine.mutate()}
                    >
                      Add line to Draft
                    </Button>
                  </>
                ) : null}
              </Stack>
            </CardContent>
          </Card>

          <Card variant="outlined">
            <CardContent>
              <Stack spacing={2}>
                <Typography variant="h6">Approval & retained history</Typography>

                {outstandingWorkflow ? (
                  <Alert severity="warning">
                    <Stack spacing={1}>
                      <Typography variant="body2">An invoice action is unconfirmed. Refresh its current status or retry the original request before starting another action.</Typography>
                      <Button disabled={busy||!canRetryInvoiceAction(workflowContext,outstandingWorkflow.command)} onClick={()=>workflowAction.mutate(null)}>Retry original invoice action</Button>
                      <Button disabled={busy} onClick={()=>void refreshInvoice(current.id,current.projectId)}>Refresh invoice status</Button>
                      <Button disabled={busy} onClick={()=>{if(window.confirm('Discard the outstanding invoice request? A recorded invoice action will remain in effect.')&&discardInvoiceAction(queryClient,outstandingWorkflow.command))workflowAction.reset();}}>Discard outstanding invoice request</Button>
                    </Stack>
                  </Alert>
                ) : null}

                {!outstandingWorkflow&&canSubmit && draft ? (
                  <Stack spacing={1}>
                    <TextField
                      select
                      label="Approval workflow"
                      value={workflowRows?.some(w=>w.workflowCode===workflowCode)?workflowCode:''}
                      disabled={busy||!workflowRows}
                      onChange={(event) => setWorkflowCode(event.target.value)}
                    >
                      {(workflowRows ?? []).map((workflow) => (
                        <MenuItem
                          key={workflow.id}
                          value={workflow.workflowCode}
                        >
                          {workflow.workflowName} · {workflow.workflowCode}
                        </MenuItem>
                      ))}
                    </TextField>
                    <Button
                      variant="contained"
                      disabled={busy || !workflowRows?.some(w=>w.workflowCode===workflowCode) || !reviewReady}
                      onClick={() => workflowAction.mutate('submit')}
                    >
                      Submit for Approval
                    </Button>
                  </Stack>
                ) : null}

                {!outstandingWorkflow&&submitted && (canApprove || canReject) ? (
                  <Stack spacing={1}>
                    <TextField
                      label="Approval comment"
                      value={actionComment}
                      onChange={(event) => setActionComment(event.target.value)}
                      multiline
                      minRows={2}
                    />
                    <Stack direction="row" spacing={1}>
                      {canApprove ? (
                        <Button
                          variant="contained"
                          disabled={busy || !reviewReady}
                          onClick={() => workflowAction.mutate('approve')}
                        >
                          Approve
                        </Button>
                      ) : null}
                      {canReject ? (
                        <Button
                          color="error"
                          variant="outlined"
                          disabled={busy || !reviewReady}
                          onClick={() => workflowAction.mutate('reject')}
                        >
                          Reject
                        </Button>
                      ) : null}
                    </Stack>
                  </Stack>
                ) : null}

                {current.submittedAt ? (
                  <Typography variant="body2">
                    Submitted: {new Date(current.submittedAt).toLocaleString()}
                    {current.submittedBy
                      ? ' · ' + current.submittedBy.displayName
                      : ''}
                  </Typography>
                ) : null}
                {current.approvedAt ? (
                  <Typography variant="body2">
                    Approved: {new Date(current.approvedAt).toLocaleString()}
                    {current.approvedBy
                      ? ' · ' + current.approvedBy.displayName
                      : ''}
                  </Typography>
                ) : null}
                {current.rejectedAt ? (
                  <Typography variant="body2">
                    Rejected: {new Date(current.rejectedAt).toLocaleString()}
                    {current.rejectedBy
                      ? ' · ' + current.rejectedBy.displayName
                      : ''}
                    {current.rejectionReason
                      ? ' · ' + current.rejectionReason
                      : ''}
                  </Typography>
                ) : null}

                {current.approvalInstance?.actions.length ? (
                  <>
                    <Divider />
                    {current.approvalInstance.actions.map((action) => (
                      <Typography key={action.id} variant="body2">
                        {action.approvalStep
                          ? 'Step ' +
                            action.approvalStep.stepNo +
                            ' · ' +
                            action.approvalStep.stepName +
                            ' · '
                          : ''}
                        {action.action} ·{' '}
                        {action.actionByUser?.displayName ?? 'System'} ·{' '}
                        {new Date(action.actionAt).toLocaleString()}
                        {action.comment ? ' · ' + action.comment : ''}
                      </Typography>
                    ))}
                  </>
                ) : null}

                {current.state === 'APPROVED' ? (
                  <Alert severity="success">
                    Approved Supplier Invoices and their retained lines are
                    immutable in V0.6-A.
                  </Alert>
                ) : null}
              </Stack>
            </CardContent>
          </Card>
        </Stack>
      ) : null}
    </Stack>
  );
}
