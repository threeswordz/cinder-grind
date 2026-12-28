// INF05: disposable/loopback diagnostics only. No scheduler or Production
// endpoint admission, remote monitoring, alert transport or credential access.
import {realpathSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {Readable} from 'node:stream';
import {checkEncryptedCopyFreshness} from '../recovery/encrypted-copy-freshness.mjs';
const MAX_BODY=4096;
const DECLARATION_TIMEOUT_MS=3000;
const failure=(code)=>({ok:false,code});
const oid=v=>typeof v==='string'&&v.length===40&&/^[a-f0-9]{40}$/u.test(v);
const sha=v=>typeof v==='string'&&v.length===64&&/^[a-f0-9]{64}$/u.test(v);
const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const validRelease=v=>shape(v,['commit','tree'])&&oid(v.commit)&&oid(v.tree);
const validCopy=v=>shape(v,['root','receiptSha256','expectedFingerprint'])&&typeof v.root==='string'&&v.root.startsWith('/')&&v.root.length<=4096&&sha(v.receiptSha256)&&sha(v.expectedFingerprint);
const copyFlags={contentAuthenticated:false,offsiteLocationVerified:false,restoreVerified:false,productionAuthorized:false};
const copyHold=code=>({status:'HOLD',code,independentCopyBytesVerified:false,...copyFlags});
function localOrigin(raw){
 const u=new URL(raw);
 if(u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!u.port||u.username||u.password||u.pathname!=='/'||u.search||u.hash||raw!==u.origin)throw Error('INVALID_LOCAL_TARGET');
 return u.origin;
}
async function boundedJson(stream){
 if(!stream)throw Error('HEALTH_RESPONSE_INVALID');
 const reader=stream.getReader(),chunks=[];let size=0;
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>MAX_BODY)throw Error('HEALTH_RESPONSE_INVALID');chunks.push(Buffer.from(value));}
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
function validHealth(row,ready,now){
 if(!row||typeof row!=='object'||Array.isArray(row)||row.status!=='ok'||typeof row.timestamp!=='string')return false;
 const expected=ready?['database','documentStorage','status','timestamp']:['status','timestamp'];
 // Prepared API builds optionally report their compiled identity on readiness.
 // Accept only its exact public shape; this loopback probe has no independent
 // approved-release pin and does not attest the running build or host.
 if(ready&&Object.hasOwn(row,'release')){
  if(!validRelease(row.release))return false;
  expected.push('release');
 }
 if(Object.keys(row).length!==expected.length||!expected.every(k=>Object.hasOwn(row,k)))return false;
 const timestamp=Date.parse(row.timestamp);
 if(!Number.isFinite(timestamp)||new Date(timestamp).toISOString()!==row.timestamp||Math.abs(now-timestamp)>300000)return false;
 return !ready||(row.database==='ok'&&row.documentStorage==='ok');
}
async function endpoint(origin,ready,timeoutMs,expectedRelease){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
 try{
  const res=await fetch(origin+'/api/v1/health/'+(ready?'ready':'live'),{redirect:'error',cache:'no-store',signal:controller.signal,headers:{accept:'application/json'}});
  if(res.status!==200){await res.body?.cancel().catch(()=>{});return failure('HEALTH_HTTP_FAILURE');}
  if(!/^application\/json(?:\s*;|$)/i.test(res.headers.get('content-type')??'')){await res.body?.cancel().catch(()=>{});return failure('HEALTH_RESPONSE_INVALID');}
  const row=await boundedJson(res.body);
  if(!validHealth(row,ready,Date.now()))return failure('HEALTH_RESPONSE_INVALID');
  if(ready&&expectedRelease){
   if(!Object.hasOwn(row,'release'))return failure('HEALTH_RELEASE_MISSING');
   if(row.release.commit!==expectedRelease.commit||row.release.tree!==expectedRelease.tree)return failure('HEALTH_RELEASE_MISMATCH');
  }
  return {ok:true,code:'OK'};
 }catch{return failure(controller.signal.aborted?'HEALTH_TIMEOUT':'HEALTH_TRANSPORT_OR_RESPONSE_FAILURE');}
 finally{clearTimeout(timer);}
}
export async function probeLocalHealth({origin,timeoutMs=3000,expectedRelease,backupCopy}){
 const pinned=expectedRelease!==undefined,copyRequested=backupCopy!==undefined;
 const held=code=>({status:'HOLD',liveness:failure(code),readiness:failure(code),
  ...(pinned?{releaseIdentityVerified:false}:{}),...(copyRequested?{backup:copyHold(code)}:{}),productionAuthorized:false});
 let base;
 try{base=localOrigin(origin);if(!Number.isInteger(timeoutMs)||timeoutMs<50||timeoutMs>10000)throw Error();}
 catch{return held('INVALID_LOCAL_TARGET');}
 if((pinned&&!validRelease(expectedRelease))||(copyRequested&&(!pinned||!validCopy(backupCopy))))return held('INVALID_MONITOR_PINS');
 // Snapshot independent pins before any asynchronous I/O. A server response
 // never supplies the expected identity or copy fingerprint.
 const release=pinned?{...expectedRelease}:undefined,copy=copyRequested?{...backupCopy}:undefined;
 const [liveness,readiness,proof]=await Promise.all([endpoint(base,false,timeoutMs),endpoint(base,true,timeoutMs,release),
  copy?checkEncryptedCopyFreshness({...copy,expectedRelease:release.commit}):null]);
 // Copy evidence proves pinned bytes and declared capture age only. Omit
 // caller paths, fingerprint and receipt details from the monitoring output.
 const backup=proof?(proof.status==='PINNED_COPY_CAPTURE_WITHIN_24H'?
  {status:proof.status,code:'WITHIN_24H_RPO',captureAgeSeconds:proof.captureAgeSeconds,independentCopyBytesVerified:true,...copyFlags}:
  copyHold(proof.code)):null;
 return {status:liveness.ok&&readiness.ok&&(!backup||backup.status!=='HOLD')?'LOCAL_HEALTH_PASS':'HOLD',liveness,readiness,
  ...(pinned?{releaseIdentityVerified:readiness.ok}:{}),...(backup?{backup}:{}),productionAuthorized:false};
}
/** Pure freshness check of a previously supplied capture declaration; it does
 * not independently attest any file, host, offsite copy or recovery proof. */
