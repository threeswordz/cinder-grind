// INF-05: one explicitly invoked synthetic sample or historical readback.
// Caller creates a dedicated private disposable directory. No scheduling,
// real endpoints, restore, delivery, remediation, or automatic pin discovery.
// CLI:
//   --synthetic run STATE_DIR ORIGIN COMMIT TREE COPY_ROOT RECEIPT_SHA FINGERPRINT REVISION
//   --synthetic read STATE_DIR ORIGIN COMMIT TREE COPY_ROOT RECEIPT_SHA FINGERPRINT
//   --synthetic replace-copy STATE_DIR ORIGIN COMMIT TREE NEW_ROOT NEW_RECEIPT NEW_FINGERPRINT REVISION OLD_ROOT OLD_RECEIPT OLD_FINGERPRINT
// Revision 0 explicitly initializes an empty directory; each subsequent run
// requires the exact prior revision. Readback is historical, not health approval.
// An interrupted process may leave a lock/pending file. Fail closed and retain
// it: only the operator can establish writer death and inspect private custody.
import {createHash} from 'node:crypto';
import {constants as C,realpathSync} from 'node:fs';
import {open,lstat,realpath,readdir,rename,link,unlink} from 'node:fs/promises';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {probeLocalHealth} from './local-health-probe.mjs';
import {advanceIncidentState,conditionsFromPinnedProbe,encodeIncidentState,decodeIncidentState,incidentEvidence} from './local-health-incident.mjs';

const STATE='incident-state.json',LOCK='.incident-lock',PENDING='.incident-pending';
const MAX_STATE_BYTES=65536;
const OID=/^[a-f0-9]{40}$/u,SHA=/^[a-f0-9]{64}$/u;
const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const fail=code=>{throw Error(code);};
const HOLD_CODES=new Set(['MONITOR_INPUT_INVALID','MONITOR_DIRECTORY_HOLD','MONITOR_BUSY_OR_INTERRUPTED','MONITOR_UNEXPECTED_FILE',
 'MONITOR_STATE_MISSING','MONITOR_STATE_ALREADY_EXISTS','MONITOR_STATE_UNSAFE','MONITOR_PIN_MISMATCH',
 'MONITOR_REVISION_MISMATCH','MONITOR_CLOCK_REGRESSION','MONITOR_REPLACEMENT_UNVERIFIED','MONITOR_PERSISTENCE_HOLD','MONITOR_STATE_OR_OBSERVATION_INVALID']);
