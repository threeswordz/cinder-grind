import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,readdir,realpath,rm,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {gzipSync,gunzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {encryptPairedRecoverySet,verifyPairedRecoverySet} from './encrypted-paired-recovery-set.mjs';
import {rehearseSyntheticEncryptedRestore as rehearse} from './synthetic-encrypted-restore-readiness.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const here=fileURLToPath(new URL('.',import.meta.url));
async function fixture(mode,fn){const identity=randomBytes(16).toString('hex'),workspace=await mkdtemp(join(await realpath(tmpdir()),'erp-synthetic-recovery-'+identity+'-')),key=randomBytes(32);try{
 const source=join(workspace,'plain'),docs=join(workspace,'input'),encrypted=join(workspace,'encrypted');await mkdir(source,{mode:0o700});await mkdir(docs,{mode:0o700});await writeFile(join(workspace,'fixture.identity'),identity+'\n',{mode:0o600});
 const name='12345678-1234-4234-8234-123456789abc',sentinel='.construction-erp-storage-ready',body=Buffer.from('synthetic file'),mark=Buffer.from('synthetic sentinel');await writeFile(join(docs,name),body);await writeFile(join(docs,sentinel),mark);
 const archive=join(source,'documents.tar.gz');const packed=spawnSync('tar',['--format=ustar','--create','--gzip','--file='+archive,'--directory='+docs,name,sentinel],{env:{PATH:process.env.PATH,TAR_OPTIONS:''},encoding:'utf8',timeout:5000});assert.equal(packed.status,0,packed.stderr);await chmod(archive,0o600);
 const normal=gunzipSync(await readFile(archive));if(mode==='hidden')await writeFile(archive,gzipSync(Buffer.concat([normal,normal])));if(mode==='oversized')await writeFile(archive,gzipSync(Buffer.concat([normal,Buffer.alloc(2*1024*1024)])));
 const database=Buffer.from('synthetic NOT PostgreSQL'),documents=await readFile(archive),expectedRelease='a'.repeat(40),setId='SYN-RESTORE';
 const manifest={version:1,recoverySetId:setId,createdAt:'2026-12-03T00:00:00Z',releaseCommit:expectedRelease,storageDeploymentId:'SYN_'+identity,documentFileCount:2,artifacts:{database:{file:'database.dump',bytes:database.length,sha256:sha(database)},documents:{file:'documents.tar.gz',bytes:documents.length,sha256:sha(documents)}}};
 const manifestBytes=Buffer.from(JSON.stringify(manifest)+'\n'),manifestSha256=sha(manifestBytes);for(const [n,b] of [['database.dump',database],['manifest.json',manifestBytes],['RECOVERY-SET.READY',Buffer.from(setId+'\n')]])await writeFile(join(source,n),b,{mode:0o600});
 const receipt=await encryptPairedRecoverySet({source,target:encrypted,key,manifestSha256,expectedRelease});const args={workspace,identity,key,receiptSha256:receipt.receiptSha256,manifestSha256,expectedRelease,expectedDocuments:[{name,bytes:body.length,sha256:sha(body)},{name:sentinel,bytes:mark.length,sha256:sha(mark)}]};
 const authenticated=await verifyPairedRecoverySet({...args,root:encrypted});assert.equal(authenticated.status,'ENCRYPTED_PAIRED_SET_AUTHENTICATED');const before=(await readdir(workspace)).sort();await fn({args,source});assert.deepEqual((await readdir(workspace)).sort(),before);assert.deepEqual(await readFile(archive),documents);
 }finally{key.fill(0);await rm(workspace,{recursive:true,force:true});}}
test('changed authenticated restore path verifies exact bounded inventory before extraction',()=>fixture('valid',async({args})=>{const v=await rehearse(args);assert.equal(v.status,'SYNTHETIC_ENCRYPTED_DOCUMENT_RESTORE_VERIFIED');assert.equal(v.documentObjectsVerified,2);assert.equal(v.databaseRestoreVerified,false);assert.equal(v.productionAuthorized,false);}));
test('authenticated hidden tar members after end marker pass old listing but fail exact inventory',()=>fixture('hidden',async({args,source})=>{const legacy=spawnSync('bash',[join(here,'verify-recovery-set.sh'),source],{env:{PATH:process.env.PATH},encoding:'utf8',timeout:5000});assert.equal(legacy.status,0,legacy.stderr);assert.equal((await rehearse(args)).status,'HOLD');}));
test('authenticated excessive decompressed padding is held with no plaintext scratch',()=>fixture('oversized',async({args})=>{assert.equal((await rehearse(args)).status,'HOLD');}));
