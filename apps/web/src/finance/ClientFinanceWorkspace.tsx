import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ApiError } from '../api/client';
import {canRetryInvoiceAction,discardInvoiceAction,pendingInvoiceAction,sendInvoiceAction,subscribeInvoiceActions,type InvoiceAction,type InvoiceActionContext,type InvoiceScope} from './invoice-workflow-command';
import {freshPaymentRead} from './payment-action-context';
import {currentClientInvoiceRegister,currentClientInvoiceDetail,clientInvoiceAction,requireClientInvoiceReceipt,sameClientInvoiceReview} from './client-invoice-scope';
import {
  canSendClientInvoiceCreate, discardClientInvoiceCreate, pendingClientInvoiceCreate,
  sendClientInvoiceCreate, subscribeClientInvoiceCreates,
} from './client-invoice-create';
import {currentFinanceBalanceRows,summarizeFinanceBalances,summarizeFinanceAging} from './finance-balance-summary';
import {
  ClientInvoiceItem,
  ClientInvoiceDetail,
  ClientInvoiceLineInput,
  clientFinanceApi,
} from '../api/finance';

type Props = { companyId: string; userId: string; permissions: string[] };
type LineDraft = { description: string; amount: string };

const emptyLine = (): LineDraft => ({ description: '', amount: '' });
const actionKey = () => crypto.randomUUID();

function errorMessage(error: unknown) {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'The Finance request could not be completed.';
}

function dateValue(value: string | null | undefined) {
  return value ? value.slice(0, 10) : '';
}

function lineInput(line: LineDraft): ClientInvoiceLineInput {
  return { description: line.description.trim(), amount: line.amount };
}

const agingLabels = {'not-due':'Due today or later','1-30':'1–30 days overdue','31-60':'31–60 days overdue','61-90':'61–90 days overdue','91-plus':'91+ days overdue','undated':'Missing due date','invalid-date':'Invalid due date','settled':'Zero outstanding','negative':'Negative outstanding'} as const;

function CurrentBalanceAging({summary}:{summary:ReturnType<typeof summarizeFinanceAging>}) {
  if (summary===null) return <Alert severity="warning">Aging unavailable: verify the reference date and current balances.</Alert>;
  if (!summary.length) return null;
  return <Stack spacing={1} sx={{border:1,borderColor:'divider',p:1}}>
    <Typography fontWeight={600}>Current balance aging</Typography>
    {summary.map(currency=><Box key={currency.currencyCode}>
      <Typography fontWeight={600}>{currency.currencyCode}</Typography>
      {currency.buckets.map(bucket=><Typography key={bucket.bucket} variant="body2">
        {agingLabels[bucket.bucket]} · {bucket.count} invoices · {bucket.outstandingAmount}
      </Typography>)}
    </Box>)}
  </Stack>;
}

