import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useQuery } from '@tanstack/react-query';

import { retentionApi } from '../api/finance';
import { currentRetentionEvidence, retentionBalanceAvailable } from './retention-summary';
import {
  canOpenSourceLink,
  sourceLinkTarget,
  type SourceLinkTarget,
} from '../role-ui/source-link-policy';

export function RetentionFinanceWorkspace({
  permissions,
  onOpenSource,
}: {
  permissions: string[];
  onOpenSource?: ((target: SourceLinkTarget) => void) | undefined;
}) {
  const canView = permissions.includes('finance.retention.view');
  const [projectId, setProjectId] = useState('');

  const projects = useQuery({
    queryKey: ['finance-retention-projects'],
    queryFn: retentionApi.projects,
    enabled: canView,
    retry: false, gcTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: true,
  });

  useEffect(() => {
    const rows = projects.data?.data ?? [];
    if (!projectId && rows[0]) setProjectId(rows[0].id);
    if (projectId && !rows.some((project) => project.id === projectId)) {
      setProjectId(rows[0]?.id ?? '');
    }
  }, [projectId, projects.data]);

  const readableProjects = projects.isSuccess && !projects.isFetching && !projects.isPaused ? projects.data?.data ?? [] : [];
  const projectReadable = readableProjects.some(project => project.id === projectId);
  const retention = useQuery({
    queryKey: ['finance-retention', projectId],
    queryFn: () => retentionApi.list(projectId),
    enabled: canView && projectReadable,
    retry: false, gcTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: true,
  });
  const evidence = currentRetentionEvidence(canView, projectId, projects, retention);

  if (!canView) {
    return (
      <Alert severity="info">
        Retention visibility requires finance.retention.view.
      </Alert>
    );
  }
  if (projects.isLoading) return <CircularProgress />;
  if (projects.isError || projects.isPaused) return <Alert severity="error">
    Unable to verify current Project access.
    <Button onClick={() => void projects.refetch()}>Retry</Button>
  </Alert>;

  return (
    <Stack spacing={2}>
      <Stack>
        <Typography variant="h5">Payable Retention</Typography>
        <Typography variant="body2" color="text.secondary">
          Read-only retention withholding and reversal evidence derived from
          approved Subcontract Certifications. Retention release and manual
          adjustment are intentionally outside V0.6-D.
        </Typography>
      </Stack>

      <TextField
        select
        label="Project"
        value={projectReadable ? projectId : ''}
        disabled={projects.isFetching || !readableProjects.length}
        onChange={(event) => setProjectId(event.target.value)}
      >
        {readableProjects.map((project) => (
          <MenuItem key={project.id} value={project.id}>
            {project.projectCode} · {project.projectName}
            {!project.isActive ? ' · archived' : ''}
          </MenuItem>
        ))}
      </TextField>

      <Button variant="outlined" disabled={!projectReadable || retention.isFetching} onClick={() => void retention.refetch()}>
        Refresh retention evidence
      </Button>
      {!evidence ? (
        <Alert severity={retention.isError || retention.isPaused ? 'error' : 'info'}>
          Current payable retention evidence unavailable. Prior rows and totals withheld.
        </Alert>
      ) : evidence.rows.length === 0 ? (
        <Alert severity="info">No retained Subcontract Certification amount exists for this Project.</Alert>
      ) : (
        <Stack spacing={1}>
          {evidence.summary.map(total => (
            <Alert key={total.currencyCode} severity={total.complete ? 'info' : 'warning'}>
              {total.currencyCode} {total.complete ? 'Verified balance' : 'Partial verified subtotal'}: {total.verifiedSubtotal ?? 'Unavailable'}
              {' · '}{total.verifiedCount} verified · {total.unavailableCount} unavailable
            </Alert>
          ))}
        </Stack>
      )}

      {(evidence?.rows ?? []).map((row) => (
        <Card key={row.id} variant="outlined">
          <CardContent>
            <Stack spacing={1}>
              <Stack
                direction={{ xs: 'column', md: 'row' }}
                spacing={1}
                alignItems={{ md: 'center' }}
              >
                <Typography fontWeight={600} sx={{ flexGrow: 1 }}>
                  {row.certificationNumber} · {row.agreement.agreementNumber}
                </Typography>
                <Chip
                  label={row.financeState.replaceAll('_', ' ')}
                  color={
                    row.financeState === 'ACTIVE'
                      ? 'warning'
                      : row.financeState === 'REVERSED'
                        ? 'default'
                        : 'error'
                  }
                  size="small"
                />
              </Stack>
              <Typography variant="body2">
                {row.agreement.subcontractor.subcontractorCode} ·{' '}
                {row.agreement.subcontractor.subcontractorName}
              </Typography>
              {onOpenSource &&
              canOpenSourceLink('subcontracts', permissions) &&
              permissions.includes('subcontracts.claim.view') &&
              permissions.includes('subcontracts.certification.view') ? (
                <Button
                  size="small"
                  variant="outlined"
                  sx={{ alignSelf: 'flex-start' }}
                  onClick={() => {
                    const target = sourceLinkTarget(
                      'subcontracts',
                      projectId,
                      row.id,
                      undefined,
                      'subcontract-certification',
                    );
                    if (target) onOpenSource(target);
                  }}
                >
                  Open certification
                </Button>
              ) : null}
              {row.financeState === 'UNSUPPORTED_CURRENCY' ? (
                <Alert severity="warning">
                  {row.currencyCode} Certification is outside the Company base
                  currency {row.baseCurrencyCode}. Finance retention handoff is
                  deferred; no conversion is performed.
                </Alert>
              ) : (
                <Typography variant="body2">
                  Withheld {row.currencyCode} {row.retainedAmount} · Balance{' '}
                  {row.currencyCode} {retentionBalanceAvailable(row) ? row.retentionBalance : 'Unverified'}
                </Typography>
              )}
              {row.retentionLedgerEntries.map((entry) => (
                <Typography
                  key={entry.id}
                  variant="caption"
                  color="text.secondary"
                >
                  {entry.entryType} · {entry.currencyCode} {entry.amount} ·{' '}
                  {entry.recordedAt} · {entry.recordedBy.displayName}
                </Typography>
              ))}
              {row.reversalReason ? (
                <Typography variant="body2" color="text.secondary">
                  Reversal: {row.reversalReason}
                </Typography>
              ) : null}
            </Stack>
          </CardContent>
        </Card>
      ))}
    </Stack>
  );
}
