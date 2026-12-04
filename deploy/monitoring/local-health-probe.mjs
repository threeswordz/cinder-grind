// INF05: disposable/loopback diagnostics only. No scheduler or Production
// endpoint admission, remote monitoring, alert transport or credential access.
import {pathToFileURL} from 'node:url';
import {Readable} from 'node:stream';
const MAX_BODY=4096;
const DECLARATION_TIMEOUT_MS=3000;
const failure=(code)=>({ok:false,code});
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
  const release=row.release,oid=v=>typeof v==='string'&&v.length===40&&/^[a-f0-9]{40}$/u.test(v);
  if(!release||typeof release!=='object'||Array.isArray(release)||Object.keys(release).length!==2||!Object.hasOwn(release,'commit')||!Object.hasOwn(release,'tree')||!oid(release.commit)||!oid(release.tree))return false;
  expected.push('release');
 }
 if(Object.keys(row).length!==expected.length||!expected.every(k=>Object.hasOwn(row,k)))return false;
 const timestamp=Date.parse(row.timestamp);
 if(!Number.isFinite(timestamp)||new Date(timestamp).toISOString()!==row.timestamp||Math.abs(now-timestamp)>300000)return false;
 return !ready||(row.database==='ok'&&row.documentStorage==='ok');
}
async function endpoint(origin,ready,timeoutMs){
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
 try{
  const res=await fetch(origin+'/api/v1/health/'+(ready?'ready':'live'),{redirect:'error',cache:'no-store',signal:controller.signal,headers:{accept:'application/json'}});
  if(res.status!==200){await res.body?.cancel().catch(()=>{});return failure('HEALTH_HTTP_FAILURE');}
  if(!/^application\/json(?:\s*;|$)/i.test(res.headers.get('content-type')??'')){await res.body?.cancel().catch(()=>{});return failure('HEALTH_RESPONSE_INVALID');}
  const row=await boundedJson(res.body);
  return validHealth(row,ready,Date.now())?{ok:true,code:'OK'}:failure('HEALTH_RESPONSE_INVALID');
 }catch{return failure(controller.signal.aborted?'HEALTH_TIMEOUT':'HEALTH_TRANSPORT_OR_RESPONSE_FAILURE');}
 finally{clearTimeout(timer);}
}
export async function probeLocalHealth({origin,timeoutMs=3000}){
 let base;
 try{base=localOrigin(origin);if(!Number.isInteger(timeoutMs)||timeoutMs<50||timeoutMs>10000)throw Error();}
 catch{return {status:'HOLD',liveness:failure('INVALID_LOCAL_TARGET'),readiness:failure('INVALID_LOCAL_TARGET'),productionAuthorized:false};}
 const [liveness,readiness]=await Promise.all([endpoint(base,false,timeoutMs),endpoint(base,true,timeoutMs)]);
 return {status:liveness.ok&&readiness.ok?'LOCAL_HEALTH_PASS':'HOLD',liveness,readiness,productionAuthorized:false};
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

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const [origin,option,...extra]=process.argv.slice(2);
 if(!origin||extra.length||(option!==undefined&&option!=='--backup-declaration')){
  console.error('LOCAL_HEALTH_PROBE_USAGE_HOLD');process.exitCode=2;
 }else{
  const [health,backup]=await Promise.all([
   probeLocalHealth({origin}),
   option?readBackupDeclaration(process.stdin):null,
  ]);
  const result=backup?{...health,backup,status:backup.status==='HOLD'?'HOLD':health.status}:health;
  console.log(JSON.stringify(result));
  if(result.status!=='LOCAL_HEALTH_PASS')process.exitCode=1;
 }
}
