// INF02: read-only age monitoring for a previously authenticated, independently pinned encrypted set.
import {createHash} from 'node:crypto';
import {constants,realpathSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {encryptedCopyEvidence} from './encrypted-copy-evidence.mjs';
const SHA=/^[a-f0-9]{64}$/u, RELEASE=/^[a-f0-9]{40}$/u;
const MAX_AGE=86400000;
const hold=code=>({status:'HOLD',code,contentAuthenticated:false,offsiteLocationVerified:false,restoreVerified:false,productionAuthorized:false});
function capturedMillis(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u.test(value))return NaN;
 const ms=Date.parse(value);
 return Number.isFinite(ms)&&new Date(ms).toISOString().replace('.000Z','Z')===value?ms:NaN;
}
async function readPinnedReceipt(root,receiptSha256){
 const f=await open(join(root,'receipt.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const stat=await f.stat();
  if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid()||(stat.mode&0o077)||stat.size<1||stat.size>8192)throw Error();
  const bytes=Buffer.alloc(stat.size+1);let read=0;
  while(read<bytes.length){const {bytesRead}=await f.read(bytes,read,bytes.length-read,read);if(!bytesRead)break;read+=bytesRead;}
  if(read!==stat.size||createHash('sha256').update(bytes.subarray(0,read)).digest('hex')!==receiptSha256)throw Error();
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,read)));
 }finally{await f.close();}
}
export async function checkEncryptedCopyFreshness({root,receiptSha256,expectedFingerprint,expectedRelease,nowMs}){
 if(typeof receiptSha256!=='string'||!SHA.test(receiptSha256)||typeof expectedFingerprint!=='string'||!SHA.test(expectedFingerprint)||typeof expectedRelease!=='string'||!RELEASE.test(expectedRelease)||(nowMs!==undefined&&(!Number.isSafeInteger(nowMs)||nowMs<0)))return hold('FRESHNESS_INPUT_INVALID');
 try{
  await encryptedCopyEvidence({root,receiptSha256,expectedFingerprint});
  const receipt=await readPinnedReceipt(root,receiptSha256);
  if(receipt?.version!==1||receipt.releaseCommit!==expectedRelease)return hold('FRESHNESS_RECEIPT_INVALID');
  const captured=capturedMillis(receipt.capturedAt);
  if(!Number.isFinite(captured))return hold('FRESHNESS_RECEIPT_INVALID');
  const evaluatedAtMs=nowMs??Date.now();
  const age=evaluatedAtMs-captured;
  const clock={capturedAtMs:captured,evaluatedAtMs};
  if(age<0)return hold('FRESHNESS_CAPTURE_IN_FUTURE');
  if(age>MAX_AGE)return {...hold('FRESHNESS_24H_EXCEEDED'),captureAgeSeconds:Math.floor(age/1000),...clock};
  return {status:'PINNED_COPY_CAPTURE_WITHIN_24H',captureAgeSeconds:Math.floor(age/1000),...clock,receiptSha256,expectedFingerprint,contentAuthenticated:false,offsiteLocationVerified:false,restoreVerified:false,productionAuthorized:false};
 }catch{return hold('FRESHNESS_COPY_UNVERIFIED');}
}
if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
 const [root,receiptSha256,expectedFingerprint,expectedRelease]=process.argv.slice(2);
 const result=process.argv.length===6?await checkEncryptedCopyFreshness({root,receiptSha256,expectedFingerprint,expectedRelease}):hold('FRESHNESS_INPUT_INVALID');
 console.log(JSON.stringify(result));if(result.status==='HOLD')process.exitCode=1;
}
