// INF02: read-only inspection of a private capture root. Never unlocks or authorizes a capture.
import {lstat,readdir,realpath} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const SET=/^[0-9]{8}T[0-9]{6}Z-[a-f0-9]{12}$/u;
const files=['RECOVERY-SET.READY','database.dump','documents.tar.gz','manifest.json'];
const same=(a,b)=>['dev','ino','mode','uid','mtimeNs','ctimeNs','nlink','size'].every(k=>a[k]===b[k]);
const privateDir=s=>s.isDirectory()&&s.uid===BigInt(process.getuid())&&!(s.mode&0o077n);
const privateFile=s=>s.isFile()&&s.uid===BigInt(process.getuid())&&!(s.mode&0o077n)&&s.nlink===1n&&s.size>0n;
const flags={writeCount:0,lockReleased:false,contentVerified:false,captureAuthorized:false,productionAuthorized:false};
const hold=code=>({status:'HOLD',code,...flags});
export async function inspectCaptureRoot(root){
 try{
  if(typeof root!=='string'||root==='/'||resolve(root)!==root||await realpath(root)!==root)return hold('CAPTURE_ROOT_INVALID');
  const before=await lstat(root,{bigint:true});
  if(!privateDir(before))return hold('CAPTURE_ROOT_INVALID');
  const names=(await readdir(root)).sort();
  if(names.length>10000)return hold('CAPTURE_ROOT_LIMIT');
  const incompleteSetIds=[],markerOnlySetIds=[];
  let lockPresent=false;
  for(const name of names){
   const path=join(root,name),stat=await lstat(path,{bigint:true});
   if(name==='.capture-in-progress'){
    if(!privateDir(stat))return hold('CAPTURE_LOCK_UNSAFE');
    lockPresent=true;continue;
   }
   if(!SET.test(name)||!privateDir(stat))return hold('CAPTURE_ROOT_ENTRY_UNEXPECTED');
   const entries=(await readdir(path)).sort();
   if(entries.some(entry=>!files.includes(entry)))return hold('CAPTURE_SET_ENTRY_UNEXPECTED');
   for(const entry of entries){
    if(!privateFile(await lstat(join(path,entry),{bigint:true})))return hold('CAPTURE_ARTIFACT_UNSAFE');
   }
   if(!same(stat,await lstat(path,{bigint:true})))return hold('CAPTURE_ROOT_CHANGED');
   if(entries.length===files.length)markerOnlySetIds.push(name);
   else incompleteSetIds.push(name);
  }
  if(!same(before,await lstat(root,{bigint:true}))||JSON.stringify(names)!==JSON.stringify((await readdir(root)).sort()))return hold('CAPTURE_ROOT_CHANGED');
  const result={lockPresent,incompleteSetIds,markerOnlySetIds,...flags};
  if(lockPresent||incompleteSetIds.length)return {status:'HOLD',code:'CAPTURE_OPERATOR_INSPECTION_REQUIRED',...result};
  return {status:'CAPTURE_ROOT_INSPECTED',...result};
 }catch{return hold('CAPTURE_ROOT_INSPECTION_FAILED');}
}
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
 const result=process.argv.length===3?await inspectCaptureRoot(process.argv[2]):hold('CAPTURE_ROOT_INVALID');
 console.log(JSON.stringify(result));if(result.status==='HOLD')process.exitCode=1;
}
