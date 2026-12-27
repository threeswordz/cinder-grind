import { useContext, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert, Button, Card, CardContent, Checkbox, Chip, FormControlLabel, MenuItem, Stack, TextField, Typography,
} from '@mui/material';

import { documentsApi } from '../api/documents';
import { siteChangesApi } from '../api/site-changes';
import { MonetaryLocaleContext } from '../role-ui/monetary-presentation';
import {
  emptySiteChange, joinSiteChangePages, siteChangeBody, siteChangeForm, siteChangeStatus, siteChangeText, type SiteChange, type SiteChangeForm,
} from './site-change-policy';

const key = ['site-changes'];

async function saveDocument(projectId: string, documentId: string, fileName: string) {
  const result = await documentsApi.downloadProjectDocument(projectId, documentId);
  const url = URL.createObjectURL(result.blob);
  try {
    const anchor = window.document.createElement('a');
    anchor.href = url;
    anchor.download = result.fileName ?? fileName;
    anchor.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** PM13. With a Project: its requests and form. Without: only what waits for this person. */
export function SiteChangesPanel({ projectId }: { projectId?: string }) {
  const locale = useContext(MonetaryLocaleContext);
  const t = siteChangeText(locale);
  const [editing, setEditing] = useState<SiteChange | 'new' | null>(null);
  const list = useInfiniteQuery({
    queryKey: [...key, projectId ?? 'waiting'],
    queryFn: ({ pageParam }) => siteChangesApi.list(projectId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.data.next,
  });
  const data = list.data?.pages[0]?.data;
  const requests = joinSiteChangePages((list.data?.pages ?? []).map((page) => page.data));
  if (!projectId && !list.isError && !requests.length) return null;
  return (
    <Stack spacing={2} lang={locale} data-testid={projectId ? 'site-changes' : 'site-changes-waiting'}>
      <Typography variant="h6">{projectId ? t.title : t.waiting}</Typography>
      {projectId ? <Typography variant="body2" color="text.secondary">{t.intro}</Typography> : null}
      {list.isError ? <Alert severity="error">{t.loadError}</Alert> : null}
      {!projectId && data?.truncated ? <Alert severity="warning">{t.truncated}</Alert> : null}
      {data && projectId && !requests.length ? <Typography>{t.none}</Typography> : null}
      {data?.canSubmit && projectId && editing === null
        ? <Button sx={{ alignSelf: 'flex-start' }} variant="outlined" onClick={() => setEditing('new')}>{t.add}</Button> : null}
      {projectId && editing === 'new' ? <ChangeForm projectId={projectId} onClose={() => setEditing(null)} /> : null}
      {requests.map((row) => editing !== null && editing !== 'new' && editing.id === row.id
        ? <ChangeForm key={row.id} projectId={row.project.id} request={editing} onClose={() => setEditing(null)} />
        : <ChangeCard key={row.id} row={row} showProject={!projectId} onRevise={() => setEditing(row)} />)}
      {list.hasNextPage ? <Button sx={{ alignSelf: 'flex-start' }} disabled={list.isFetching} onClick={() => list.fetchNextPage()}>{t.more}</Button> : null}
    </Stack>
  );
}

function ChangeCard({ row, showProject, onRevise }: { row: SiteChange; showProject: boolean; onRevise: () => void }) {
  const locale = useContext(MonetaryLocaleContext);
  const t = siteChangeText(locale);
  const queryClient = useQueryClient();
  const [note, setNote] = useState('');
  const act = useMutation({
    mutationFn: (action: 'APPROVE' | 'RETURN' | 'WITHDRAW') => action === 'WITHDRAW'
      ? siteChangesApi.withdraw(row.id, row.latestEventId, note.trim())
      : siteChangesApi.decide(row.id, row.latestEventId, action, note),
    onSuccess: () => setNote(''),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const download = useMutation({
    mutationFn: (file: { id: string; name: string }) => saveDocument(row.project.id, file.id, file.name),
  });
  const { content } = row;
  const when = (value: string) => new Date(value).toLocaleString(locale, { timeZone: 'Asia/Bangkok' });
  const needsNote = act.isPending || !note.trim();
  return (
    <Card variant="outlined"><CardContent><Stack spacing={1}>
      {showProject ? <Typography variant="body2" color="text.secondary">{row.project.projectCode} · {row.project.projectName}</Typography> : null}
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" alignItems="center">
        <Typography fontWeight={600}>{content.title}</Typography>
        <Chip size="small" label={t[content.kind]} />
        <Chip size="small" color={row.status === 'APPROVED' ? 'success' : row.status === 'RETURNED' ? 'warning' : 'default'}
          label={siteChangeStatus(row, locale)} />
        <Chip size="small" variant="outlined" label={t.version + ' ' + row.version} />
      </Stack>
      <Typography variant="body2">{t.reason}: {content.reason}</Typography>
      {(['before', 'after'] as const).map((side) => (
        <Typography key={side} variant="body2">
          {t[side]}: {content[side].specification}
          {content[side].quantity !== null ? ' · ' + content[side].quantity + ' ' + content.unit + ' × THB ' + content[side].unitPrice : ''}
        </Typography>
      ))}
      <Typography variant="body2" fontWeight={600}>{t.cost}: {content.costDifference}</Typography>
      <Typography variant="body2">{t.days}: {content.scheduleImpactDays} · {content.scheduleImpact}</Typography>
      {content.scopeChange ? <Typography variant="body2">• {t.scope}</Typography> : null}
      {content.exceedsPlan ? <Typography variant="body2">• {t.excess}</Typography> : null}
      {content.projectVariation ? <Typography variant="body2">• {t.variation}</Typography> : null}
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
        {row.files.map((file) => <Button key={file.id} size="small" disabled={download.isPending}
          onClick={() => download.mutate({ id: file.id, name: file.fileName })}>{file.fileName}</Button>)}
      </Stack>
      {row.status === 'APPROVED' && content.exceedsPlan ? <Alert severity="info">{t.nextExcess}</Alert> : null}
      {row.status === 'APPROVED' && content.projectVariation ? <Alert severity="info">{t.nextVariation}</Alert> : null}
      {row.versions.map((version) => (
        <Stack key={version.version}>
          <Typography variant="caption">
            {when(version.at)} · {t.submittedBy} · {t.version} {version.version} · {version.by}
            {version.version < row.version ? ' · ' + version.content.title + ' · ' + t.cost + ' ' + version.content.costDifference : ''}
          </Typography>
          {row.decisions.filter((entry) => entry.version === version.version).map((entry) => (
            <Typography key={entry.at + entry.stage} variant="caption">
              {when(entry.at)} · {t[entry.stage]} · {entry.decision === 'APPROVE' ? t.approvedBy : t.returnedBy} · {entry.by}{entry.note ? ' · ' + entry.note : ''}
            </Typography>
          ))}
        </Stack>
      ))}
      {download.error ? <Alert severity="error">{download.error.message}</Alert> : null}
      {act.error ? <Alert severity="error">{act.error.message}</Alert> : null}
      {row.canDecide || row.canWithdraw ? (
        <TextField size="small" label={t.note} helperText={t.noteHelp} value={note} disabled={act.isPending}
          slotProps={{ htmlInput: { maxLength: 1000 } }} onChange={(e) => setNote(e.target.value)} />
      ) : null}
      <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
        {row.canDecide ? <Button variant="contained" disabled={act.isPending} onClick={() => act.mutate('APPROVE')}>{t.approve}</Button> : null}
        {row.canDecide ? <Button variant="outlined" disabled={needsNote} onClick={() => act.mutate('RETURN')}>{t.return}</Button> : null}
        {row.canRevise ? <Button variant="outlined" disabled={act.isPending} onClick={onRevise}>{t.revise}</Button> : null}
        {row.canWithdraw ? <Button color="error" disabled={needsNote} onClick={() => act.mutate('WITHDRAW')}>{t.withdraw}</Button> : null}
      </Stack>
    </Stack></CardContent></Card>
  );
}

function ChangeForm({ projectId, request, onClose }: { projectId: string; request?: SiteChange; onClose: () => void }) {
  const t = siteChangeText(useContext(MonetaryLocaleContext));
  const queryClient = useQueryClient();
  const [form, setForm] = useState<SiteChangeForm>(() => request ? siteChangeForm(request) : emptySiteChange);
  // One number per opened form: sending again after a lost reply cannot create a second request.
  const [requestId] = useState(() => crypto.randomUUID());
  const documents = useQuery({
    queryKey: ['documents', projectId, 'site-change-choices'], queryFn: () => documentsApi.projectDocuments(projectId),
  });
  const choices = (documents.data?.data ?? []).filter((row) => row.isActive && row.checksum);
  const body = siteChangeBody({ ...form, documentIds: form.documentIds.filter((id) => choices.some((row) => row.id === id)) });
  const save = useMutation({
    mutationFn: (change: NonNullable<typeof body>) => request
      ? siteChangesApi.revise(request.id, request.latestEventId, change)
      : siteChangesApi.submit(projectId, requestId, change),
    onSuccess: onClose,
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
  const set = (values: Partial<SiteChangeForm>) => setForm((current) => ({ ...current, ...values }));
  const priced = form.kind === 'MATERIAL' || [form.oldQuantity, form.oldPrice, form.newQuantity, form.newPrice].some((value) => value.trim());
  const field = (name: 'title' | 'reason' | 'unit' | 'costDifference' | 'scheduleImpactDays' | 'scheduleImpact', label: string, max: number, extra: object = {}) => (
    <TextField fullWidth label={label} value={form[name]} slotProps={{ htmlInput: { maxLength: max } }}
      onChange={(e) => set({ [name]: e.target.value })} {...extra} />
  );
  return (
    <Card variant="outlined"><CardContent><Stack spacing={2}>
      <Typography fontWeight={600}>{request ? t.revise : t.add}</Typography>
      <TextField select label={t.kind} value={form.kind} onChange={(e) => set({ kind: e.target.value as SiteChangeForm['kind'] })}>
        <MenuItem value="MATERIAL">{t.MATERIAL}</MenuItem>
        <MenuItem value="WORK_METHOD">{t.WORK_METHOD}</MenuItem>
      </TextField>
      {field('title', t.name, 200)}
      {field('reason', t.reason, 2000, { multiline: true })}
      {([['before', 'oldSpecification', 'oldQuantity', 'oldPrice'], ['after', 'newSpecification', 'newQuantity', 'newPrice']] as const)
        .map(([side, specification, quantity, price]) => (
          <Stack key={side} spacing={1}>
            <Typography variant="subtitle2">{t[side]}</Typography>
            <TextField multiline label={t[side] + ': ' + t.specification} value={form[specification]}
              slotProps={{ htmlInput: { maxLength: 2000 } }} onChange={(e) => set({ [specification]: e.target.value })} />
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <TextField fullWidth label={t[side] + ': ' + t.quantity} value={form[quantity]}
                slotProps={{ htmlInput: { inputMode: 'decimal' } }} onChange={(e) => set({ [quantity]: e.target.value })} />
              <TextField fullWidth label={t[side] + ': ' + t.price} value={form[price]}
                slotProps={{ htmlInput: { inputMode: 'decimal' } }} onChange={(e) => set({ [price]: e.target.value })} />
            </Stack>
          </Stack>
        ))}
      {priced ? <>{field('unit', t.unit, 30)}<Typography variant="body2" color="text.secondary">{t.costAuto}</Typography></>
        : field('costDifference', t.cost, 20, { helperText: t.costHelp })}
      {(['scopeChange', 'safetyImpact', 'exceedsPlan', 'projectVariation'] as const).map((name) => (
        <FormControlLabel key={name} label={name === 'scopeChange' ? t.scope : name === 'safetyImpact' ? t.safety : name === 'exceedsPlan' ? t.excess : t.variation}
          control={<Checkbox checked={form[name]} onChange={(e) => set({ [name]: e.target.checked })} />} />
      ))}
      {field('scheduleImpactDays', t.days, 5)}
      {field('scheduleImpact', t.schedule, 1000, { multiline: true })}
      {documents.isError ? <Alert severity="error">{t.loadError}</Alert> : null}
      <TextField select label={t.documents} helperText={t.documentsHelp}
        value={form.documentIds.filter((id) => choices.some((row) => row.id === id))}
        slotProps={{ select: { multiple: true } }}
        onChange={(e) => set({ documentIds: e.target.value as unknown as string[] })}>
        {choices.map((row) => <MenuItem key={row.id} value={row.id}>{row.fileName}</MenuItem>)}
      </TextField>
      {form.safetyImpact ? <Alert severity="warning">{t.safetyBlocked}</Alert> : null}
      {save.error ? <Alert severity="error">{save.error.message}</Alert> : null}
      <Stack direction="row" spacing={1}>
        <Button variant="contained" disabled={!body || save.isPending} onClick={() => body && save.mutate(body)}>{t.submit}</Button>
        <Button disabled={save.isPending} onClick={onClose}>{t.cancel}</Button>
      </Stack>
    </Stack></CardContent></Card>
  );
}
