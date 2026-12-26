import { useContext, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Card, CardContent, Stack, TextField, Typography } from '@mui/material';

import { projectsApi, type ProjectMember } from '../api/projects';
import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import {
  canChangeLastDay, lastDayChange, lastDayHasPassed, memberLastDay, teamEndDateText, thaiToday,
} from './team-end-date-policy';

export function TeamMemberCard({ projectId, member, canManage }: {
  projectId: string; member: ProjectMember; canManage: boolean;
}) {
  const locale = useContext(MonetaryLocaleContext);
  const t = teamEndDateText(locale);
  const queryClient = useQueryClient();
  const [day, setDay] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (body: { endDate: string | null }) =>
      projectsApi.updateMember(projectId, member.id, body),
    onSuccess: () => setDay(null),
    // Refresh after a failure too: the reply may be lost after the change was saved.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['projects', projectId] }),
  });
  const lastDay = memberLastDay(member.endDate);
  const change = day === null ? null : lastDayChange(member, day);
  const passed = day !== null && change !== null && lastDayHasPassed(day, thaiToday());
  const status = !member.isActive ? t.inactive
    : member.accessEnded ? t.ended + ' ' + lastDay
      : t.active + (lastDay ? ' · ' + t.until + ' ' + lastDay : '');

  return (
    <Card variant="outlined"><CardContent>
      <Stack spacing={1} lang={locale}>
        <Typography fontWeight={600}>{member.employee.employeeName} · {member.projectRole}</Typography>
        <Typography variant="body2" color={member.isActive && member.accessEnded ? 'warning.main' : 'text.secondary'}>
          {status}{member.employee.jobTitle ? ' · ' + member.employee.jobTitle : ''}
        </Typography>
        {save.error ? <Alert severity="error">{save.error.message}</Alert> : null}
        {!canChangeLastDay(member, canManage) ? null : day === null ? (
          <Button size="small" sx={{ alignSelf: 'flex-start' }} onClick={() => { save.reset(); setDay(lastDay); }}>{t.change}</Button>
        ) : (
          <Stack spacing={1} sx={{ pt: 1 }}>
            <TextField type="date" label={t.last} helperText={t.help} value={day} disabled={save.isPending}
              slotProps={{ inputLabel: { shrink: true }, htmlInput: { min: memberLastDay(member.startDate) || undefined } }}
              onChange={(e) => setDay(e.target.value)} />
            {passed ? <Alert severity="warning">{t.past}</Alert> : null}
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <Button variant="contained" color={passed ? 'error' : 'primary'} disabled={!change || save.isPending}
                onClick={() => change && save.mutate(change)}>{passed ? t.endNow : t.save}</Button>
              <Button disabled={save.isPending} onClick={() => setDay(null)}>{t.cancel}</Button>
            </Stack>
          </Stack>
        )}
      </Stack>
    </CardContent></Card>
  );
}
