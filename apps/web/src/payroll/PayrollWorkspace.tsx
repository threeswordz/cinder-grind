import { createContext, useContext, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, Card, CardContent, Checkbox, Chip, CircularProgress, Divider, FormControlLabel, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { requestKeys } from '../finance/payment-cheque-policy';
import { Payslips, type SlipData } from './Payslips';
import { PayrollCompare } from './PayrollCompare';
import { PayrollMonth } from './PayrollMonth';
import { languages, say, type Language, type Say } from './payroll-words';
import { accountantCsv, actionLabel, amountText, approvedText, componentLabel, fundCsv, hoursCsv, hoursText, lineBody, lineForm, lineLabel, money, problemLabel, rateState, runSteps, stateLabel, timeLabel, transferCsv, withApproved, reversalLabel, type Reversal, type ApprovedTime, type LineInput, type RunState, type SummaryData, fixBodies, fixForms, type FixForm, type LineForm, type PaidPeriod, paymentLabel, type PaymentState, type UnpaidPeriod } from './payroll-policy';

type Named = { id: string; displayName: string };
type Rates = { baseRate: string; position: string; housingFood: string; telephone: string; vehicleCare: string; fundOpeningEmployee: string | null; fundOpeningCompany: string | null; fundOpeningAsOf?: string | null; fundOpeningSource?: string | null };
type Profile = { id: string; version: number; state: string; effectiveFrom: string; maker: Named; approvedBy: Named | null; closeReason: string | null; rates: Rates };
type Setting = { id: string; version: number; state: string; effectiveFrom: string; accountantReference: string; maker: Named; closeReason: string | null; values: Record<string, string | string[]> };
type Employee = { id: string; employeeCode: string; employeeName: string; jobTitle: string | null; basis: 'MONTHLY' | 'DAILY'; own: boolean; profiles: Profile[] };
type RunHead = { id: string; periodStart: string; periodEnd: string; payDate: string; state: RunState; version: number };
type Overview = { runs: RunHead[]; settings: Setting[]; employees: Employee[] };
type RunLine = { left: boolean; employeeId: string; employeeCode: string; employeeName: string; basis?: 'MONTHLY' | 'DAILY'; input: LineInput | null; attendanceMinutes: number | null; approvedTime: ApprovedTime[]; problems: string[]; outstanding: string; paidTotal: string; paymentState: PaymentState | null; unpaidPeriods: UnpaidPeriod[]; payments: Transfer[];
  result: { net: string; lines: { code: string; amount: string }[]; warnings: string[]; corrections?: { periodStart: string; note: string; latestRates?: boolean; automatic?: boolean; before: { net: string }; after: { net: string }; difference: string; changes: { code: string; amount: string }[] }[] } | null; correctable: PaidPeriod[] };
type Run = RunHead & { employees: RunLine[]; left: RunLine[]; totalNet: string; totalOutstanding: string; events: { id: string; action: string; note: string | null; recordedAt: string; actor: Named }[] };
type Transfer = { id: string; paidOn: string; amount: string; reference: string; reversal: Reversal | null };
type User = { id: string; companyId: string; permissions: string[] };
type Send = (path: string, body: Record<string, unknown>, done?: (id: string) => void) => void;

const shrink = { inputLabel: { shrink: true } }, wrap = { whiteSpace: 'normal' } as const, row = { direction: 'row', spacing: 1, flexWrap: 'wrap', useFlexGap: true, alignItems: 'center' } as const;
const message = (error: unknown, t: Say) => error instanceof Error ? error.message : t('The request could not be completed.');
const can = (user: User, right: string) => user.permissions.includes('hr.payroll.' + right);

const Words = createContext<Say>(say('en'));
/** Texts and amounts in the language chosen on this screen. */
function useWords() { const t = useContext(Words); return { t, thb: (value: string) => t('THB {0}', money(value)) }; }

export function PayrollWorkspace({ user }: { user: User }) {
  const [language, setLanguage] = useState<Language>('en'), t = useMemo(() => say(language), [language]);
  const client = useQueryClient(), keyFor = useRef(requestKeys(() => crypto.randomUUID())), scope = ['payroll', user.companyId, user.id], [picked, setPicked] = useState(''), [runId, setRunId] = useState(''), [tab, setTab] = useState('runs');
  const companies = useQuery({ queryKey: [...scope, 'companies'], queryFn: () => apiRequest<{ data: { id: string; companyCode: string; companyName: string }[] }>('/hr/payroll/companies', { cache: 'no-store' }) });
  const companyId = companies.data?.data.some(item => item.id === picked) ? picked : companies.data?.data[0]?.id ?? '', root = '/hr/payroll/companies/' + companyId;
  const overview = useQuery({ queryKey: [...scope, companyId], enabled: companyId !== '', gcTime: 0, queryFn: () => apiRequest<{ data: Overview }>(root, { cache: 'no-store' }) });
  const detail = useQuery({ queryKey: [...scope, companyId, runId], enabled: companyId !== '' && runId !== '', gcTime: 0, queryFn: () => apiRequest<{ data: Run }>(root + '/runs/' + runId, { cache: 'no-store' }) });
  const post = useMutation({ mutationFn: ({ path, body }: { path: string; body: Record<string, unknown>; done?: (id: string) => void }) => apiRequest<{ data: { id: string } }>(root + path, { method: 'POST', body: JSON.stringify({ ...body, requestId: keyFor.current(root + path, body) }) }),
    onSuccess: (result, { done }) => done?.(result.data.id), onSettled: () => client.invalidateQueries({ queryKey: scope }) });
  const send: Send = (path, body, done) => post.mutate({ path, body, ...(done ? { done } : {}) }), busy = post.isPending, data = overview.data?.data;
  if (companies.isPending) return <CircularProgress aria-label={t('Loading payroll')} />;
  if (companies.isError) return <Alert severity="error" action={<Button onClick={() => void companies.refetch()}>{t('Retry')}</Button>}>{message(companies.error, t)}</Alert>;
  if (!companyId) return <Alert severity="info">{t('You have no payroll access to a company yet.')}</Alert>;
  return <Words.Provider value={t}><Stack spacing={2}>
    <Stack {...row} justifyContent="space-between"><Typography variant="h5" component="h1">{t('Payroll')}</Typography><TextField select size="small" sx={{ minWidth: 145 }} label={t('Language')} value={language} onChange={event => setLanguage(event.target.value as Language)}>{languages.map(([code, name]) => <MenuItem key={code} value={code}>{name}</MenuItem>)}</TextField></Stack>
    {post.isError ? <Alert severity="error">{message(post.error, t)} {t('If the outcome is uncertain, send the same details again; it will not be recorded twice.')}</Alert> : null}
    {companies.data.data.length > 1 ? <TextField select label={t('Company')} value={companyId} onChange={event => { setPicked(event.target.value); setRunId(''); post.reset(); }}>{companies.data.data.map(item => <MenuItem key={item.id} value={item.id} sx={wrap}>{item.companyCode} · {item.companyName}</MenuItem>)}</TextField> : null}
    {overview.isError ? <Alert severity="error" action={<Button onClick={() => void overview.refetch()}>{t('Retry')}</Button>}>{message(overview.error, t)}</Alert> : null}
    {runId ? <><Button sx={{ alignSelf: 'flex-start' }} onClick={() => { setRunId(''); post.reset(); }}>{t('Back to all periods')}</Button>
      {detail.isPending ? <CircularProgress size={20} aria-label={t('Loading period')} /> : null}{detail.isError ? <Alert severity="error">{message(detail.error, t)}</Alert> : null}
      {detail.data && !detail.isError ? <RunView key={runId + ':' + detail.data.data.version} run={detail.data.data} user={user} root={root} busy={busy || detail.isFetching} send={send} /> : null}</> : data ? <>
      <Stack {...row}>{[['runs', 'Pay periods'], ['rates', 'Pay rates'], ['settings', 'Accountant settings'], ['compare', 'Compare with current payroll']].map(([key, label]) => <Button key={key} variant={tab === key ? 'contained' : 'outlined'} onClick={() => setTab(key!)}>{t(label!)}</Button>)}</Stack>
      {tab === 'runs' ? <><Runs runs={data.runs} user={user} busy={busy} send={send} open={id => { post.reset(); setRunId(id); }} /><PayrollMonth key={companyId} runs={data.runs} root={root} language={language} /></> : null}
      {tab === 'rates' ? data.employees.map(item => <RateCard key={item.id + ':' + (item.profiles[0]?.version ?? 0) + (item.profiles[0]?.state ?? '')} employee={item} user={user} busy={busy} send={send} />) : null}
      {tab === 'settings' ? <Settings key={data.settings[0]?.id ?? 'none'} settings={data.settings} user={user} busy={busy} send={send} /> : null}
      {tab === 'compare' ? <PayrollCompare key={companyId} runs={data.runs.filter(run => run.state !== 'CANCELLED')} root={root} scope={[...scope, companyId]} language={language} /> : null}</> : overview.isPending ? <CircularProgress size={20} aria-label={t('Loading company payroll')} /> : null}
  </Stack></Words.Provider>;
}

function Runs({ runs, user, busy, send, open }: { runs: RunHead[]; user: User; busy: boolean; send: Send; open: (id: string) => void }) {
  const { t } = useWords();
  const [month, setMonth] = useState(''), [half, setHalf] = useState('01');
  return <>
    {can(user, 'prepare') ? <Stack {...row}><TextField type="month" label={t('Month')} value={month} slotProps={shrink} onChange={event => setMonth(event.target.value)} />
      <TextField select label={t('Days worked')} value={half} onChange={event => setHalf(event.target.value)}><MenuItem value="01">{t('1–15, paid on the 20th')}</MenuItem><MenuItem value="16">{t('16–month end, paid on the 5th')}</MenuItem></TextField>
      <Button variant="contained" disabled={busy || !/^\d{4}-\d{2}$/.test(month)} onClick={() => send('/runs', { periodStart: month + '-' + half }, open)}>{t('Start payroll')}</Button></Stack> : null}
    {!runs.length ? <Typography color="text.secondary">{t('No payroll yet.')}</Typography> : null}
    {runs.map(run => <Card key={run.id} variant="outlined"><CardContent><Stack {...row}><Typography fontWeight={600}>{t('{0} to {1}', run.periodStart.slice(0, 10), run.periodEnd.slice(0, 10))}</Typography><Chip size="small" label={t(stateLabel[run.state])} color={run.state === 'PAID' ? 'success' : 'default'} />
      <Typography variant="body2">{t('Pay date {0}', run.payDate.slice(0, 10))}</Typography><Button size="small" onClick={() => open(run.id)}>{t('Open {0}', run.periodStart.slice(0, 10))}</Button></Stack></CardContent></Card>)}
  </>;
}

const rateFields = [['baseRate', 'Basic pay'], ['position', 'Position allowance'], ['housingFood', 'Housing and food per month'], ['telephone', 'Telephone per month'], ['vehicleCare', 'Vehicle care per month']] as const;
function Decision({ path, busy, send, approve, label }: { path: string; busy: boolean; send: Send; approve: string; label: string }) {
  const { t } = useWords();
  const [reason, setReason] = useState('');
  return <Stack {...row}><Button variant="contained" disabled={busy} onClick={() => { if (window.confirm(label + '?')) send(path, { decision: approve }); }}>{label}</Button><TextField size="small" label={t('Reason to reject')} value={reason} onChange={event => setReason(event.target.value)} />
    <Button color="error" disabled={busy || !reason.trim()} onClick={() => send(path, { decision: 'REJECT', reason: reason.trim() })}>{t('Reject')}</Button></Stack>;
}
function RateCard({ employee, user, busy, send }: { employee: Employee; user: User; busy: boolean; send: Send }) {
  const { t } = useWords();
  const last = employee.profiles[0], waiting = last && ['SUBMITTED', 'APPROVED'].includes(last.state), [open, setOpen] = useState(false), [from, setFrom] = useState('');
  const [form, setForm] = useState<Record<string, string>>(() => Object.fromEntries([...rateFields.map(([key]) => [key, last?.rates[key] ?? (key === 'baseRate' ? '' : '0')]), ['fundOpeningEmployee', last?.rates.fundOpeningEmployee ?? ''], ['fundOpeningCompany', last?.rates.fundOpeningCompany ?? ''], ['fundOpeningAsOf', last?.rates.fundOpeningAsOf ?? ''], ['fundOpeningSource', last?.rates.fundOpeningSource ?? '']]));
  const set = (key: string, value: string) => setForm(old => ({ ...old, [key]: value })), openings = ['fundOpeningEmployee', 'fundOpeningCompany'], opened = openings.some(key => form[key]!.trim()), ready = from && (!opened || form.fundOpeningAsOf && form.fundOpeningSource!.trim()) && rateFields.every(([key]) => amountText(form[key]!)) && Number(form.baseRate) > 0 && openings.every(key => !form[key]!.trim() || amountText(form[key]!));
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Stack {...row}><Typography fontWeight={600}>{employee.employeeCode} · {employee.employeeName}</Typography><Typography variant="body2">{t(employee.basis === 'MONTHLY' ? 'Monthly' : 'Daily')}</Typography></Stack>
    {!last ? <Typography variant="body2" color="text.secondary">{t('No pay rates recorded.')}</Typography> : null}
    {employee.profiles.slice(0, 2).map(item => <Typography key={item.id} variant="body2">{t('From {0}', item.effectiveFrom.slice(0, 10))}: {rateFields.filter(([key]) => Number(item.rates[key]) > 0).map(([key, label]) => t(label) + ' ' + money(item.rates[key])).join(' · ')} — {t(rateState[item.state] ?? item.state)}{item.closeReason ? ': ' + item.closeReason : ''}{item.rates.fundOpeningAsOf ? ' · ' + t('Welfare fund before ERP counted up to {0}: {1}', item.rates.fundOpeningAsOf, item.rates.fundOpeningSource ?? '') : ''}</Typography>)}
    {/* Nobody decides their own pay, and whoever approved does not also acknowledge. */}
    {last?.state === 'SUBMITTED' && can(user, 'rates') && !employee.own && last.maker.id !== user.id ? <Decision path={'/rates/' + last.id + '/decision'} busy={busy} send={send} approve="APPROVE" label={t('Approve these rates')} /> : null}
    {last?.state === 'APPROVED' && can(user, 'approve') && !employee.own && last.maker.id !== user.id && last.approvedBy?.id !== user.id ? <Decision path={'/rates/' + last.id + '/decision'} busy={busy} send={send} approve="ACKNOWLEDGE" label={t('Acknowledge these rates')} /> : null}
    {can(user, 'prepare') && !waiting ? open ? <>
      <TextField required type="date" label={t('Start date')} helperText={t('The 1st, the 16th or the first working day.')} value={from} slotProps={shrink} onChange={event => setFrom(event.target.value)} />
      {rateFields.map(([key, label]) => <TextField key={key} required label={t(key === 'baseRate' ? employee.basis === 'MONTHLY' ? 'Salary per month (THB)' : 'Wage per day (THB)' : key === 'position' && employee.basis === 'DAILY' ? 'Position allowance per day' : label)} value={form[key]} onChange={event => set(key, event.target.value)} />)}
      <TextField label={t('Welfare fund before ERP: employee')} helperText={t('Leave blank if it is not known.')} value={form.fundOpeningEmployee} onChange={event => set('fundOpeningEmployee', event.target.value)} />
      <TextField label={t('Welfare fund before ERP: company')} value={form.fundOpeningCompany} onChange={event => set('fundOpeningCompany', event.target.value)} />
      {opened ? <><TextField required type="date" label={t('Balance counted up to')} value={form.fundOpeningAsOf} slotProps={shrink} onChange={event => set('fundOpeningAsOf', event.target.value)} />
        <TextField required label={t('Where this balance comes from')} value={form.fundOpeningSource} onChange={event => set('fundOpeningSource', event.target.value)} /></> : null}
      <Button variant="contained" disabled={busy || !ready} onClick={() => send('/employees/' + employee.id + '/rates', { expectedVersion: last?.version ?? 0, effectiveFrom: from, ...Object.fromEntries(rateFields.map(([key]) => [key, form[key]!.trim()])), ...Object.fromEntries(openings.map(key => [key, form[key]!.trim() || null])), fundOpeningAsOf: opened ? form.fundOpeningAsOf : null, fundOpeningSource: opened ? form.fundOpeningSource!.trim() : null })}>{t('Send rates for approval')}</Button>
    </> : <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{t(last ? 'Change rates for {0}' : 'Enter rates for {0}', employee.employeeCode)}</Button> : null}
  </Stack></CardContent></Card>;
}

const settingFields = [['otWorkday', 'Overtime on a working day, times'], ['workHoliday', 'Work on a holiday, times'], ['otHoliday', 'Overtime on a holiday, times'], ['ssoEmployeePercent', 'Social security: employee %'], ['ssoCompanyPercent', 'Social security: company %'], ['ssoMonthlyCap', 'Social security: monthly limit (THB)'], ['fundEmployeePercent', 'Welfare fund: employee %'], ['fundCompanyPercent', 'Welfare fund: company %']] as const;
const baseFields = [['ssoComponents', 'Pay counted for social security'], ['fundComponents', 'Pay counted for the welfare fund']] as const;
function Settings({ settings, user, busy, send }: { settings: Setting[]; user: User; busy: boolean; send: Send }) {
  const { t } = useWords();
  const last = settings[0], [open, setOpen] = useState(false), [from, setFrom] = useState(''), [reference, setReference] = useState(''), [form, setForm] = useState<Record<string, string>>(Object.fromEntries(settingFields.map(([key]) => [key, '']))), [parts, setParts] = useState<Record<string, string[]>>({ ssoComponents: [], fundComponents: [] });
  const ready = /-(01|16)$/.test(from) && reference.trim() && settingFields.every(([key]) => /^\d{1,10}(\.\d{1,4})?$/.test(form[key]!.trim())) && baseFields.every(([key]) => parts[key]!.length);
  return <>
    <Alert severity="info">{t('Enter only figures your accountant has confirmed. Payroll cannot be sent for approval without them.')}</Alert>
    {settings.map(item => <Card key={item.id} variant="outlined"><CardContent><Stack spacing={1}><Stack {...row}><Typography fontWeight={600}>{t('From {0}', item.effectiveFrom.slice(0, 10))}</Typography><Chip size="small" label={t(item.state === 'APPROVED' ? 'In use' : rateState[item.state] ?? item.state)} /></Stack>
      <Typography variant="body2">{t('Confirmed by accountant: {0}', item.accountantReference)}</Typography>{settingFields.map(([key, label]) => <Typography key={key} variant="body2">{t(label)}: {String(item.values[key])}</Typography>)}
      {baseFields.map(([key, label]) => <Typography key={key} variant="body2">{t(label)}: {(item.values[key] as string[]).map(code => t(componentLabel[code] ?? code)).join(', ')}</Typography>)}
      {item.state === 'SUBMITTED' && can(user, 'approve') && item.maker.id !== user.id ? <Decision path={'/settings/' + item.id + '/decision'} busy={busy} send={send} approve="APPROVE" label={t('Approve these settings')} /> : null}</Stack></CardContent></Card>)}
    {can(user, 'prepare') && last?.state !== 'SUBMITTED' ? open ? <Card variant="outlined"><CardContent><Stack spacing={2}>
      <TextField required type="date" label={t('Start date')} helperText={t('The 1st or the 16th.')} value={from} slotProps={shrink} onChange={event => setFrom(event.target.value)} />
      <TextField required label={t("Accountant's confirmation (letter, email or date)")} value={reference} onChange={event => setReference(event.target.value)} />
      {settingFields.map(([key, label]) => <TextField key={key} required label={t(label)} value={form[key]} onChange={event => setForm(old => ({ ...old, [key]: event.target.value }))} />)}
      {baseFields.map(([key, label]) => <TextField key={key} select required label={t(label)} value={parts[key]} slotProps={{ select: { multiple: true } }} onChange={event => setParts(old => ({ ...old, [key]: event.target.value as unknown as string[] }))}>{Object.entries(componentLabel).map(([code, text]) => <MenuItem key={code} value={code}>{t(text)}</MenuItem>)}</TextField>)}
      <Button variant="contained" disabled={busy || !ready} onClick={() => send('/settings', { expectedVersion: last?.version ?? 0, effectiveFrom: from, accountantReference: reference.trim(), values: { ...Object.fromEntries(settingFields.map(([key]) => [key, form[key]!.trim()])), ...parts } })}>{t('Send settings for approval')}</Button>
    </Stack></CardContent></Card> : <Button variant="outlined" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{t('Enter accountant settings')}</Button> : null}
  </>;
}

function RunView({ run, user, root, busy, send }: { run: Run; user: User; root: string; busy: boolean; send: Send }) {
  const { t, thb } = useWords();
  const steps = runSteps(run, user), [cancel, setCancel] = useState(''), [former, setFormer] = useState(''), chosen = run.left.find(item => item.employeeId === former), path = '/runs/' + run.id, base = { expectedVersion: run.version }, [reason, setReason] = useState(''), [stand, setStand] = useState({ reason: '', from: '', through: '' }), [slips, setSlips] = useState<SlipData | null>(null);
  const ready = run.employees.filter(item => !item.problems.length).length, load = useMutation({ mutationFn: () => apiRequest<{ data: SlipData }>(root + path + '/payslips', { cache: 'no-store' }), onSuccess: result => setSlips(result.data) });
  const summary = useMutation({ mutationFn: () => apiRequest<{ data: SummaryData }>(root + path + '/summary', { cache: 'no-store' }) }), sums = summary.data?.data;
  const file = (name: string, content: string) => {
    const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' })), link = document.createElement('a');
    link.href = url; link.download = name + '-' + sums!.periodStart + '-to-' + sums!.periodEnd + '.csv'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const transfer = useMutation({ mutationFn: () => apiRequest<{ data: { payDate: string; rows: Parameters<typeof transferCsv>[0] } }>(root + path + '/transfer-list', { cache: 'no-store' }), onSuccess: ({ data }) => {
    const url = URL.createObjectURL(new Blob([transferCsv(data.rows)], { type: 'text/csv;charset=utf-8' })), link = document.createElement('a');
    link.href = url; link.download = 'Salary-transfer-' + data.payDate + '.csv'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  } });
  if (slips) return <Payslips data={slips} close={() => setSlips(null)} />;
  return <Stack spacing={2}>
    <Stack {...row}><Typography variant="h6" component="h2">{t('{0} to {1}', run.periodStart.slice(0, 10), run.periodEnd.slice(0, 10))}</Typography><Chip size="small" label={t(stateLabel[run.state])} color={run.state === 'PAID' ? 'success' : 'default'} /></Stack>
    <Typography>{t('Pay date {0}', run.payDate.slice(0, 10))} · {t('total {0}', thb(run.totalNet))}{['APPROVED', 'PAID'].includes(run.state) ? ' · ' + t('still to transfer {0}', thb(run.totalOutstanding)) : ''}</Typography>
    {run.state === 'DRAFT' ? <Alert severity={steps.review ? 'success' : 'info'}>{t('{0} of {1} people are ready.', ready, run.employees.length)}</Alert> : null}
    {steps.edit ? <Stack {...row}><Button variant="outlined" disabled={busy} onClick={() => send(path + '/save', { ...base, lines: [] })}>{t('Calculate everyone')}</Button><Button variant="contained" disabled={busy || !steps.review} onClick={() => { if (window.confirm(t('Send this payroll for approval?'))) send(path + '/review', base); }}>{t('Send for approval')}</Button></Stack> : null}
    {steps.cancel ? <Stack {...row}><TextField size="small" label={t('Reason to cancel')} value={cancel} onChange={event => setCancel(event.target.value)} /><Button color="error" disabled={busy || !cancel.trim()} onClick={() => { if (window.confirm(t('Cancel this payroll? It stays in the history and the period can be started again.'))) send(path + '/cancel', { ...base, reason: cancel.trim() }); }}>{t('Cancel this payroll')}</Button></Stack> : null}
    {steps.stale ? <Alert severity="warning">{t('Records changed after this payroll was reviewed. It cannot be approved. Return it so it can be calculated and reviewed again.')}</Alert> : null}
    {steps.approve ? <Stack spacing={1}>{steps.standIn ? <><Alert severity="warning">{t('You prepared this payroll. Record why and when you are standing in for HR.')}</Alert><TextField required label={t('Reason for standing in')} value={stand.reason} onChange={event => setStand({ ...stand, reason: event.target.value })} />
      <Stack {...row}><TextField required type="date" label={t('Standing in from')} value={stand.from} slotProps={shrink} onChange={event => setStand({ ...stand, from: event.target.value })} /><TextField required type="date" label={t('Standing in until')} value={stand.through} slotProps={shrink} onChange={event => setStand({ ...stand, through: event.target.value })} /></Stack></> : null}
      <Button variant="contained" sx={{ alignSelf: 'flex-start' }} disabled={busy || steps.standIn && !(stand.reason.trim() && stand.from && stand.through >= stand.from)} onClick={() => { if (window.confirm(t('Approve this payroll for {0}?', thb(run.totalNet)))) send(path + '/approve', { ...base, ...(steps.standIn ? { substitution: { ...stand, reason: stand.reason.trim() } } : {}) }); }}>{t('Approve payroll')}</Button></Stack> : null}
    {steps.giveBack ? <Stack {...row}><TextField size="small" label={t('Reason to return')} value={reason} onChange={event => setReason(event.target.value)} /><Button color="error" disabled={busy || !reason.trim()} onClick={() => send(path + '/return', { ...base, reason: reason.trim() })}>{t('Return for correction')}</Button></Stack> : null}
    <Stack {...row}>{steps.transfer ? <Button variant="outlined" disabled={transfer.isPending} onClick={() => transfer.mutate()}>{t('Download transfer list')}</Button> : null}{steps.slips ? <Button variant="outlined" disabled={load.isPending} onClick={() => load.mutate()}>{t('Payslips')}</Button> : null}{steps.slips ? <Button variant="outlined" disabled={summary.isPending} onClick={() => summary.mutate()}>{t('Labour cost and accountant file')}</Button> : null}</Stack>
    {sums ? <Card variant="outlined"><CardContent><Stack spacing={1}><Typography variant="subtitle1" component="h3">{t('Labour cost by actual hours')}</Typography>
      {sums.projects.map(item => <Typography key={item.projectId ?? item.label} variant="body2">{item.projectId ? item.label : t(item.label)}{item.otherCompany ? ' (' + item.otherCompany + ')' : ''} · {hoursText(item.minutes, t)} · {thb(item.amount)}</Typography>)}
      <Typography fontWeight={600}>{t('Total')} {thb(sums.total)}</Typography><Typography variant="body2" color="text.secondary">{t('Pay, allowances and company contributions, from the attendance now submitted.')}</Typography>
      <Stack {...row}><Button onClick={() => file('Payroll', accountantCsv(sums))}>{t('Download accountant file')}</Button><Button onClick={() => file('Hours-and-absence', hoursCsv(sums))}>{t('Download hours and absence')}</Button><Button onClick={() => file('Welfare-fund', fundCsv(sums))}>{t('Download welfare fund totals')}</Button></Stack></Stack></CardContent></Card> : null}
    {[load, transfer, summary].map((item, i) => item.isError ? <Alert key={i} severity="error">{message(item.error, t)}</Alert> : null)}
    {steps.pay ? <Pay run={run} busy={busy} send={send} /> : null}
    {run.employees.map(item => <Person key={item.employeeId} item={item} run={run} user={user} reverse={steps.reverse} edit={steps.edit} busy={busy} send={send} />)}
    {steps.edit && run.left.length ? <><TextField select label={t('Correct a paid period of someone who has left')} helperText={t('Only the difference is paid. Nothing else is calculated for them.')} value={chosen ? former : ''} onChange={event => setFormer(event.target.value)}>{run.left.map(item => <MenuItem key={item.employeeId} value={item.employeeId} sx={wrap}>{item.employeeCode} · {item.employeeName}</MenuItem>)}</TextField>
      {chosen ? <Person key={chosen.employeeId} item={chosen} run={run} user={user} reverse={false} edit begin busy={busy} send={send} /> : null}</> : null}
    <Divider />{run.events.map(event => <Typography key={event.id} variant="caption" color="text.secondary">{new Date(event.recordedAt).toLocaleString()} · {t(actionLabel[event.action] ?? event.action)} · {event.actor.displayName}{event.note ? ' · ' + event.note : ''}</Typography>)}
  </Stack>;
}

function Pay({ run, busy, send }: { run: Run; busy: boolean; send: Send }) {
  const { t, thb } = useWords();
  const open = run.employees.filter(item => Number(item.outstanding) > 0), [who, setWho] = useState('ALL'), [amount, setAmount] = useState(''), [paidOn, setPaidOn] = useState(''), [reference, setReference] = useState(''), one = open.find(item => item.employeeId === who);
  const payments = (one ? [one] : open).map(item => ({ employeeId: item.employeeId, amount: one ? amount.trim() : item.outstanding, paidOn, reference: reference.trim() }));
  return <Card variant="outlined"><CardContent><Stack spacing={2}><Typography variant="subtitle1" component="h3">{t('Record salary transfers')}</Typography>
    <TextField select label={t('Paid to')} value={who} onChange={event => { setWho(event.target.value); setAmount(open.find(item => item.employeeId === event.target.value)?.outstanding ?? ''); }}><MenuItem value="ALL">{t('Everyone still unpaid ({0})', open.length)}</MenuItem>{open.map(item => <MenuItem key={item.employeeId} value={item.employeeId} sx={wrap}>{item.employeeCode} · {item.employeeName} · {thb(item.outstanding)}</MenuItem>)}</TextField>
    {one ? <TextField required label={t('Amount transferred (THB)')} value={amount} onChange={event => setAmount(event.target.value)} /> : null}
    <TextField required type="date" label={t('Transfer date')} value={paidOn} slotProps={{ ...shrink, htmlInput: { min: run.periodEnd.slice(0, 10) } }} onChange={event => setPaidOn(event.target.value)} /><TextField required label={t('Bank transfer reference')} value={reference} onChange={event => setReference(event.target.value)} />
    <Button variant="contained" disabled={busy || !paidOn || !reference.trim() || !open.length || Boolean(one) && !amountText(amount)} onClick={() => { if (window.confirm(t('Record these transfers as completed?'))) send('/runs/' + run.id + '/pay', { expectedVersion: run.version, payments }); }}>{t('Record transfers')}</Button>
  </Stack></CardContent></Card>;
}

/** A transfer that did not happen is reversed with bank evidence; a second person decides. It is never entered as a negative amount. */
function TransferRow({ pay, run, user, reverse, busy, send }: { pay: Transfer; run: Run; user: User; reverse: boolean; busy: boolean; send: Send }) {
  const { t, thb } = useWords();
  const [open, setOpen] = useState(false), [reason, setReason] = useState(''), [evidence, setEvidence] = useState(''), [date, setDate] = useState(''), [note, setNote] = useState('');
  const last = pay.reversal, path = '/runs/' + run.id, base = { expectedVersion: run.version };
  return <Stack spacing={1}>
    <Typography variant="body2" sx={last?.state === 'APPROVED' ? { textDecoration: 'line-through' } : {}}>{t('Transferred {0} on {1}', thb(pay.amount), pay.paidOn)} · {pay.reference}</Typography>
    {last ? <Typography variant="body2" color={last.state === 'REQUESTED' ? 'warning.main' : 'text.secondary'}>{t(reversalLabel[last.state])} · {last.reason} · {t('Bank evidence {0} dated {1}', last.evidenceReference, last.evidenceDate)} · {last.requestedBy.displayName}{last.decidedBy ? ' → ' + last.decidedBy.displayName : ''}{last.note ? ' · ' + last.note : ''}</Typography> : null}
    {reverse && last?.state === 'REQUESTED' && last.requestedBy.id !== user.id ? <Stack {...row}><Button variant="contained" disabled={busy} onClick={() => { if (window.confirm(t('Approve this reversal? The amount becomes unpaid again.'))) send(path + '/reversal_approve', { ...base, reversalId: last.id }); }}>{t('Approve reversal')}</Button>
      <TextField size="small" label={t('Reason to reject')} value={note} onChange={event => setNote(event.target.value)} /><Button color="error" disabled={busy || !note.trim()} onClick={() => send(path + '/reversal_reject', { ...base, reversalId: last.id, note: note.trim() })}>{t('Reject')}</Button></Stack> : null}
    {reverse && (!last || last.state === 'REJECTED') ? open ? <Stack {...row}><TextField size="small" required label={t('Why the transfer did not happen')} value={reason} onChange={event => setReason(event.target.value)} />
      <TextField size="small" required label={t('Bank evidence reference')} value={evidence} onChange={event => setEvidence(event.target.value)} /><TextField size="small" required type="date" label={t('Evidence date')} value={date} slotProps={{ ...shrink, htmlInput: { min: pay.paidOn } }} onChange={event => setDate(event.target.value)} />
      <Button color="error" disabled={busy || !reason.trim() || !evidence.trim() || !date} onClick={() => send(path + '/reverse', { ...base, paymentId: pay.id, reason: reason.trim(), evidenceReference: evidence.trim(), evidenceDate: date })}>{t('Ask for reversal')}</Button></Stack>
      : <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{t('Reverse this transfer')}</Button> : null}
  </Stack>;
}

function Person({ item, run, user, reverse, edit, begin = false, busy, send }: { item: RunLine; run: Run; user: User; reverse: boolean; edit: boolean; begin?: boolean; busy: boolean; send: Send }) {
  const { t, thb } = useWords();
  // Someone who has left only gets corrections of earlier paid periods.
  const [open, setOpen] = useState(begin), [form, setForm] = useState(() => lineForm(item.left ? null : item.input, item.left ? null : item.attendanceMinutes)), daily = !item.left && item.basis === 'DAILY', body = lineBody(form, daily), [fixes, setFixes] = useState(() => fixForms(item.input)), corrections = fixBodies(fixes, item.correctable), set = (change: Partial<typeof form>) => setForm(old => ({ ...old, ...change }));
  const canEdit = edit && !item.problems.some(code => code === 'RATES_NOT_APPROVED' || code === 'NOT_EMPLOYED');
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Stack {...row}><Typography fontWeight={600}>{item.employeeCode} · {item.employeeName}</Typography>{item.result ? <Typography>{t('Net {0}', thb(item.result.net))}</Typography> : null}{item.paymentState ? <Chip size="small" label={t(paymentLabel[item.paymentState])} color={item.paymentState === 'PAID' ? 'success' : item.paymentState === 'PARTIAL' ? 'warning' : 'default'} /> : null}{item.left ? <Chip size="small" label={t('Has left')} /> : null}</Stack>
    {item.paymentState === 'PARTIAL' ? <Typography variant="body2">{t('Paid {0}', thb(item.paidTotal))} · {t('still to transfer {0}', thb(item.outstanding))}</Typography> : null}
    {item.problems.map(code => <Typography key={code} variant="body2" color="error">{t(problemLabel[code] ?? code)}</Typography>)}{item.result?.warnings.map(code => <Typography key={code} variant="body2" color="warning.main">{t(problemLabel[code] ?? code)}</Typography>)}
    {item.result?.lines.map((line, i) => <Box key={i} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}><Typography variant="body2">{t(lineLabel[line.code] ?? line.code)}</Typography><Typography variant="body2">{money(line.amount)}</Typography></Box>)}
    {item.result?.corrections?.map(row => <Alert key={row.periodStart} severity="info"><Typography variant="body2" fontWeight={600}>{t('Correction of the period from {0}', row.periodStart)}: {row.automatic ? t(row.note) : row.note}</Typography><Typography variant="body2">{t('Paid {0}', thb(row.before.net))} · {t('should be {0}', thb(row.after.net))} · {t('difference {0}', thb(row.difference))}</Typography>{row.latestRates ? <Typography variant="body2">{t('Calculated with the rates and settings approved since.')}</Typography> : null}
      {row.changes.map(line => <Typography key={line.code} variant="body2">{t(lineLabel[line.code] ?? line.code)} {money(line.amount)}</Typography>)}</Alert>)}
    {item.payments.map(pay => <TransferRow key={pay.id} pay={pay} run={run} user={user} reverse={reverse} busy={busy} send={send} />)}
    {canEdit && !open ? <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>{t('Edit {0}', item.employeeCode)}</Button> : null}
    {canEdit && open ? <Stack spacing={2}>
      {daily ? <><TextField label={t('Hours worked in this period')} helperText={item.attendanceMinutes === null ? t('No submitted attendance. Example: 80 or 80:30') : t('Submitted attendance: {0}', hoursText(item.attendanceMinutes, t))} value={form.hours} onChange={event => set({ hours: event.target.value })} /></> : null}
      {!item.left && item.approvedTime.length ? <><Typography variant="body2" fontWeight={600}>{t('Approved requests')}</Typography>{item.approvedTime.map((entry, i) => <Typography key={i} variant="body2">{approvedText(entry, t)}</Typography>)}
        <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => set({ time: withApproved(form.time, item.approvedTime) })}>{t('Enter approved requests below')}</Button></> : null}
      {daily || !item.left && item.approvedTime.length ? <TextField label={t('Why the time differs from attendance or approved requests')} value={form.timeNote} onChange={event => set({ timeNote: event.target.value })} /> : null}
      {item.left ? null : <FigureFields form={form} set={set} from={run.periodStart} to={run.periodEnd} prior={item.problems.includes('FIRST_HALF_SSO_UNKNOWN')} />}
      {item.unpaidPeriods.map(period => <Typography key={period.periodStart} variant="body2" color="text.secondary">{t('{0} to {1}: {2} still to transfer. It can be corrected here after that.', period.periodStart, period.periodEnd, thb(period.outstanding))}</Typography>)}
      <Corrections periods={item.correctable} fixes={fixes} change={setFixes} />
      <Button variant="contained" disabled={busy || !body || !corrections || begin && !corrections.length} onClick={() => { if (body && corrections) send('/runs/' + run.id + '/save', { expectedVersion: run.version, lines: [{ employeeId: item.employeeId, ...body, ...(corrections.length ? { corrections } : {}) }] }); }}>{t('Save {0}', item.employeeCode)}</Button>
    </Stack> : null}
  </Stack></CardContent></Card>;
}

