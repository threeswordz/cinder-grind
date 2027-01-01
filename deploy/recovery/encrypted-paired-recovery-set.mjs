// INF02 encrypted paired-set packaging; existing verified capture only.
import {createHash} from 'node:crypto';
import {constants,realpathSync} from 'node:fs';
import {lstat,realpath,open,mkdir,mkdtemp,readdir,rename,rm} from 'node:fs/promises';
import {dirname,resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {encryptRecoveryArtifact,verifyEncryptedRecoveryArtifact,stageDecryptedRecoveryArtifact} from './encrypted-recovery-artifact.mjs';
export function planRecoverySet(manifest,{expectedRelease,manifestSha256,manifestBytes,readySha256,readyBytes}){
 const deny=()=>{throw Error('ENCRYPTED_RECOVERY_SET_HOLD');};
 const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
 const size=x=>Number.isSafeInteger(x)&&x>0;
 if(!manifest||manifest.version!==1||typeof expectedRelease!=='string'||!/^[a-f0-9]{40}$/.test(expectedRelease)||manifest.releaseCommit!==expectedRelease||
    !hash(manifestSha256)||!hash(readySha256)||!size(manifestBytes)||manifestBytes>65536||!size(readyBytes)||readyBytes>256||
    typeof manifest.recoverySetId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(manifest.recoverySetId)||
    !Number.isSafeInteger(manifest.documentFileCount)||manifest.documentFileCount<1||manifest.emptyLocalStore!==undefined||manifest.sourceEvidenceHash!==undefined||
    typeof manifest.storageDeploymentId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(manifest.storageDeploymentId)||
    !manifest.artifacts||Object.keys(manifest.artifacts).sort().join(',')!=='database,documents')return deny();
 const created=Date.parse(manifest.createdAt);
 if(typeof manifest.createdAt!=='string'||!Number.isFinite(created)||new Date(created).toISOString().replace('.000Z','Z')!==manifest.createdAt)return deny();
 const rows=[];
 for(const [kind,artifact,encrypted] of [['database','database.dump','database.enc'],['documents','documents.tar.gz','documents.enc']]){
  const e=manifest.artifacts[kind];
  if(!e||Object.keys(e).sort().join(',')!=='bytes,file,sha256'||e.file!==artifact||!size(e.bytes)||!hash(e.sha256))return deny();
  rows.push({artifact,encrypted,plaintextSha256:e.sha256,plaintextBytes:e.bytes});
 }
 rows.push({artifact:'manifest.json',encrypted:'manifest.enc',plaintextSha256:manifestSha256,plaintextBytes:manifestBytes},
 {artifact:'RECOVERY-SET.READY',encrypted:'ready.enc',plaintextSha256:readySha256,plaintextBytes:readyBytes});
 return {version:1,releaseCommit:expectedRelease,capturedAt:manifest.createdAt,manifestSha256,artifacts:rows};
}

const hold=()=>{throw Error('ENCRYPTED_RECOVERY_SET_HOLD');};
const need=ok=>{if(!ok)hold();};
const sha=b=>createHash('sha256').update(b).digest('hex');
const SHA=/^[a-f0-9]{64}$/;
const safeDir=async p=>{need(typeof p==='string'&&p!=='/'&&resolve(p)===p&&await realpath(p)===p);const s=await lstat(p);need(s.isDirectory()&&s.uid===process.getuid()&&!(s.mode&0o077));};
const same=(a,b)=>['dev','ino','size','mode','uid','nlink','mtimeMs','ctimeMs'].every(k=>a[k]===b[k]);
async function readSmall(file,max){
 await safeDir(dirname(file));
 const s=await lstat(file);
 need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&0o077)&&s.size>0&&s.size<=max);
 const f=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 let bytes;
 try{
  need(same(s,await f.stat()));bytes=Buffer.alloc(s.size);
  for(let offset=0;offset<bytes.length;){const {bytesRead}=await f.read(bytes,offset,bytes.length-offset,offset);need(bytesRead>0);offset+=bytesRead;}
  const extra=Buffer.alloc(1);
  try{need((await f.read(extra,0,1,bytes.length)).bytesRead===0);}finally{extra.fill(0);}
  need(same(s,await f.stat())&&same(s,await lstat(file)));return bytes;
 }catch(error){bytes?.fill(0);throw error;}
 finally{await f.close();}
}
const namesEqual=(actual,expected)=>actual.slice().sort().join('\0')===expected.slice().sort().join('\0');
const disjoint=(a,b)=>a!==b&&!a.startsWith(b+'/')&&!b.startsWith(a+'/');
const keyCopy=key=>{need(Buffer.isBuffer(key)&&key.length===32);return Buffer.from(key);};
const binding=(p,a)=>({artifact:a.artifact,manifestSha256:p.manifestSha256,plaintextSha256:a.plaintextSha256});
const expectedArtifacts=[['database.dump','database.enc'],['documents.tar.gz','documents.enc'],['manifest.json','manifest.enc'],['RECOVERY-SET.READY','ready.enc']];
function validateReceipt(r,manifestSha256,expectedRelease){
 need(r&&Object.keys(r).sort().join(',')==='artifacts,capturedAt,manifestSha256,releaseCommit,version'&&r.version===1&&r.manifestSha256===manifestSha256&&SHA.test(manifestSha256)&&r.releaseCommit===expectedRelease&&/^[a-f0-9]{40}$/.test(expectedRelease)&&
 typeof r.capturedAt==='string'&&Number.isFinite(Date.parse(r.capturedAt))&&new Date(Date.parse(r.capturedAt)).toISOString().replace('.000Z','Z')===r.capturedAt&&Array.isArray(r.artifacts)&&r.artifacts.length===4);
 for(const [i,a] of r.artifacts.entries()){
  need(a&&Object.keys(a).sort().join(',')==='artifact,encrypted,plaintextBytes,plaintextSha256'&&a.artifact===expectedArtifacts[i][0]&&a.encrypted===expectedArtifacts[i][1]&&SHA.test(a.plaintextSha256)&&Number.isSafeInteger(a.plaintextBytes)&&a.plaintextBytes>0);
 }
 need(r.artifacts[2].plaintextSha256===manifestSha256);
}
async function authenticateSet(root,p,key,receiptPresent){
 await safeDir(root);
 need(namesEqual(await readdir(root),[...p.artifacts.map(a=>a.encrypted),...(receiptPresent?['receipt.json']:[])]));
 for(const a of p.artifacts){
  const result=await verifyEncryptedRecoveryArtifact({file:join(root,a.encrypted),binding:binding(p,a),key});
  need(result.plaintextBytes===a.plaintextBytes&&result.encryptedBytes===a.plaintextBytes+36);
 }
 need(namesEqual(await readdir(root),[...p.artifacts.map(a=>a.encrypted),...(receiptPresent?['receipt.json']:[])]));
}
/** Package an existing, independently verified populated legacy recovery set.
 * No capture, scheduler, external key custody, offsite transmission or restore
 * occurs here. A failed set remains incomplete; it is never overwritten. */
