import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,readdir,realpath,rm,chmod,symlink,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {encryptPairedRecoverySet} from './encrypted-paired-recovery-set.mjs';
import {rehearseSyntheticEncryptedRestore as rehearse} from './synthetic-encrypted-restore-readiness.mjs';
import * as readiness from './synthetic-encrypted-restore-readiness.mjs';
import {encryptedCopyEvidence} from './encrypted-copy-evidence.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
async function fixture(fn,{duplicate=false,wrongDeployment=false,createdAt='2026-12-03T00:00:00Z'}={}){
 const identity=randomBytes(16).toString('hex'),workspace=await mkdtemp(join(await realpath(tmpdir()),'erp-synthetic-recovery-'+identity+'-')),key=randomBytes(32);
 try{
  const source=join(workspace,'plain'),docs=join(workspace,'input'),encrypted=join(workspace,'encrypted');await mkdir(source,{mode:0o700});await mkdir(docs,{mode:0o700});await writeFile(join(workspace,'fixture.identity'),identity+'\n',{mode:0o600});
  const name='12345678-1234-4234-8234-123456789abc',sentinel='.construction-erp-storage-ready',content=Buffer.from('synthetic file'),sentinelBytes=Buffer.from('synthetic sentinel');
  await writeFile(join(docs,name),content);await writeFile(join(docs,sentinel),sentinelBytes);
  const archive=join(source,'documents.tar.gz');const tar=spawnSync('tar',['--create','--gzip','--file='+archive,'--directory='+docs,...(duplicate?[name,name]:[name,sentinel])],{env:{PATH:process.env.PATH,TAR_OPTIONS:''},encoding:'utf8',timeout:5000});assert.equal(tar.status,0,tar.stderr);await chmod(archive,0o600);
  const database=Buffer.from('SYNTHETIC bytes, NOT a PostgreSQL dump'),documents=await readFile(archive),expectedRelease='a'.repeat(40),setId='SYN-RESTORE';
  const manifest={version:1,recoverySetId:setId,createdAt,releaseCommit:expectedRelease,storageDeploymentId:wrongDeployment?'SYN_OTHER':'SYN_'+identity,documentFileCount:2,artifacts:{database:{file:'database.dump',bytes:database.length,sha256:sha(database)},documents:{file:'documents.tar.gz',bytes:documents.length,sha256:sha(documents)}}};
  const manifestBytes=Buffer.from(JSON.stringify(manifest)+'\n'),manifestSha256=sha(manifestBytes);
  for(const [n,b] of [['database.dump',database],['manifest.json',manifestBytes],['RECOVERY-SET.READY',Buffer.from(setId+'\n')]])await writeFile(join(source,n),b,{mode:0o600});
  const receipt=await encryptPairedRecoverySet({source,target:encrypted,key,manifestSha256,expectedRelease});
  const expectedDocuments=[{name,bytes:content.length,sha256:sha(content)},{name:sentinel,bytes:sentinelBytes.length,sha256:sha(sentinelBytes)}];
  const args={workspace,identity,key,receiptSha256:receipt.receiptSha256,manifestSha256,expectedRelease,expectedDocuments},before=(await readdir(workspace)).sort();
  await fn({args,encrypted,before});assert.deepEqual((await readdir(workspace)).sort(),before,'no plaintext rehearsal scratch remains');assert.deepEqual(await readFile(join(source,'database.dump')),database);
 }finally{key.fill(0);await rm(workspace,{recursive:true,force:true});}
}
test('authenticated four-artifact pair restores exact synthetic document bytes and cleans scratch',()=>fixture(async({args})=>{const v=await rehearse(args);assert.equal(v.status,'SYNTHETIC_ENCRYPTED_DOCUMENT_RESTORE_VERIFIED');assert.equal(v.authenticatedArtifacts,4);assert.equal(v.documentObjectsVerified,2);assert.equal(v.databaseRestoreVerified,false);assert.equal(v.runtimeRestoreVerified,false);assert.equal(v.productionAuthorized,false);}));
test('valid GCM authentication and manifest count cannot rescue duplicate archive objects',()=>fixture(async({args})=>{assert.equal((await rehearse(args)).status,'HOLD');},{duplicate:true}));
test('wrong deployment identity, independent document hash or fixture identity hold',async()=>{await fixture(async({args})=>assert.equal((await rehearse(args)).status,'HOLD'),{wrongDeployment:true});await fixture(async({args})=>{const docs=structuredClone(args.expectedDocuments);docs[0].sha256='0'.repeat(64);assert.equal((await rehearse({...args,expectedDocuments:docs})).status,'HOLD');assert.equal((await rehearse({...args,identity:'0'.repeat(32)})).status,'HOLD');});});
test('wrong key, receipt pin or late ciphertext tampering never leaves plaintext scratch',()=>fixture(async({args,encrypted})=>{const wrong=randomBytes(32);try{assert.equal((await rehearse({...args,key:wrong})).status,'HOLD');}finally{wrong.fill(0);}assert.equal((await rehearse({...args,receiptSha256:'0'.repeat(64)})).status,'HOLD');const f=join(encrypted,'ready.enc'),bytes=await readFile(f);bytes[bytes.length-1]^=1;await writeFile(f,bytes);assert.equal((await rehearse(args)).status,'HOLD');}));

