import { useEffect, useState } from 'react';
import {
  Alert,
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
import { useQuery } from '@tanstack/react-query';

import {
  cashFlowApi,
  clientFinanceApi,
  paymentApi,
  retentionApi,
} from '../api/finance';
import { currentFinanceBalanceRows, filterFinanceBalances, isBalanceListFilter, summarizeFinanceBalances, type BalanceListFilter } from './finance-balance-summary';

import { summarizeRetention, retentionBalanceAvailable } from './retention-summary';
import { summarizeCounterpartyBalances } from './counterparty-balances';
import { summarizeCashFlowMonths } from './cash-flow-monthly';
import {ReceiptEvidencePanel,SupplierEvidencePanel} from './SupplierEvidencePanel';
import { reconcileCashFlowRegister } from './cash-flow-reconcile';
import {reconcileCashFlowDisplay} from './cash-flow-display-readback';
import {freshPaymentRead} from './payment-action-context';
import { CustomerReceiptRegister } from './CustomerReceiptRegister';
import type { SourceLinkTarget } from '../role-ui/source-link-policy';

function money(currency: string, value: string | null | undefined) {
  return currency + ' ' + (value ?? '0.00');
}

function BalanceSummary({ rows, label='approved invoices' }: { rows: Parameters<typeof summarizeFinanceBalances>[0]; label?:string }) {
  const totals = summarizeFinanceBalances(rows);
  if (totals === null) {
    return <Alert severity="warning">Balance totals unavailable: the invoice response is inconsistent.</Alert>;
  }
  return (
    <Stack spacing={1}>
      {totals.map((total) => (
        <Stack key={total.currencyCode} spacing={0.5} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}>
          <Typography fontWeight={600}>{total.currencyCode} · {total.count} {label}</Typography>
          <Typography variant="body2">Invoice total: {money(total.currencyCode, total.invoiceAmount)}</Typography>
          <Typography variant="body2">Allocated: {money(total.currencyCode, total.allocatedAmount)}</Typography>
          <Typography variant="body2" fontWeight={600}>Outstanding: {money(total.currencyCode, total.outstandingAmount)}</Typography>
        </Stack>
      ))}
    </Stack>
  );
}

function CounterpartyBalanceSummary({ groups, label }: { groups: ReturnType<typeof summarizeCounterpartyBalances>; label: string }) {
  if(groups===null)return <Alert severity="warning">Counterparty balances unavailable: inconsistent invoice evidence.</Alert>;
  if(groups.length===0)return null;
  return <Stack spacing={1}>
    <Typography fontWeight={600}>{label} · current filtered invoices</Typography>
    <Typography variant="caption" color="text.secondary">Positive and negative outstanding balances are shown separately. Net is informational, not an offset, settlement or posting instruction.</Typography>
    {groups.map(group=><Stack key={JSON.stringify([group.partyId,group.currencyCode])} spacing={0.5} sx={{border:1,borderColor:'divider',p:1}}>
      <Typography variant="body2" fontWeight={600}>{group.code} · {group.name} · {group.currencyCode}</Typography>
      <Typography variant="body2">Positive outstanding {group.positiveOutstanding} · {group.openCount} invoices</Typography>
      <Typography variant="body2">Negative outstanding {group.negativeOutstanding} · {group.negativeCount} invoices</Typography>
      <Typography variant="body2">Net {group.netOutstanding} · {group.settledCount} zero-balance invoices</Typography>
    </Stack>)}
  </Stack>;
}

function MonthlyCashFlow({ currencyCode, rows }: {currencyCode:string;rows:Parameters<typeof summarizeCashFlowMonths>[1]}) {
  const months=summarizeCashFlowMonths(currencyCode,rows);
  if(months===null)return <Alert severity="warning">Monthly payment summary unavailable: inconsistent evidence.</Alert>;
  if(!months.length)return null;
  return <Stack spacing={1}>
    <Typography fontWeight={600}>Monthly payment movements</Typography>
    <Typography variant="caption" color="text.secondary">Only final approved non-cancelled payments within the selected dates. Allocation status is not bank settlement; partial months are not full-period balances.</Typography>
    {months.map(m=><Stack key={m.month} spacing={0.5} sx={{border:1,borderColor:'divider',p:1}}>
      <Typography fontWeight={600}>{m.month} · {m.currencyCode}</Typography>
      <Typography variant="body2">Inflow {m.inflow} · {m.inCount} receipts · allocated {m.allocatedIn} · unallocated {m.unallocatedIn}</Typography>
      <Typography variant="body2">Outflow {m.outflow} · {m.outCount} payments · allocated {m.allocatedOut} · unallocated {m.unallocatedOut}</Typography>
      <Typography variant="body2">Net movement {m.net}</Typography>
    </Stack>)}
  </Stack>;
}