const HOLD_DIAGNOSTICS={
 MONITOR_INPUT_INVALID:'Use synthetic mode, an owned loopback address, private custody, independent pins and the exact expected revision.',
 MONITOR_DIRECTORY_HOLD:'Inspect the dedicated private directory identity and permissions; do not use aliases.',
 MONITOR_BUSY_OR_INTERRUPTED:'Do not break a lock or discard a pending write automatically. Independently confirm writer termination and inspect custody.',
 MONITOR_UNEXPECTED_FILE:'Inspect the dedicated directory; unrelated files are never removed or overwritten.',
 MONITOR_STATE_MISSING:'Read back the intended private state. Do not initialize a missing previously used state.',
 MONITOR_STATE_ALREADY_EXISTS:'Retain the existing state and use its independently retained revision.',
 MONITOR_STATE_UNSAFE:'Inspect private state custody and file identity; do not overwrite unsafe evidence.',
 MONITOR_PIN_MISMATCH:'Use the original independently retained instance/release/copy pins. Replace a copy only with explicit prior pins and fresh proof.',
 MONITOR_REVISION_MISMATCH:'Read back the intended state using its pins and reconcile the previously retained revision before retrying.',
 MONITOR_CLOCK_REGRESSION:'Inspect the local clock and retained observation before retrying.',
 MONITOR_REPLACEMENT_UNVERIFIED:'Retain the current pin and incident; verify the proposed independently pinned copy.',
 MONITOR_PERSISTENCE_HOLD:'Do not infer a committed result. Inspect custody and historical revision before retrying.',
 MONITOR_STATE_OR_OBSERVATION_INVALID:'Do not approve or overwrite invalid state or observation; inspect independently retained evidence.'
};
const hold=raw=>{
 const code=HOLD_CODES.has(raw)?raw:'MONITOR_PERSISTENCE_HOLD';
 return {status:'SYNTHETIC_HOLD',code,diagnostic:HOLD_DIAGNOSTICS[code],currentObservation:false,
  contentAuthenticated:false,offsiteLocationVerified:false,restoreVerified:false,rtoVerified:false,alertDelivered:false,productionAuthorized:false,gatesClosed:0};
};
const hasUid=()=>typeof process.getuid==='function';
const owned=s=>hasUid()&&s.uid===BigInt(process.getuid());
const sameInode=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.mode===b.mode;
const sameFile=(a,b)=>sameInode(a,b)&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
const privateRegular=s=>s.isFile()&&owned(s)&&s.nlink===1n&&(s.mode&0o7777n)===0o600n;
const dirPath=v=>typeof v==='string'&&v.length<=4096&&v!=='/'&&isAbsolute(v)&&resolve(v)===v&&!v.includes('\0');
const contained=(a,b)=>{const r=relative(a,b);return r===''||(!r.startsWith('../')&&r!=='..'&&!isAbsolute(r));};
const disjoint=(a,b)=>!contained(a,b)&&!contained(b,a);
const validCopy=v=>shape(v,['root','receiptSha256','expectedFingerprint'])&&dirPath(v.root)&&typeof v.receiptSha256==='string'&&SHA.test(v.receiptSha256)&&typeof v.expectedFingerprint==='string'&&SHA.test(v.expectedFingerprint);
function admittedConfig(input,read){
 if(!input||input.synthetic!==true||!hasUid()||!dirPath(input.stateDir)||
  !shape(input.expectedRelease,['commit','tree'])||typeof input.expectedRelease.commit!=='string'||!OID.test(input.expectedRelease.commit)||
  typeof input.expectedRelease.tree!=='string'||!OID.test(input.expectedRelease.tree)||
  !validCopy(input.backupCopy)||!disjoint(input.stateDir,input.backupCopy.root))fail('MONITOR_INPUT_INVALID');
 const allowed=read?['synthetic','stateDir','origin','expectedRelease','backupCopy']:
  ['synthetic','stateDir','origin','expectedRelease','backupCopy','expectedRevision','timeoutMs','priorBackupCopy'];
 if(Object.keys(input).some(k=>!allowed.includes(k)))fail('MONITOR_INPUT_INVALID');
 const origin=input.origin;let u;
 try{u=new URL(origin);}catch{fail('MONITOR_INPUT_INVALID');}
 if(typeof origin!=='string'||u.protocol!=='http:'||u.hostname!=='127.0.0.1'||!u.port||u.username||u.password||
    u.pathname!=='/'||u.search||u.hash||origin!==u.origin)fail('MONITOR_INPUT_INVALID');
 const release={commit:input.expectedRelease.commit,tree:input.expectedRelease.tree};
 const copyOf=v=>({root:v.root,receiptSha256:v.receiptSha256,expectedFingerprint:v.expectedFingerprint});
 const backupCopy=copyOf(input.backupCopy);
 const binding=copy=>createHash('sha256').update(JSON.stringify(['INF05_SYNTHETIC_V1',input.stateDir,origin,release.commit,release.tree,copy.root,copy.receiptSha256,copy.expectedFingerprint])).digest('hex');
 const config={origin,stateDir:input.stateDir,expectedRelease:release,backupCopy,binding:binding(backupCopy)};
 if(!read){
  const {expectedRevision,priorBackupCopy}=input,timeoutMs=input.timeoutMs??3000;
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||!Number.isInteger(timeoutMs)||timeoutMs<50||timeoutMs>10000)fail('MONITOR_INPUT_INVALID');
  Object.assign(config,{expectedRevision,timeoutMs});
  if(priorBackupCopy!==undefined){
   if(expectedRevision===0||!validCopy(priorBackupCopy)||!disjoint(input.stateDir,priorBackupCopy.root))fail('MONITOR_INPUT_INVALID');
   config.priorBinding=binding(copyOf(priorBackupCopy));
   if(config.priorBinding===config.binding)fail('MONITOR_INPUT_INVALID');
  }
 }
 return config;
}
async function maybeStat(path){
 try{return await lstat(path,{bigint:true});}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
async function checkedDir(root,expected){
 try{
  const s=await lstat(root,{bigint:true});
  if(!s.isDirectory()||!owned(s)||(s.mode&0o7777n)!==0o700n||await realpath(root)!==root||
   (expected&&!sameInode(s,expected)))fail('MONITOR_DIRECTORY_HOLD');
  return s;
 }catch{fail('MONITOR_DIRECTORY_HOLD');}
}
async function fsyncDir(root,expected){
 const fd=await open(root,C.O_RDONLY|C.O_DIRECTORY|C.O_NOFOLLOW);
 try{if(!sameInode(expected,await fd.stat({bigint:true})))fail('MONITOR_DIRECTORY_HOLD');await fd.sync();}
 finally{await fd.close();}
}
async function removeOwned(root,name,dir,identity){
 await checkedDir(root,dir);
 const path=join(root,name),s=await maybeStat(path);
 if(!s||!sameInode(s,identity)||!privateRegular(s))fail('MONITOR_PERSISTENCE_HOLD');
 await unlink(path);
}
async function checkedEntries(root){
 const names=await readdir(root);
 if(names.includes(PENDING))fail('MONITOR_BUSY_OR_INTERRUPTED');
 if(names.some(n=>n!==LOCK&&n!==STATE))fail('MONITOR_UNEXPECTED_FILE');
}
async function readState(root){
 const path=join(root,STATE),before=await maybeStat(path);
 if(!before)return null;
 if(!privateRegular(before)||before.size<1n||before.size>BigInt(MAX_STATE_BYTES))fail('MONITOR_STATE_UNSAFE');
 let fd;
 try{
  fd=await open(path,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK);
  if(!sameFile(before,await fd.stat({bigint:true})))fail('MONITOR_STATE_UNSAFE');
  const bytes=Buffer.alloc(Number(before.size)+1);let offset=0;
  while(offset<bytes.length){const r=await fd.read(bytes,offset,bytes.length-offset,offset);if(!r.bytesRead)break;offset+=r.bytesRead;}
  if(offset!==Number(before.size)||!sameFile(before,await fd.stat({bigint:true}))||!sameFile(before,await lstat(path,{bigint:true})))fail('MONITOR_STATE_UNSAFE');
  const raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset));
  return {state:decodeIncidentState(raw),raw,stat:before};
 }catch(e){fail(e.message==='MONITOR_STATE_OR_OBSERVATION_INVALID'?e.message:'MONITOR_STATE_UNSAFE');}
 finally{await fd?.close();}
}
async function withCustody(root,work){
 const dir=await checkedDir(root);
 let fd;
 try{fd=await open(join(root,LOCK),C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600);}
 catch(e){fail(e.code==='EEXIST'?'MONITOR_BUSY_OR_INTERRUPTED':'MONITOR_PERSISTENCE_HOLD');}
 let identity;
 try{
  identity=await fd.stat({bigint:true});
  if(!privateRegular(identity))fail('MONITOR_PERSISTENCE_HOLD');
  await checkedDir(root,dir);await fd.sync();await fsyncDir(root,dir);
  await checkedEntries(root);
  return await work(dir,identity);
 }finally{
  await fd.close();
  if(identity){await removeOwned(root,LOCK,dir,identity);await fsyncDir(root,dir);}
 }
}
async function publish(root,dir,lockIdentity,previous,state){
 const bytes=Buffer.from(encodeIncidentState(state));
 if(bytes.length>MAX_STATE_BYTES)fail('MONITOR_STATE_UNSAFE');
 const path=join(root,PENDING);let fd,identity,published=false;
 try{
  await checkedDir(root,dir);await checkedEntries(root);
  fd=await open(path,C.O_WRONLY|C.O_CREAT|C.O_EXCL|C.O_NOFOLLOW,0o600);
  identity=await fd.stat({bigint:true});
  if(!privateRegular(identity))fail('MONITOR_PERSISTENCE_HOLD');
  await fd.writeFile(bytes);await fd.sync();
  const written=await fd.stat({bigint:true});
  if(!sameInode(identity,written)||!privateRegular(written)||written.size!==BigInt(bytes.length)||
     !sameFile(written,await lstat(path,{bigint:true})))fail('MONITOR_PERSISTENCE_HOLD');
  await fd.close();fd=null;
  await checkedDir(root,dir);
  const lock=await lstat(join(root,LOCK),{bigint:true});
  if(!sameInode(lock,lockIdentity)||!privateRegular(lock))fail('MONITOR_PERSISTENCE_HOLD');
  const current=await readState(root);
  if(previous===null?current!==null:current===null||!sameFile(previous.stat,current.stat)||previous.raw!==current.raw)fail('MONITOR_REVISION_MISMATCH');
  if(!sameFile(written,await lstat(path,{bigint:true})))fail('MONITOR_PERSISTENCE_HOLD');
  if(previous===null){
   // No clobber on initialization, even if an unrelated file appears.
   await link(path,join(root,STATE));await unlink(path);
  }else await rename(path,join(root,STATE));
  published=true;
  await fsyncDir(root,dir);
  const persisted=await readState(root);
  if(!persisted||persisted.raw!==bytes.toString('utf8'))fail('MONITOR_PERSISTENCE_HOLD');
 }finally{
  await fd?.close();
  // A process interruption can leave a pending file. Never remove a file
  // created by somebody else or auto-break a surviving lock.
  if(identity&&!published){
   const pending=await maybeStat(path);
   if(pending&&sameInode(pending,identity)&&privateRegular(pending))await removeOwned(root,PENDING,dir,identity);
  }
 }
}
/** Caller supplies independent pins on every invocation (no discovery or
 * replay input). Changing a copy pin is explicit and CAS-bound, against the
 * exact prior pin, and only commits after actual fresh canonical copy proof. */
