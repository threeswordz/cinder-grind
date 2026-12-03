// Offline consumers of mount and restore observations. No host discovery,
// connection, restore, grant, activation, or independent attestation.
import {createHash} from 'node:crypto';
import {posix} from 'node:path';
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const match=(v,re)=>typeof v==='string'&&re.test(v);
const hex=v=>match(v,/^[a-f0-9]{64}$/u);
const sha=v=>match(v,/^[a-f0-9]{40}$/u);
const id=v=>match(v,/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/u);
const hash=b=>createHash('sha256').update(b).digest('hex');
const hold=code=>({status:'HOLD',code,productionAuthorized:false,hostExecutionVerified:false,rtoVerified:false});
const pathOk=p=>typeof p==='string'&&p.startsWith('/')&&p===posix.normalize(p)&&!p.includes('//')&&(p==='/'||!p.endsWith('/'))&&!/[\x00-\x1f\x7f]/u.test(p);
const below=(p,root)=>p!==root&&p.startsWith(root==='/'?'/':root+'/');
const decode=s=>{
 if(/\\(?!040|011|012|134)/u.test(s))throw Error('MOUNT_ENCODING');
 return s.replace(/\\(040|011|012|134)/gu,(_,n)=>({'040':' ','011':'\t','012':'\n','134':'\\'})[n]);
};
const numeric=v=>match(v,/^[1-9]\d*$/u)&&Number.isSafeInteger(Number(v));
const dev=v=>match(v,/^(?:0|[1-9]\d*):(?:0|[1-9]\d*)$/u);
const rw=v=>v.split(',').filter(x=>x==='rw'||x==='ro').join(',')==='rw';

// Expected topology must be supplied by an independent operator. The caller
// must capture mountinfo from the intended runtime mount namespace, not merely
// the interactive shell. Nested or stacked mounts require separate review.
export function verifyMountObservation(expected,raw){
 try{
  if(!exact(expected,['mountId','device','root','mountPoint','fsType'])||!numeric(expected.mountId)||!dev(expected.device)||!pathOk(expected.root)||!pathOk(expected.mountPoint)||expected.mountPoint==='/'||!match(expected.fsType,/^[A-Za-z0-9._-]+$/u))return hold('MOUNT_EXPECTATION_INVALID');
  if(typeof raw!=='string'||Buffer.byteLength(raw)>1024*1024||!raw.endsWith('\n'))return hold('MOUNT_OBSERVATION_INVALID');
  const rows=[],ids=new Set();
  for(const line of raw.slice(0,-1).split('\n')){
   const parts=line.split(' '),sep=parts.indexOf('-');
   if(sep<6||parts.length!==sep+4||parts.some(p=>!p)||!numeric(parts[0])||!numeric(parts[1])||!dev(parts[2])||ids.has(parts[0]))return hold('MOUNT_OBSERVATION_INVALID');
   ids.add(parts[0]);
   const root=decode(parts[3]),mountPoint=decode(parts[4]);
   if(!pathOk(root)||!pathOk(mountPoint))return hold('MOUNT_OBSERVATION_INVALID');
   rows.push({mountId:parts[0],parentId:parts[1],device:parts[2],root,mountPoint,fsType:parts[sep+1],writable:rw(parts[5])&&rw(parts[sep+3])});
  }
  if(rows.filter(r=>r.mountPoint==='/').length!==1)return hold('MOUNT_OBSERVATION_INVALID');
  const at=rows.filter(r=>r.mountPoint===expected.mountPoint);
  if(at.length!==1||rows.some(r=>below(r.mountPoint,expected.mountPoint)))return hold('MOUNT_MISSING_OR_AMBIGUOUS');
  if(Object.keys(expected).some(k=>at[0][k]!==expected[k]))return hold('MOUNT_IDENTITY_MISMATCH');
  if(!at[0].writable)return hold('MOUNT_READ_ONLY');
  const byId=new Map(rows.map(r=>[r.mountId,r])),seen=new Set();
  let cursor=at[0];
  while(cursor.mountPoint!=='/'){
   if(seen.has(cursor.mountId)||rows.filter(r=>r.mountPoint===cursor.mountPoint).length!==1)return hold('MOUNT_ANCESTRY_AMBIGUOUS');
   seen.add(cursor.mountId);
   const parent=byId.get(cursor.parentId);
   if(!parent||!below(cursor.mountPoint,parent.mountPoint))return hold('MOUNT_ANCESTRY_AMBIGUOUS');
   cursor=parent;
  }
  if(rows.some(r=>below(expected.mountPoint,r.mountPoint)&&!seen.has(r.mountId)&&r.mountPoint!=='/'))return hold('MOUNT_ANCESTRY_AMBIGUOUS');
  return {status:'MOUNT_OBSERVATION_MATCH',productionAuthorized:false,hostExecutionVerified:false,rtoVerified:false};
 }catch{return hold('MOUNT_OBSERVATION_INVALID');}
}