function RetentionSummary({ rows }: { rows: Parameters<typeof summarizeRetention>[0] }) {
  const totals = summarizeRetention(rows);
  if (totals === null) return <Alert severity="warning">Retention totals unavailable: inconsistent records.</Alert>;
  return (
    <Stack spacing={1}>
      {totals.map(total => (
        <Stack key={total.currencyCode} spacing={0.5}>
          <Typography fontWeight={600}>{total.currencyCode} · {total.verifiedCount} rows with available balances</Typography>
          {total.complete ? (
            <Typography variant="body2">Retention balance: {money(total.currencyCode, total.verifiedSubtotal)}</Typography>
          ) : (
            <Alert severity="warning">
              {total.unavailableCount} rows have unavailable balances. Full total unavailable.
              {total.verifiedSubtotal !== null ? ' Available-balance subtotal: ' + money(total.currencyCode, total.verifiedSubtotal) : ''}
            </Alert>
          )}
        </Stack>
      ))}
    </Stack>
  );
}

export function FinanceReportingWorkspace({
  permissions,
  onOpenSource,
}: {
  permissions: string[];
  onOpenSource?: ((target: SourceLinkTarget) => void) | undefined;
}) {
  const canAp = permissions.includes('finance.ap.view');
  const canAr = permissions.includes('finance.ar.view');
  const canPayment = permissions.includes('finance.payment.view');
  const canRetention = permissions.includes('finance.retention.view');
  const hasAccess = canAp || canAr || canPayment || canRetention;
  const [projectId, setProjectId] = useState('');
  const [cashFromDate, setCashFromDate] = useState('');
  const [cashToDate, setCashToDate] = useState('');
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [evidenceInvoice,setEvidenceInvoice]=useState('');
  useEffect(()=>{setEvidenceInvoice('');},[projectId,canAp,canPayment]);
  const [receiptInvoice,setReceiptInvoice]=useState('');
  useEffect(()=>{setReceiptInvoice('');},[projectId,canAr,canPayment]);
  const [balanceFilter, setBalanceFilter] = useState<BalanceListFilter>('all');
  const [dueThrough, setDueThrough] = useState('');

  const projects = useQuery({
    queryKey: [
      'v06e-finance-report-projects',
      canAp,
      canAr,
      canPayment,
      canRetention,
    ],
    queryFn: () =>
      canPayment
        ? cashFlowApi.projects()
        : canRetention
          ? retentionApi.projects()
          : canAr
            ? clientFinanceApi.accountsReceivableProjects()
            : clientFinanceApi.accountsPayableProjects(),
    enabled: hasAccess,retry:false,refetchOnMount:'always',refetchOnWindowFocus:'always',
  });
  const projectRows=freshPaymentRead(projects,hasAccess);
  const projectReadable=!!projectRows?.some(p=>p.id===projectId);

  useEffect(() => {
    if(!projectRows)return;
    const rows = projectRows;
    if (!projectId && rows[0]) setProjectId(rows[0].id);
    if (projectId && !rows.some((project) => project.id === projectId)) {
      setProjectId(rows[0]?.id ?? '');
    }
  }, [projectId, projectRows]);

  const ap = useQuery({
    queryKey: ['v06e-report-ap', projectId],
    queryFn: () => clientFinanceApi.accountsPayable(projectId),
    enabled: canAp && projectReadable,
    refetchOnMount:'always',refetchOnWindowFocus:true,retry:false,gcTime:0,
  });
  const ar = useQuery({
    queryKey: ['v06e-report-ar', projectId],
    queryFn: () => clientFinanceApi.accountsReceivable(projectId),
    enabled: canAr && projectReadable,
    refetchOnMount:'always',refetchOnWindowFocus:true,retry:false,gcTime:0,
  });
  const payments = useQuery({
    queryKey: ['v06e-report-payments', projectId],
    queryFn: () => paymentApi.list(projectId),
    enabled: canPayment && projectReadable,retry:false,refetchOnMount:'always',refetchOnWindowFocus:'always',
  });
  const retention = useQuery({
    queryKey: ['v06e-report-retention', projectId],
    queryFn: () => retentionApi.list(projectId),
    enabled: canRetention && projectReadable,
  });
  const cashFlow = useQuery({
    queryKey: [
      'v06e-report-cash-flow',
      projectId,
      cashFromDate,
      cashToDate,
    ],
    queryFn: () =>
      cashFlowApi.report(projectId, {
        ...(cashFromDate ? { fromDate: cashFromDate } : {}),
        ...(cashToDate ? { toDate: cashToDate } : {}),
      }),
    enabled: canPayment && projectReadable,retry:false,refetchOnMount:'always',refetchOnWindowFocus:'always',
  });

  if (!hasAccess) {
    return (
      <Alert severity="info">
        Finance reporting requires an existing AP, AR, Payment or Retention view
        permission.
      </Alert>
    );
  }
  if(!projectRows)return projects.isError||projects.isPaused?<Alert severity="error">Finance Project access unavailable. <Button onClick={()=>void projects.refetch()}>Retry</Button></Alert>:<CircularProgress />;

  const reportErrors = [ap, ar, payments, retention, cashFlow].some(
    (query) => query.isError,
  );
  const cash = freshPaymentRead(cashFlow,canPayment&&projectReadable);
  const paymentRows=freshPaymentRead(payments,canPayment&&projectReadable);
  const cashReconciled = cash !== undefined && reconcileCashFlowRegister(projectId,cash,paymentRows,cashFromDate,cashToDate) && reconcileCashFlowDisplay(cash.rows,paymentRows);
  const currentAp=currentFinanceBalanceRows(ap,canAp&&projectReadable);
  const apRows=currentAp??[];
  const currentAr=currentFinanceBalanceRows(ar,canAr&&projectReadable);
  const arRows=currentAr??[];
  const visibleAp = filterFinanceBalances(apRows, invoiceSearch, balanceFilter, row => [row.supplierInvoiceNumber, row.supplierReference, row.supplier.supplierCode, row.supplier.supplierName, row.currencyCode], dueThrough);
  const visibleAr = filterFinanceBalances(arRows, invoiceSearch, balanceFilter, row => [row.clientInvoiceNumber, row.customer.customerCode, row.customer.customerName, row.currencyCode], dueThrough);

  return (
    <Stack spacing={2}>
      <Stack>
        <Typography variant="h5">Finance Reports</Typography>
        <Typography variant="body2" color="text.secondary">
          Read-only Project Finance reporting from canonical AP, AR, Payment and
          retention sources. Project Cash Flow counts each final approved,
          non-cancelled Payment once on its Payment date; allocations remain
          settlement traceability only.
        </Typography>
      </Stack>

      <TextField
        select
        label="Project"
        value={projectId}
        onChange={(event) => setProjectId(event.target.value)}
      >
        {projectRows.map((project) => (
          <MenuItem key={project.id} value={project.id}>
            {project.projectCode} · {project.projectName}
            {!project.isActive ? ' · archived' : ''}
          </MenuItem>
        ))}
      </TextField>

      {canAp || canAr ? (
        <Stack spacing={1}>
          <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
            <TextField label="Search invoices / counterparties" value={invoiceSearch}
              onChange={(event) => setInvoiceSearch(event.target.value)} fullWidth />
            <TextField select label="Invoice balance" value={balanceFilter}
              onChange={(event) => { if (isBalanceListFilter(event.target.value)) setBalanceFilter(event.target.value); }} fullWidth>
              <MenuItem value="all">All balances</MenuItem>
              <MenuItem value="outstanding">Positive outstanding</MenuItem>
              <MenuItem value="settled">Zero outstanding</MenuItem>
              <MenuItem value="negative">Negative outstanding</MenuItem>
              <MenuItem value="invalid">Inconsistent row</MenuItem>
            </TextField>
            <TextField
              type="date"
              label="Due on or before"
              value={dueThrough}
              onChange={(event) => setDueThrough(event.target.value)}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: '9999-12-31' } }}
              fullWidth
            />
            <Button onClick={() => { setInvoiceSearch(''); setBalanceFilter('all'); setDueThrough(''); }}>Clear filters</Button>
          </Stack>
          <Typography variant="caption" color="text.secondary">
            The due date filter excludes invoices with no due date. Summaries and CSV downloads cover the full AP or AR population for the selected Project.
          </Typography>
        </Stack>
      ) : null}

      {canPayment ? (
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
          <TextField
            label="Cash flow from"
            type="date"
            value={cashFromDate}
            onChange={(event) => setCashFromDate(event.target.value)}
            InputLabelProps={{ shrink: true }}
            fullWidth
          />
          <TextField
            label="Cash flow to"
            type="date"
            value={cashToDate}
            onChange={(event) => setCashToDate(event.target.value)}
            InputLabelProps={{ shrink: true }}
            fullWidth
          />
        </Stack>
      ) : null}

      {reportErrors ? (
        <Alert severity="error">
          One or more Finance reports could not be loaded.
        </Alert>
      ) : null}

      {canPayment && projectId && cashFlow.isFetching ? <CircularProgress size={20} /> : null}
      {canPayment && projectReadable && (cashFlow.isError||payments.isError||cashFlow.isPaused||payments.isPaused||(cash&&!cashReconciled)) ? (
        <Alert severity="warning">Cash flow and current payment register could not be reconciled. Report and download withheld. <Button onClick={()=>void Promise.all([payments.refetch(),cashFlow.refetch()])}>Refresh both</Button></Alert>
      ) : null}
      {canPayment && cash && cashReconciled ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={1.5}>
              <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                <Typography variant="h6">Project Cash Flow</Typography>
                {projectId && cashFlow.isSuccess && !cashFlow.isFetching && (projects.data?.data ?? []).some(project => project.id === projectId) ? (
                  <Button component="a" href={cashFlowApi.exportUrl(projectId, { fromDate: cashFromDate, toDate: cashToDate })}
                    target="_blank" rel="noopener noreferrer">
                    Download cash flow CSV
                  </Button>
                ) : null}
              </Stack>
              <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
                <Typography>
                  Inflow:{' '}
                  <strong>
                    {money(cash.baseCurrencyCode, cash.totals.inflowAmount)}
                  </strong>
                </Typography>
                <Typography>
                  Outflow:{' '}
                  <strong>
                    {money(cash.baseCurrencyCode, cash.totals.outflowAmount)}
                  </strong>
                </Typography>
                <Typography>
                  Net:{' '}
                  <strong>
                    {money(cash.baseCurrencyCode, cash.totals.netCashFlow)}
                  </strong>
                </Typography>
              </Stack>
              <Typography variant="caption" color="text.secondary">Payment totals and allocation arithmetic reconciled. This does not certify ledger or period close.</Typography>
              <MonthlyCashFlow currencyCode={cash.baseCurrencyCode} rows={cash.rows} />
              <Divider />
              {cash.rows.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  No final approved, non-cancelled Payments contribute to this
                  Project yet.
                </Typography>
              ) : (
                cash.rows.map((row) => (
                  <Stack
                    key={row.id}
                    spacing={0.5}
                    sx={{
                      border: 1,
                      borderColor: 'divider',
                      borderRadius: 1,
                      p: 1.5,
                    }}
                  >
                    <Stack
                      direction={{ xs: 'column', md: 'row' }}
                      spacing={1}
                      alignItems={{ md: 'center' }}
                    >
                      <Typography fontWeight={600} sx={{ flexGrow: 1 }}>
                        {row.paymentNumber} · {row.paymentDate.slice(0, 10)}
                      </Typography>
                      <Chip
                        size="small"
                        label={row.paymentDirection}
                        color={
                          row.paymentDirection === 'INBOUND'
                            ? 'success'
                            : 'default'
                        }
                      />
                      <Chip size="small" label={row.settlementStatus} />
                    </Stack>
                    <Typography variant="body2">
                      {row.counterparty
                        ? row.counterparty.code + ' · ' + row.counterparty.name
                        : 'No counterparty'}{' '}
                      · {money(row.currencyCode, row.amount)}
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      Settlement allocation:{' '}
                      {money(row.currencyCode, row.allocatedAmount)} ·
                      unallocated {money(row.currencyCode, row.unallocatedAmount)}
                      {row.reference ? ' · ref ' + row.reference : ''}
                    </Typography>
                    {row.allocations.map((allocation) => (
                      <Typography
                        key={allocation.targetType + ':' + allocation.targetId}
                        variant="caption"
                        color="text.secondary"
                      >
                        {allocation.targetType} · {allocation.targetNumber} ·{' '}
                        {money(row.currencyCode, allocation.allocatedAmount)}
                      </Typography>
                    ))}
                  </Stack>
                ))
              )}
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {canAp && projectReadable ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={1}>
              <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                <Typography variant="h6">Accounts Payable</Typography>
                {projectId && currentAp!==undefined ? (
                  <Button component="a" href={clientFinanceApi.accountsPayableExportUrl(projectId)}
                    target="_blank" rel="noopener noreferrer">
                    Download AP CSV
                  </Button>
                ) : null}
              </Stack>
              {currentAp!==undefined && projectId ? (
                <>
                  <BalanceSummary rows={apRows} />
                  <CounterpartyBalanceSummary label="Supplier balances" groups={summarizeCounterpartyBalances(apRows,row=>({id:row.supplier.id,code:row.supplier.supplierCode,name:row.supplier.supplierName}))===null?null:summarizeCounterpartyBalances(visibleAp,row=>({id:row.supplier.id,code:row.supplier.supplierCode,name:row.supplier.supplierName}))} />
                  <Typography variant="caption" color="text.secondary">Showing {visibleAp.length} of {apRows.length} approved invoices</Typography>
                </>
              ) : null}
              {ap.isError||ap.isPaused ? (
                <Alert severity="error">Accounts Payable unavailable.</Alert>
              ) : !projectId ? (
                <Typography variant="body2" color="text.secondary">Select a Project.</Typography>
              ) : currentAp===undefined ? (
                <CircularProgress size={20} />
              ) : apRows.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  No approved Supplier Invoice payable rows.
                </Typography>
              ) : visibleAp.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  No invoices match the selected filters.
                </Typography>
              ) : (
                visibleAp.map((row) => (
                  <Stack key={row.id} spacing={0.5}>
                    <Typography variant="body2">
                      {row.supplierInvoiceNumber} · {row.supplier.supplierName} ·{' '}
                      {money(row.currencyCode, row.outstandingAmount)} outstanding
                      {row.dueDate ? ' · due ' + row.dueDate.slice(0, 10) : ''}
                    </Typography>
                    {canPayment&&row.currencyCode==='THB'?<Button size="small" onClick={()=>setEvidenceInvoice(old=>old===row.id?'':row.id)}>{evidenceInvoice===row.id?'Hide payment evidence':'Inspect payment evidence'}</Button>:null}
                    {canPayment&&row.currencyCode==='THB'&&evidenceInvoice===row.id?<SupplierEvidencePanel key={projectId+':'+row.id} projectId={projectId} invoiceId={row.id} balance={row} onRefreshBalance={()=>ap.refetch()}/>:null}
                  </Stack>
                ))
              )}
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {canAr && projectReadable ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={1}>
              <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1}>
                <Typography variant="h6">Accounts Receivable</Typography>
                {projectId && currentAr!==undefined ? (
                  <Button component="a" href={clientFinanceApi.accountsReceivableExportUrl(projectId)}
                    target="_blank" rel="noopener noreferrer">
                    Download AR CSV
                  </Button>
                ) : null}
              </Stack>
              {currentAr!==undefined && projectId ? (
                <>
                  <BalanceSummary rows={arRows} label="receivable invoices" />
                  <CounterpartyBalanceSummary label="Customer balances" groups={summarizeCounterpartyBalances(arRows,row=>({id:row.customer.id,code:row.customer.customerCode,name:row.customer.customerName}))===null?null:summarizeCounterpartyBalances(visibleAr,row=>({id:row.customer.id,code:row.customer.customerCode,name:row.customer.customerName}))} />
                  <Typography variant="caption" color="text.secondary">Showing {visibleAr.length} of {arRows.length} receivable invoices</Typography>
                </>
              ) : null}
              {ar.isError||ar.isPaused ? (
                <Alert severity="error">Accounts Receivable unavailable.</Alert>
              ) : !projectId ? (
                <Typography variant="body2" color="text.secondary">Select a Project.</Typography>
              ) : currentAr===undefined ? (
                <CircularProgress size={20} />
              ) : arRows.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  No Client Invoice receivable rows.
                </Typography>
              ) : visibleAr.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  No invoices match the selected filters.
                </Typography>
              ) : (
                visibleAr.map((row) => (
                  <Stack key={row.id} spacing={0.5}>
                    <Typography variant="body2">
                      {row.clientInvoiceNumber} · {row.customer.customerName} ·{' '}
                      {money(row.currencyCode, row.outstandingAmount)} outstanding
                      {row.dueDate ? ' · due ' + row.dueDate.slice(0, 10) : ''}
                    </Typography>
                    {canPayment && row.currencyCode==='THB' && (
                      <>
                        <Button size="small" onClick={()=>setReceiptInvoice(open=>open===row.id?'':row.id)}>
                          {receiptInvoice===row.id?'Hide receipt allocations':'Inspect receipt allocations'}
                        </Button>
                        {receiptInvoice===row.id && <ReceiptEvidencePanel key={projectId+':'+row.id} projectId={projectId} invoiceId={row.id} balance={row} onRefreshBalance={()=>ar.refetch()}/>}
                      </>
                    )}
                  </Stack>
                ))
              )}
              {canPayment && projectId && <><Divider />
                <CustomerReceiptRegister key={projectId} projectId={projectId} onOpenSource={onOpenSource} />
              </>}
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {canPayment && projectReadable ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={1}>
              <Typography variant="h6">Payment Register</Typography>
              {!paymentRows ? (
                <Typography variant="body2" color="text.secondary">Current Payment register unavailable.</Typography>
              ) : paymentRows.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  No Payments exist for this Project.
                </Typography>
              ) : (
                paymentRows.map((row) => (
                  <Stack
                    key={row.id}
                    direction={{ xs: 'column', md: 'row' }}
                    spacing={1}
                    alignItems={{ md: 'center' }}
                  >
                    <Typography variant="body2" sx={{ flexGrow: 1 }}>
                      {row.paymentNumber} · {row.paymentDate.slice(0, 10)} ·{' '}
                      {row.paymentDirection} · {money(row.currencyCode, row.amount)}
                    </Typography>
                    <Chip size="small" label={row.state} />
                    {row.cancelledAt ? (
                      <Chip size="small" color="warning" label="CANCELLED" />
                    ) : null}
                  </Stack>
                ))
              )}
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      {canRetention && projectReadable ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={1}>
              <Typography variant="h6">Payable Retention</Typography>
              {retention.isError ? (
                <Alert severity="error">Payable Retention unavailable.</Alert>
              ) : !projectId ? (
                <Typography variant="body2" color="text.secondary">Select a Project.</Typography>
              ) : !retention.isSuccess || retention.isFetching ? (
                <CircularProgress size={20} />
              ) : retention.data.data.length === 0 ? (
                <Typography variant="body2" color="text.secondary">
                  No payable retention rows.
                </Typography>
              ) : (
                <>
                <RetentionSummary rows={retention.data.data} />
                {retention.data.data.map((row) => (
                  <Typography key={row.id} variant="body2">
                    {row.certificationNumber} · {row.agreement.agreementNumber} ·{' '}
                    {row.financeState} ·{' '}
                    {!retentionBalanceAvailable(row)
                      ? 'balance unavailable'
                      : money(row.currencyCode, row.retentionBalance)}
                  </Typography>
                ))}
                </>
              )}
            </Stack>
          </CardContent>
        </Card>
      ) : null}

      <Alert severity="info">
        Committed Cost, Actual Cost and Paid Cost remain separate V0.7 Cost
        Control measures. This report does not create or edit an accounting
        ledger.
      </Alert>
    </Stack>
  );
}
