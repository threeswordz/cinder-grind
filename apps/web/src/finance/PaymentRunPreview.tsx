import { useState } from 'react';
import { Alert, Button, Card, CardContent, MenuItem, Stack, TextField, Typography } from '@mui/material';
import { formatRunSatang, paymentRunEligible, paymentRunRevision, preparePaymentRun, type RunPayment, type RunSelection } from './payment-run-preview';

export function PaymentRunPreview({projectId, rows, fresh, onReview}: {projectId: string; rows: readonly RunPayment[]; fresh: boolean; onReview: (id: string) => void}) {
  const [selection, setSelection] = useState<RunSelection[]>([]);
  const [candidate, setCandidate] = useState('');
  const preview = preparePaymentRun(projectId, rows, selection);
  const usable = fresh && preview.status === 'PREVIEW_ONLY';
  const choices = rows.filter(row => paymentRunEligible(row, projectId) && !selection.some(pin => pin.id === row.id));
  const current = choices.find(row => row.id === candidate);
  return (
    <Card variant="outlined"><CardContent><Stack spacing={2}>
      <Typography variant="h6">Payment run preparation</Typography>
      <Alert severity="info">Read-only working selection of outbound THB Payments. Not a saved run, payment authorization or bank instruction. Review and submit or approve each Payment through its existing workflow.</Alert>
      {!fresh ? <Alert severity="warning">Refresh required before reviewing this selection.</Alert> : preview.status === 'HOLD' ? <Alert severity="warning">Selection changed or is outside scope. Clear and select again.</Alert> : null}
      <TextField select label="Payment run candidate" value={current?.id ?? ''} disabled={!usable} onChange={event => setCandidate(event.target.value)}>
        <MenuItem value="">Select Payment</MenuItem>
        {choices.map(row => <MenuItem key={row.id} value={row.id}>{row.paymentNumber} · {row.state} · THB {row.amount}</MenuItem>)}
      </TextField>
      <Stack direction="row" spacing={1}>
        <Button variant="outlined" disabled={!usable || !current} onClick={() => { if (usable && current) { setSelection(previous => previous.some(pin => pin.id === current.id) ? previous : [...previous, {id: current.id, revision: paymentRunRevision(current)}]); setCandidate(''); } }}>Add to preview</Button>
        <Button disabled={!selection.length} onClick={() => {setSelection([]); setCandidate('');}}>Clear selection</Button>
      </Stack>
      {usable ? <>
        <Typography>Draft: {preview.draftCount} · THB {formatRunSatang(preview.draftSatang)}</Typography>
        <Typography>Submitted: {preview.submittedCount} · THB {formatRunSatang(preview.submittedSatang)}</Typography>
        {preview.rows.map(row => <Stack key={row.id} direction="row" spacing={1} alignItems="center">
          <Typography variant="body2">{row.paymentNumber} · {row.state} · THB {row.amount}</Typography>
          <Button size="small" onClick={() => onReview(row.id)}>Review Payment</Button>
          <Button size="small" onClick={() => setSelection(previous => previous.filter(pin => pin.id !== row.id))}>Remove</Button>
        </Stack>)}
      </> : null}
    </Stack></CardContent></Card>
  );
}