export async function runLocalHealthMonitor(input){
 try{
  const config=admittedConfig(input,false);
  return await withCustody(config.stateDir,async(dir,lock)=>{
   const previous=await readState(config.stateDir);
   if(previous===null&&config.expectedRevision!==0)fail('MONITOR_STATE_MISSING');
   if(previous!==null&&config.expectedRevision===0)fail('MONITOR_STATE_ALREADY_EXISTS');
   if(previous!==null){
    if(previous.state.revision!==config.expectedRevision)fail('MONITOR_REVISION_MISMATCH');
    if(previous.state.binding!==(config.priorBinding??config.binding))fail('MONITOR_PIN_MISMATCH');
    if(Date.now()<previous.state.observedAtMs)fail('MONITOR_CLOCK_REGRESSION');
   }
   const started=Date.now();
   const observed=await probeLocalHealth({origin:config.origin,timeoutMs:config.timeoutMs,expectedRelease:config.expectedRelease,backupCopy:config.backupCopy});
   const observedAtMs=Date.now();
   if(observedAtMs<started||previous&&observedAtMs<previous.state.observedAtMs)fail('MONITOR_CLOCK_REGRESSION');
   const conditions=conditionsFromPinnedProbe(observed);
   // The canonical reader applies the exact approved 24h limit at its own
   // evaluation time. This completed observation is not continuous freshness.
   if(config.priorBinding&&conditions.backup.status!=='PASS')fail('MONITOR_REPLACEMENT_UNVERIFIED');
   const state=advanceIncidentState(previous?.state??null,{binding:config.binding,observedAtMs,conditions,replaceCopy:config.priorBinding!==undefined});
   await publish(config.stateDir,dir,lock,previous,state);
   return incidentEvidence(state);
  });
 }catch(e){return hold(e?.message);}
}
export async function readLocalHealthMonitor(input){
 try{
  const config=admittedConfig(input,true);
  return await withCustody(config.stateDir,async()=>{
   const previous=await readState(config.stateDir);
   if(!previous)fail('MONITOR_STATE_MISSING');
   if(previous.state.binding!==config.binding)fail('MONITOR_PIN_MISMATCH');
   if(Date.now()<previous.state.observedAtMs)fail('MONITOR_CLOCK_REGRESSION');
   return incidentEvidence(previous.state,{historical:true});
  });
 }catch(e){return hold(e?.message);}
}
// Resolve the entry just as the canonical recovery CLIs do. Imports may
// have no on-disk argv[1] (e.g. node --eval); never run the CLI on import.
function isCliEntry(){
 try{return Boolean(process.argv[1])&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url;}
 catch{return false;}
}
if(isCliEntry()){
 const [flag,mode,stateDir,origin,commit,tree,root,receiptSha256,expectedFingerprint,rev,oldRoot,oldReceipt,oldFingerprint,...extra]=process.argv.slice(2);
 let result=hold('MONITOR_INPUT_INVALID');
 const args={synthetic:flag==='--synthetic',stateDir,origin,expectedRelease:{commit,tree},backupCopy:{root,receiptSha256,expectedFingerprint}};
 const revision=typeof rev==='string'&&/^(0|[1-9][0-9]*)$/u.test(rev)?Number(rev):NaN;
 if(extra.length===0){
  if(mode==='read'&&rev===undefined)result=await readLocalHealthMonitor(args);
  if(mode==='run'&&oldRoot===undefined)result=await runLocalHealthMonitor({...args,expectedRevision:revision});
  if(mode==='replace-copy'&&oldFingerprint!==undefined)result=await runLocalHealthMonitor({...args,expectedRevision:revision,priorBackupCopy:{root:oldRoot,receiptSha256:oldReceipt,expectedFingerprint:oldFingerprint}});
 }
 console.log(JSON.stringify(result));
 // Only a fresh observed all-condition synthetic success exits zero.
 process.exitCode=['SYNTHETIC_HEALTH_VERIFIED','SYNTHETIC_RECOVERED'].includes(result.status)?0:1;
}