export function ClientFinanceWorkspace({ companyId, userId, permissions }: Props) {
  const queryClient = useQueryClient();
  const canView = permissions.includes('finance.client_invoice.view');
  const canCreate = permissions.includes('finance.client_invoice.create');
  const canEdit = permissions.includes('finance.client_invoice.edit');
  const canSubmit = permissions.includes('finance.client_invoice.submit');
  const canApprove = permissions.includes('finance.client_invoice.approve');
  const canReject = permissions.includes('finance.client_invoice.reject');
  const canAp = permissions.includes('finance.ap.view');
  const canAr = permissions.includes('finance.ar.view');
  const hasAccess = canView || canAp || canAr;

  const [projectId, setProjectId] = useState('');
  const [agingDate, setAgingDate] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(
    new Date().toISOString().slice(0, 10),
  );
  const [dueDate, setDueDate] = useState('');
  const [createLines, setCreateLines] = useState<LineDraft[]>([emptyLine()]);
  const [reviewedDraft,setReviewedDraft]=useState<ClientInvoiceDetail|null>(null);
  const [headerInvoiceDate, setHeaderInvoiceDate] = useState('');
  const [headerDueDate, setHeaderDueDate] = useState('');
  const [lineDrafts, setLineDrafts] = useState<Record<string, LineDraft>>({});
  const [newLine, setNewLine] = useState<LineDraft>(emptyLine);
  const [workflowCode, setWorkflowCode] = useState('');
  const [comment, setComment] = useState('');

  const projects = useQuery({
    queryKey: ['v06b-finance-projects', canView, canAr, canAp],
    queryFn: () =>
      canAr
        ? clientFinanceApi.accountsReceivableProjects()
        : canAp
          ? clientFinanceApi.accountsPayableProjects()
          : clientFinanceApi.projects(),
    enabled: hasAccess,retry:false,refetchOnMount:'always',refetchOnWindowFocus:'always',
  });

  const projectRows=freshPaymentRead(projects,hasAccess);
  useEffect(() => {
    if(!projectRows)return;
    const values = projectRows;
    if (!projectId && values[0]) setProjectId(values[0].id);
    if (projectId && !values.some((project) => project.id === projectId)) {
      setProjectId(values[0]?.id ?? '');
    }
  }, [projectId, projectRows]);

  useEffect(() => {
    setInvoiceId('');
    setCustomerId('');
  }, [projectId]);
  useEffect(()=>{setNewLine(emptyLine());setComment('');setReviewedDraft(null);},[projectId,invoiceId]);

  const selectedProject = projectRows?.find(
    (project) => project.id === projectId,
  );

  const options = useQuery({
    queryKey: ['v06b-client-options', projectId],
    queryFn: () => clientFinanceApi.options(projectId),
    enabled: canView && selectedProject?.isActive === true, retry:false,refetchOnMount:'always',refetchOnWindowFocus:'always',
  });

  const currentOptions=freshPaymentRead(options,canView&&selectedProject?.isActive===true);
  useEffect(() => {
    if(!currentOptions)return;
    const customers = currentOptions.customers;
    if (!customerId && customers[0]) setCustomerId(customers[0].id);
    if (customerId && !customers.some((customer) => customer.id === customerId)) {
      setCustomerId(customers[0]?.id ?? '');
    }
  }, [customerId, currentOptions]);

  const invoices = useQuery({
    queryKey: ['v06b-client-invoices', projectId],
    queryFn: () => clientFinanceApi.list(projectId),
    enabled: canView && !!selectedProject,retry:false,refetchOnMount:'always',refetchOnWindowFocus:'always',
  });

  const invoiceRows=currentClientInvoiceRegister(invoices,canView&&!!selectedProject,projectId);
  const listedInvoice=invoiceRows?.find(row=>row.id===invoiceId);
  useEffect(() => {
    if (!invoiceRows) return;
    const values = invoiceRows;
    if (!invoiceId && values[0]) setInvoiceId(values[0].id);
    if (invoiceId && !values.some((invoice) => invoice.id === invoiceId)) {
      setInvoiceId(values[0]?.id ?? '');
    }
  }, [invoiceId, invoiceRows]);

  const detail = useQuery({
    queryKey: ['v06b-client-invoice', invoiceId],
    queryFn: () => clientFinanceApi.detail(invoiceId),
    enabled: canView && !!listedInvoice,retry:false,refetchOnMount:'always',refetchOnWindowFocus:'always',
  });

  const current=currentClientInvoiceDetail(detail,canView&&!!selectedProject,projectId,invoiceId,listedInvoice);
  const workflowScope:InvoiceScope={kind:'client',companyId:current?.companyId??'',projectId,invoiceId,partyId:current?.customerId??''};
  const workflowContext:InvoiceActionContext={...workflowScope,fresh:!!current,reviewed:sameClientInvoiceReview(reviewedDraft,current),state:current?.state,reviewPin:current?.reviewPin,approvalId:current?.approvalInstance?.id??null,permissions};
  const subscribeWorkflow=useCallback((notify:()=>void)=>subscribeInvoiceActions(queryClient,notify),[queryClient]);
  const snapshotWorkflow=useCallback(()=>pendingInvoiceAction(queryClient,{kind:'client',companyId:current?.companyId??'',projectId,invoiceId,partyId:current?.customerId??''}),[queryClient,current?.companyId,projectId,invoiceId,current?.customerId]);
  const outstandingWorkflow=useSyncExternalStore(subscribeWorkflow,snapshotWorkflow);
  useEffect(() => {
    if (!current || reviewedDraft===current || sameClientInvoiceReview(reviewedDraft,current)) return;
    setReviewedDraft(current);
    setHeaderInvoiceDate(dateValue(current.invoiceDate));
    setHeaderDueDate(dateValue(current.dueDate));
    setLineDrafts(
      Object.fromEntries(
        current.items.map((line: ClientInvoiceItem) => [
          line.id,
          { description: line.description, amount: line.amount },
        ]),
      ),
    );
  }, [current,reviewedDraft]);

  const workflows = useQuery({
    queryKey: ['v06b-client-workflows'],
    queryFn: clientFinanceApi.workflows,
    enabled: canView&&canSubmit&&!!selectedProject,retry:false,refetchOnMount:'always',refetchOnWindowFocus:'always',
  });

  const workflowRows=freshPaymentRead(workflows,canView&&canSubmit&&!!selectedProject);
  useEffect(() => {
    if(!workflowRows)return;
    if(!workflowRows.some(w=>w.workflowCode===workflowCode))setWorkflowCode(workflowRows[0]?.workflowCode??'');
  }, [workflowCode, workflowRows]);

  const balanceProjectReadable=!!selectedProject;
  const createContext = { companyId, userId, projectId, active: selectedProject?.isActive === true, permissions };
  const subscribeCreate = useCallback((notify: () => void) => subscribeClientInvoiceCreates(queryClient, notify), [queryClient]);
  const snapshotCreate = useCallback(() => pendingClientInvoiceCreate(queryClient, { companyId, userId, projectId }), [queryClient, companyId, userId, projectId]);
  const outstandingCreate = useSyncExternalStore(subscribeCreate, snapshotCreate);
  const createReady=canView&&canCreate&&selectedProject?.isActive===true&&!!currentOptions?.customers.some(c=>c.id===customerId);
  const reviewedAction=(action:'edit'|'submit'|'approve'|'reject')=>{
    if(outstandingWorkflow||!current||!sameClientInvoiceReview(reviewedDraft,current)||!clientInvoiceAction(current,permissions,action))throw Error('Current invoice evidence is unavailable. Refresh and review again.');
    return current;
  };
  const ap = useQuery({
    queryKey: ['v06b-accounts-payable', projectId],
    queryFn: () => clientFinanceApi.accountsPayable(projectId),
    enabled: canAp && balanceProjectReadable,
    refetchOnMount:'always',refetchOnWindowFocus:true,retry:false,gcTime:0,
  });

  const ar = useQuery({
    queryKey: ['v06b-accounts-receivable', projectId],
    queryFn: () => clientFinanceApi.accountsReceivable(projectId),
    enabled: canAr && balanceProjectReadable,
    refetchOnMount:'always',refetchOnWindowFocus:true,retry:false,gcTime:0,
  });

  const apRows=currentFinanceBalanceRows(ap,canAp&&balanceProjectReadable);
  const arRows=currentFinanceBalanceRows(ar,canAr&&balanceProjectReadable);
  const apTotals=apRows?summarizeFinanceBalances(apRows):null;
  const arTotals=arRows?summarizeFinanceBalances(arRows):null;

  const requireReviewPin=(row:ClientInvoiceDetail)=>{
    if(typeof row.reviewPin!=='string'||!/^[a-f0-9]{64}$/.test(row.reviewPin))throw Error('Current invoice review evidence is unavailable. Refresh and review again.');
    return row.reviewPin;
  };
  const refresh = async (id = invoiceId,scope=projectId) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['v06b-finance-projects', canView, canAr, canAp], exact:true }),
      queryClient.invalidateQueries({ queryKey: ['v06b-client-invoices', scope] }),
      queryClient.invalidateQueries({ queryKey: ['v06b-client-invoice', id] }),
      queryClient.invalidateQueries({ queryKey: ['v06b-client-options', scope] }),
      queryClient.invalidateQueries({ queryKey: ['v06b-accounts-payable', scope] }),
      queryClient.invalidateQueries({ queryKey: ['v06b-accounts-receivable', scope] }),
    ]);
  };

  const createInvoice = useMutation({
    mutationFn: (mode: 'create' | 'retry' | 'check') => {
      if (mode === 'create' && !createReady) throw Error('Current customer or Project is unavailable. Refresh and review again.');
      const draft = mode === 'create' ? {
        customerId,
        invoiceDate,
        dueDate: dueDate || null,
        lines: createLines.map(lineInput),
      } : null;
      return sendClientInvoiceCreate(queryClient, createContext, draft, actionKey, async command => {
        if (mode === 'check') {
          const { data } = await clientFinanceApi.creationReceipt(command.projectId, command.createKey);
          if (!data) throw Error('The original creation is still unconfirmed. You can check again or retry the original request.');
          return { data };
        }
        return clientFinanceApi.create(command.projectId, {
          customerId: command.customerId, invoiceDate: command.invoiceDate, dueDate: command.dueDate,
          lines: command.lines, createKey: command.createKey,
        });
      });
    },
    onSuccess: async (result) => {
      if (result.data.projectId === projectId) {
        setInvoiceId(result.data.id);
        setDueDate('');
        setCreateLines([emptyLine()]);
      }
      await refresh(result.data.id,result.data.projectId);
    },
  });

  const saveHeader = useMutation({
    mutationFn: () => {
      const expected=reviewedAction('edit');
      return clientFinanceApi.update(expected.id,{invoiceDate:headerInvoiceDate,dueDate:headerDueDate||null,expectedReviewPin:requireReviewPin(expected)}).then(result=>requireClientInvoiceReceipt(result,expected));
    },
    onSuccess: result => refresh(result.data.id,result.data.projectId),
  });

  const saveLine = useMutation({
    mutationFn: ({id,line}:{id:string;line:LineDraft})=>{
      const expected=reviewedAction('edit');
      if(!expected.items.some(item=>item.id===id))throw Error('Current invoice line is unavailable.');
      return clientFinanceApi.updateLine(id,{...lineInput(line),expectedReviewPin:requireReviewPin(expected)}).then(result=>requireClientInvoiceReceipt(result,expected));
    },
    onSuccess: result => refresh(result.data.id,result.data.projectId),
  });

  const addLine = useMutation({
    mutationFn: () => {
      const expected=reviewedAction('edit');
      return clientFinanceApi.addLine(expected.id,{...lineInput(newLine),expectedReviewPin:requireReviewPin(expected)}).then(result=>requireClientInvoiceReceipt(result,expected));
    },
    onSuccess: async result => {
      setNewLine(emptyLine());
      await refresh(result.data.id,result.data.projectId);
    },
  });

  const deleteLine = useMutation({
    mutationFn: (id:string)=>{
      const expected=reviewedAction('edit');
      if(!expected.items.some(item=>item.id===id))throw Error('Current invoice line is unavailable.');
      return clientFinanceApi.deleteLine(id,requireReviewPin(expected)).then(result=>requireClientInvoiceReceipt(result,expected));
    },
    onSuccess: result => refresh(result.data.id,result.data.projectId),
  });

  const workflowAction=useMutation({
    mutationFn:(action:InvoiceAction|null)=>{
      if(action==='submit'&&!workflowRows?.some(w=>w.workflowCode===workflowCode))throw Error('Current approval workflow is unavailable.');
      const input=action===null?null:{...workflowScope,action,argument:action==='submit'?workflowCode:comment||null,expectedReviewPin:current?.reviewPin??'',approvalId:workflowContext.approvalId};
      return sendInvoiceAction(queryClient,workflowContext,input,actionKey,command=>{
        if(command.action==='submit')return clientFinanceApi.submit(command.invoiceId,command.argument!,command.actionKey,command.expectedReviewPin);
        if(command.action==='approve')return clientFinanceApi.approve(command.invoiceId,command.actionKey,command.argument,command.expectedReviewPin);
        return clientFinanceApi.reject(command.invoiceId,command.actionKey,command.argument,command.expectedReviewPin);
      });
    },
    onSuccess:async result=>{
      if(result.data.id===invoiceId&&result.data.projectId===projectId)setComment('');
      await refresh(result.data.id,result.data.projectId);
    },
  });

  if (!hasAccess) {
    return (
      <Alert severity="warning">
        Client Finance requires Client Invoice, AP or AR Finance permission.
      </Alert>
    );
  }

  if (projects.isPending) {
    return (
      <Box sx={{ display: 'grid', placeItems: 'center', minHeight: 220 }}>
        <CircularProgress />
      </Box>
    );
  }

  const isDraft = current?.state === 'DRAFT';
  const isSubmitted = current?.state === 'SUBMITTED';
  const busy =
    createInvoice.isPending ||
    outstandingCreate?.sending === true ||
    saveHeader.isPending ||
    saveLine.isPending ||
    addLine.isPending ||
    deleteLine.isPending ||
    workflowAction.isPending || outstandingWorkflow?.sending===true;
  const reviewed=sameClientInvoiceReview(reviewedDraft,current);
  const reviewPinReady=!outstandingWorkflow&&reviewed&&typeof current?.reviewPin==='string'&&/^[a-f0-9]{64}$/.test(current.reviewPin);
  const mutationError =
    createInvoice.error ||
    saveHeader.error ||
    saveLine.error ||
    addLine.error ||
    deleteLine.error ||
    workflowAction.error;

  return (
    <Stack spacing={3}>
      <Box>
        <Typography variant="h5">Finance · Client Invoices & AP/AR</Typography>
        <Typography color="text.secondary">
          Project-scoped client billing and derived receivable/payable balances.
          Approved, non-cancelled payment allocations reduce the displayed outstanding balances.
        </Typography>
      </Box>

      {projects.isError ? <Alert severity="error">{errorMessage(projects.error)}</Alert> : null}
      {options.isError ? <Alert severity="error">{errorMessage(options.error)}</Alert> : null}
      {mutationError ? <Alert severity="error">{errorMessage(mutationError)}</Alert> : null}

      <TextField
        select
        label="Project"
        value={selectedProject?projectId:''}
        disabled={busy||!projectRows}
        onChange={(event) => {setInvoiceId('');setCustomerId('');setProjectId(event.target.value);}}
        fullWidth
      >
        {(projectRows ?? []).map((project) => (
          <MenuItem key={project.id} value={project.id}>
            {project.projectCode} · {project.projectName}
            {project.isActive ? '' : ' · Archived'}
          </MenuItem>
        ))}
      </TextField>

      {!projectRows ? <Alert severity="warning">Current Finance Project access unavailable. <Button disabled={busy} onClick={()=>void projects.refetch()}>Refresh projects</Button></Alert>:null}
      {canView && currentOptions ? (
        <Alert severity="info">
          Finance currency: {currentOptions.baseCurrencyCode}. Client Invoice
          lines are generic descriptions and amounts; no FX, tax/VAT or detailed
          progress-billing method is introduced in V0.6-B.
        </Alert>
      ) : null}

      {selectedProject && !selectedProject.isActive ? (
        <Alert severity="info">
          This Project is archived. Historical Client Invoices and AP/AR balances
          remain visible; new Client Invoice setup is limited to active Projects.
        </Alert>
      ) : null}

      {canView && selectedProject && outstandingCreate ? (
        <Alert severity="warning">
          A Client Invoice creation request is unconfirmed.
          <Stack direction="row" spacing={1}>
            <Button disabled={busy || !canSendClientInvoiceCreate(createContext)} onClick={() => createInvoice.mutate('check')}>
              Check original invoice creation
            </Button>
            <Button disabled={busy || !canSendClientInvoiceCreate(createContext)} onClick={() => createInvoice.mutate('retry')}>
              Retry original invoice creation
            </Button>
            <Button disabled={busy} onClick={() => {
              if (window.confirm('Discard the outstanding invoice creation request? A created invoice will remain in the register.') &&
                  discardClientInvoiceCreate(queryClient, outstandingCreate.command)) createInvoice.reset();
            }}>
              Discard outstanding invoice creation
            </Button>
          </Stack>
        </Alert>
      ) : null}

      {canView&&canCreate && projectId && selectedProject?.isActive && !outstandingCreate ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={2}>
              <Typography variant="h6">Create Draft Client Invoice</Typography>
              <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
                <TextField
                  select
                  label="Customer"
                  value={currentOptions?.customers.some(c=>c.id===customerId)?customerId:''}
                  disabled={busy||!currentOptions}
                  onChange={(event) => setCustomerId(event.target.value)}
                  sx={{ flex: 2 }}
                >
                  {(currentOptions?.customers ?? []).map((customer) => (
                    <MenuItem key={customer.id} value={customer.id}>
                      {customer.customerCode} · {customer.customerName}
                    </MenuItem>
                  ))}
                </TextField>
                <TextField
                  type="date"
                  label="Invoice date"
                  value={invoiceDate}
                  onChange={(event) => setInvoiceDate(event.target.value)}
                  InputLabelProps={{ shrink: true }}
                  sx={{ flex: 1 }}
                />
                <TextField
                  type="date"
                  label="Due date"
                  value={dueDate}
                  onChange={(event) => setDueDate(event.target.value)}
                  InputLabelProps={{ shrink: true }}
                  sx={{ flex: 1 }}
                />
              </Stack>
              {createLines.map((line, index) => (
                <Stack key={index} direction={{ xs: 'column', md: 'row' }} spacing={1}>
                  <TextField
                    label={'Line ' + (index + 1) + ' description'}
                    value={line.description}
                    onChange={(event) =>
                      setCreateLines((rows) =>
                        rows.map((row, rowIndex) =>
                          rowIndex === index
                            ? { ...row, description: event.target.value }
                            : row,
                        ),
                      )
                    }
                    sx={{ flex: 3 }}
                  />
                  <TextField
                    label={'Line ' + (index + 1) + ' amount'}
                    value={line.amount}
                    onChange={(event) =>
                      setCreateLines((rows) =>
                        rows.map((row, rowIndex) =>
                          rowIndex === index
                            ? { ...row, amount: event.target.value }
                            : row,
                        ),
                      )
                    }
                    sx={{ flex: 1 }}
                  />
                  {createLines.length > 1 ? (
                    <Button
                      color="error"
                      onClick={() =>
                        setCreateLines((rows) =>
                          rows.filter((_row, rowIndex) => rowIndex !== index),
                        )
                      }
                    >
                      Remove
                    </Button>
                  ) : null}
                </Stack>
              ))}
              <Stack direction="row" spacing={1}>
                <Button
                  variant="outlined"
                  onClick={() => setCreateLines((rows) => [...rows, emptyLine()])}
                >
                  Add line
                </Button>
                <Button
                  variant="contained"
                  disabled={
                    busy ||
                    !createReady ||
                    !invoiceDate ||
                    createLines.some((line) => !line.description.trim() || !line.amount)
                  }
                  onClick={() => createInvoice.mutate('create')}
                >
                  Create Draft
                </Button>
              </Stack>
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {canView && selectedProject ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={2}>
              <Typography variant="h6">Client Invoice Register</Typography>
              {!invoiceRows?<Alert severity="warning">Current invoice register unavailable. <Button disabled={busy} onClick={()=>void invoices.refetch()}>Refresh invoices</Button></Alert>:null}
              {invoiceRows?.length===0?<Typography>No current invoices.</Typography>:null}
              {invoices.isError ? <Alert severity="error">{errorMessage(invoices.error)}</Alert> : null}
              <TextField
                select
                label="Client Invoice"
                value={listedInvoice?invoiceId:''}
                disabled={busy||!invoiceRows}
                onChange={(event) => setInvoiceId(event.target.value)}
                fullWidth
              >
                {(invoiceRows ?? []).map((invoice) => (
                  <MenuItem key={invoice.id} value={invoice.id}>
                    {invoice.clientInvoiceNumber} · {invoice.customer.customerCode} ·{' '}
                    {invoice.state} · {invoice.currencyCode} {invoice.totalAmount}
                  </MenuItem>
                ))}
              </TextField>
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {listedInvoice&&!current?<Alert severity="warning">Current invoice evidence unavailable. <Button disabled={busy} onClick={()=>void refresh(invoiceId,projectId)}>Refresh invoice</Button></Alert>:null}
      {current ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={2}>
              <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between">
                <Box>
                  <Typography variant="h6">{current.clientInvoiceNumber}</Typography>
                  <Typography color="text.secondary">
                    {current.project.projectCode} · {current.customer.customerCode} ·{' '}
                    {current.customer.customerName}
                  </Typography>
                </Box>
                <Stack direction="row" spacing={1}>
                  <Chip label={current.state} />
                  <Chip variant="outlined" label={current.currencyCode + ' ' + current.totalAmount} />
                </Stack>
              </Stack>

              <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
                <TextField
                  type="date"
                  label="Invoice date"
                  value={headerInvoiceDate}
                  disabled={busy||!reviewPinReady||!canEdit||!isDraft}
                  onChange={(event) => setHeaderInvoiceDate(event.target.value)}
                  InputLabelProps={{ shrink: true }}
                  sx={{ flex: 1 }}
                />
                <TextField
                  type="date"
                  label="Due date"
                  value={headerDueDate}
                  disabled={busy||!reviewPinReady||!canEdit||!isDraft}
                  onChange={(event) => setHeaderDueDate(event.target.value)}
                  InputLabelProps={{ shrink: true }}
                  sx={{ flex: 1 }}
                />
                {canEdit && isDraft ? (
                  <Button disabled={busy||!reviewPinReady} onClick={() => saveHeader.mutate()}>
                    Save header
                  </Button>
                ) : null}
              </Stack>

              <Button disabled={busy} onClick={()=>void refresh(current.id,current.projectId)}>Refresh invoice review</Button>
              {!reviewPinReady?<Alert severity="warning">Current invoice review evidence is unavailable. Refresh before changing this invoice.</Alert>:null}
              <Divider />
              <Typography variant="subtitle1">Retained invoice lines</Typography>
              {current.items.map((line) => {
                const draft = lineDrafts[line.id] ?? {
                  description: line.description,
                  amount: line.amount,
                };
                return (
                  <Stack key={line.id} direction={{ xs: 'column', md: 'row' }} spacing={1}>
                    <TextField
                      label={'Line ' + line.lineNo + ' description'}
                      value={draft.description}
                      disabled={busy||!reviewPinReady||!canEdit||!isDraft}
                      onChange={(event) =>
                        setLineDrafts((all) => ({
                          ...all,
                          [line.id]: { ...draft, description: event.target.value },
                        }))
                      }
                      sx={{ flex: 3 }}
                    />
                    <TextField
                      label="Amount"
                      value={draft.amount}
                      disabled={busy||!reviewPinReady||!canEdit||!isDraft}
                      onChange={(event) =>
                        setLineDrafts((all) => ({
                          ...all,
                          [line.id]: { ...draft, amount: event.target.value },
                        }))
                      }
                      sx={{ flex: 1 }}
                    />
                    {canEdit && isDraft ? (
                      <>
                        <Button
                          disabled={busy||!reviewPinReady}
                          onClick={() => saveLine.mutate({ id: line.id, line: draft })}
                        >
                          Save
                        </Button>
                        <Button
                          color="error"
                          disabled={busy||!reviewPinReady}
                          onClick={() => deleteLine.mutate(line.id)}
                        >
                          Delete
                        </Button>
                      </>
                    ) : null}
                  </Stack>
                );
              })}

              {canEdit && isDraft ? (
                <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
                  <TextField
                    label="New line description"
                    value={newLine.description}
                    onChange={(event) =>
                      setNewLine((line) => ({ ...line, description: event.target.value }))
                    }
                    sx={{ flex: 3 }}
                  />
                  <TextField
                    label="Amount"
                    value={newLine.amount}
                    onChange={(event) =>
                      setNewLine((line) => ({ ...line, amount: event.target.value }))
                    }
                    sx={{ flex: 1 }}
                  />
                  <Button
                    disabled={busy || !reviewPinReady || !newLine.description.trim() || !newLine.amount}
                    onClick={() => addLine.mutate()}
                  >
                    Add line
                  </Button>
                </Stack>
              ) : null}

              <Divider />
              {outstandingWorkflow ? (
                <Alert severity="warning">
                  <Stack spacing={1}>
                    <Typography variant="body2">An invoice action is unconfirmed. Refresh its current status or retry the original request before starting another action.</Typography>
                    <Button disabled={busy||!canRetryInvoiceAction(workflowContext,outstandingWorkflow.command)} onClick={()=>workflowAction.mutate(null)}>Retry original invoice action</Button>
                    <Button disabled={busy} onClick={()=>void refresh(current.id,current.projectId)}>Refresh invoice status</Button>
                    <Button disabled={busy} onClick={()=>{if(window.confirm('Discard the outstanding invoice request? A recorded invoice action will remain in effect.')&&discardInvoiceAction(queryClient,outstandingWorkflow.command))workflowAction.reset();}}>Discard outstanding invoice request</Button>
                  </Stack>
                </Alert>
              ) : null}

              {!outstandingWorkflow&&isDraft && canSubmit ? (
                <Stack direction={{ xs: 'column', md: 'row' }} spacing={1}>
                  <TextField
                    select
                    label="Approval workflow"
                    value={workflowRows?.some(w=>w.workflowCode===workflowCode)?workflowCode:''}
                    disabled={busy||!workflowRows}
                    onChange={(event) => setWorkflowCode(event.target.value)}
                    sx={{ flex: 1 }}
                  >
                    {(workflowRows ?? []).map((workflow) => (
                      <MenuItem key={workflow.id} value={workflow.workflowCode}>
                        {workflow.workflowName}
                      </MenuItem>
                    ))}
                  </TextField>
                  <Button
                    variant="contained"
                    disabled={busy||!reviewPinReady||!workflowRows?.some(w=>w.workflowCode===workflowCode)}
                    onClick={() => workflowAction.mutate('submit')}
                  >
                    Submit
                  </Button>
                </Stack>
              ) : null}

              {!outstandingWorkflow&&isSubmitted && (canApprove || canReject) ? (
                <Stack spacing={1}>
                  <TextField
                    label="Approval comment"
                    value={comment}
                    onChange={(event) => setComment(event.target.value)}
                    multiline
                    minRows={2}
                  />
                  <Stack direction="row" spacing={1}>
                    {canApprove ? (
                      <Button
                        variant="contained"
                        disabled={busy||!reviewPinReady}
                        onClick={() => workflowAction.mutate('approve')}
                      >
                        Approve
                      </Button>
                    ) : null}
                    {canReject ? (
                      <Button
                        color="error"
                        disabled={busy||!reviewPinReady}
                        onClick={() => workflowAction.mutate('reject')}
                      >
                        Reject
                      </Button>
                    ) : null}
                  </Stack>
                </Stack>
              ) : null}

              {current.rejectionReason ? (
                <Alert severity="warning">Rejection: {current.rejectionReason}</Alert>
              ) : null}
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {(canAr||canAp)&&balanceProjectReadable ? <Stack spacing={1}>
        <TextField type="date" label="Aging reference date" value={agingDate} onChange={event=>setAgingDate(event.target.value)} slotProps={{inputLabel:{shrink:true}}}/>
        <Typography variant="caption" color="text.secondary">Classifies current balances by due date. This is not a historical balance or bank settlement report. Choose a date to show aging.</Typography>
      </Stack> : null}
      {canAr && projectId ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={1}>
              <Typography variant="h6">Accounts Receivable</Typography>
              <Typography variant="body2" color="text.secondary">
                Derived from eligible approved or issued Client Invoices and approved, non-cancelled receipt allocations.
              </Typography>
              {!arRows ? (ar.isError||ar.isPaused||!balanceProjectReadable?<Alert severity="warning">Accounts Receivable unavailable. Refresh to verify current access and balances.</Alert>:<CircularProgress size={24}/>) : null}
              <Button disabled={!balanceProjectReadable||ar.isFetching} onClick={()=>void ar.refetch()}>Refresh Accounts Receivable</Button>
              {arRows&&arTotals===null?<Alert severity="warning">Balance totals unavailable: the invoice response is inconsistent.</Alert>:null}
              {arTotals?.map(t=><Typography key={t.currencyCode} fontWeight={600}>{t.currencyCode} · {t.count} invoices · total {t.invoiceAmount} · allocated {t.allocatedAmount} · outstanding {t.outstandingAmount}</Typography>)}
              {agingDate&&arRows?<CurrentBalanceAging summary={summarizeFinanceAging(arRows,agingDate)}/>:null}
              {arRows?.length===0?<Typography>No current receivable rows.</Typography>:null}
              {(arRows ?? []).map((row) => (
                <Box key={row.id} sx={{ py: 1, borderBottom: 1, borderColor: 'divider' }}>
                  <Typography>
                    {row.clientInvoiceNumber} · {row.customer.customerCode} ·{' '}
                    {row.currencyCode} {row.outstandingAmount} outstanding
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    Total {row.totalAmount} · allocated {row.allocatedAmount} · due {dateValue(row.dueDate) || '—'}
                  </Typography>
                </Box>
              ))}
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {canAp && projectId ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={1}>
              <Typography variant="h6">Accounts Payable</Typography>
              <Typography variant="body2" color="text.secondary">
                Derived from approved Supplier Invoices and approved, non-cancelled payment allocations.
              </Typography>
              {!apRows ? (ap.isError||ap.isPaused||!balanceProjectReadable?<Alert severity="warning">Accounts Payable unavailable. Refresh to verify current access and balances.</Alert>:<CircularProgress size={24}/>) : null}
              <Button disabled={!balanceProjectReadable||ap.isFetching} onClick={()=>void ap.refetch()}>Refresh Accounts Payable</Button>
              {apRows&&apTotals===null?<Alert severity="warning">Balance totals unavailable: the invoice response is inconsistent.</Alert>:null}
              {apTotals?.map(t=><Typography key={t.currencyCode} fontWeight={600}>{t.currencyCode} · {t.count} invoices · total {t.invoiceAmount} · allocated {t.allocatedAmount} · outstanding {t.outstandingAmount}</Typography>)}
              {agingDate&&apRows?<CurrentBalanceAging summary={summarizeFinanceAging(apRows,agingDate)}/>:null}
              {apRows?.length===0?<Typography>No current payable rows.</Typography>:null}
              {(apRows ?? []).map((row) => (
                <Box key={row.id} sx={{ py: 1, borderBottom: 1, borderColor: 'divider' }}>
                  <Typography>
                    {row.supplierInvoiceNumber} · {row.supplier.supplierCode} ·{' '}
                    {row.currencyCode} {row.outstandingAmount} outstanding
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {row.supplierReference} · total {row.totalAmount} · allocated {row.allocatedAmount}
                  </Typography>
                </Box>
              ))}
            </Stack>
          </CardContent>
        </Card>
      ) : null}
    </Stack>
  );
}
