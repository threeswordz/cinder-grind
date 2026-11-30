import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomBytes} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm,stat,readdir,symlink,link,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {encryptRecoveryArtifact,verifyEncryptedRecoveryArtifact} from './encrypted-recovery-artifact.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
async function fixture(work){
 const root=await mkdtemp(join(await realpath(tmpdir()),'erp-inf02-synthetic-'));
 const source=join(root,'database.dump'),target=join(root,'database.enc');
 const bytes=Buffer.concat([Buffer.from('PGDMP SYNTHETIC ONLY '),randomBytes(150000)]),key=randomBytes(32);
 const binding={artifact:'database.dump',manifestSha256:sha('synthetic manifest'),plaintextSha256:sha(bytes)};
 try{await writeFile(source,bytes,{mode:0o600});await work({root,source,target,bytes,key,binding});}
 finally{key.fill(0);await rm(root,{recursive:true,force:true});}
}
test('streams synthetic artifact, checks exact bytes, private ciphertext and no plaintext output',()=>fixture(async x=>{
 const result=await encryptRecoveryArtifact(x);assert.equal(result.plaintextBytes,x.bytes.length);
 assert.equal(result.sourceChanged,false);assert.equal(result.offsiteCopyVerified,false);
 assert.equal((await stat(x.target)).mode&0o077,0);
 assert.deepEqual(await readFile(x.source),x.bytes);
 assert.ok(!(await readFile(x.target)).includes(Buffer.from('PGDMP SYNTHETIC ONLY ')));
 assert.equal((await verifyEncryptedRecoveryArtifact({file:x.target,binding:x.binding,key:x.key})).plaintextWritten,false);
 assert.deepEqual((await readdir(x.root)).sort(),['database.dump','database.enc']);
}));
test('rejects wrong key, manifest, artifact identity and expected plaintext hash',()=>fixture(async x=>{
 await encryptRecoveryArtifact(x);const args={file:x.target,binding:x.binding,key:x.key};
 await assert.rejects(()=>verifyEncryptedRecoveryArtifact({...args,key:randomBytes(32)}));
 for(const change of [{manifestSha256:sha('other')},{artifact:'documents.tar.gz'},{plaintextSha256:sha('other bytes')}])await assert.rejects(()=>verifyEncryptedRecoveryArtifact({...args,binding:{...x.binding,...change}}));
}));
test('rejects changed ciphertext, truncation and appended bytes',()=>fixture(async x=>{
 await encryptRecoveryArtifact(x);const data=await readFile(x.target),args={file:x.target,binding:x.binding,key:x.key};
 const tamper=Buffer.from(data);tamper[25]^=1;await writeFile(x.target,tamper);await assert.rejects(()=>verifyEncryptedRecoveryArtifact(args));
 await writeFile(x.target,data.subarray(0,-1));await assert.rejects(()=>verifyEncryptedRecoveryArtifact(args));
 await writeFile(x.target,Buffer.concat([data,Buffer.from('extra')]));await assert.rejects(()=>verifyEncryptedRecoveryArtifact(args));
}));
test('existing target is never overwritten and failed capture leaves no partial artifact',()=>fixture(async x=>{
 await writeFile(x.target,'existing',{mode:0o600});await assert.rejects(()=>encryptRecoveryArtifact(x));
 assert.equal(await readFile(x.target,'utf8'),'existing');
 const other=join(x.root,'other.enc');await assert.rejects(()=>encryptRecoveryArtifact({...x,target:other,binding:{...x.binding,plaintextSha256:sha('not source')}}));
 assert.deepEqual((await readdir(x.root)).sort(),['database.dump','database.enc']);
}));
test('rejects symlink, hardlink and unapproved file identities',()=>fixture(async x=>{
 const alias=join(x.root,'alias');await symlink(x.source,alias);await assert.rejects(()=>encryptRecoveryArtifact({...x,source:alias}));
 const hard=join(x.root,'hard');await link(x.source,hard);await assert.rejects(()=>encryptRecoveryArtifact(x));
 await assert.rejects(()=>encryptRecoveryArtifact({...x,binding:{...x.binding,artifact:'private.key'}}));
 assert.deepEqual((await readdir(x.root)).sort(),['alias','database.dump','hard']);
}));
