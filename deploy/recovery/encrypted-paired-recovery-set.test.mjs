import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,readdir,stat,realpath,symlink,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {planRecoverySet,encryptPairedRecoverySet,verifyPairedRecoverySet,stageDecryptedPairedRecoverySet} from './encrypted-paired-recovery-set.mjs';
function cases(check){
 const sha='a'.repeat(64),release='b'.repeat(40),args={expectedRelease:release,manifestSha256:sha,manifestBytes:100,readySha256:sha,readyBytes:20};
 const fixture=()=>({version:1,recoverySetId:'SYN-SET',createdAt:'2026-11-30T00:00:00Z',releaseCommit:release,storageDeploymentId:'SYN-STORE',documentFileCount:1,artifacts:{database:{file:'database.dump',bytes:5,sha256:sha},documents:{file:'documents.tar.gz',bytes:10,sha256:sha}}});
 const denied=(m,a=args)=>{try{planRecoverySet(m,a);return false;}catch(e){return e.message==='ENCRYPTED_RECOVERY_SET_HOLD';}};
 check('exact paired artifact list includes encrypted manifest and readiness marker',()=>{const p=planRecoverySet(fixture(),args);return p.artifacts.map(x=>x.artifact).join(',')==='database.dump,documents.tar.gz,manifest.json,RECOVERY-SET.READY'&&p.manifestSha256===sha;});
 check('foreign release and unpinned hash refused',()=>denied(fixture(),{...args,expectedRelease:'c'.repeat(40)})&&denied(fixture(),{...args,manifestSha256:'x'}));
 check('unexpected artifact and unsafe name refused',()=>{const a=fixture();a.artifacts.database.file='../other';const b=fixture();b.artifacts.extra=b.artifacts.database;return denied(a)&&denied(b);});
 check('empty special recovery variant remains explicitly gated',()=>denied({...fixture(),documentFileCount:0,emptyLocalStore:'uat-empty-local-v1'}));
 check('invalid UTC date and missing artifact hash refused',()=>{const a=fixture();a.artifacts.documents.sha256='bad';return denied(a)&&denied({...fixture(),createdAt:'2026-02-30T00:00:00Z'});});
}
cases((name,fn)=>test(name,()=>assert.equal(fn(),true)));
const sha=b=>createHash('sha256').update(b).digest('hex');
async function fixture(work){
 const root=await mkdtemp(join(await realpath(tmpdir()),'erp-paired-synthetic-')),source=join(root,'source'),target=join(root,'encrypted'),key=randomBytes(32);
 const db=Buffer.from('PGDMP synthetic only'),docs=Buffer.from('synthetic document archive'),expectedRelease='a'.repeat(40);
 const m={version:1,recoverySetId:'SYN-SET',createdAt:'2026-11-30T00:00:00Z',releaseCommit:expectedRelease,storageDeploymentId:'SYN-STORE',documentFileCount:1,artifacts:{database:{file:'database.dump',bytes:db.length,sha256:sha(db)},documents:{file:'documents.tar.gz',bytes:docs.length,sha256:sha(docs)}}};
 const manifest=Buffer.from(JSON.stringify(m)+'\n'),manifestSha256=sha(manifest);
 try{
  await mkdir(source,{mode:0o700});
  for(const [file,bytes] of [['database.dump',db],['documents.tar.gz',docs],['manifest.json',manifest],['RECOVERY-SET.READY',Buffer.from('SYN-SET\n')]])await writeFile(join(source,file),bytes,{mode:0o600});
  await work({root,source,target,key,manifestSha256,expectedRelease,db,docs});
 }finally{key.fill(0);await rm(root,{recursive:true,force:true});}
}
test('four artifacts encrypted and independently authenticated with pinned receipt',()=>fixture(async x=>{
 const result=await encryptPairedRecoverySet(x);assert.equal(result.artifactCount,4);assert.equal(result.encryptedSetVerified,true);assert.equal(result.offsiteCopyVerified,false);
 assert.deepEqual((await readdir(x.target)).sort(),['database.enc','documents.enc','manifest.enc','ready.enc','receipt.json']);
 assert.deepEqual(await readFile(join(x.source,'database.dump')),x.db);
 assert.equal((await stat(x.target)).mode&0o077,0);
 const proof=await verifyPairedRecoverySet({...x,root:x.target,receiptSha256:result.receiptSha256});assert.equal(proof.restoreVerified,false);
 await assert.rejects(()=>verifyPairedRecoverySet({...x,root:x.target,receiptSha256:'b'.repeat(64)}));
 await assert.rejects(()=>encryptPairedRecoverySet(x));
}));
test('tampered archive fails and incomplete set cannot be accepted',()=>fixture(async x=>{
 await writeFile(join(x.source,'documents.tar.gz'),'other bytes');
 await assert.rejects(()=>encryptPairedRecoverySet(x));
 assert.ok(!(await readdir(x.target)).includes('receipt.json'));
}));
test('tampered ciphertext and extra file denied after creation',()=>fixture(async x=>{
 const result=await encryptPairedRecoverySet(x),args={...x,root:x.target,receiptSha256:result.receiptSha256};
 await writeFile(join(x.target,'unexpected'),'extra',{mode:0o600});await assert.rejects(()=>verifyPairedRecoverySet(args));
 await rm(join(x.target,'unexpected'));await assert.rejects(()=>verifyPairedRecoverySet({...args,key:randomBytes(32)}));
 const file=join(x.target,'database.enc'),b=await readFile(file);b[21]^=1;await writeFile(file,b);
 await assert.rejects(()=>verifyPairedRecoverySet(args));
}));
test('source aliases, nesting, unexpected file and wrong ready marker denied',()=>fixture(async x=>{
 await assert.rejects(()=>encryptPairedRecoverySet({...x,target:join(x.source,'nested')}));
 await writeFile(join(x.source,'extra'),'private',{mode:0o600});await assert.rejects(()=>encryptPairedRecoverySet(x));
 await rm(join(x.source,'extra'));await writeFile(join(x.source,'RECOVERY-SET.READY'),'WRONG\n');await assert.rejects(()=>encryptPairedRecoverySet(x));
 assert.ok(!(await readdir(x.root)).includes('encrypted'));
}));

