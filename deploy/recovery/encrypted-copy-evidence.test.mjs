import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath,chmod,link,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {encryptedCopyEvidence} from './encrypted-copy-evidence.mjs';
const files=['database.enc','documents.enc','manifest.enc','ready.enc','receipt.json'];
async function fixture(fn){
 const root=await mkdtemp(join(await realpath(tmpdir()),'erp-copy-'));
 const source=join(root,'source'),target=join(root,'target');
 try{
  for(const dir of [source,target]){
   await mkdir(dir,{mode:0o700});
   for(const file of files)await writeFile(join(dir,file),Buffer.from('synthetic '+file),{mode:0o600});
  }
  const receiptSha256=createHash('sha256').update(await readFile(join(source,'receipt.json'))).digest('hex');
  const p=await encryptedCopyEvidence({root:source,receiptSha256});
  await fn({root,source,target,receiptSha256,expectedFingerprint:p.fingerprint});
 }finally{await rm(root,{recursive:true,force:true});}
}
test('separately copied ciphertext matches retained fingerprint without authentication or location claim',()=>fixture(async x=>{
 const result=await encryptedCopyEvidence({...x,root:x.target});
 assert.equal(result.status,'ENCRYPTED_COPY_BYTES_MATCH');assert.equal(result.artifactCount,5);
 for(const k of ['contentAuthenticated','offsiteLocationVerified','restoreVerified','productionAuthorized'])assert.equal(result[k],false);
}));
test('same-length tamper, changed receipt and incorrect external pin denied',()=>fixture(async x=>{
 const args={...x,root:x.target};
 await assert.rejects(()=>encryptedCopyEvidence({...args,receiptSha256:'0'.repeat(64)}));
 await assert.rejects(()=>encryptedCopyEvidence({...args,expectedFingerprint:'0'.repeat(64)}));
 const path=join(x.target,'documents.enc'),b=await readFile(path);b[0]^=1;await writeFile(path,b);
 await assert.rejects(()=>encryptedCopyEvidence(args));
}));
test('extra, missing, symlink, hardlink and public-mode artifacts denied',()=>fixture(async x=>{
 const args={...x,root:x.target},path=join(x.target,'database.enc'),extra=join(x.target,'extra');
 await writeFile(extra,'x',{mode:0o600});await assert.rejects(()=>encryptedCopyEvidence(args));await rm(extra);
 await chmod(path,0o644);await assert.rejects(()=>encryptedCopyEvidence(args));await rm(path);
 await assert.rejects(()=>encryptedCopyEvidence(args));
 await symlink(join(x.source,'database.enc'),path);await assert.rejects(()=>encryptedCopyEvidence(args));await rm(path);
 await link(join(x.source,'database.enc'),path);await assert.rejects(()=>encryptedCopyEvidence(args));
}));
test('CLI requires explicit retained pins and returns bounded evidence',()=>fixture(async x=>{
 const script=fileURLToPath(new URL('./encrypted-copy-evidence.mjs',import.meta.url));
 const run=(...args)=>spawnSync(process.execPath,[script,...args],{encoding:'utf8',timeout:10000});
 const a=run('fingerprint',x.source,x.receiptSha256);assert.equal(a.status,0);assert.equal(JSON.parse(a.stdout).fingerprint,x.expectedFingerprint);
 const b=run('compare',x.target,x.receiptSha256,x.expectedFingerprint);assert.equal(b.status,0);assert.equal(JSON.parse(b.stdout).status,'ENCRYPTED_COPY_BYTES_MATCH');assert(!b.stdout.includes(x.root));
 assert.equal(run('compare',x.target,x.receiptSha256).status,1);
}));