const timestamp=v=>{
 if(!match(v,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u))return NaN;
 const t=Date.parse(v);
 return Number.isFinite(t)&&(new Date(t).toISOString()===v||new Date(t).toISOString().replace('.000Z','Z')===v)?t:NaN;
};
const parse=b=>{
 if(!Buffer.isBuffer(b)||b.length===0||b.length>128*1024)throw Error('RECEIPT_BYTES_INVALID');
 const v=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b));
 if(!v||typeof v!=='object'||Array.isArray(v))throw Error('RECEIPT_BYTES_INVALID');
 return v;
};
// Consume the actual existing manifest / physical receipt / restricted runtime
// receipt shapes. Hash pins must originate outside the supplied receipt bytes;
// caller supplies an explicit drill window, not a new recovery policy.
export function verifyRestoreReceiptJoin(expected,bytes){
 try{
  if(!exact(expected,['releaseCommit','storageDeploymentId','manifestSha256','physicalSha256','runtimeSha256','notBefore','observedAt'])||!sha(expected.releaseCommit)||!id(expected.storageDeploymentId)||!['manifestSha256','physicalSha256','runtimeSha256'].every(k=>hex(expected[k])))return hold('RESTORE_EXPECTATION_INVALID');
  const lower=timestamp(expected.notBefore),upper=timestamp(expected.observedAt);
  if(!Number.isFinite(lower)||!Number.isFinite(upper)||lower>upper)return hold('RESTORE_EXPECTATION_INVALID');
  if(!exact(bytes,['manifest','physical','runtime']))return hold('RESTORE_BYTES_INVALID');
  for(const name of ['manifest','physical','runtime']){
   if(!Buffer.isBuffer(bytes[name])||bytes[name].length===0||bytes[name].length>128*1024)return hold('RESTORE_BYTES_INVALID');
   if(hash(bytes[name])!==expected[name+'Sha256'])return hold('RESTORE_BYTES_PIN_MISMATCH');
  }
  const m=parse(bytes.manifest),p=parse(bytes.physical),r=parse(bytes.runtime);
  if(m.version!==1||!match(m.recoverySetId,/^[A-Za-z0-9._-]{6,128}$/u)||m.releaseCommit!==expected.releaseCommit||m.storageDeploymentId!==expected.storageDeploymentId||!Number.isSafeInteger(m.documentFileCount)||m.documentFileCount<=0||Object.hasOwn(m,'emptyLocalStore'))return hold('RESTORE_MANIFEST_SCOPE');
  if(!exact(m.artifacts,['database','documents'])||!['database','documents'].every((k,i)=>{const a=m.artifacts[k];return exact(a,['file','bytes','sha256'])&&a.file===['database.dump','documents.tar.gz'][i]&&Number.isSafeInteger(a.bytes)&&a.bytes>0&&hex(a.sha256);}))return hold('RESTORE_MANIFEST_ARTIFACTS_INVALID');
  if(!exact(p,['version','environment','startedAt','completedAt','durationSeconds','databaseRestore','migrationStatus','documentMetadataContentConsistency','documentRuntimeOwnership','xpRuntimeRoleAdmission','xpRestoreIdentitySha256','recoveryManifestSha256'])||p.version!==1||p.environment!=='drill'||p.xpRuntimeRoleAdmission!=='PENDING_SEPARATE_VERIFICATION'||!hex(p.xpRestoreIdentitySha256)||!['databaseRestore','migrationStatus','documentMetadataContentConsistency','documentRuntimeOwnership'].every(k=>p[k]==='PASS'))return hold('RESTORE_PHYSICAL_INCOMPLETE');
  if(!exact(r,['status','physicalReceiptSha256','recoveryManifestSha256','xpRestoreIdentitySha256','verifiedAt','fullSecurityAdmission'])||r.status!=='XP_RESTORED_RUNTIME_PREFLIGHT_PASS'||r.fullSecurityAdmission!==false)return hold('RESTORE_RUNTIME_INCOMPLETE');
  if(p.recoveryManifestSha256!==expected.manifestSha256||r.recoveryManifestSha256!==expected.manifestSha256||r.physicalReceiptSha256!==expected.physicalSha256||r.xpRestoreIdentitySha256!==p.xpRestoreIdentitySha256)return hold('RESTORE_RECEIPT_LINK_MISMATCH');
  const capture=timestamp(m.createdAt),start=timestamp(p.startedAt),end=timestamp(p.completedAt),runtime=timestamp(r.verifiedAt);
  if(![capture,start,end,runtime].every(Number.isFinite)||capture>start||start<lower||end<start||runtime<end||runtime>upper||!Number.isSafeInteger(p.durationSeconds)||p.durationSeconds<0||p.durationSeconds*1000!==end-start)return hold('RESTORE_TIMELINE_INVALID');
  // Existing RTO target is 8 hours; include runtime preflight rather than
  // treating physical restore time as the full service recovery duration.
  if(runtime-start>8*60*60*1000)return hold('RESTORE_DECLARED_WINDOW_EXCEEDS_RTO');
  return {status:'RESTORE_RECEIPTS_LINKED_ONLY',declaredPhysicalSeconds:p.durationSeconds,declaredThroughRuntimePreflightMs:runtime-start,productionAuthorized:false,hostExecutionVerified:false,rtoVerified:false,fullSecurityAdmission:false};
 }catch{return hold('RESTORE_BYTES_INVALID');}
}
