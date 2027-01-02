import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, lstat, readdir, symlink, chmod, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { publishPostcaptureEncryptedSet } from './postcapture-encrypted-publication.mjs';
import { encryptedCopyEvidence } from './encrypted-copy-evidence.mjs';
import { verifyPairedRecoverySet, stageDecryptedPairedRecoverySet } from './encrypted-paired-recovery-set.mjs';
import { checkEncryptedCopyFreshness } from './encrypted-copy-freshness.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const expectedRelease='a'.repeat(40);
const setId='SYN-SET-20261227';
const files=['database.dump','documents.tar.gz','manifest.json','RECOVERY-SET.READY'];
const encryptedFiles=['database.enc','documents.enc','manifest.enc','ready.enc','receipt.json'];
const cli=fileURLToPath(new URL('./postcapture-encrypted-publication.mjs',import.meta.url));
const mode=path=>lstat(path).then(s=>s.mode&0o777);
const present=path=>lstat(path).then(()=>true,()=>false);

async function fixture(fn, {age=120000,badTar=false}={}) {
  const root=await mkdtemp(join(await realpath(tmpdir()),'erp-postcapture-'));
  const source=join(root,setId),localParent=join(root,'local'),copyParent=join(root,'mount'),
    recordParent=join(root,'records'),keyParent=join(root,'key'),liveStorageRoot=join(root,'live');
  const localTarget=join(localParent,'encrypted'),copyTarget=join(copyParent,'replica'),
    evidenceFile=join(recordParent,'publication.json'),keyFile=join(keyParent,'key.raw');
  let key;
  try{
    for(const dir of [source,localParent,copyParent,recordParent,keyParent,liveStorageRoot])await mkdir(dir,{mode:0o700});
    key=randomBytes(32);await writeFile(keyFile,key,{mode:0o600});
    await writeFile(join(liveStorageRoot,'document.txt'),'synthetic document\n',{mode:0o600});
    if(badTar)await symlink('document.txt',join(liveStorageRoot,'unsafe-link'));
    const tar=spawnSync('tar',['-czf',join(source,'documents.tar.gz'),'-C',liveStorageRoot,'.'],{env:{...process.env,TAR_OPTIONS:''}});
    assert.equal(tar.status,0,tar.stderr?.toString());
    await chmod(join(source,'documents.tar.gz'),0o600);
    await writeFile(join(source,'database.dump'),Buffer.from('SYNTHETIC DATABASE PAYLOAD - NOT A NATIVE PG DUMP'),{mode:0o600});
    await writeFile(join(source,'RECOVERY-SET.READY'),setId+'\n',{mode:0o600});
    const [db,docs]=await Promise.all(['database.dump','documents.tar.gz'].map(name=>readFile(join(source,name))));
    const capturedAt=new Date(Date.now()-age).toISOString().replace('.000Z','Z');
    const manifest={version:1,recoverySetId:setId,createdAt:capturedAt,releaseCommit:expectedRelease,
      storageDeploymentId:'SYN-STORAGE',documentFileCount:1,artifacts:{
        database:{file:'database.dump',bytes:db.length,sha256:hash(db)},
        documents:{file:'documents.tar.gz',bytes:docs.length,sha256:hash(docs)},
      }};
    const manifestBytes=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
    await writeFile(join(source,'manifest.json'),manifestBytes,{mode:0o600});
    const config={source,localTarget,copyTarget,evidenceFile,keyFile,expectedRelease,manifestSha256:hash(manifestBytes),liveStorageRoot};
    await fn({root,config,key,capturedAt,manifest});
  }finally{key?.fill(0);await rm(root,{recursive:true,force:true});}
}

async function absentOutputs(config){
  for(const p of [config.localTarget,config.copyTarget,config.evidenceFile])assert.equal(await present(p),false,p);
}

