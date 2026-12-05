import { useCallback, useLayoutEffect, useEffect, useRef, useState } from 'react';
import { ApiError } from '../api/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, CircularProgress, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { downloadHrDocument, getHrDocumentHistory, getHrDocumentTypes,
  safeHrFileName, uploadHrDocument } from './hr-documents-api';
import { prepareHrUpload, uploadFailure } from './hr-document-transport';

type Language = 'en' | 'th' | 'zh-TW';
const translations = {
  en: { title: 'Protected HR documents', note: 'Only metadata is shown; file contents require an authorized download.',
    empty: 'No protected documents.', version: 'Version', download: 'Download',
    error: 'Protected documents are unavailable or access has changed.',
    previous: 'Previous', next: 'Next', add: 'Upload protected document',
    file: 'Private file', selectedFile: 'Selected file', type: 'Evidence type', submit: 'Encrypt and upload',
    invalid: 'Choose an authorized evidence type and a file up to 8 MiB.',
    retry:'Retry exact upload', discard:'Discard and reconcile', uncertain:'Outcome uncertain. Retry the same file or discard and reconcile before another upload.', rejected:'Upload rejected. Refresh before starting again.', saved: 'Protected document uploaded.', typeUnavailable: 'No authorized evidence type is available.' },
  th: { title: 'เอกสารฝ่ายบุคคลที่ปกป้อง', note: 'แสดงเฉพาะข้อมูลเอกสาร ต้องได้รับสิทธิ์ก่อนดาวน์โหลด',
    empty: 'ยังไม่มีเอกสารส่วนตัว', version: 'เวอร์ชัน', download: 'ดาวน์โหลด',
    error: 'ไม่สามารถเข้าถึงเอกสารส่วนตัวหรือสิทธิ์เปลี่ยนแปลง',
    previous: 'ก่อนหน้า', next: 'ถัดไป', add: 'อัปโหลดเอกสารส่วนตัว',
    file: 'ไฟล์ส่วนตัว', selectedFile: 'ไฟล์ที่เลือก', type: 'ประเภทหลักฐาน', submit: 'เข้ารหัสและอัปโหลด',
    invalid: 'เลือกประเภทหลักฐานและไฟล์ขนาดไม่เกิน 8 MiB',
    retry:'ลองอัปโหลดไฟล์เดิม', discard:'ทิ้งและตรวจสอบ', uncertain:'ยังไม่ทราบผล กรุณาส่งไฟล์เดิมหรือตรวจสอบก่อนอัปโหลดใหม่', rejected:'อัปโหลดถูกปฏิเสธ กรุณารีเฟรช', saved: 'อัปโหลดเอกสารสำเร็จ', typeUnavailable: 'ไม่พบประเภทหลักฐานที่ได้รับสิทธิ์' },
  'zh-TW': { title: '受保護人事文件', note: '只顯示文件中繼資料；下載內容需要權限。',
    empty: '尚無私人文件', version: '版本', download: '下載',
    error: '私人文件無法使用或權限已變更',
    previous: '上一頁', next: '下一頁', add: '上傳受保護文件',
    file: '私人檔案', selectedFile: '已選檔案', type: '證明類型', submit: '加密並上傳',
    invalid: '請選擇獲授權的證明類型，以及不超過 8 MiB 的檔案。',
    retry:'重試相同上傳', discard:'捨棄並核對', uncertain:'結果未確認。重試相同檔案或先捨棄並核對。', rejected:'上傳遭拒，請重新整理。', saved: '已上傳受保護文件', typeUnavailable: '沒有可用的授權證明類型' },
} satisfies Record<Language, Record<string, string>>;
type PendingUpload = { file: File; documentTypeId: string; expectedVersion: number; requestId: string };

