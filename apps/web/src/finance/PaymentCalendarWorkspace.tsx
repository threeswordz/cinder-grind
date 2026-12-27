import { Alert, Button, Card, CardContent, CircularProgress, Stack, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';

import { apiRequest } from '../api/client';
import { stepMessage, thb, type StepUser } from './finance-step-ui';
import { groups, itemKind, itemNotes, total, type PaymentCalendar } from './payment-calendar-policy';

export function PaymentCalendarWorkspace({ user }: { user: StepUser }) {
  const query = useQuery({ queryKey: ['finance', 'payment-calendar', user.companyId, user.id], queryFn: () => apiRequest<{ data: PaymentCalendar }>('/finance/payment-calendar', { cache: 'no-store' }) });
  if (query.isPending) return <CircularProgress aria-label="Loading payment calendar" />;
  if (query.isError) return <Alert severity="error" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>{stepMessage(query.error)}</Alert>;
  const data = query.data.data;
  return <Stack spacing={2}>
    <Typography variant="h5" component="h1">Payment calendar</Typography>
    <Typography variant="body2" color="text.secondary">Approved amounts still to pay. Regular payments go out on the 15th and at month end, or the working day before. Documents must be complete 7 working days earlier.</Typography>
    {data.dates ? <Typography variant="body2" color="text.secondary">Working days come from the company calendar: {data.calendarName}.</Typography>
      : <Alert severity="warning">Payment dates cannot be worked out until one default company calendar, with all seven weekdays and the holidays, is set up under Scheduling.</Alert>}
    {groups(data).map(group => <Card key={group.payOn ?? 'none'} variant="outlined"><CardContent><Stack spacing={1}>
      <Typography variant="h6" component="h2">{group.payOn ?? 'No payment day yet'}{group.items.length ? ' · ' + thb(total(group.items)) : ''}</Typography>
      {group.date ? <Typography variant="body2" color="text.secondary">{group.date.nominal !== group.date.payOn ? 'Moved from ' + group.date.nominal + '. ' : ''}Documents complete by {group.date.documentsBy}</Typography> : null}
      {group.items.map(item => <Stack key={item.kind + item.id}><Typography variant="body2" fontWeight={600} sx={{ overflowWrap: 'anywhere' }}>{thb(item.amount)} · {item.party}</Typography>
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{itemKind[item.kind]} · {item.reference} · {item.project.projectCode}</Typography><Typography variant="caption" color="text.secondary">{itemNotes(item, data.today).join(' · ')}</Typography></Stack>)}
      {!group.items.length ? <Typography variant="body2" color="text.secondary">Nothing to pay yet.</Typography> : null}
    </Stack></CardContent></Card>)}
  </Stack>;
}