test('actual manifest/tar verification, encryption, copy, destination authentication and exclusive receipt',()=>fixture(async({root,config,key,capturedAt})=>{
  const before=await Promise.all(files.map(f=>readFile(join(config.source,f))));
  const result=await publishPostcaptureEncryptedSet(config);
  assert.equal(result.status,'POSTCAPTURE_COPY_PUBLISHED');
  assert.equal(result.capturedAt,capturedAt);
  assert.equal(result.captureWithin24h,true);
  assert.equal(result.sourceManifestPinned,true);
  assert.equal(result.sourceArchiveVerified,true);
  assert.equal(result.copiedContentAuthenticated,true);
  assert.equal(result.encryptedCopyBytesMatched,true);
  for(const flag of ['offsiteLocationVerified','restoreVerified','nativeDatabaseVerified','productionAuthorized'])assert.equal(result[flag],false);
  assert.match(result.receiptSha256,/^[a-f0-9]{64}$/);
  assert.match(result.expectedFingerprint,/^[a-f0-9]{64}$/);
  assert.deepEqual(await readdir(config.localTarget).then(a=>a.sort()),encryptedFiles.slice().sort());
  assert.deepEqual(await readdir(config.copyTarget).then(a=>a.sort()),encryptedFiles.slice().sort());
  for(const f of encryptedFiles){
    assert.deepEqual(await readFile(join(config.copyTarget,f)),await readFile(join(config.localTarget,f)));
    assert.equal(await mode(join(config.copyTarget,f)),0o600);
  }
  assert.equal(await mode(config.localTarget),0o700);
  assert.equal(await mode(config.copyTarget),0o700);
  const evidence=await readFile(config.evidenceFile);
  assert.equal(await mode(config.evidenceFile),0o600);
  assert.equal(hash(evidence),result.evidenceSha256);
  assert.deepEqual(JSON.parse(evidence),Object.fromEntries(Object.entries(result).filter(([k])=>k!=='evidenceSha256')));
  assert.equal(evidence.includes(root),false);
  assert.equal(evidence.includes(key.toString('hex')),false);
  assert.deepEqual(await readdir(dirname(config.evidenceFile)),['publication.json']);
  const pins={root:config.copyTarget,key,receiptSha256:result.receiptSha256,manifestSha256:config.manifestSha256,expectedRelease};
  assert.equal((await verifyPairedRecoverySet(pins)).status,'ENCRYPTED_PAIRED_SET_AUTHENTICATED');
  assert.equal((await encryptedCopyEvidence({root:config.copyTarget,receiptSha256:result.receiptSha256,expectedFingerprint:result.expectedFingerprint})).status,'ENCRYPTED_COPY_BYTES_MATCH');
  assert.equal((await checkEncryptedCopyFreshness({root:config.copyTarget,receiptSha256:result.receiptSha256,expectedFingerprint:result.expectedFingerprint,expectedRelease})).status,'PINNED_COPY_CAPTURE_WITHIN_24H');
  // Actual decrypt to fresh private test target, not a DB or runtime restore.
  const decrypted=join(root,'decrypted');
  assert.equal((await stageDecryptedPairedRecoverySet({...pins,target:decrypted})).status,'DECRYPTED_PAIRED_SET_STAGED');
  for(const [i,f] of files.entries()){
    assert.deepEqual(await readFile(join(decrypted,f)),before[i]);
    assert.deepEqual(await readFile(join(config.source,f)),before[i]);
  }
}));
test('repeated invocation refuses reuse and preserves encrypted bytes and terminal receipt',()=>fixture(async({config})=>{
  const first=await publishPostcaptureEncryptedSet(config);
  const evidence=await readFile(config.evidenceFile);
  await assert.rejects(publishPostcaptureEncryptedSet(config),/POSTCAPTURE_INPUT_HOLD/);
  assert.deepEqual(await readFile(config.evidenceFile),evidence);
  assert.equal((await encryptedCopyEvidence({root:config.copyTarget,receiptSha256:first.receiptSha256,expectedFingerprint:first.expectedFingerprint})).status,'ENCRYPTED_COPY_BYTES_MATCH');
}));
test('occupied local, copy or evidence path blocks before any other output is created',()=>fixture(async({config})=>{
  await writeFile(config.evidenceFile,'earlier receipt',{mode:0o600});
  await assert.rejects(publishPostcaptureEncryptedSet(config),/INPUT_HOLD/);
  assert.equal(await present(config.localTarget),false);assert.equal(await present(config.copyTarget),false);
  assert.equal(await readFile(config.evidenceFile,'utf8'),'earlier receipt');
  await rm(config.evidenceFile);await mkdir(config.copyTarget,{mode:0o700});
  await assert.rejects(publishPostcaptureEncryptedSet(config),/INPUT_HOLD/);
  assert.equal(await present(config.localTarget),false);
  await rm(config.copyTarget,{recursive:true});await mkdir(config.localTarget,{mode:0o700});
  await assert.rejects(publishPostcaptureEncryptedSet(config),/INPUT_HOLD/);
  assert.equal(await present(config.copyTarget),false);assert.equal(await present(config.evidenceFile),false);
}));
test('wrong release or independently supplied source manifest pin holds with no output',()=>fixture(async({config})=>{
  await assert.rejects(publishPostcaptureEncryptedSet({...config,manifestSha256:'b'.repeat(64)}),/SOURCE_HOLD/);
  await assert.rejects(publishPostcaptureEncryptedSet({...config,expectedRelease:'b'.repeat(40)}),/SOURCE_HOLD/);
  await assert.rejects(publishPostcaptureEncryptedSet({...config,manifestSha256:'not-a-hash'}),/INPUT_HOLD/);
  await absentOutputs(config);
}));
test('tampered source database or mismatched READY fails before encryption',()=>fixture(async({config})=>{
  await writeFile(join(config.source,'database.dump'),'changed');
  await assert.rejects(publishPostcaptureEncryptedSet(config),/SOURCE_HOLD/);
  await absentOutputs(config);
  await writeFile(join(config.source,'RECOVERY-SET.READY'),'FOREIGN\n');
  await assert.rejects(publishPostcaptureEncryptedSet(config),/SOURCE_HOLD/);
  await absentOutputs(config);
}));
test('a checksum-correct but unsafe real Documents archive is rejected before copy',()=>fixture(async({config})=>{
  await assert.rejects(publishPostcaptureEncryptedSet(config),/SOURCE_HOLD/);
  await absentOutputs(config);
},{badTar:true}));
test('unsafe key length, key symlink or nonprivate key fails without output',()=>fixture(async({root,config})=>{
  await chmod(config.keyFile,0o644);
  await assert.rejects(publishPostcaptureEncryptedSet(config),/INPUT_HOLD/);
  await chmod(config.keyFile,0o600);
  await writeFile(config.keyFile,Buffer.alloc(31));
  await assert.rejects(publishPostcaptureEncryptedSet(config),/INPUT_HOLD/);
  const moved=join(dirname(config.keyFile),'real.raw');
  await writeFile(moved,Buffer.alloc(32),{mode:0o600});
  await rm(config.keyFile);await symlink(moved,config.keyFile);
  await assert.rejects(publishPostcaptureEncryptedSet(config),/INPUT_HOLD/);
  await absentOutputs(config);
}));
test('nested, aliased, nonprivate or shared output roots and live path fail before writes',()=>fixture(async({root,config})=>{
  const alias=join(root,'alias');await symlink(dirname(config.copyTarget),alias);
  for(const changed of [
    {localTarget:join(config.source,'nested')},
    {copyTarget:join(alias,'replica')},
    {copyTarget:join(dirname(config.localTarget),'replica')},
    {evidenceFile:join(dirname(config.localTarget),'receipt.json')},
    {copyTarget:join(config.liveStorageRoot,'replica')},
    {liveStorageRoot:dirname(config.copyTarget)},
    {localTarget:dirname(config.localTarget)+'/../local/encrypted'},
  ]) await assert.rejects(publishPostcaptureEncryptedSet({...config,...changed}),/INPUT_HOLD/);
  await chmod(dirname(config.copyTarget),0o755);
  await assert.rejects(publishPostcaptureEncryptedSet(config),/INPUT_HOLD/);
  await absentOutputs(config);
}));
test('source symlinks, hard-linked/nonprivate artifacts and extra entries are refused',()=>fixture(async({config})=>{
  const extra=join(config.source,'extra');
  await writeFile(extra,'unexpected',{mode:0o600});
  await assert.rejects(publishPostcaptureEncryptedSet(config),/INPUT_HOLD/);
  await rm(extra);
  await chmod(join(config.source,'database.dump'),0o644);
  await assert.rejects(publishPostcaptureEncryptedSet(config),/INPUT_HOLD/);
  await chmod(join(config.source,'database.dump'),0o600);
  const original=join(config.source,'database.dump');
  const hard=join(dirname(config.localTarget),'hardlink');
  await link(original,hard);
  await assert.rejects(publishPostcaptureEncryptedSet(config),/INPUT_HOLD/);
  await rm(hard);
  await rm(original);await symlink('manifest.json',original);
  await assert.rejects(publishPostcaptureEncryptedSet(config),/INPUT_HOLD/);
  await absentOutputs(config);
}));
test('future capture clock holds before encryption',()=>fixture(async({config})=>{
  await assert.rejects(publishPostcaptureEncryptedSet(config),/SOURCE_HOLD/);
  await absentOutputs(config);
},{age:-60000}));
test('older-than-24h capture still preserves matched encrypted copy and evidence, never claims RPO',()=>fixture(async({config})=>{
  const args=[config.expectedRelease,config.manifestSha256,config.keyFile,config.source,config.localTarget,config.copyTarget,config.evidenceFile,config.liveStorageRoot];
  const result=spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
  assert.equal(result.status,1,result.stderr);
  const value=JSON.parse(result.stdout);
  assert.equal(value.status,'POSTCAPTURE_COPY_PUBLISHED_RPO_HOLD');
  assert.equal(value.captureWithin24h,false);
  assert.equal(value.copiedContentAuthenticated,true);
  assert.equal(value.captureAgeSeconds>=86400,true);
  assert.equal(hash(await readFile(config.evidenceFile)),value.evidenceSha256);
  assert.equal((await encryptedCopyEvidence({root:config.copyTarget,receiptSha256:value.receiptSha256,expectedFingerprint:value.expectedFingerprint})).status,'ENCRYPTED_COPY_BYTES_MATCH');
},{age:86400000+60000}));
test('CLI successful terminal evidence and error output do not disclose private paths or key',()=>fixture(async({root,config})=>{
  const args=[config.expectedRelease,config.manifestSha256,config.keyFile,config.source,config.localTarget,config.copyTarget,config.evidenceFile,config.liveStorageRoot];
  const good=spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
  assert.equal(good.status,0,good.stderr);assert.equal(JSON.parse(good.stdout).status,'POSTCAPTURE_COPY_PUBLISHED');
  assert.equal(good.stdout.includes(root),false);assert.equal(good.stderr,'');
  const hold=spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
  assert.equal(hold.status,1);assert.deepEqual(JSON.parse(hold.stdout),{status:'HOLD',code:'POSTCAPTURE_INPUT_HOLD',offsiteLocationVerified:false,restoreVerified:false,nativeDatabaseVerified:false,productionAuthorized:false});
  assert.equal(hold.stdout.includes(root),false);assert.equal(hold.stderr,'');
}));