export function assessDeclaredBackupFreshness(receipt,now=Date.now()){
 const hold=(code)=>({status:'HOLD',code,independentBackupVerified:false});
 if(!Number.isFinite(now)||!receipt||typeof receipt.capturedAt!=='string')return hold('BACKUP_RECEIPT_INVALID');
 const at=Date.parse(receipt.capturedAt);
 if(!Number.isFinite(at)||at>now)return hold('BACKUP_RECEIPT_INVALID');
 const iso=new Date(at).toISOString();
 if(receipt.capturedAt!==iso&&receipt.capturedAt!==iso.replace(/\.000Z$/u,'Z'))return hold('BACKUP_RECEIPT_INVALID');
 if(receipt.offsiteCopyVerified!==true||receipt.encryptedSetVerified!==true)return hold('BACKUP_DECLARATION_INCOMPLETE');
 if(now-at>24*60*60*1000)return hold('BACKUP_DECLARED_CAPTURE_STALE');
 return {status:'DECLARED_FRESHNESS_ONLY',code:'WITHIN_24H_RPO',independentBackupVerified:false};
}

async function readBackupDeclaration(input){
 let timer;
 const read=boundedJson(Readable.toWeb(input)).then(
  declaration=>assessDeclaredBackupFreshness(declaration),
  ()=>assessDeclaredBackupFreshness(null),
 );
 const deadline=new Promise(resolve=>{
  timer=setTimeout(()=>{
   resolve({status:'HOLD',code:'BACKUP_DECLARATION_TIMEOUT',independentBackupVerified:false});
   input.destroy();
  },DECLARATION_TIMEOUT_MS);
 });
 try{return await Promise.race([read,deadline]);}
 finally{clearTimeout(timer);}
}

if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
 const [origin,...args]=process.argv.slice(2);
 const declaration=args.length===1&&args[0]==='--backup-declaration';
 const releaseOnly=args.length===3&&args[0]==='--release-pin';
 const releaseAndCopy=args.length===7&&args[0]==='--release-pin'&&args[3]==='--copy-pin';
 if(!origin||!(args.length===0||declaration||releaseOnly||releaseAndCopy)){
  console.error('LOCAL_HEALTH_PROBE_USAGE_HOLD');process.exitCode=2;
 }else{
  const expectedRelease=releaseOnly||releaseAndCopy?{commit:args[1],tree:args[2]}:undefined;
  const backupCopy=releaseAndCopy?{root:args[4],receiptSha256:args[5],expectedFingerprint:args[6]}:undefined;
  const [health,backup]=await Promise.all([
   probeLocalHealth({origin,expectedRelease,backupCopy}),
   declaration?readBackupDeclaration(process.stdin):null,
  ]);
  const result=backup?{...health,backup,status:backup.status==='HOLD'?'HOLD':health.status}:health;
  console.log(JSON.stringify(result));
  if(result.status!=='LOCAL_HEALTH_PASS')process.exitCode=1;
 }
}
