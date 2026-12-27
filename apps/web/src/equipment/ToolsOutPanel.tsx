import { Alert, Button, Card, CardContent, MenuItem, Stack, Table, TableBody, TableCell,
  TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { equipmentApi, type EquipmentOpenLoan } from '../api/equipment';
import { dueLabel, pageCount } from './tools-out';

const wide = { display: { xs: 'none', sm: 'table-cell' } };
const showEmpty = { select: { displayEmpty: true }, inputLabel: { shrink: true } };

/** Every tool not yet returned, across the sites this person may see. Read only. */
export function ToolsOutPanel({ onOpen }: { onOpen: (loan: EquipmentOpenLoan) => void }) {
  const [projectId, setProjectId] = useState('');
  const [state, setState] = useState('');
  const [page, setPage] = useState(1);
  const projects = useQuery({ queryKey: ['equipment-custody', 'projects'], queryFn: equipmentApi.custodyProjects });
  const open = useQuery({
    queryKey: ['equipment-custody', 'open', projectId, state, page],
    queryFn: () => equipmentApi.custodyOpen({ projectId, state, page }),
  });
  // After an error, show nothing rather than names from an earlier answer.
  const result = open.isSuccess ? open.data.data : null;
  const pages = result ? pageCount(result.matching, result.pageSize) : 1;
  useEffect(() => { if (result && page > pages) setPage(pages); }, [result, page, pages]);

  return <Card variant="outlined"><CardContent><Stack spacing={2}>
    <Typography variant="subtitle1">Tools not yet returned</Typography>
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
      <TextField select label="Site" slotProps={showEmpty} value={projectId} sx={{ minWidth: 220 }}
        onChange={(event) => { setProjectId(event.target.value); setPage(1); }}>
        <MenuItem value="">All my sites</MenuItem>
        {(projects.isSuccess ? projects.data.data : []).map((project) =>
          <MenuItem key={project.id} value={project.id}>{project.projectCode} — {project.projectName}</MenuItem>)}
      </TextField>
      <TextField select label="Show" slotProps={showEmpty} value={state} sx={{ minWidth: 160 }}
        onChange={(event) => { setState(event.target.value); setPage(1); }}>
        <MenuItem value="">All</MenuItem>
        <MenuItem value="OVERDUE">Late</MenuItem>
        <MenuItem value="DUE_TODAY">Due today</MenuItem>
      </TextField>
    </Stack>
    {open.isPending ? <Typography role="status">Loading…</Typography> : null}
    {open.isError ? <Alert severity="error">
      {open.error instanceof Error ? open.error.message : 'The list could not be loaded.'}
    </Alert> : null}
    {result ? <>
      <Alert severity={result.totals.overdue ? 'warning' : 'info'}>
        {result.totals.overdue} late, {result.totals.dueToday} due today, {result.totals.open} out in total
        {' '}(Thailand date {result.asOfThailandDate}).
      </Alert>
      {result.loans.length ? <TableContainer><Table size="small" aria-label="Tools not yet returned">
        <TableHead><TableRow>
          <TableCell>Return</TableCell><TableCell>Tool and site</TableCell><TableCell>Held by</TableCell>
          <TableCell sx={wide}>Issued</TableCell>
        </TableRow></TableHead>
        <TableBody>{result.loans.map((loan) => <TableRow key={loan.id}>
          <TableCell sx={{ whiteSpace: 'nowrap', color: loan.daysOverdue ? 'error.main' : undefined }}>
            {dueLabel(loan, result.asOfThailandDate)}
          </TableCell>
          <TableCell>
            <Button size="small" sx={{ textAlign: 'left', textTransform: 'none', p: 0 }} onClick={() => onOpen(loan)}>
              {loan.equipmentCode} · {loan.equipmentName}
            </Button>
            <Typography variant="body2">{loan.projectCode} · {loan.siteLabel}</Typography>
          </TableCell>
          <TableCell>{loan.borrowerName}</TableCell>
          <TableCell sx={{ ...wide, whiteSpace: 'nowrap' }}>{loan.issuedOn.slice(0, 10)}</TableCell>
        </TableRow>)}</TableBody>
      </Table></TableContainer> : <Typography variant="body2">No tools to show.</Typography>}
      {pages > 1 ? <Stack direction="row" spacing={1} alignItems="center">
        <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
        <Typography variant="body2">Page {page} of {pages}</Typography>
        <Button disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
      </Stack> : null}
    </> : null}
  </Stack></CardContent></Card>;
}