async function waitForPath(path, workFinished){
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
    if(await present(path))return;
    if(workFinished())break;
    await new Promise(resolve=>setTimeout(resolve,1));
  }
  assert.fail('publication did not enter expected isolated local output stage');
}
test('late independent receipt collision retains produced copies and does not replace prior evidence',()=>fixture(async({config})=>{
  let finished=false;
  const pending=publishPostcaptureEncryptedSet(config).then(value=>({value}),error=>({error})).finally(()=>{finished=true;});
  await waitForPath(config.localTarget,()=>finished);
  await writeFile(config.evidenceFile,'independent earlier record',{mode:0o600,flag:'wx'});
  const outcome=await pending;
  assert.match(outcome.error?.message??'',/POSTCAPTURE_RECORD_HOLD/);
  assert.equal(await readFile(config.evidenceFile,'utf8'),'independent earlier record');
  assert.equal(await present(config.localTarget),true);
  assert.equal(await present(config.copyTarget),true);
}));
test('source mutation after encryption starts cannot produce terminal publication evidence',()=>fixture(async({config})=>{
  let finished=false;
  const pending=publishPostcaptureEncryptedSet(config).then(value=>({value}),error=>({error})).finally(()=>{finished=true;});
  await waitForPath(config.localTarget,()=>finished);
  await writeFile(join(config.source,'database.dump'),'tampered after preflight');
  const outcome=await pending;
  assert.match(outcome.error?.message??'',/POSTCAPTURE_(?:ENCRYPT|FRESHNESS)_HOLD/);
  assert.equal(await present(config.evidenceFile),false);
  assert.equal(await present(config.source),true);
  assert.equal(await present(config.localTarget),true);
}));
