import { useEffect } from 'react';
import { Alert, Box, Button, GlobalStyles, Stack, Typography } from '@mui/material';

import { thb } from './finance-step-ui';
import type { TaxRecord } from './TaxRecordPanel';
import type { TaxDetails, TaxWords } from './tax-record-policy';

const day = (value: string) => value.split('-').reverse().join('/'), baht = (value: string) => thb(value).slice(4);
const returnForm: Record<string, string> = { PND3: 'ภ.ง.ด.3', PND53: 'ภ.ง.ด.53', PND54: 'ภ.ง.ด.54' };

/** The certificate itself is always Thai. It shows only saved figures, and leaves unknown details blank. */
export function WithholdingCertificate({ record, details, t, close }: { record: TaxRecord; details: Extract<TaxDetails, { applies: true }>; t: TaxWords; close: () => void }) {
  const { company, source } = record;
  useEffect(() => { const title = document.title; document.title = 'WHT-' + details.documentNumber.replace(/[^\p{L}\p{N}_-]+/gu, '-'); return () => { document.title = title; }; }, [details.documentNumber]);
  const pair = (label: string, value: string | null) => <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}><b>{label}:</b> {value ?? '........................................'}</Typography>;
  return <Stack spacing={2}>
    <GlobalStyles styles={{ '@media print': { 'body *': { visibility: 'hidden' }, '#withholding, #withholding *': { visibility: 'visible' }, '#withholding': { position: 'absolute', left: 0, top: 0, width: '100%', border: 'none' } } }} />
    <Stack direction="row" spacing={1}><Button onClick={close}>{t.back}</Button><Button variant="contained" onClick={() => window.print()}>{t.printNow}</Button></Stack>
    <Alert severity="info">{t.check}</Alert>{company.taxId && company.address ? null : <Alert severity="warning">{t.noIdentity}</Alert>}
    <Box id="withholding" lang="th" sx={{ border: 1, borderColor: 'divider', p: 3, bgcolor: '#fff', color: '#000' }}><Stack spacing={1}>
      <Typography variant="h6" component="h2">หนังสือรับรองการหักภาษี ณ ที่จ่าย</Typography><Typography variant="body2">ตามมาตรา 50 ทวิ แห่งประมวลรัษฎากร</Typography>
      {pair('เลขที่', details.documentNumber)}{pair('แบบยื่น', returnForm[details.form ?? ''] ?? details.form)}
      <Typography fontWeight={700} sx={{ pt: 1 }}>ผู้มีหน้าที่หักภาษี ณ ที่จ่าย</Typography>{pair('ชื่อ', company.name)}{pair('เลขประจำตัวผู้เสียภาษี', company.taxId)}{pair('ที่อยู่', company.address)}
      <Typography fontWeight={700} sx={{ pt: 1 }}>ผู้ถูกหักภาษี ณ ที่จ่าย</Typography>{pair('ชื่อ', source.party)}{pair('เลขประจำตัวผู้เสียภาษี', source.partyTaxId)}{pair('ที่อยู่', source.partyAddress)}
      <Box component="table" sx={{ width: '100%', borderCollapse: 'collapse', mt: 1, '& th, & td': { border: 1, borderColor: '#000', p: 0.75, fontSize: 14, textAlign: 'left' }, '& .n': { textAlign: 'right' } }}>
        <thead><tr><th>ประเภทเงินได้</th><th>วันที่จ่าย</th><th className="n">จำนวนเงินที่จ่าย (บาท)</th><th className="n">ภาษีที่หัก (บาท)</th></tr></thead>
        <tbody>{details.lines.map((line, i) => <tr key={i}><td>{line.incomeType}</td><td>{day(source.date)}</td><td className="n">{baht(line.base)}</td><td className="n">{baht(line.tax)}</td></tr>)}
          <tr><td colSpan={2}><b>รวม</b></td><td className="n"><b>{baht(details.base)}</b></td><td className="n"><b>{baht(details.tax)}</b></td></tr></tbody></Box>
      {pair('อ้างอิงรายการจ่ายเงิน', source.number)}{pair('วันที่ออกหนังสือรับรอง', day(details.documentDate))}
      <Typography variant="body2" sx={{ pt: 4, textAlign: 'right' }}>ลงชื่อ ........................................ ผู้จ่ายเงิน</Typography>
    </Stack></Box>
  </Stack>;
}
