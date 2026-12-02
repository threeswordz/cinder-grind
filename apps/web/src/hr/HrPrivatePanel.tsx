import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert, Box, Button, CircularProgress, Divider, MenuItem, Paper, Stack,
  TextField, Typography,
} from '@mui/material';
import { ApiError } from '../api/client';
import { getHrPrivateHistory, getMaskedHrPrivate, hrPrivateFields,
  revealHrPrivate, updateHrPrivate, type HrPrivateCategory } from './hr-private-api';

type Language = 'en' | 'th' | 'zh-TW';
const translations = {
  en: {
    identity: 'Protected identity', bank: 'Protected bank details', history: 'Revision history',
    missing: 'No protected details recorded.', version: 'Current version', reveal: 'Reveal version',
    hide: 'Hide private data', manage: 'Record a new protected revision',
    field: 'Field to update', secret: 'New private value', reason: 'Reason for correction',
    save: 'Save protected revision', refresh: 'Refresh metadata',
    denied: 'Protected information is unavailable or your permission has changed.',
    saved: 'Protected revision saved.', visible: 'Explicitly revealed private values. Hide them when finished.',
    privacy: 'Private values are hidden by default. A reveal is logged and checked again by the backend.',
  },
  th: {
    identity: 'ข้อมูลประจำตัวที่ปกป้อง', bank: 'ข้อมูลบัญชีธนาคารที่ปกป้อง', history: 'ประวัติการแก้ไข',
    missing: 'ยังไม่มีข้อมูลส่วนตัว', version: 'เวอร์ชันปัจจุบัน', reveal: 'เปิดดูเวอร์ชัน',
    hide: 'ซ่อนข้อมูลส่วนตัว', manage: 'บันทึกการแก้ไขข้อมูลส่วนตัว',
    field: 'ข้อมูลที่ต้องแก้ไข', secret: 'ข้อมูลส่วนตัวใหม่', reason: 'เหตุผลการแก้ไข',
    save: 'บันทึกข้อมูลส่วนตัว', refresh: 'รีเฟรชข้อมูล',
    denied: 'ไม่สามารถเข้าถึงข้อมูลส่วนตัวได้ หรือสิทธิ์ของคุณเปลี่ยนแปลง',
    saved: 'บันทึกข้อมูลส่วนตัวสำเร็จ', visible: 'ข้อมูลส่วนตัวถูกเปิดดูแล้ว กรุณาซ่อนเมื่อเสร็จ',
    privacy: 'ข้อมูลส่วนตัวจะถูกซ่อนเป็นค่าเริ่มต้น การเปิดดูจะถูกตรวจสอบและบันทึกประวัติในระบบ',
  },
  'zh-TW': {
    identity: '受保護身分資料', bank: '受保護銀行資料', history: '修訂紀錄',
    missing: '尚無私人資料', version: '目前版本', reveal: '顯示此版本',
    hide: '隱藏私人資料', manage: '新增受保護資料修訂',
    field: '修改欄位', secret: '新的私人資料', reason: '修訂原因',
    save: '儲存受保護修訂', refresh: '重新整理資訊',
    denied: '私人資料無法使用，或您的權限已變更',
    saved: '私人資料修訂已儲存', visible: '已明確顯示私人資料，完成後請隱藏',
    privacy: '私人資料預設遮蔽；每次顯示均重新檢查後端權限並記錄',
  },
} satisfies Record<Language, Record<string, string>>;

type PrivateField = (typeof hrPrivateFields)[HrPrivateCategory][number];
const fieldLabels = {
  en: {
    identityNumber: 'Identity Number', passportNumber: 'Passport Number', address: 'Address',
    contactPhone: 'Contact Phone', contactEmail: 'Contact Email', emergencyContact: 'Emergency Contact',
    dateOfBirth: 'Date Of Birth', workPermitNumber: 'Work Permit Number',
    bankName: 'Bank Name', accountNumber: 'Account Number', accountHolder: 'Account Holder',
  },
  th: {
    identityNumber: 'เลขประจำตัว', passportNumber: 'หมายเลขหนังสือเดินทาง', address: 'ที่อยู่',
    contactPhone: 'เบอร์โทรศัพท์', contactEmail: 'อีเมลติดต่อ', emergencyContact: 'ผู้ติดต่อฉุกเฉิน',
    dateOfBirth: 'วันเกิด', workPermitNumber: 'เลขที่ใบอนุญาตทำงาน',
    bankName: 'ชื่อธนาคาร', accountNumber: 'เลขบัญชี', accountHolder: 'ชื่อเจ้าของบัญชี',
  },
  'zh-TW': {
    identityNumber: '身分證號碼', passportNumber: '護照號碼', address: '地址',
    contactPhone: '聯絡電話', contactEmail: '聯絡電子郵件', emergencyContact: '緊急聯絡人',
    dateOfBirth: '出生日期', workPermitNumber: '工作許可證號碼',
    bankName: '銀行名稱', accountNumber: '銀行帳號', accountHolder: '帳戶持有人',
  },
} satisfies Record<Language, Record<PrivateField, string>>;

