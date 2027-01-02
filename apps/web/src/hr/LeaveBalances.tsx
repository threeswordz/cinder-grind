import { useState } from 'react';
import { Alert, Button, Card, CardContent, CircularProgress, Stack, TextField, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { balanceLines, type PersonBalance } from './leave-balance-policy';

/** Own balance for an employee; everyone for HR. The server decides who is returned. */
export function LeaveBalances({ user }: { user: { id: string; companyId: string } }) {
  const thisYear = Number(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }).slice(0, 4)), [year, setYear] = useState(thisYear), [open, setOpen] = useState(false), [find, setFind] = useState('');
  const query = useQuery({ queryKey: ['leave-requests', user.companyId, user.id, 'balances', year], enabled: open, gcTime: 0, queryFn: () => apiRequest<{ data: { people: PersonBalance[] } }>('/hr/requests/balances?year=' + year, { cache: 'no-store' }) });
  if (!open) return <Button sx={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>Show leave balance</Button>;
  const people = query.isError ? [] : query.data?.data.people ?? [], word = find.trim().toLowerCase(), shown = people.filter(p => (p.employeeCode + ' ' + p.employeeName).toLowerCase().includes(word));
  return <Card variant="outlined"><CardContent><Stack spacing={1}>
    <Typography variant="h6" component="h2">Leave balance {year}</Typography>
    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap><Button size="small" onClick={() => setYear(year - 1)}>Previous year</Button><Button size="small" disabled={year > thisYear} onClick={() => setYear(year + 1)}>Next year</Button><Button size="small" onClick={() => setOpen(false)}>Hide</Button></Stack>
    {query.isPending ? <CircularProgress size={20} aria-label="Loading leave balance" /> : null}
    {query.isError ? <Alert severity="error" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>The leave balance could not be loaded.</Alert> : null}
    {people.length > 5 ? <TextField size="small" label="Find in balances" value={find} onChange={event => setFind(event.target.value)} /> : null}
    {query.data && !query.isError && !people.length ? <Typography color="text.secondary">No employment record is linked to this login.</Typography> : null}
    {shown.map(p => <Stack key={p.id}><Typography fontWeight={600}>{p.employeeCode} · {p.employeeName}</Typography>{balanceLines(p).map(line => <Typography key={line} variant="body2">{line}</Typography>)}</Stack>)}
  </Stack></CardContent></Card>;
}