function FigureFields({ form, set, from, to, prior }: { form: LineForm; set: (change: Partial<LineForm>) => void; from: string; to: string; prior: boolean }) {
  const { t } = useWords();
  return <>
      {form.time.map((entry, i) => { const change = (part: Partial<typeof entry>) => set({ time: form.time.map((old, at) => at === i ? { ...old, ...part } : old) }); return <Stack key={i} {...row}>
        <TextField select sx={{ minWidth: 200 }} label={t('Item {0}', i + 1)} value={entry.kind} onChange={event => change({ kind: event.target.value })}>{Object.entries(timeLabel).map(([code, label]) => <MenuItem key={code} value={code}>{t(label)}</MenuItem>)}</TextField>
        <TextField type="date" label={t('Date {0}', i + 1)} value={entry.date} slotProps={{ ...shrink, htmlInput: { min: from.slice(0, 10), max: to.slice(0, 10) } }} onChange={event => change({ date: event.target.value })} /><TextField label={t('Minutes {0}', i + 1)} value={entry.minutes} onChange={event => change({ minutes: event.target.value.trim() })} />
        <Button color="error" onClick={() => set({ time: form.time.filter((_, at) => at !== i) })}>{t('Remove item {0}', i + 1)}</Button></Stack>; })}
      <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => set({ time: [...form.time, { date: '', kind: '', minutes: '' }] })}>{t('Add absence, leave, lateness or overtime')}</Button>
      <TextField label={t('Withholding tax (THB)')} helperText={t("Use the accountant's figure. Enter 0 if there is none.")} value={form.tax} onChange={event => set({ tax: event.target.value })} />
      {prior || form.priorEmployee ? <Stack {...row}><TextField label={t('Social security already taken: employee')} value={form.priorEmployee} onChange={event => set({ priorEmployee: event.target.value })} /><TextField label={t('Social security already paid: company')} value={form.priorCompany} onChange={event => set({ priorCompany: event.target.value })} /></Stack> : null}
      {form.adjustments.map((entry, i) => { const change = (part: Partial<typeof entry>) => set({ adjustments: form.adjustments.map((old, at) => at === i ? { ...old, ...part } : old) }); return <Stack key={i} {...row}><TextField label={t('Adjustment {0} (minus to deduct)', i + 1)} value={entry.amount} onChange={event => change({ amount: event.target.value })} />
        <TextField label={t('Reason {0}', i + 1)} value={entry.note} onChange={event => change({ note: event.target.value })} /><Button color="error" onClick={() => set({ adjustments: form.adjustments.filter((_, at) => at !== i) })}>{t('Remove adjustment {0}', i + 1)}</Button></Stack>; })}
      <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => set({ adjustments: [...form.adjustments, { amount: '', note: '' }] })}>{t('Add adjustment')}</Button>
  </>;
}

