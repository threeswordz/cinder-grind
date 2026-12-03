import {useLayoutEffect,useRef,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {sourceDirectoryAllowed,eligibleLinkDirectoryRows} from './hr-link-source-directory';
import {Alert,Button,MenuItem,Paper,Stack,TextField,Typography} from '@mui/material';
import {ApiError} from '../api/client';
import {checkHrPersonLink,getHrEmployees,linkHrEpisodes,type HrCompany} from './hr-api';
import {buildIdentityLink,identityLinkSendAllowed,type IdentityLinkBody} from './hr-lifecycle-policy';

type Language='en'|'th'|'zh-TW';
const labels={
 en:{verify:'Check existing relationship',linked:'These records are linked. This is not a receipt for your pending request.',notLinked:'No verified link exists between these records.',separate:'Records belong to separate identity groups. Do not merge them.',checkFailed:'Relationship check unavailable. Recheck authority.',pick:'Choose existing employee',next:'Next source page',first:'First source page',unavailable:'Source directory unavailable. Recheck authority.',title:'Link verified employment episodes',note:'Use only independently verified identity evidence. This records a link between existing employees, not a merge or account transfer.',source:'Source Company',employee:'Source employee UUID',reason:'Verification reason',save:'Record verified link',retry:'Retry exact link',discard:'Discard and refresh',saved:'Verified link recorded.',uncertain:'Outcome uncertain. Retry only the same link or discard and reconcile before starting again.',denied:'Access changed. Draft cleared.',rejected:'Link rejected. Refresh before starting a new draft.'},
 th:{verify:'ตรวจสอบความสัมพันธ์เดิม',linked:'ข้อมูลเชื่อมโยงแล้ว แต่ไม่ใช่ใบรับคำขอที่ค้างอยู่',notLinked:'ยังไม่มีการเชื่อมโยงที่ตรวจสอบแล้ว',separate:'ข้อมูลอยู่คนละกลุ่ม ห้ามรวมกลุ่ม',checkFailed:'ไม่สามารถตรวจสอบ กรุณาตรวจสอบสิทธิ์',pick:'เลือกพนักงานเดิม',next:'หน้าถัดไป',first:'หน้าแรก',unavailable:'ไม่สามารถเข้าถึงรายชื่อ กรุณาตรวจสอบสิทธิ์',title:'เชื่อมโยงประวัติการจ้างที่ตรวจสอบแล้ว',note:'ใช้หลักฐานยืนยันตัวตนที่ตรวจสอบแล้วเท่านั้น เป็นการเชื่อมโยงพนักงานเดิม ไม่ใช่การรวมข้อมูลหรือโอนบัญชี',source:'บริษัทต้นทาง',employee:'UUID พนักงานต้นทาง',reason:'เหตุผลการตรวจสอบ',save:'บันทึกการเชื่อมโยง',retry:'ลองส่งข้อมูลเดิมอีกครั้ง',discard:'ทิ้งและรีเฟรช',saved:'บันทึกการเชื่อมโยงแล้ว',uncertain:'ยังไม่ทราบผล กรุณาส่งข้อมูลเดิมเท่านั้น หรือตรวจสอบก่อนเริ่มใหม่',denied:'สิทธิ์เปลี่ยนแปลง ล้างแบบร่างแล้ว',rejected:'ข้อมูลถูกปฏิเสธ กรุณารีเฟรชก่อนเริ่มใหม่'},
 'zh-TW':{verify:'查核既有關聯',linked:'記錄已連結，但這不是待確認請求的收據。',notLinked:'兩筆記錄尚無已核實關聯。',separate:'記錄屬於不同身分群組，不可合併。',checkFailed:'無法查核關聯，請重新確認權限。',pick:'選擇既有員工',next:'下一頁',first:'第一頁',unavailable:'來源員工清單不可用，請重新確認權限。',title:'連結已核實的聘僱記錄',note:'僅使用獨立核實的身分證據。連結既有員工記錄，不會合併資料或轉移帳戶。',source:'來源公司',employee:'來源員工 UUID',reason:'核實原因',save:'記錄已核實連結',retry:'重試相同連結',discard:'捨棄並重新整理',saved:'已記錄核實連結。',uncertain:'結果未確認。僅重試相同連結，或捨棄並核對後再開始。',denied:'權限已變更，草稿已清除。',rejected:'連結遭拒，請重新整理後再開始。'},
} satisfies Record<Language,Record<string,string>>;
export function HrIdentityLink({userId,homeCompanyId,actorPermissions,companyId,employeeId,language,sources,revalidating,refresh}:{
 userId:string;homeCompanyId:string;actorPermissions:readonly string[];
 companyId:string;employeeId:string;language:Language;sources:readonly HrCompany[];revalidating:boolean;refresh:()=>void;
}){
 const t=labels[language];
 const [source,setSource]=useState(''),[employee,setEmployee]=useState(''),[reason,setReason]=useState('');
 const [after,setAfter]=useState('');
 const directoryAllowed=sourceDirectoryAllowed(actorPermissions,sources.find(c=>c.id===source),revalidating);
 const directory=useQuery({queryKey:['hr-identity-link-source',userId,homeCompanyId,companyId,employeeId,source,after],queryFn:()=>getHrEmployees(source,after),enabled:directoryAllowed,retry:false,gcTime:0,refetchOnWindowFocus:true});
 const sourceRows=directoryAllowed&&directory.isSuccess&&!directory.isFetching?eligibleLinkDirectoryRows(directory.data.items,employeeId):[];
 const [requestId,setRequestId]=useState(()=>crypto.randomUUID()),[pending,setPending]=useState<IdentityLinkBody|null>(null);
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState<'saved'|'uncertain'|'denied'|'rejected'|null>(null);
 const generation=useRef(0),sending=useRef(false),submitted=useRef(false),statusGeneration=useRef(0);
 const [checking,setChecking]=useState(false),[relationship,setRelationship]=useState<'LINKED'|'NOT_LINKED'|'SEPARATE_GROUPS'|'FAILED'|null>(null);
 const clearRelationship=()=>{statusGeneration.current++;setRelationship(null);setChecking(false);};
 const reset=()=>{clearRelationship();generation.current++;submitted.current=false;setAfter('');setSource('');setEmployee('');setReason('');setPending(null);setRequestId(crypto.randomUUID());};
 useLayoutEffect(()=>{
   const hide=()=>{if(document.visibilityState==='hidden'){const uncertain=submitted.current;reset();setNotice(uncertain?'uncertain':null);}};
   document.addEventListener('visibilitychange',hide);
   return ()=>{generation.current++;statusGeneration.current++;document.removeEventListener('visibilitychange',hide);};
 },[]);
 useLayoutEffect(()=>{
   if(!revalidating&&source&&!sources.some(c=>c.id===source)){reset();setNotice('denied');}
 },[source,revalidating,sources.map(c=>c.id).join(',')]);
 useLayoutEffect(()=>{if(revalidating)clearRelationship();},[revalidating]);
 const locked=busy||checking||!!pending||revalidating;
 const body=pending??buildIdentityLink(companyId,employeeId,source,employee,reason,requestId,sources);
 const allowed=identityLinkSendAllowed(body,sources,revalidating);
 const changed=()=>{clearRelationship();setRequestId(crypto.randomUUID());setNotice(null);};
 const verify=async()=>{
   if(!allowed||!body||busy||checking||sending.current)return;
   clearRelationship();const turn=statusGeneration.current;setChecking(true);
   try{const value=await checkHrPersonLink(companyId,employeeId,{companyId:body.source.companyId,employeeId:body.source.employeeId});if(turn===statusGeneration.current)setRelationship(value);}
   catch(error){if(turn!==statusGeneration.current)return;setRelationship('FAILED');if(error instanceof ApiError&&[401,403,404].includes(error.status)){reset();setNotice('denied');refresh();}}
   finally{if(turn===statusGeneration.current)setChecking(false);}
 };
 const save=async()=>{
   if(!allowed||!body||sending.current||busy||checking)return;
   clearRelationship();
   sending.current=true;submitted.current=true;setBusy(true);setPending(body);setNotice(null);const turn=generation.current;
   try{await linkHrEpisodes(companyId,employeeId,body);if(turn===generation.current){reset();setNotice('saved');refresh();}}
   catch(error){if(turn!==generation.current)return;
     const status=error instanceof ApiError?error.status:undefined;
     if(status!==undefined&&[400,401,403,404,409,422].includes(status)){reset();setNotice([401,403,404].includes(status)?'denied':'rejected');refresh();}
     else setNotice('uncertain');
   }finally{sending.current=false;setBusy(false);}
 };
 return <Paper variant="outlined" sx={{p:2}}><Stack spacing={2}>
   <Typography variant="h6">{t.title}</Typography><Alert severity="info">{t.note}</Alert>
   {notice&&<Alert severity={notice==='saved'?'success':'warning'}>{t[notice]}</Alert>}
   <TextField select fullWidth size="small" label={t.source} disabled={locked} value={sources.some(c=>c.id===source)?source:''}
     onChange={e=>{if(!locked&&!sending.current){setSource(e.target.value);setAfter('');setEmployee('');setReason('');changed();}}}>
     <MenuItem value="">—</MenuItem>{sources.map(c=><MenuItem key={c.id} value={c.id}>{c.companyCode} — {c.companyName}</MenuItem>)}
   </TextField>
   {directoryAllowed&&<Stack spacing={1}>
     {directory.isError&&<Alert severity="warning">{t.unavailable}</Alert>}
     <TextField select fullWidth size="small" label={t.pick} disabled={locked||directory.isFetching||!sourceRows.length}
       value={sourceRows.some(row=>row.id===employee)?employee:''}
       onChange={e=>{if(!locked&&!sending.current&&sourceRows.some(row=>row.id===e.target.value)){setEmployee(e.target.value);changed();}}}>
       <MenuItem value="">—</MenuItem>{sourceRows.map(row=><MenuItem key={row.id} value={row.id}>{row.employeeCode} — {row.employeeName}</MenuItem>)}
     </TextField>
     <Stack direction="row" gap={1}><Button disabled={locked||directory.isFetching||!after} onClick={()=>setAfter('')}>{t.first}</Button>
       <Button disabled={locked||directory.isFetching||!directory.isSuccess||!directory.data.nextCursor} onClick={()=>{if(directory.isSuccess&&directory.data.nextCursor)setAfter(directory.data.nextCursor);}}>{t.next}</Button></Stack>
   </Stack>}
   <TextField fullWidth size="small" label={t.employee} value={employee} disabled={locked||!source} inputProps={{maxLength:36}}
     onChange={e=>{if(!locked&&!sending.current){setEmployee(e.target.value);changed();}}}/>
   <TextField fullWidth multiline size="small" label={t.reason} value={reason} disabled={locked||!source} inputProps={{maxLength:1000}}
     onChange={e=>{if(!locked&&!sending.current){setReason(e.target.value);changed();}}}/>
   {relationship&&!revalidating&&<Alert severity={relationship==='LINKED'?'info':'warning'}>{relationship==='LINKED'?t.linked:relationship==='NOT_LINKED'?t.notLinked:relationship==='SEPARATE_GROUPS'?t.separate:t.checkFailed}</Alert>}
   <Stack direction="row" gap={1}>
     <Button disabled={!allowed||busy||checking} onClick={()=>void verify()}>{t.verify}</Button>
     <Button variant="contained" disabled={!allowed||busy||checking} onClick={()=>void save()}>{pending?t.retry:t.save}</Button>
     <Button disabled={busy||checking||revalidating} onClick={()=>{const uncertain=!!pending;reset();setNotice(uncertain?'uncertain':null);refresh();}}>{t.discard}</Button>
   </Stack>
 </Stack></Paper>;
}
