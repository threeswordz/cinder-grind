import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,chmod,chown,rename,rm,symlink,link} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {withPinnedCredentialDirectory} from './xp-check-custody.mjs';
import {readXpCheckDatabaseCredential} from './xp-check-credential-file.mjs';
import {readXpCheckKey} from './xp-check-key-file.mjs';
const uid=process.getuid()||65530,apiUid=uid===65529?65528:65529,keyId=randomUUID();
const key=Buffer.alloc(32,17),credential='postgresql://fixture:synthetic@127.0.0.1:5432/fixture?schema=public';
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'xp-custody-r8-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const directory=join(root,'keys'),documentsRoot=join(root,'documents'),credentialDir=join(root,'credentials');
 for(const d of [directory,documentsRoot,credentialDir])await mkdir(d,{mode:0o700});
 const file=join(directory,keyId+'.key'),dbFile=join(credentialDir,'database-url');
 await writeFile(file,key,{mode:0o600});await writeFile(dbFile,credential+'\n',{mode:0o400});
 if(process.getuid()===0)for(const p of [directory,file,credentialDir,dbFile])await chown(p,uid,uid);
 return {root,directory,documentsRoot,credentialDir,file,dbFile,readKey:()=>readXpCheckKey({directory,documentsRoot,keyId,signerUid:uid,apiUid}),readDb:()=>readXpCheckDatabaseCredential(credentialDir,uid)};
}
test('actual key and credential readers return exact synthetic bytes via pinned descriptor',async t=>{
 const f=await fixture(t);assert.deepEqual(await f.readKey(),key);assert.equal(await f.readDb(),credential);
});
test('actual signing reader denies insecure modes, hard links and symlinks with fixed errors',async t=>{
 const f=await fixture(t),deny=()=>assert.rejects(f.readKey,e=>e.message==='XP_CHECK_KEY_FILE_HOLD');
 await chmod(f.file,0o4600);await deny();await chmod(f.file,0o600);
 const alias=join(f.root,'alias');await link(f.file,alias);await deny();await rm(alias);
 await rename(f.file,alias);await symlink(alias,f.file);await deny();
});
test('actual database reader denies malformed and oversized credentials without exposing path or bytes',async t=>{
 const f=await fixture(t);await chmod(f.dbFile,0o600);
 for(const bytes of [Buffer.from([255]),Buffer.alloc(8193,65),Buffer.from('PRIVATE_CANARY\ncontrol')]){await writeFile(f.dbFile,bytes);await assert.rejects(f.readDb,e=>e.message==='XP_CHECK_CREDENTIAL_HOLD');}
});
test('rename and replacement during a pinned read never admit substitute secret',async t=>{
 const f=await fixture(t),old=join(f.root,'old');let observed;
 await assert.rejects(withPinnedCredentialDirectory(f.directory,()=>true,async read=>{
  await rename(f.directory,old);await mkdir(f.directory,{mode:0o700});await writeFile(f.file,Buffer.alloc(32,99),{mode:0o600});
  observed=await read(keyId+'.key',32,()=>true);assert.deepEqual(observed,key);return observed;
 }),e=>e.message==='XP_CHECK_CUSTODY_HOLD');assert.ok(observed.every(x=>x===0));
});
test('actual key reader excludes Documents overlap and same signer/API identity',async t=>{
 const f=await fixture(t);for(const overrides of [{documentsRoot:f.directory},{apiUid:uid}])await assert.rejects(readXpCheckKey({directory:f.directory,documentsRoot:f.documentsRoot,keyId,signerUid:uid,apiUid,...overrides}),e=>e.message==='XP_CHECK_KEY_FILE_HOLD');
});
