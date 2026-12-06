import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,writeFile,chmod,chown,link,symlink,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readXpCheckDatabaseCredential as read} from './xp-check-credential-file.mjs';
const uid=process.getuid()||65530;
const synthetic='postgresql://xp_fixture:synthetic@127.0.0.1:5432/fixture?schema=public';
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'xp-credential-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const directory=join(root,'credentials');await mkdir(directory,{mode:0o700});const file=join(directory,'database-url');
 await writeFile(file,synthetic+'\n',{mode:0o600});
 if(process.getuid()===0){await chown(directory,uid,uid);await chown(file,uid,uid);}
 return {root,directory,file,run:()=>read(directory,uid)};
}
test('private synthetic credential supports owner-only read/write and read-only mode',async t=>{
 const f=await fixture(t);assert.equal(await f.run(),synthetic);await chmod(f.file,0o400);assert.equal(await f.run(),synthetic);
});
test('deny group/other access on directory or file and special mode bits',async t=>{
 const f=await fixture(t);await chmod(f.directory,0o750);await assert.rejects(f.run);await chmod(f.directory,0o700);
 for(const mode of [0o640,0o644,0o200,0o4600]){await chmod(f.file,mode);await assert.rejects(f.run);}
});
test('deny hard links, final symlinks and aliased credential directory',async t=>{
 const f=await fixture(t);const alias=join(f.root,'alias');await link(f.file,alias);await assert.rejects(f.run);await rm(alias);
 await symlink(f.directory,alias);await assert.rejects(()=>read(alias,uid));await rm(alias);
 await rm(f.file);await writeFile(alias,synthetic,{mode:0o600});await symlink(alias,f.file);await assert.rejects(f.run);
});
test('deny empty, oversized, embedded controls and malformed UTF-8; never include credential in errors',async t=>{
 const f=await fixture(t);for(const value of ['',Buffer.alloc(8193,65),'a\nb',Buffer.from([0xff])]){
  await writeFile(f.file,value);await assert.rejects(f.run,e=>!String(e).includes(synthetic));
 }
 await assert.rejects(()=>read(f.directory,0),/HOLD/);
});
