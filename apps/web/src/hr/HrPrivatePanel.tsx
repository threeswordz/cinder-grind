import {createHrRevealRequest} from './hr-reveal-request';
import { useCallback, useLayoutEffect, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert, Box, Button, CircularProgress, Divider, MenuItem, Paper, Stack,
  TextField, Typography,
} from '@mui/material';
import { ApiError } from '../api/client';
import { getHrPrivateHistory, getMaskedHrPrivate, hrPrivateFields,
  revealHrPrivate, revealHrPrivateReason, updateHrPrivate, type HrPrivateCategory } from './hr-private-api';
import { privateMetadataConsistent, privateWriteOutcome } from './hr-private-lifecycle';

type Language = 'en' | 'th' | 'zh-TW';
const translations = {
  en: {
    identity: 'Protected identity', bank: 'Protected bank details', history: 'Revision history',
    missing: 'No protected details recorded.', version: 'Current version', reveal: 'Reveal version',
    hide: 'Hide private data', manage: 'Record a new protected revision',
    field: 'Field to update', secret: 'New private value', reason: 'Reason for correction',
    save: 'Save protected revision', refresh: 'Refresh metadata', retry:'Retry exact private revision', discard:'Discard and refresh', uncertain:'Outcome uncertain. Retry the same revision or discard and reconcile.', rejected:'Revision rejected. Refresh before starting again.', reasonReveal:'Reveal correction reason', mismatch:'Private revision metadata is inconsistent. Refresh before continuing.',
    denied: 'Protected information is unavailable or your permission has changed.',
    saved: 'Protected revision saved.', visible: 'Explicitly revealed private values. Hide them when finished.',
    privacy: 'Private values are hidden by default. A reveal is logged and checked again by the backend.',
  },
  th: {
    identity: 'ข้อมูลประจำตัวที่ปกป้อง', bank: 'ข้อมูลบัญชีธนาคารที่ปกป้อง', history: 'ประวัติการแก้ไข',
    missing: 'ยังไม่มีข้อมูลส่วนตัว', version: 'เวอร์ชันปัจจุบัน', reveal: 'เปิดดูเวอร์ชัน',
    hide: 'ซ่อนข้อมูลส่วนตัว', manage: 'บันทึกการแก้ไขข้อมูลส่วนตัว',
    field: 'ข้อมูลที่ต้องแก้ไข', secret: 'ข้อมูลส่วนตัวใหม่', reason: 'เหตุผลการแก้ไข',
    save: 'บันทึกข้อมูลส่วนตัว', refresh: 'รีเฟรชข้อมูล', retry:'ลองส่งข้อมูลเดิมอีกครั้ง', discard:'ทิ้งและรีเฟรช', uncertain:'ยังไม่ทราบผล กรุณาส่งข้อมูลเดิมหรือตรวจสอบก่อนเริ่มใหม่', rejected:'ข้อมูลถูกปฏิเสธ กรุณารีเฟรช', reasonReveal:'เปิดดูเหตุผลการแก้ไข', mismatch:'ข้อมูลเวอร์ชันไม่สอดคล้องกัน กรุณารีเฟรช',
    denied: 'ไม่สามารถเข้าถึงข้อมูลส่วนตัวได้ หรือสิทธิ์ของคุณเปลี่ยนแปลง',
    saved: 'บันทึกข้อมูลส่วนตัวสำเร็จ', visible: 'ข้อมูลส่วนตัวถูกเปิดดูแล้ว กรุณาซ่อนเมื่อเสร็จ',
    privacy: 'ข้อมูลส่วนตัวจะถูกซ่อนเป็นค่าเริ่มต้น การเปิดดูจะถูกตรวจสอบและบันทึกประวัติในระบบ',
  },
  'zh-TW': {
    identity: '受保護身分資料', bank: '受保護銀行資料', history: '修訂紀錄',
    missing: '尚無私人資料', version: '目前版本', reveal: '顯示此版本',
    hide: '隱藏私人資料', manage: '新增受保護資料修訂',
    field: '修改欄位', secret: '新的私人資料', reason: '修訂原因',
    save: '儲存受保護修訂', refresh: '重新整理資訊', retry:'重試相同修訂', discard:'捨棄並重新整理', uncertain:'結果未確認。重試相同修訂或捨棄並核對。', rejected:'修訂遭拒，請重新整理。', reasonReveal:'顯示修訂原因', mismatch:'私人修訂版本不一致，請重新整理。',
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
  canManage: boolean; canRevealReason?: boolean; language: Language; revalidating: boolean;
  refreshAuthority: () => void;
};
// Scope changes remount private state even when a parent reuses this component.
export function HrPrivatePanel(props: HrPrivatePanelProps) {
  return <HrPrivatePanelScope key={JSON.stringify([props.userId, props.companyId, props.employeeId, props.category])} {...props}/>;
}
function HrPrivatePanelScope({ userId, companyId, employeeId, category, canManage, canRevealReason=false, language, revalidating, refreshAuthority }: HrPrivatePanelProps) {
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
  const [notice, setNotice] = useState<'error' | 'success' | 'uncertain' | 'rejected' | null>(null);
  const [openedReason,setOpenedReason]=useState<{version:number;reason:string}|null>(null);
  const [pending,setPending]=useState(false);
  const writeSending=useRef(false);
  const [revealRequest]=useState(createHrRevealRequest);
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
    setPending(false);
    setSecret('');
    setReason('');
    setRequestId(crypto.randomUUID());
  }, []);

  // A private reveal never enters React Query, persistent storage, audit
  // output, logs or a global event. Pending responses are discarded on hide,
  // browser-tab concealment, or a Company/employee component unmount.
  useLayoutEffect(() => {
    const hide = () => {
      if (document.visibilityState !== 'hidden') return;
      revealRequest.invalidate();
      writeOperation.current++;
      setBusy(false);
      setRevealed(null);
      setOpenedReason(null);
      if(pendingWrite.current)setNotice('uncertain');
      clearDraft();
    };
    document.addEventListener('visibilitychange', hide);
    return () => {
      revealRequest.invalidate();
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
  useLayoutEffect(() => {
    if (masked.isFetching || history.isFetching || masked.isError || history.isError) {
      revealRequest.invalidate();
      setBusy(false);
      setRevealed(null);
      setOpenedReason(null);
    }
  }, [masked.isFetching, history.isFetching, masked.isError, history.isError]);

  useLayoutEffect(() => {
    if (!revalidating) return;
    revealRequest.invalidate();
    setBusy(false);
    setRevealed(null);
    setOpenedReason(null);
  }, [revalidating]);
  useLayoutEffect(()=>{revealRequest.invalidate();setBusy(false);setOpenedReason(null);setRevealed(null);},[canRevealReason]);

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
  const hide = () => { revealRequest.invalidate(); setRevealed(null); setOpenedReason(null); setBusy(false); };
  const handleFailure = (error: unknown) => {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
      hide();
      clearDraft();
      refreshAuthority();
    }
    setNotice('error');
  };

  const reveal = async (version: number) => {
    if(metadataUnavailable||busy||saving||document.visibilityState!=='visible')return;
    hide();
    setNotice(null);
    const turn = revealRequest.begin();
    setBusy(true);
    try {
      const opened = await revealHrPrivate(companyId, employeeId, category, version,turn);
      if (revealRequest.accepts(turn) && document.visibilityState==='visible' && opened.version === version) {
        setRevealed(opened);
      }
    } catch (error) {
      if (revealRequest.accepts(turn)) handleFailure(error);
    } finally {
      if (revealRequest.accepts(turn)) {revealRequest.finish(turn);setBusy(false);}
    }
  };
  const revealReason=async(version:number)=>{
    if(!canRevealReason||metadataUnavailable||busy||saving||document.visibilityState!=='visible')return;
    hide();setNotice(null);const turn=revealRequest.begin();setBusy(true);
    try{const value=await revealHrPrivateReason(companyId,employeeId,category,version,turn);if(revealRequest.accepts(turn)&&document.visibilityState==='visible')setOpenedReason({version,reason:value});}
    catch(error){if(revealRequest.accepts(turn))handleFailure(error);}
    finally{if(revealRequest.accepts(turn)){revealRequest.finish(turn);setBusy(false);}}
  };
  const edit = (nextField: string, nextSecret: string, nextReason: string) => {
    if (saving||pendingWrite.current||metadataUnavailable||writeSending.current) return;
    setField(nextField); setSecret(nextSecret); setReason(nextReason);
    pendingWrite.current = null;
    setRequestId(crypto.randomUUID());
    setNotice(null);
    hide();
  };
  const save = async () => {
    if (!canManage || busy || saving || writeSending.current || metadataUnavailable || !masked.isSuccess || !secret.trim() || !reason.trim()) return;
    if (!(hrPrivateFields[category] as readonly string[]).includes(field)) return;
    // A POST may commit even when its response is lost. Retain exactly the
    // original request body (including expectedVersion) until confirmed or an
    // explicit edit; background refresh must not mutate the replay fingerprint.
    const submitted = pendingWrite.current ?? {
      requestId, expectedVersion: masked.data.version,
      values: { [field]: secret.trim() }, reason: reason.trim(),
    };
    pendingWrite.current = submitted;setPending(true);writeSending.current=true;
    hide(); setBusy(true); setSaving(true); setNotice(null);
    const turn = ++writeOperation.current;
    try {
      await updateHrPrivate(companyId, employeeId, category, submitted);
      if (turn === writeOperation.current) {
        clearDraft();
        setNotice('success');
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: key }),
          queryClient.invalidateQueries({ queryKey: historyKey }),
        ]);
      }
    } catch (error) {
      // An uncertain write keeps its exact body. A definitive access denial
      // clears the private draft and asks the workspace to recheck authority.
      if(turn===writeOperation.current){
        const outcome=privateWriteOutcome(error instanceof ApiError?error.status:undefined);
        if(outcome==='UNCERTAIN')setNotice('uncertain');
        else {clearDraft();setNotice(outcome==='DENIED'?'error':'rejected');refreshAuthority();}
      }
    } finally {
      writeSending.current=false;setSaving(false);
      if (turn === writeOperation.current) setBusy(false);
    }
  };

  const fields = hrPrivateFields[category];
  // Keep the edit and retry key mounted across routine polling, while hiding
  // private values and withholding actions until authority is revalidated.
  const mismatch=masked.isSuccess&&history.isSuccess&&!privateMetadataConsistent(masked.data.version,history.data);
  const metadataUnavailable = revalidating || !masked.isSuccess || masked.isFetching ||
    history.isFetching || !history.isSuccess || mismatch;
  useLayoutEffect(()=>{if(mismatch){revealRequest.invalidate();setRevealed(null);setOpenedReason(null);setBusy(false);}},[mismatch]);
  return <Paper variant="outlined" sx={{ p: 2 }}>
    <Stack spacing={2}>
      <Typography variant="h6">{t[category]}</Typography>
      <Alert severity="info">{t.privacy}</Alert>
      {mismatch&&<Stack direction="row" alignItems="center" gap={1}><Alert severity="warning">{t.mismatch}</Alert><Button onClick={()=>void Promise.all([masked.refetch(),history.refetch()])}>{t.refresh}</Button></Stack>}
      {metadataUnavailable ? (masked.isError || history.isError ?
        <Alert severity="warning">{t.denied}</Alert> : <CircularProgress size={22}/>) : <>
        <Stack direction="row" alignItems="center" gap={1}>
          <Typography>{t.version}: {masked.data.version}</Typography>
          <Button onClick={() => {
            hide();
            void Promise.all([masked.refetch(), history.refetch()]);
          }} disabled={busy || saving}>{t.refresh}</Button>
          {(revealed||openedReason) && <Button color="warning" onClick={hide}>{t.hide}</Button>}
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
          {canRevealReason&&<Button size="small" disabled={busy||saving} onClick={()=>void revealReason(item.version)}>{t.reasonReveal}</Button>}
        </Stack>)}
        {openedReason&&canRevealReason&&<Alert severity="warning"><Typography>#{openedReason.version} — {t.reasonReveal}</Typography><Typography>{openedReason.reason}</Typography></Alert>}
        {revealed && <Alert severity="warning">
          <Typography>{t.visible}</Typography>
          {fields.filter(name => Object.hasOwn(revealed.values, name)).map(name =>
            <Typography key={name}>{labelForField(name)}: {revealed.values[name]}</Typography>)}
        </Alert>}
      </>}
      {notice === 'error' && <Alert severity="warning">{t.denied}</Alert>}
      {notice === 'success' && <Alert severity="success">{t.saved}</Alert>}
      {(notice==='uncertain'||notice==='rejected')&&<Alert severity="warning">{t[notice]}</Alert>}
      {canManage && !metadataUnavailable && <>
        <Divider />
        <Typography variant="subtitle1">{t.manage}</Typography>
        <TextField select size="small" label={t.field} value={field} disabled={saving||pending}
          onChange={event => edit(event.target.value, secret, reason)}>
          {fields.map(name => <MenuItem key={name} value={name}>{labelForField(name)}</MenuItem>)}
        </TextField>
        <TextField size="small" label={t.secret} type="password" value={secret} disabled={saving||pending}
          autoComplete="off" inputProps={{ maxLength: 1000 }}
          onChange={event => edit(field, event.target.value, reason)} />
        <TextField size="small" label={t.reason} value={reason} disabled={saving||pending} inputProps={{ maxLength: 1000 }}
          onChange={event => edit(field, secret, event.target.value)} />
        <Button variant="contained" disabled={busy || saving || !secret.trim() || !reason.trim()}
          onClick={() => void save()}>{pending?t.retry:t.save}</Button>
        {pending&&<Button disabled={saving} onClick={()=>{clearDraft();setNotice('uncertain');refreshAuthority();}}>{t.discard}</Button>}
      </>}
    </Stack>
  </Paper>;
}