async function copyRehearse(args){return readiness.rehearseSyntheticEncryptedCopyRestore(args);}
async function pinCopy(args,encrypted){const {fingerprint:expectedFingerprint}=await encryptedCopyEvidence({root:encrypted,receiptSha256:args.receiptSha256});return {...args,expectedFingerprint,nowMs:Date.parse('2026-12-03T01:00:00Z')};}
async function copyScratch(args){return (await readdir(await realpath(tmpdir()))).filter(n=>n.startsWith('erp-synthetic-copy-'+args.identity+'-'));}
test('copy rehearsal publishes separate private workspace, restores from exact authenticated copy, rechecks both and removes copy',()=>fixture(async({args,encrypted})=>{
 const input=await pinCopy(args,encrypted),before=await copyScratch(args);const result=await copyRehearse(input);
 assert.equal(result.status,'SYNTHETIC_ENCRYPTED_COPY_DOCUMENT_RESTORE_VERIFIED');assert.equal(result.authenticatedArtifacts,4);assert.equal(result.documentObjectsVerified,2);
 assert.equal(result.copyPublished,true);assert.equal(result.sourceAndCopyRechecked,true);assert.equal(result.databaseRestoreVerified,false);assert.equal(result.offsiteLocationVerified,false);assert.equal(result.runtimeRestoreVerified,false);assert.equal(result.productionAuthorized,false);
 assert.deepEqual(await copyScratch(args),before);assert.equal((await encryptedCopyEvidence({root:encrypted,receiptSha256:args.receiptSha256,expectedFingerprint:input.expectedFingerprint})).status,'ENCRYPTED_COPY_BYTES_MATCH');
}));
test('copy rehearsal denies stale/future capture, missing/wrong copy pin and wrong release before retaining any copy',()=>fixture(async({args,encrypted})=>{
 const input=await pinCopy(args,encrypted),before=await copyScratch(args);
 for(const changes of [{nowMs:Date.parse('2026-12-04T00:00:00.001Z')},{nowMs:Date.parse('2026-12-02T23:59:59.999Z')},{expectedFingerprint:undefined},{expectedFingerprint:'0'.repeat(64)},{expectedRelease:'b'.repeat(40)}])assert.equal((await copyRehearse({...input,...changes})).status,'HOLD');
 assert.deepEqual(await copyScratch(args),before);
}));
test('copy rehearsal denies independently pinned tamper, wrong key and unsafe source without leaked scratch',()=>fixture(async({args,encrypted})=>{
 const input=await pinCopy(args,encrypted),before=await copyScratch(args),wrong=randomBytes(32);
 try{assert.equal((await copyRehearse({...input,key:wrong})).status,'HOLD');}finally{wrong.fill(0);}
 const file=join(encrypted,'ready.enc'),original=await readFile(file),changed=Buffer.from(original);changed[changed.length-1]^=1;await writeFile(file,changed);
 assert.equal((await copyRehearse(input)).status,'HOLD');await writeFile(file,original);
 const saved=encrypted+'-saved';await rename(encrypted,saved);try{await symlink(saved,encrypted);assert.equal((await copyRehearse(input)).status,'HOLD');}finally{await rm(encrypted,{force:true});await rename(saved,encrypted);}
 assert.deepEqual(await copyScratch(args),before);
}));
test('copy rehearsal cleans both temporary workspaces when authenticated archive or document inventory is invalid',async()=>{
 await fixture(async({args,encrypted})=>{const input=await pinCopy(args,encrypted),before=await copyScratch(args);assert.equal((await copyRehearse(input)).status,'HOLD');assert.deepEqual(await copyScratch(args),before);},{duplicate:true});
 await fixture(async({args,encrypted})=>{const input=await pinCopy(args,encrypted),before=await copyScratch(args),expectedDocuments=structuredClone(args.expectedDocuments);expectedDocuments[0].sha256='0'.repeat(64);assert.equal((await copyRehearse({...input,expectedDocuments})).status,'HOLD');assert.deepEqual(await copyScratch(args),before);});
});
test('copy restore rechecks both original and copied ciphertext after real tar extraction',async()=>{
 for(const target of ['source','copy'])await fixture(async({args,encrypted})=>{
  const input=await pinCopy(args,encrypted),before=await copyScratch(args),bin=join(args.workspace,'shim'),shim=join(bin,'tar'),marker=join(args.workspace,'tampered');
  const oldPath=process.env.PATH;const lookup=spawnSync('which',['tar'],{encoding:'utf8'});assert.equal(lookup.status,0);const tar=lookup.stdout.trim();
  await mkdir(bin,{mode:0o700});
  // The shim delegates to the real tar. Only its extract invocation changes
  // a synthetic ready ciphertext after authenticated staging has completed.
  const script=`#!${process.execPath}
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
if(process.argv.includes('--extract')){
 const root=${JSON.stringify(await realpath(tmpdir()))},prefix=${JSON.stringify('erp-synthetic-copy-'+args.identity+'-')};
 const dir=${JSON.stringify(target)}==='source'?${JSON.stringify(encrypted)}:path.join(root,fs.readdirSync(root).find(x=>x.startsWith(prefix)),'encrypted');
 const f=path.join(dir,'ready.enc'),bytes=fs.readFileSync(f);bytes[bytes.length-1]^=1;fs.writeFileSync(f,bytes);fs.writeFileSync(${JSON.stringify(marker)},'tampered');
}
const r=cp.spawnSync(${JSON.stringify(tar)},process.argv.slice(2),{stdio:'inherit'});process.exit(r.status??1);
`;
  try{
   await writeFile(shim,script,{mode:0o700});process.env.PATH=bin+':'+oldPath;
   const result=await copyRehearse(input);assert.equal(result.status,'HOLD');
   assert.equal(await readFile(marker,'utf8'),'tampered');assert.deepEqual(await copyScratch(args),before);
  }finally{process.env.PATH=oldPath;await rm(bin,{recursive:true,force:true});await rm(marker,{force:true});}
 });
});
