import { useContext, useState } from 'react';
import { Alert, Box, Button, CircularProgress, GlobalStyles, Stack, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { stepMessage } from './finance-step-ui';
import { voucherWords, type Voucher } from './voucher-policy';

type Heading = { company: { name: string; taxId: string | null; address: string | null }; project: { projectCode: string; projectName: string } | null };
const blank = '........................................';

/** Prints one internal voucher to be signed. It reads the Company heading and changes nothing. */
export function VoucherButton({ voucher, companyId }: { voucher: Voucher | null; companyId?: string }) {
  const locale = useContext(MonetaryLocaleContext), t = voucherWords[locale], [open, setOpen] = useState(false);
  const heading = useQuery({ queryKey: ['finance', 'document-heading', companyId, voucher?.projectId], enabled: open && !!voucher,
    queryFn: () => apiRequest<{ data: Heading }>('/finance/document-heading' + (voucher!.projectId ? '?projectId=' + voucher!.projectId : ''), { cache: 'no-store' }) });
  if (!voucher) return null;
  if (!open) return <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{t.open}</Button>;
  const data = heading.data?.data;
  const line = (label: string, value: string) => <Typography variant="body2" key={label} sx={{ overflowWrap: 'anywhere' }}><b>{label}:</b> {value}</Typography>;
  return <Stack spacing={2}>
    <GlobalStyles styles={{ '@media print': { 'body *': { visibility: 'hidden' }, '#voucher, #voucher *': { visibility: 'visible' }, '#voucher': { position: 'absolute', left: 0, top: 0, width: '100%', border: 'none' } } }} />
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap><Button onClick={() => setOpen(false)}>{t.back}</Button><Button variant="contained" disabled={!data} onClick={() => window.print()}>{t.print}</Button></Stack>
    {heading.isPending ? <CircularProgress size={20} aria-label={t.open} /> : null}
    {heading.isError ? <Alert severity="error" action={<Button onClick={() => void heading.refetch()}>{t.retry}</Button>}>{stepMessage(heading.error)}</Alert> : null}
    {data ? <>
      {data.company.taxId && data.company.address ? null : <Alert severity="warning">{t.noIdentity}</Alert>}
      <Box id="voucher" lang="th" sx={{ border: 1, borderColor: 'divider', p: 3, bgcolor: '#fff', color: '#000' }}><Stack spacing={1}>
        <Typography fontWeight={700}>{data.company.name}</Typography>
        {line('เลขประจำตัวผู้เสียภาษี / Tax number', data.company.taxId ?? blank)}{line('ที่อยู่ / Address', data.company.address ?? blank)}
        <Typography variant="h6" component="h2" sx={{ textAlign: 'center' }}>{voucher.title}</Typography>
        {voucher.note ? <Typography variant="body2" sx={{ textAlign: 'center' }}>{voucher.note}</Typography> : null}
        {line('เลขที่ / Number', voucher.reference)}{line('วันที่ / Date', voucher.date ?? blank)}
        {data.project ? line('โครงการ / Project', data.project.projectCode + ' · ' + data.project.projectName) : null}
        {line(voucher.party[0], voucher.party[1])}
        {voucher.details.map(([label, value]) => line(label, value))}
        {voucher.lines.length ? <Box component="table" sx={{ width: '100%', borderCollapse: 'collapse', '& th, & td': { border: 1, borderColor: '#000', p: 0.75, fontSize: 14, textAlign: 'left' }, '& .n': { textAlign: 'right' } }}>
          <thead><tr><th>เอกสารอ้างอิง / For document</th><th className="n">บาท / THB</th></tr></thead><tbody>{voucher.lines.map(([label, amount]) => <tr key={label}><td>{label}</td><td className="n">{amount}</td></tr>)}</tbody></Box> : null}
        <Typography variant="h6" component="p" sx={{ textAlign: 'right' }}>{voucher.paidAmountBlank ? 'จำนวนที่อนุมัติ / Approved' : 'จำนวนเงิน / Amount'}: {voucher.amount} บาท / THB</Typography>
        {voucher.paidAmountBlank ? <Typography sx={{ textAlign: 'right' }}>จำนวนที่จ่ายจริง / Actually paid: {blank} บาท / THB</Typography> : null}
        {voucher.approvals.map(([label, value]) => line(label, value))}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 3, pt: 5 }}>{voucher.signatures.map(label => <Box key={label} sx={{ textAlign: 'center', flex: '1 1 14rem' }}>
          <Typography variant="body2">ลงชื่อ {blank}</Typography><Typography variant="body2">({blank})</Typography><Typography variant="body2">{label}</Typography><Typography variant="body2">วันที่ / Date ......../......../........</Typography></Box>)}</Box>
      </Stack></Box>
    </> : null}
  </Stack>;
}