type HrPrivatePanelProps = {
  userId: string; companyId: string; employeeId: string; category: HrPrivateCategory;
  canManage: boolean; language: Language; revalidating: boolean;
  refreshAuthority: () => void;
};
// Scope changes remount private state even when a parent reuses this component.
export function HrPrivatePanel(props: HrPrivatePanelProps) {
  return <HrPrivatePanelScope key={JSON.stringify([props.userId, props.companyId, props.employeeId, props.category])} {...props}/>;
}
function HrPrivatePanelScope({ userId, companyId, employeeId, category, canManage, language, revalidating, refreshAuthority }: HrPrivatePanelProps) {
  const queryClient = useQueryClient();
  const key = ['hr1-a', userId, companyId, employeeId, 'masked', category];
  const historyKey = ['hr1-a', userId, companyId, employeeId, 'private-history', category];
  const [revealed, setRevealed] = useState<{ version: number; values: Record<string, string> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [field, setField] = useState<string>(hrPrivateFields[category][0]);
  const [secret, setSecret] = useState('');
  const [reason, setReason] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [notice, setNotice] = useState<'error' | 'success' | null>(null);
  const operation = useRef(0);
  // Reveals are invalidated by metadata polling; a write receipt must still
  // refresh its source. Only concealment/context teardown invalidates its UI.
  const writeOperation = useRef(0);
  // The retry identity binds the full *submitted* body, not the latest masked
  // version obtained later from a background permission/data revalidation.
  const pendingWrite = useRef<Parameters<typeof updateHrPrivate>[3] | null>(null);
  const t = translations[language];
  const labelForField = (name: PrivateField) => fieldLabels[language][name];
  const clearDraft = useCallback(() => {
    pendingWrite.current = null;
    setSecret('');
    setReason('');
    setRequestId(crypto.randomUUID());
  }, []);

  // A private reveal never enters React Query, persistent storage, audit
  // output, logs or a global event. Pending responses are discarded on hide,
  // browser-tab concealment, or a Company/employee component unmount.
  useEffect(() => {
    const hide = () => {
      if (document.visibilityState !== 'hidden') return;
      operation.current++;
      writeOperation.current++;
      setBusy(false);
      setRevealed(null);
      clearDraft();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      operation.current++;
      writeOperation.current++;
      pendingWrite.current = null;
      document.removeEventListener('visibilitychange', hide);
    };
  }, [clearDraft]);

  const masked = useQuery({
    queryKey: key, queryFn: () => getMaskedHrPrivate(companyId, employeeId, category),
    retry: false, refetchOnWindowFocus: true, refetchInterval: 15000, gcTime: 0,
  });
  const history = useQuery({
    queryKey: historyKey, queryFn: () => getHrPrivateHistory(companyId, employeeId, category),
    retry: false, refetchOnWindowFocus: true, refetchInterval: 15000, gcTime: 0,
  });
  // Revalidating permissions/source metadata invalidates any earlier reveal,
  // including a revocation that arrives while the same employee is selected.
  useEffect(() => {
    if (masked.isFetching || history.isFetching || masked.isError || history.isError) {
      operation.current++;
      setBusy(false);
      setRevealed(null);
    }
  }, [masked.isFetching, history.isFetching, masked.isError, history.isError]);

  useEffect(() => {
    if (!revalidating) return;
    operation.current++;
    setBusy(false);
    setRevealed(null);
  }, [revalidating]);

  // A failed authority recheck or loss of manage entitlement invalidates the
  // pending private draft. Ordinary successful polling still preserves exact
  // retry identity. No stale private value may reappear after reauthorization.
  useEffect(() => {
    if (canManage && !masked.isError && !history.isError) return;
    writeOperation.current++;
    clearDraft();
  }, [canManage, masked.isError, history.isError, clearDraft]);

  // Cancellation of a pending reveal must release its busy flag as well:
  // its obsolete finally block deliberately cannot modify newer state.
  const hide = () => { operation.current++; setRevealed(null); setBusy(false); };
  const handleFailure = (error: unknown) => {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      hide();
      clearDraft();
      refreshAuthority();
    }
    setNotice('error');
  };

  const reveal = async (version: number) => {
    hide();
    setNotice(null);
    const turn = ++operation.current;
    setBusy(true);
    try {
      const opened = await revealHrPrivate(companyId, employeeId, category, version);
      if (turn === operation.current && opened.version === version) {
        setRevealed(opened);
      }
    } catch (error) {
      if (turn === operation.current) handleFailure(error);
    } finally {
      if (turn === operation.current) setBusy(false);
    }
  };
  const edit = (nextField: string, nextSecret: string, nextReason: string) => {
    if (saving) return;
    setField(nextField); setSecret(nextSecret); setReason(nextReason);
    pendingWrite.current = null;
    setRequestId(crypto.randomUUID());
    setNotice(null);
    hide();
  };
  const save = async () => {
    if (!canManage || busy || saving || !masked.isSuccess || masked.isFetching || !secret.trim() || !reason.trim()) return;
    if (!(hrPrivateFields[category] as readonly string[]).includes(field)) return;
    // A POST may commit even when its response is lost. Retain exactly the
    // original request body (including expectedVersion) until confirmed or an
    // explicit edit; background refresh must not mutate the replay fingerprint.
    const submitted = pendingWrite.current ?? {
      requestId, expectedVersion: masked.data.version,
      values: { [field]: secret.trim() }, reason: reason.trim(),
    };
    pendingWrite.current = submitted;
    hide(); setBusy(true); setSaving(true); setNotice(null);
    const turn = ++writeOperation.current;
    try {
      await updateHrPrivate(companyId, employeeId, category, submitted);
      if (turn === writeOperation.current) {
        clearDraft();
        setNotice('success');
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: historyKey }),
      ]);
    } catch (error) {
      // An uncertain write keeps its exact body. A definitive access denial
      // clears the private draft and asks the workspace to recheck authority.
      if (turn === writeOperation.current) handleFailure(error);
    } finally {
      setSaving(false);
      if (turn === writeOperation.current) setBusy(false);
    }
  };

  const fields = hrPrivateFields[category];
  // Keep the edit and retry key mounted across routine polling, while hiding
  // private values and withholding actions until authority is revalidated.
  const metadataUnavailable = revalidating || !masked.isSuccess || masked.isFetching ||
    history.isFetching || !history.isSuccess;
  return <Paper variant="outlined" sx={{ p: 2 }}>
    <Stack spacing={2}>
      <Typography variant="h6">{t[category]}</Typography>
      <Alert severity="info">{t.privacy}</Alert>
      {metadataUnavailable ? (masked.isError || history.isError ?
        <Alert severity="warning">{t.denied}</Alert> : <CircularProgress size={22}/>) : <>
        <Stack direction="row" alignItems="center" gap={1}>
          <Typography>{t.version}: {masked.data.version}</Typography>
          <Button onClick={() => {
            hide();
            void Promise.all([masked.refetch(), history.refetch()]);
          }} disabled={busy || saving}>{t.refresh}</Button>
          {revealed && <Button color="warning" onClick={hide}>{t.hide}</Button>}
        </Stack>
        {masked.data.version === 0 ? <Typography>{t.missing}</Typography> :
          <Box>
            {fields.filter(name => Object.hasOwn(masked.data.values, name)).map(name =>
              <Typography key={name}>{labelForField(name)}: {'••••'}</Typography>)}
          </Box>}
        <Typography variant="subtitle2">{t.history}</Typography>
        {history.data.map(item => <Stack key={item.id} direction="row" alignItems="center" gap={1}>
          <Typography sx={{ flexGrow: 1 }}>#{item.version} — {item.createdAt.slice(0, 10)}</Typography>
          <Button size="small" disabled={busy || saving} onClick={() => void reveal(item.version)}>{t.reveal}</Button>
        </Stack>)}
        {revealed && <Alert severity="warning">
          <Typography>{t.visible}</Typography>
          {fields.filter(name => Object.hasOwn(revealed.values, name)).map(name =>
            <Typography key={name}>{labelForField(name)}: {revealed.values[name]}</Typography>)}
        </Alert>}
      </>}
      {notice === 'error' && <Alert severity="warning">{t.denied}</Alert>}
      {notice === 'success' && <Alert severity="success">{t.saved}</Alert>}
      {canManage && !metadataUnavailable && <>
        <Divider />
        <Typography variant="subtitle1">{t.manage}</Typography>
        <TextField select size="small" label={t.field} value={field} disabled={saving}
          onChange={event => edit(event.target.value, secret, reason)}>
          {fields.map(name => <MenuItem key={name} value={name}>{labelForField(name)}</MenuItem>)}
        </TextField>
        <TextField size="small" label={t.secret} type="password" value={secret} disabled={saving}
          autoComplete="off" inputProps={{ maxLength: 1000 }}
          onChange={event => edit(field, event.target.value, reason)} />
        <TextField size="small" label={t.reason} value={reason} disabled={saving} inputProps={{ maxLength: 1000 }}
          onChange={event => edit(field, secret, event.target.value)} />
        <Button variant="contained" disabled={busy || saving || !secret.trim() || !reason.trim()}
          onClick={() => void save()}>{t.save}</Button>
      </>}
    </Stack>
  </Paper>;
}