export async function encryptPairedRecoverySet({source,target,key,manifestSha256,expectedRelease}){
 let localKey;
 try{
  localKey=keyCopy(key);await safeDir(source);await safeDir(dirname(target));
  need(typeof target==='string'&&resolve(target)===target&&disjoint(source,target));
  need(namesEqual(await readdir(source),expectedArtifacts.map(a=>a[0])));
  const manifest=await readSmall(join(source,'manifest.json'),65536),ready=await readSmall(join(source,'RECOVERY-SET.READY'),256);
  need(sha(manifest)===manifestSha256);
  const m=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifest));
  need(ready.equals(Buffer.from(m.recoverySetId+'\n')));
  const p=planRecoverySet(m,{expectedRelease,manifestSha256,manifestBytes:manifest.length,readySha256:sha(ready),readyBytes:ready.length});
  await mkdir(target,{mode:0o700}); // exclusive; never overwrite existing set
  for(const a of p.artifacts){
   const result=await encryptRecoveryArtifact({source:join(source,a.artifact),target:join(target,a.encrypted),binding:binding(p,a),key:localKey});
   need(result.plaintextBytes===a.plaintextBytes);
  }
  await authenticateSet(target,p,localKey,false);
  need(namesEqual(await readdir(source),expectedArtifacts.map(a=>a[0])));
  const receipt=Buffer.from(JSON.stringify(p)+'\n'),receiptSha256=sha(receipt);
  // Receipt is the completion boundary; no key, raw manifest, names or paths
  // from the source database are included. Verify using an external pin.
  const f=await open(join(target,'receipt.json'),'wx',0o600);
  try{await f.writeFile(receipt);await f.sync();}finally{await f.close();}
  const checked=await verifyPairedRecoverySet({root:target,key:localKey,receiptSha256,manifestSha256,expectedRelease});
  return {...checked,receiptSha256,status:'ENCRYPTED_PAIRED_SET_CREATED'};
 }catch{hold();}finally{localKey?.fill(0);}
}
export async function verifyPairedRecoverySet({root,key,receiptSha256,manifestSha256,expectedRelease}){
 let localKey;
 try{
  localKey=keyCopy(key);await safeDir(root);need(typeof receiptSha256==='string'&&SHA.test(receiptSha256));
  const receipt=await readSmall(join(root,'receipt.json'),8192);need(sha(receipt)===receiptSha256);
  const p=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(receipt));
  validateReceipt(p,manifestSha256,expectedRelease);await authenticateSet(root,p,localKey,true);
  need(sha(await readSmall(join(root,'receipt.json'),8192))===receiptSha256);
  return {status:'ENCRYPTED_PAIRED_SET_AUTHENTICATED',artifactCount:4,manifestSha256,capturedAt:p.capturedAt,releaseCommit:expectedRelease,encryptedSetVerified:true,offsiteCopyVerified:false,restoreVerified:false,sourceCaptureIndependentlyVerified:false,productionAuthorized:false};
 }catch{hold();}finally{localKey?.fill(0);}
}

