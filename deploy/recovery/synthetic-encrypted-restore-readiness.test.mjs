import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,readdir,realpath,rm,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {encryptPairedRecoverySet} from './encrypted-paired-recovery-set.mjs';
import {rehearseSyntheticEncryptedRestore as rehearse} from './synthetic-encrypted-restore-readiness.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
async function fixture(fn,{duplicate=false,wrongDeployment=false}={}){
 const identity=randomBytes(16).toString('hex'),workspace=await mkdtemp(join(await realpath(tmpdir()),'erp-synthetic-recovery-'+identity+'-')),key=randomBytes(32);
 try{
  const source=join(workspace,'plain'),docs=join(workspace,'input'),encrypted=join(workspace,'encrypted');await mkdir(source,{mode:0o700});await mkdir(docs,{mode:0o700});await writeFile(join(workspace,'fixture.identity'),identity+'\n',{mode:0o600});
  const name='12345678-1234-4234-8234-123456789abc',sentinel='.construction-erp-storage-ready',content=Buffer.from('synthetic file'),sentinelBytes=Buffer.from('synthetic sentinel');
  await writeFile(join(docs,name),content);await writeFile(join(docs,sentinel),sentinelBytes);
  const archive=join(source,'documents.tar.gz');const tar=spawnSync('tar',['--create','--gzip','--file='+archive,'--directory='+docs,...(duplicate?[name,name]:[name,sentinel])],{env:{PATH:process.env.PATH,TAR_OPTIONS:''},encoding:'utf8',timeout:5000});assert.equal(tar.status,0,tar.stderr);await chmod(archive,0o600);
  const database=Buffer.from('SYNTHETIC bytes, NOT a PostgreSQL dump'),documents=await readFile(archive),expectedRelease='a'.repeat(40),setId='SYN-RESTORE';
  const manifest={version:1,recoverySetId:setId,createdAt:'2026-12-03T00:00:00Z',releaseCommit:expectedRelease,storageDeploymentId:wrongDeployment?'SYN_OTHER':'SYN_'+identity,documentFileCount:2,artifacts:{database:{file:'database.dump',bytes:database.length,sha256:sha(database)},documents:{file:'documents.tar.gz',bytes:documents.length,sha256:sha(documents)}}};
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
