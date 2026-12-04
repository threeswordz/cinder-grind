// Synthetic HTTPS readback, extending the accepted local artifact verifier.
// No production endpoint, credential, host mutation or release admission.
import {createHash} from 'node:crypto';
import {lstatSync,realpathSync} from 'node:fs';
import {dirname,basename,join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {request} from 'node:https';
import {performance} from 'node:perf_hooks';
import {verifyArtifactInventory} from './r6-release-evidence.mjs';
const flags={productionAuthorized:false,hostExecutionVerified:false,backendIdentityVerified:false,rtoVerified:false};
const hold=(code,verified=0)=>({status:'HOLD',code,verified,...flags});
const hash=b=>createHash('sha256').update(b).digest('hex');
const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/u.test(v);
const pin=v=>exact(v,['commit','tree'])&&hex(v.commit,40)&&hex(v.tree,40);
const mime=path=>path==='index.html'?'text/html':path==='release.json'?'application/json':path.endsWith('.css')?'text/css':'text/javascript';
const validPath=p=>typeof p==='string'&&(p==='index.html'||p==='release.json'||/^assets\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,120}\.(?:js|css)$/u.test(p));
const urlPath=p=>p==='index.html'?'/':'/'+p;
function workspaceRoot(root){
 if(typeof root!=='string'||resolve(root)!==root||realpathSync(root)!==root||dirname(root)!==realpathSync(tmpdir())||!/^erp-infra-r11-synthetic-[A-Za-z0-9_-]{6,80}$/u.test(basename(root)))throw Error('WORKSPACE_INVALID');
 const s=lstatSync(root),dist=join(root,'dist'),d=lstatSync(dist);
 if(!s.isDirectory()||s.uid!==process.getuid()||(s.mode&0o077)||!d.isDirectory()||d.uid!==process.getuid()||(d.mode&0o077)||realpathSync(dist)!==dist)throw Error('WORKSPACE_INVALID');
 return dist;
}
function fetchArtifact(origin,entry,ca,remaining){
 return new Promise((resolve,reject)=>{
  let req,res,timer,done=false;
  const finish=(code)=>{if(done)return;done=true;clearTimeout(timer);if(code){res?.destroy();req?.destroy();reject(Error(code));}else resolve();};
  try{
   req=request(origin+urlPath(entry.path),{method:'GET',ca,rejectUnauthorized:true,agent:false,maxHeaderSize:8192,headers:{'accept-encoding':'identity','cache-control':'no-cache'}},r=>{
    res=r;
    if(r.statusCode!==200)return finish('HTTP_STATUS_HOLD');
    const type=r.headers['content-type']?.split(';')[0].trim().toLowerCase();
    if(type!==mime(entry.path)&&!(entry.path.endsWith('.js')&&type==='application/javascript'))return finish('HTTP_MIME_HOLD');
    if(r.headers['content-encoding']&&r.headers['content-encoding']!=='identity')return finish('HTTP_ENCODING_HOLD');
    if(r.headers['content-length']!==undefined&&r.headers['content-length']!==String(entry.bytes))return finish('HTTP_SIZE_HOLD');
    const digest=createHash('sha256');let count=0;
    r.on('data',chunk=>{count+=chunk.length;if(count>entry.bytes)return finish('HTTP_SIZE_HOLD');if(!done)digest.update(chunk);});
    r.once('aborted',()=>finish('HTTP_INCOMPLETE_HOLD'));r.once('error',()=>finish('HTTP_INCOMPLETE_HOLD'));
    r.once('close',()=>{if(!r.complete)finish('HTTP_INCOMPLETE_HOLD');});
    r.once('end',()=>{if(done)return;if(!r.complete||count!==entry.bytes)return finish('HTTP_INCOMPLETE_HOLD');finish(digest.digest('hex')===entry.sha256?null:'HTTP_DIGEST_HOLD');});
   });
   req.once('error',()=>finish('TLS_OR_TRANSPORT_HOLD'));
   timer=setTimeout(()=>finish('TRANSPORT_DEADLINE_HOLD'),remaining);req.end();
  }catch{finish('TLS_OR_TRANSPORT_HOLD');}
 });
}
// The caller independently pins the manifest bytes and trust certificate,
// and supplies the observed fixture Git commit/tree. The static release marker
// is a web artifact, not an attestation of the backend process or database.
export async function verifyDisposableReleaseTransport(input){
 let count=0;
 try{
  if(!exact(input,['workspace','origin','manifestBytes','manifestSha256','observedSource','ca','caSha256','timeoutMs'])||!pin(input.observedSource)||!hex(input.manifestSha256,64)||!hex(input.caSha256,64)||!Buffer.isBuffer(input.manifestBytes)||input.manifestBytes.length<1||input.manifestBytes.length>16384||!Buffer.isBuffer(input.ca)||input.ca.length<1||input.ca.length>16384||!Number.isInteger(input.timeoutMs)||input.timeoutMs<50||input.timeoutMs>10000)return hold('INPUT_INVALID');
  const origin=input.origin,u=new URL(origin);
  if(typeof origin!=='string'||origin!==u.origin||u.protocol!=='https:'||u.hostname!=='127.0.0.1'||!u.port)return hold('NON_LOOPBACK_TARGET');
  const ca=Buffer.from(input.ca),raw=Buffer.from(input.manifestBytes),observed=structuredClone(input.observedSource),workspace=input.workspace;
  if(hash(raw)!==input.manifestSha256||hash(ca)!==input.caSha256)return hold('INPUT_PIN_HOLD');
  const manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  if(!exact(manifest,['source','files'])||!pin(manifest.source)||!Array.isArray(manifest.files)||manifest.files.length<3||manifest.files.length>32)return hold('MANIFEST_INVALID');
  let total=0;const seen=new Set();
  for(const e of manifest.files){
   if(!exact(e,['path','bytes','sha256'])||!validPath(e.path)||seen.has(e.path.toLowerCase())||!Number.isSafeInteger(e.bytes)||e.bytes<1||e.bytes>1024*1024||!hex(e.sha256,64))return hold('MANIFEST_INVALID');
   seen.add(e.path.toLowerCase());total+=e.bytes;
  }
  const marker=manifest.files.find(e=>e.path==='release.json'),expected=Buffer.from(JSON.stringify({commit:observed.commit,tree:observed.tree})+'\n');
  if(total>8*1024*1024||!seen.has('index.html')||!manifest.files.some(e=>e.path.endsWith('.js'))||!marker||marker.bytes!==expected.length||marker.sha256!==hash(expected))return hold('RELEASE_MARKER_HOLD');
  const dist=workspaceRoot(workspace),deadline=performance.now()+input.timeoutMs;
  if(verifyArtifactInventory(dist,manifest,observed).status!=='CANDIDATE_ARTIFACT_BYTES_MATCH')return hold('LOCAL_ARTIFACT_HOLD');
  for(const e of [marker,...manifest.files.filter(e=>e!==marker)]){
   const remaining=Math.floor(deadline-performance.now());if(remaining<=0)return hold('TRANSPORT_DEADLINE_HOLD',count);
   await fetchArtifact(origin,e,ca,remaining);count++;
  }
  if(performance.now()>=deadline)return hold('TRANSPORT_DEADLINE_HOLD',count);
  if(workspaceRoot(workspace)!==dist||verifyArtifactInventory(dist,manifest,observed).status!=='CANDIDATE_ARTIFACT_BYTES_MATCH')return hold('LOCAL_READBACK_HOLD',count);
  if(performance.now()>=deadline)return hold('TRANSPORT_DEADLINE_HOLD',count);
  return {status:'DISPOSABLE_RELEASE_TRANSPORT_PASS',verified:count,source:observed,manifestSha256:hash(raw),...flags};
 }catch(e){return hold(typeof e?.message==='string'&&/^(HTTP_[A-Z_]+|TRANSPORT_DEADLINE|TLS_OR_TRANSPORT)_HOLD$/u.test(e.message)?e.message:'INPUT_OR_WORKSPACE_HOLD',count);}
}
