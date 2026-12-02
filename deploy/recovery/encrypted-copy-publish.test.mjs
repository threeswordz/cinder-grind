import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath,stat,readdir,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {encryptedCopyEvidence} from './encrypted-copy-evidence.mjs';
import {publishEncryptedCopy} from './encrypted-copy-publish.mjs';
const files=['database.enc','documents.enc','manifest.enc','ready.enc','receipt.json'];
async function fixture(fn){
 const root=await mkdtemp(join(await realpath(tmpdir()),'erp-publish-')),source=join(root,'source'),target=join(root,'target');
 try{
  await mkdir(source,{mode:0o700});
  for(const file of files)await writeFile(join(source,file),Buffer.alloc(140001,file),{mode:0o600});
  await writeFile(join(source,'receipt.json'),'synthetic receipt');
  const receiptSha256=createHash('sha256').update(await readFile(join(source,'receipt.json'))).digest('hex');
  const {fingerprint:expectedFingerprint}=await encryptedCopyEvidence({root:source,receiptSha256});
  await fn({root,source,target,receiptSha256,expectedFingerprint});
 }finally{await rm(root,{recursive:true,force:true});}
}
test('copies all pinned files, private modes and no false remote or authentication claim',()=>fixture(async x=>{
 const result=await publishEncryptedCopy(x);assert.equal(result.status,'ENCRYPTED_COPY_PUBLISHED_AND_MATCHED');
 assert.equal(result.offsiteLocationVerified,false);assert.equal(result.contentAuthenticated,false);assert.equal(result.productionAuthorized,false);
 assert.equal((await stat(x.target)).mode&0o777,0o700);
 for(const f of files){assert.deepEqual(await readFile(join(x.target,f)),await readFile(join(x.source,f)));assert.equal((await stat(join(x.target,f))).mode&0o777,0o600);}
}));
test('never overwrites an existing target, including successful earlier copy',()=>fixture(async x=>{
 await publishEncryptedCopy(x);await assert.rejects(()=>publishEncryptedCopy(x));
 assert.equal((await encryptedCopyEvidence({...x,root:x.target})).status,'ENCRYPTED_COPY_BYTES_MATCH');
}));
test('missing pin, source tampering, nested target and symlink parent fail closed',()=>fixture(async x=>{
 await assert.rejects(()=>publishEncryptedCopy({...x,expectedFingerprint:undefined}));
 await assert.rejects(()=>publishEncryptedCopy({...x,target:join(x.source,'nested')}));
 const alias=join(x.root,'alias');await symlink(x.root,alias);
 await assert.rejects(()=>publishEncryptedCopy({...x,target:join(alias,'target')}));
 await writeFile(join(x.source,'database.enc'),'changed');await assert.rejects(()=>publishEncryptedCopy(x));
 assert(!(await readdir(x.root)).includes('target'));
}));
