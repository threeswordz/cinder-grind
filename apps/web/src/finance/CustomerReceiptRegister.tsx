import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, Button, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { ApiError } from '../api/client';
import { paymentApi } from '../api/finance';
import { sourceLinkTarget, type SourceLinkTarget } from '../role-ui/source-link-policy';
import { summarizeFinanceBalances } from './finance-balance-summary';
import { freshPaymentRead } from './payment-action-context';

export function CustomerReceiptRegister({ projectId, onOpenSource }: {
  projectId: string;
  onOpenSource?: ((target: SourceLinkTarget) => void) | undefined;
}) {
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [period, setPeriod] = useState<{ fromDate: string; toDate: string } | null>(null);
  const query = useQuery({
    queryKey: ['finance-unapplied-receipts', projectId, period?.fromDate, period?.toDate],
    queryFn: () => paymentApi.unappliedCustomerReceipts(projectId, period!.fromDate, period!.toDate),
    enabled: period !== null,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
    refetchInterval: 15000,
  });
  const report = freshPaymentRead(query, period !== null);
  const total = report && summarizeFinanceBalances(report.items.map(item => ({
    id: item.id, currencyCode: report.currencyCode, totalAmount: item.receiptAmount,
    allocatedAmount: item.allocatedAmount, outstandingAmount: item.unappliedAmount,
  })))?.[0];
  const limit = query.error instanceof ApiError && query.error.code === 'RECEIPT_REGISTER_LIMIT';
  return (
    <Stack spacing={1} component="section" aria-label="Unapplied customer receipts">
      <Typography variant="subtitle1">Unapplied customer receipts</Typography>
      <Typography variant="body2" color="text.secondary">
        Review approved receipts with an amount still unallocated to invoices. Bank settlement is unverified.
      </Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
        <TextField label="Receipt date from" type="date" size="small" value={fromDate}
          slotProps={{ inputLabel: { shrink: true } }}
          onChange={event => { setFromDate(event.target.value); setPeriod(null); }} />
        <TextField label="Receipt date through" type="date" size="small" value={toDate}
          slotProps={{ inputLabel: { shrink: true } }}
          onChange={event => { setToDate(event.target.value); setPeriod(null); }} />
        <Button disabled={!fromDate || !toDate || fromDate > toDate || query.isFetching} onClick={() => {
          if (period) void query.refetch();
          else setPeriod({ fromDate, toDate });
        }}>{period ? 'Refresh receipts' : 'Find receipts'}</Button>
      </Stack>
      {period && query.isFetching && <CircularProgress size={20} aria-label="Loading unapplied receipts" />}
      {period && (query.isError || query.isPaused) && (
        <Alert severity="warning">{limit ? 'Receipt register limit exceeded. Select a shorter date range.' : 'Current unapplied receipts are unavailable.'}</Alert>
      )}
      {report && report.items.length === 0 && <Typography variant="body2">No unapplied receipts in this period.</Typography>}
      {report && total && <Stack direction={{ xs: 'column', sm: 'row' }} alignItems="flex-start" spacing={1}>
        <Typography fontWeight={600}>{total.count} receipts · THB {total.outstandingAmount} unapplied</Typography>
        <Button component="a" target="_blank" rel="noopener noreferrer"
          href={paymentApi.unappliedCustomerReceiptsExportUrl(projectId, report.fromDate, report.toDate)}>Download receipt CSV</Button>
      </Stack>}
      {report?.items.map(item => (
        <Stack key={item.id} spacing={0.5}>
          <Typography variant="body2">{item.paymentNumber} · {item.paymentDate} · {item.customer.customerCode} — {item.customer.customerName}</Typography>
          <Typography variant="body2">Received THB {item.receiptAmount} · Allocated THB {item.allocatedAmount} · Unapplied THB {item.unappliedAmount}</Typography>
          {onOpenSource && <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => {
            const target = sourceLinkTarget('payments', projectId, item.id);
            if (target) onOpenSource(target);
          }}>Open receipt {item.paymentNumber}</Button>}
        </Stack>
      ))}
    </Stack>
  );
}