test('operator can encrypt and verify in separate processes using an external private key file',()=>fixture(async x=>{
 const script=fileURLToPath(new URL('./encrypted-paired-recovery-set.mjs',import.meta.url));
 const keyFile=join(x.root,'private-key');
 await writeFile(keyFile,x.key,{mode:0o600});
 const run=(mode,key,dir,last)=>{
  const result=spawnSync(process.execPath,[script,mode,x.expectedRelease,x.manifestSha256,key,dir,last],{encoding:'utf8',timeout:10000});
  assert.equal(result.stderr,'');
  assert(!result.stdout.includes(x.root));
  assert(!result.stdout.includes(x.key.toString('hex')));
  return {exitCode:result.status,receipt:JSON.parse(result.stdout)};
 };
 const linkedKey=join(x.root,'linked-key');
 await symlink(keyFile,linkedKey);
 assert.equal(run('encrypt',linkedKey,x.source,x.target).exitCode,1);
 await chmod(keyFile,0o644);
 assert.equal(run('encrypt',keyFile,x.source,x.target).exitCode,1);
 assert(!((await readdir(x.root)).includes('encrypted')));
 await chmod(keyFile,0o600);
 const result=run('encrypt',keyFile,x.source,x.target);
 assert.equal(result.exitCode,0);
 assert.equal(result.receipt.artifactCount,4);
 assert.match(result.receipt.receiptSha256,/^[a-f0-9]{64}$/u);
 const verified=run('verify',keyFile,x.target,result.receipt.receiptSha256);
 assert.equal(verified.exitCode,0);
 assert.equal(verified.receipt.status,'ENCRYPTED_PAIRED_SET_AUTHENTICATED');
 assert.equal(verified.receipt.offsiteCopyVerified,false);
 assert.equal(verified.receipt.restoreVerified,false);
 assert.equal(run('verify',keyFile,x.target,'0'.repeat(64)).exitCode,1);
 assert.equal(run('encrypt',keyFile,x.source,x.target).exitCode,1);
 assert.deepEqual(await readFile(keyFile),x.key);
}));

test('encrypted recovery stages an exact private pair and publishes READY after all four artifacts',()=>fixture(async x=>{
 const receipt=await encryptPairedRecoverySet(x);
 const target=join(x.root,'restore');
 const options={...x,root:x.target,target,receiptSha256:receipt.receiptSha256};
 const staged=await stageDecryptedPairedRecoverySet(options);
 assert.equal(staged.status,'DECRYPTED_PAIRED_SET_STAGED');
 assert.equal(staged.restoreVerified,false);
 assert.equal((await stat(target)).mode&0o777,0o700);
 for(const file of await readdir(x.source)){
  assert.deepEqual(await readFile(join(target,file)),await readFile(join(x.source,file)));
  assert.equal((await stat(join(target,file))).mode&0o777,0o600);
 }
 await assert.rejects(()=>stageDecryptedPairedRecoverySet(options));
 assert.deepEqual(await readFile(join(target,'database.dump')),x.db);
}));

test('late authentication failure removes the owned target and private staging plaintext',()=>fixture(async x=>{
 const receipt=await encryptPairedRecoverySet(x);
 const file=join(x.target,'ready.enc'),bytes=await readFile(file);
 bytes[bytes.length-1]^=1;
 await writeFile(file,bytes);
 const before=(await readdir(x.root)).sort();
 const options={...x,root:x.target,target:join(x.root,'restore'),receiptSha256:receipt.receiptSha256};
 await assert.rejects(()=>stageDecryptedPairedRecoverySet(options));
 assert.deepEqual((await readdir(x.root)).sort(),before);
}));
