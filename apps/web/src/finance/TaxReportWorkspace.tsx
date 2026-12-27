import { useContext, useState } from 'react';
import { Alert, Button, Card, CardContent, Chip, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import { dateShrink, stepMessage, thb, type StepUser } from './finance-step-ui';
import { TaxRecordPanel, type TaxSource } from './TaxRecordPanel';
import { taxReportParts, taxWords, type TaxDetails, type TaxKind, type TaxWords } from './tax-record-policy';

type Row = TaxSource & { version: number; details: Extract<TaxDetails, { applies: true }>; repeated: boolean; cancelled: boolean };
type Section = { kind: TaxKind; canRecord: boolean; rows: Row[]; totals: { count: number; base: string; tax: string; untaxed: string | null }; missing: TaxSource[]; missingCount: number };
type Report = { allProjects: boolean; sections: Section[] };
type Open = (kind: TaxKind, source: TaxSource) => void;
const thisMonth = () => { const now = new Date(); return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0'); };

export function TaxReportWorkspace({ user }: { user: StepUser }) {
  const locale = useContext(MonetaryLocaleContext), t = taxWords[locale], [month, setMonth] = useState(thisMonth), [chosen, setChosen] = useState<{ kind: TaxKind; source: TaxSource } | null>(null);
  const parts = taxReportParts(user.permissions), query = useQuery({ queryKey: ['tax-report', user.companyId, user.id, month, parts.join()], enabled: /^\d{4}-\d{2}$/.test(month) && parts.length > 0, queryFn: async () => {
    const all = await Promise.all(parts.map(part => apiRequest<{ data: Report }>('/finance/tax-report/' + part + '?month=' + month, { cache: 'no-store' })));
    return { allProjects: all.every(row => row.data.allProjects), sections: all.flatMap(row => row.data.sections) };
  } });
  if (chosen) return <TaxRecordPanel key={chosen.kind + chosen.source.id} kind={chosen.kind} source={chosen.source} month={month} user={user} close={() => setChosen(null)} />;
  const report = query.isError ? undefined : query.data;
  return <Stack spacing={2} lang={locale}><Typography variant="h5" component="h1">{t.title}</Typography><Typography variant="body2" color="text.secondary">{t.intro}</Typography>
    <TextField type="month" label={t.month} value={month} slotProps={dateShrink} sx={{ maxWidth: 260 }} onChange={event => setMonth(event.target.value)} />
    {query.isFetching ? <CircularProgress size={20} aria-label={t.title} /> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>{t.retry}</Button>}>{stepMessage(query.error)}</Alert> : null}
    {report && !report.allProjects ? <Alert severity="warning">{t.partial}</Alert> : null}
    {report?.sections.map(section => <SectionCard key={section.kind} t={t} section={section} open={(kind, source) => setChosen({ kind, source })} />)}
  </Stack>;
}

function SectionCard({ t, section, open }: { t: TaxWords; section: Section; open: Open }) {
  const { kind, totals } = section;
  return <Card variant="outlined" component="section" aria-label={t[kind]}><CardContent><Stack spacing={1.5}>
    <Typography variant="h6" component="h2">{t[kind]}</Typography>
    <Typography fontWeight={600}>{totals.count} {t.papers} · {t.base} {thb(totals.base)} · {t.tax} {thb(totals.tax)}{totals.untaxed === null || totals.untaxed === '0.00' ? '' : ' · ' + t.untaxed + ' ' + thb(totals.untaxed)}</Typography>
    {!section.rows.length ? <Typography color="text.secondary">{t.none}</Typography> : null}
    {section.rows.map(row => <Stack key={row.id} direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="space-between" sx={{ borderTop: 1, borderColor: 'divider', pt: 1, overflowWrap: 'anywhere' }}>
      <Stack><Typography variant="body2" fontWeight={600}>{row.details.documentDate} · {row.details.documentNumber} · {row.party}</Typography>
        <Typography variant="body2">{t.base} {thb(row.details.base)} · {t.tax} {thb(row.details.tax)}{row.details.form ? ' · ' + row.details.form : ''}</Typography><Typography variant="body2" color="text.secondary">{row.number} · {row.projectCode}</Typography>
        <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>{row.repeated ? <Chip size="small" color="warning" label={t.repeated} /> : null}{row.cancelled ? <Chip size="small" color="error" label={t.cancelled} /> : null}{row.version > 1 ? <Chip size="small" label={t.corrected} /> : null}</Stack></Stack>
      <Button size="small" sx={{ alignSelf: 'flex-start' }} aria-label={t.open + ' ' + row.details.documentNumber} onClick={() => open(kind, row)}>{t.open}</Button></Stack>)}
    {section.missingCount ? <Alert severity="info" icon={false}><Typography fontWeight={600}>{t.missing}: {section.missingCount}</Typography>{section.missingCount > section.missing.length ? <Typography variant="body2">{t.more}</Typography> : null}
      {section.missing.map(row => <Stack key={row.id} direction="row" spacing={1} justifyContent="space-between" alignItems="center" sx={{ overflowWrap: 'anywhere' }}><Typography variant="body2">{row.date} · {row.number} · {row.party} · {thb(row.amount)}</Typography>
        <Button size="small" aria-label={t.open + ' ' + row.number} onClick={() => open(kind, row)}>{t.open}</Button></Stack>)}</Alert> : null}
  </Stack></CardContent></Card>;
}