type HrDocumentsPanelProps = {
  userId: string; companyId: string; employeeId: string; language: Language;
  revalidating: boolean; canManage: boolean; refreshAuthority?: () => void;
};
export function HrDocumentsPanel(props: HrDocumentsPanelProps) {
  return <HrDocumentsPanelScope key={JSON.stringify([props.userId, props.companyId, props.employeeId])} {...props}/>;
}
function HrDocumentsPanelScope({ userId, companyId, employeeId, language, revalidating, canManage, refreshAuthority }: HrDocumentsPanelProps) {
  const t = translations[language];
  const queryClient = useQueryClient();
  const [pages, setPages] = useState<number[]>([0]);
  const [typePages, setTypePages] = useState<string[]>(['']);
  const [typeId, setTypeId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [pendingRetry,setPendingRetry]=useState(false);
  const [notice,setNotice]=useState<'uncertain'|'rejected'|null>(null);
  const downloadAbort=useRef<AbortController|null>(null), sending=useRef(false);
  const cancelDownload=()=>{downloadAbort.current?.abort();downloadAbort.current=null;};
  const generation = useRef(0);
  // Polling invalidates decrypted downloads, but cannot discard a committed
  // upload receipt. Concealment and context teardown still suppress its UI.
  const uploadGeneration = useRef(0);
  const pending = useRef<PendingUpload | null>(null);
  const clearUpload = useCallback(() => {
    uploadGeneration.current++;
    pending.current = null;setPendingRetry(false);
    setFile(null); setTypeId(''); setRequestId(crypto.randomUUID());
    setFileKey(current => current + 1);
    setSaved(false);
  }, []);
  const cursor = pages[pages.length - 1] ?? 0;
  const typeAfter = typePages[typePages.length - 1] || '';
  const key = ['hr1-a', userId, companyId, employeeId, 'documents'];
  const docs = useQuery({
    queryKey: [...key, cursor],
    queryFn: () => getHrDocumentHistory(companyId, employeeId, cursor),
    retry: false, gcTime: 0, refetchInterval: 15000, refetchOnWindowFocus: true,
  });
  const types = useQuery({
    queryKey: ['hr1-a', userId, companyId, 'document-type-options', typeAfter],
    queryFn: () => getHrDocumentTypes(companyId, typeAfter),
    enabled: canManage, retry: false, gcTime: 0,
    refetchInterval: 15000, refetchOnWindowFocus: true,
  });
  useLayoutEffect(() => {
    if (revalidating || docs.isFetching || docs.isError || (canManage && (types.isFetching || types.isError))) {
      generation.current++;cancelDownload();
      setBusy(false);
    }
  }, [revalidating, docs.isFetching, docs.isError, types.isFetching, types.isError, canManage]);
  useEffect(() => {
    const conceal = () => {
      if (document.visibilityState !== 'hidden') return;
      generation.current++;cancelDownload();
      if(pending.current)setNotice('uncertain');
      clearUpload();
      setBusy(false);
    };
    document.addEventListener('visibilitychange', conceal);
    return () => {
      generation.current++;cancelDownload(); uploadGeneration.current++; pending.current = null;
      document.removeEventListener('visibilitychange', conceal);
    };
  }, [clearUpload]);
  // Do not retain private file bytes or an exact retry after authoritative
  // loss of upload entitlement or failure of the protected metadata check.
  useEffect(() => {
    if (!canManage || docs.isError || types.isError) clearUpload();
  }, [canManage, docs.isError, types.isError, clearUpload]);

  const handleFailure = (failure: unknown) => {
    if (failure instanceof ApiError && [401, 403, 404].includes(failure.status)) {
      generation.current++;
      setBusy(false);
      clearUpload();
      refreshAuthority?.();
      void Promise.all([docs.refetch(), ...(canManage ? [types.refetch()] : [])]);
    }
    setError(true);
  };
  const resetUpload = () => {
    if (uploading||pending.current||sending.current) return;
    pending.current = null;setNotice(null);
    setRequestId(crypto.randomUUID());
    setError(false); setSaved(false);
  };
  const doDownload = async (id: string, version: number) => {
    if (revalidating || docs.isFetching || !docs.isSuccess || busy || uploading || sending.current||downloadAbort.current) return;
    const controller=new AbortController();downloadAbort.current=controller;
    const turn = ++generation.current;
    setBusy(true); setError(false);
    try {
      const { blob, fileName } = await downloadHrDocument(companyId, employeeId, id,controller.signal);
      if (turn !== generation.current || document.visibilityState === 'hidden') return;
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement('a');
        anchor.href = url; anchor.download = safeHrFileName(fileName, version);
        document.body.append(anchor); anchor.click(); anchor.remove();
      } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
    } catch (failure) { if (turn === generation.current) handleFailure(failure); }
    finally { if(downloadAbort.current===controller)downloadAbort.current=null;if (turn === generation.current) setBusy(false); }
  };
  // An uncertain POST retries its original fingerprint even if that evidence
  // type is now archived or the committed row filled a history page. The
  // backend rechecks current authority and only permits an exact saved replay.
  // A fresh upload still needs an active type and the latest history page.
  const uploadBody=prepareHrUpload({pending:pending.current,file,documentTypeId:typeId,requestId,
    currentVersion:docs.data?.items.at(-1)?.version??cursor,lastPage:docs.data?.nextCursor===null,
    activeTypeIds:types.data?.items.map(row=>row.id)??[],
    authorized:canManage&&docs.isSuccess&&types.isSuccess,revalidating:revalidating||docs.isFetching||types.isFetching,
    busy:busy||uploading});
  const canUpload=uploadBody!==null;
  const doUpload=async()=>{
    if(!uploadBody||sending.current)return;
    const body=uploadBody;
    pending.current=body;setPendingRetry(true);setNotice(null);sending.current=true;
    const turn = ++uploadGeneration.current;
    setUploading(true); setError(false); setSaved(false);
    try {
      await uploadHrDocument(companyId, employeeId, body);
      if (turn === uploadGeneration.current) {
        pending.current = null;setPendingRetry(false);
        setFile(null); setFileKey(current => current + 1); setTypeId('');
        setRequestId(crypto.randomUUID()); setSaved(true);
        await queryClient.invalidateQueries({ queryKey: key });
      }
    } catch(failure){if(turn===uploadGeneration.current){const outcome=uploadFailure(failure instanceof ApiError?failure.status:undefined);
      if(outcome==='UNCERTAIN')setNotice('uncertain');else if(outcome==='DENIED')handleFailure(failure);else{clearUpload();setNotice('rejected');void docs.refetch();}
    }}finally{sending.current=false;setUploading(false);}
  };
  const unavailable = revalidating || docs.isFetching || !docs.isSuccess;
  return <Paper variant="outlined" sx={{ p: 2 }}>
    <Stack spacing={2}>
      <Typography variant="h6">{t.title}</Typography>
      <Alert severity="info">{t.note}</Alert>
      {unavailable ? (docs.isError ? <Alert severity="warning">{t.error}</Alert> :
        <CircularProgress size={22}/>) : <>
        {docs.data.items.length === 0 ? <Typography>{t.empty}</Typography> :
          docs.data.items.map(item => <Stack key={item.id} direction="row" gap={2} alignItems="center">
            <Typography sx={{ flexGrow: 1 }}>{t.version} #{item.version} — {item.createdAt.slice(0,10)}</Typography>
            <Button size="small" disabled={busy || uploading || revalidating}
              onClick={() => void doDownload(item.id,item.version)}>{t.download}</Button>
          </Stack>)}
        <Stack direction="row" gap={1}>
          <Button disabled={pages.length <= 1 || busy || uploading}
            onClick={() => setPages(old => old.slice(0,-1))}>{t.previous}</Button>
          <Button disabled={docs.data.nextCursor === null || busy || uploading}
            onClick={() => setPages(old => [...old,docs.data.nextCursor!])}>{t.next}</Button>
        </Stack>
        {canManage && <>
          <Typography variant="subtitle1">{t.add}</Typography>
          {types.isError ? <Alert severity="warning">{t.typeUnavailable}</Alert> :
            types.isFetching || !types.isSuccess ? <CircularProgress size={22}/> :
              <TextField select label={t.type} size="small" value={types.data.items.some(row=>row.id===typeId)?typeId:''} disabled={uploading||pendingRetry}
                onChange={event => { if (!uploading&&!pending.current&&!sending.current) { setTypeId(event.target.value); resetUpload(); } }}>
                {types.data.items.map(item => <MenuItem key={item.id} value={item.id}>
                  {item.documentTypeCode} — {item.documentTypeName}
                </MenuItem>)}
              </TextField>}
          {types.isSuccess && (types.data.items.length > 0 || typePages.length > 1) &&
            <Stack direction="row" gap={1}>
              <Button disabled={typePages.length <= 1 || busy || uploading || pendingRetry}
                onClick={() => { setTypePages(old => old.slice(0,-1)); setTypeId(''); resetUpload(); }}>{t.previous}</Button>
              <Button disabled={types.data.nextCursor === null || busy || uploading || pendingRetry}
                onClick={() => { setTypePages(old => [...old,types.data.nextCursor!]); setTypeId(''); resetUpload(); }}>{t.next}</Button>
            </Stack>}
          <input key={fileKey} type="file" aria-label={t.file} disabled={uploading||pendingRetry}
            accept=".pdf,.jpg,.jpeg,.png,.txt,.csv,.doc,.docx,.xls,.xlsx,.ppt,.pptx"
            onChange={event => { if (!uploading&&!pending.current&&!sending.current) { setFile(event.target.files?.[0] ?? null); resetUpload(); } }} />
          {/* React Query polling may remount the native chooser while keeping its
              in-memory File state. Always show the retained upload identity;
              never cache the private name or bytes in React Query/storage. */}
          {file && <Typography variant="body2" data-testid="hr-selected-file-name">
            {t.selectedFile}: {file.name}
          </Typography>}
          <Button variant="contained" disabled={!canUpload} onClick={() => void doUpload()}>{pendingRetry?t.retry:t.submit}</Button>
          {pendingRetry&&<Button disabled={uploading||revalidating} onClick={()=>{clearUpload();setNotice('uncertain');refreshAuthority?.();void Promise.all([docs.refetch(),types.refetch()]);}}>{t.discard}</Button>}
          {file && (file.size < 1 || file.size > 8 * 1024 * 1024) && <Alert severity="warning">{t.invalid}</Alert>}
        </>}
      </>}
      {error && <Alert severity="warning">{t.error}</Alert>}
      {notice&&<Alert severity="warning">{t[notice]}</Alert>}
      {saved && <Alert severity="success">{t.saved}</Alert>}
    </Stack>
  </Paper>;
}