/** A paid period stays as it is; the corrected figures are recalculated and the difference is paid here. */
function Corrections({ periods, fixes, change }: { periods: PaidPeriod[]; fixes: FixForm[]; change: (next: FixForm[]) => void }) {
  const { t, thb } = useWords();
  const free = periods.filter(period => !fixes.some(row => row.periodStart === period.periodStart));
  return <>
    {fixes.map(row => { const period = periods.find(item => item.periodStart === row.periodStart), update = (part: Partial<FixForm>) => change(fixes.map(old => old === row ? { ...old, ...part } : old)), set = (part: Partial<LineForm>) => update({ form: { ...row.form, ...part } });
      return <Card key={row.periodStart} variant="outlined"><CardContent><Stack spacing={2}><Typography fontWeight={600}>{t('Correct figures for {0}', period ? t('{0} to {1}', row.periodStart, period.periodEnd) : row.periodStart)}{period ? ' · ' + t('paid {0}', thb(period.net)) : ''}</Typography>
        <TextField required label={t('What was wrong')} value={row.note} onChange={event => update({ note: event.target.value })} />
        {period?.daily ? <TextField label={t('Correct hours worked')} value={row.form.hours} onChange={event => set({ hours: event.target.value })} /> : null}
        {period?.newRates || row.latestRates ? <><Alert severity="info">{t('Rates or settings approved after this payroll also cover these days.')}</Alert>
          <FormControlLabel control={<Checkbox checked={row.latestRates} onChange={event => update({ latestRates: event.target.checked })} />} label={t('Recalculate with the rates and settings approved since')} /></> : null}
        <FigureFields form={row.form} set={set} from={row.periodStart} to={period?.periodEnd ?? ''} prior={false} />
        <Button color="error" sx={{ alignSelf: 'flex-start' }} onClick={() => change(fixes.filter(old => old !== row))}>{t('Remove this correction')}</Button></Stack></CardContent></Card>; })}
    {free.length && fixes.length < 6 ? <TextField select label={t('Correct an earlier paid period')} helperText={t('Shows old, new and difference. The difference is paid with this payroll.')} value="" onChange={event => { const period = free.find(item => item.periodStart === event.target.value); if (period) change([...fixes, { periodStart: period.periodStart, note: '', latestRates: false, form: lineForm(period.input, null) }]); }}>
      {free.map(period => <MenuItem key={period.periodStart} value={period.periodStart}>{t('{0} to {1}', period.periodStart, period.periodEnd)} · {t('paid {0}', thb(period.net))}{period.newRates ? ' · ' + t('new rates apply') : ''}</MenuItem>)}</TextField> : null}
  </>;
}