/** Stage an authenticated set into its own private, unused directory. READY is
 * made visible only after every artifact and the cross-file manifest agree. */
export async function stageDecryptedPairedRecoverySet({root,target,key,receiptSha256,manifestSha256,expectedRelease}){
 let localKey,staging,ownsTarget=false,completed=false;
 try{
  localKey=keyCopy(key);
  await safeDir(root);
  await safeDir(dirname(target));
  need(resolve(target)===target&&disjoint(root,target)&&typeof receiptSha256==='string'&&SHA.test(receiptSha256));
  const receipt=await readSmall(join(root,'receipt.json'),8192);
  need(sha(receipt)===receiptSha256);
  const plan=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(receipt));
  validateReceipt(plan,manifestSha256,expectedRelease);
  const encryptedFiles=[...plan.artifacts.map(a=>a.encrypted),'receipt.json'];
  need(namesEqual(await readdir(root),encryptedFiles));
  await mkdir(target,{mode:0o700});
  ownsTarget=true;
  staging=await mkdtemp(join(dirname(target),'.erp-restore-stage-'));
  for(const a of plan.artifacts){
   const verified=await stageDecryptedRecoveryArtifact({
    file:join(root,a.encrypted),target:join(staging,a.artifact),binding:binding(plan,a),key:localKey,
   });
   need(verified.plaintextBytes===a.plaintextBytes&&verified.encryptedBytes===a.plaintextBytes+36);
  }
  const manifest=await readSmall(join(staging,'manifest.json'),65536);
  const ready=await readSmall(join(staging,'RECOVERY-SET.READY'),256);
  const decoded=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifest));
  need(ready.equals(Buffer.from(decoded.recoverySetId+'\n')));
  const expected=planRecoverySet(decoded,{expectedRelease,manifestSha256:sha(manifest),
    manifestBytes:manifest.length,readySha256:sha(ready),readyBytes:ready.length});
  need(isDeepStrictEqual(plan,expected)&&namesEqual(await readdir(root),encryptedFiles));
  need(sha(await readSmall(join(root,'receipt.json'),8192))===receiptSha256);
  // This invocation owns the exclusive private target. The READY marker is
  // the last rename, after the file and manifest names are already complete.
  for(const a of plan.artifacts)await rename(join(staging,a.artifact),join(target,a.artifact));
  await rm(staging,{recursive:true});
  staging=undefined;
  completed=true;
  return {status:'DECRYPTED_PAIRED_SET_STAGED',artifactCount:4,manifestSha256,
    releaseCommit:expectedRelease,restoreVerified:false,productionAuthorized:false};
 }catch{hold();}finally{
  localKey?.fill(0);
  try{if(staging)await rm(staging,{recursive:true});}
  finally{if(ownsTarget&&!completed)await rm(target,{recursive:true});}
 }
}

// The key file is supplied by the operator and kept outside both sets.
// No key generation, scheduling, transfer or production setup occurs here.
async function runCommand(args){
 const [mode,expectedRelease,manifestSha256,keyFile,input,outputOrReceipt,decryptReceipt]=args;
 const usage='Usage: encrypted-paired-recovery-set.mjs <encrypt|verify|decrypt> <release SHA> <manifest SHA256> <private raw key file> <input directory> <new target directory or verify receipt SHA256> [decrypt receipt SHA256]';
 if(!['encrypt','verify','decrypt'].includes(mode)||args.length!==(mode==='decrypt'?7:6)){
  console.error(usage);
  return 2;
 }
 let key;
 try{
  need(/^[a-f0-9]{40}$/u.test(expectedRelease)&&SHA.test(manifestSha256));
  need(resolve(keyFile)===keyFile&&disjoint(keyFile,input));
  if(mode==='verify')need(SHA.test(outputOrReceipt));
  else need(disjoint(keyFile,outputOrReceipt));
  key=await readSmall(keyFile,32);
  need(key.length===32);
  const pins={key,manifestSha256,expectedRelease};
  const result=mode==='encrypt'
   ?await encryptPairedRecoverySet({...pins,source:input,target:outputOrReceipt})
   :mode==='verify'
    ?await verifyPairedRecoverySet({...pins,root:input,receiptSha256:outputOrReceipt})
    :await stageDecryptedPairedRecoverySet({...pins,root:input,target:outputOrReceipt,receiptSha256:decryptReceipt});
  console.log(JSON.stringify(result));
  return 0;
 }catch{
  console.log(JSON.stringify({status:'HOLD',code:'ENCRYPTED_RECOVERY_SET_HOLD',productionAuthorized:false}));
  return 1;
 }finally{key?.fill(0);}
}

if(process.argv[1]&&pathToFileURL(realpathSync(process.argv[1])).href===import.meta.url){
 process.exitCode=await runCommand(process.argv.slice(2));
}
