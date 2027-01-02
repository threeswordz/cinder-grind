import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, writeFile, lstat, chmod, symlink, link, readdir, rename } from 'node:fs/promises';
import { randomBytes, createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  writePrivateDocumentBytes, copyPrivateDocumentFile, readRegularDocumentBytes, removeRegularDocumentFile,
} from './private-document-io.ts';

async function fixture(fn){
  const root=await mkdtemp(join(tmpdir(),'private-document-io-'));
  try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}
}
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const mode=path=>lstat(path).then(s=>s.mode&0o777);
const exists=path=>lstat(path).then(()=>true,()=>false);
const unsafe=error=>error?.code==='DOCUMENT_FILE_UNSAFE';
test('new ordinary byte write honors read permissions, exclusive, durable and exact',()=>fixture(async root=>{
  const target=join(root,'stored');
  const bytes=randomBytes(130001);
  await writePrivateDocumentBytes(target,bytes);
  assert.equal(await mode(target),0o644 & ~process.umask());
  assert.deepEqual(await readRegularDocumentBytes(target),bytes);
  assert.equal((await lstat(target)).nlink,1);
  assert.deepEqual(await readdir(root),['stored']);
}));
test('streamed large file copy preserves bytes and leaves original unmodified',()=>fixture(async root=>{
  const source=join(root,'upload'),target=join(root,'stored');
  const bytes=randomBytes(2*1024*1024+29);
  await writeFile(source,bytes,{mode:0o600});
  await copyPrivateDocumentFile(source,target);
  assert.equal(await mode(target),0o644 & ~process.umask());
  assert.equal(hash(await readFile(target)),hash(bytes));
  assert.equal(hash(await readFile(source)),hash(bytes));
}));
test('occupied destination on buffer or copy path cannot delete or overwrite retained document',()=>fixture(async root=>{
  const source=join(root,'upload'), target=join(root,'stored');
  await writeFile(source,'new',{mode:0o600});await writeFile(target,'retained',{mode:0o600});
  await assert.rejects(writePrivateDocumentBytes(target,Buffer.from('replace')),error=>error.code==='EEXIST');
  await assert.rejects(copyPrivateDocumentFile(source,target),error=>error.code==='EEXIST');
  assert.equal(await readFile(target,'utf8'),'retained');
  assert.equal(await readFile(source,'utf8'),'new');
}));
test('destination symlink remains untouched and referenced bytes cannot be overwritten',()=>fixture(async root=>{
  const real=join(root,'retained'),target=join(root,'alias'),source=join(root,'upload');
  await writeFile(real,'retained');await writeFile(source,'new');await symlink(real,target);
  await assert.rejects(writePrivateDocumentBytes(target,Buffer.from('new')));
  await assert.rejects(copyPrivateDocumentFile(source,target));
  assert.equal((await lstat(target)).isSymbolicLink(),true);
  assert.equal(await readFile(real,'utf8'),'retained');
}));
test('unsafe source symlink, hard link and directory are rejected before destination creation',()=>fixture(async root=>{
  const real=join(root,'real'),alias=join(root,'alias'),hard=join(root,'hard'),target=join(root,'target'),dir=join(root,'dir');
  await writeFile(real,'private');await symlink(real,alias);await link(real,hard);await mkdir(dir);
  for(const source of [alias,real,hard,dir]){
    await assert.rejects(copyPrivateDocumentFile(source,target),unsafe);
    assert.equal(await exists(target),false);
  }
}));
test('retrieval rejects symlink/hardlink/directory and FIFO without following or blocking',()=>fixture(async root=>{
  const real=join(root,'real'),alias=join(root,'alias'),hard=join(root,'hard'),dir=join(root,'dir'),fifo=join(root,'fifo');
  await writeFile(real,'private');await symlink(real,alias);await link(real,hard);await mkdir(dir);
  const command=spawnSync('mkfifo',[fifo]);
  assert.equal(command.status,0);
  for(const path of [alias,real,hard,dir,fifo])await assert.rejects(readRegularDocumentBytes(path),unsafe);
}));
test('legacy 0644 regular bytes, empty legacy bytes, bounded identity read and missing file semantics',()=>fixture(async root=>{
  const legacy=join(root,'legacy'),empty=join(root,'empty');
  await writeFile(legacy,'existing legacy');await chmod(legacy,0o644);
  await writeFile(empty,'');
  assert.equal((await readRegularDocumentBytes(legacy,1024)).toString(),'existing legacy');
  assert.equal((await readRegularDocumentBytes(empty)).length,0);
  await assert.rejects(readRegularDocumentBytes(legacy,2),unsafe);
  await assert.rejects(readRegularDocumentBytes(join(root,'missing')),error=>error.code==='ENOENT');
}));
test('rollback removes only regular single-link files and is idempotent for absence',()=>fixture(async root=>{
  const target=join(root,'stored'),alias=join(root,'alias'),real=join(root,'real'),hard=join(root,'hard');
  await writePrivateDocumentBytes(target,Buffer.from('new'));
  await removeRegularDocumentFile(target);await removeRegularDocumentFile(target);
  assert.equal(await exists(target),false);
  await writeFile(real,'retained');await symlink(real,alias);await link(real,hard);
  for(const path of [alias,real,hard])await assert.rejects(removeRegularDocumentFile(path),unsafe);
  assert.equal(await readFile(real,'utf8'),'retained');
  assert.equal((await lstat(alias)).isSymbolicLink(),true);
}));
test('operator-managed root symlink to mounted directory still permits ordinary private file writes',()=>fixture(async root=>{
  const mount=join(root,'mount'),alias=join(root,'volume');
  await mkdir(mount);await symlink(mount,alias);
  const target=join(alias,'stored');
  await writePrivateDocumentBytes(target,Buffer.from('mounted bytes'));
  assert.equal(await mode(join(mount,'stored')),0o644 & ~process.umask());
  assert.equal((await readRegularDocumentBytes(target)).toString(),'mounted bytes');
}));
test('source truncation while streaming never returns success; invocation-owned partial target is cleaned',()=>fixture(async root=>{
  const source=join(root,'upload'),target=join(root,'stored');
  const bytes=Buffer.alloc(16*1024*1024,17);
  await writeFile(source,bytes);
  let done=false;
  const work=copyPrivateDocumentFile(source,target).then(()=>({ok:true}),error=>({error})).finally(()=>{done=true;});
  const deadline=Date.now()+5000;
  while(!await exists(target) && !done && Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal(await exists(target),true);
  await writeFile(source,'truncated');
  const outcome=await work;
  assert.equal(unsafe(outcome.error),true);
  assert.equal(await exists(target),false);
  assert.equal(await readFile(source,'utf8'),'truncated');
}));

test('two concurrent writers for the same path yield one winner and no loser cleanup of winner',()=>fixture(async root=>{
  const target=join(root,'stored'),source=join(root,'upload');
  const a=Buffer.from('writer A'),b=Buffer.from('writer B');
  await writeFile(source,b);
  const results=await Promise.allSettled([writePrivateDocumentBytes(target,a),copyPrivateDocumentFile(source,target)]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(results.filter(result=>result.status==='rejected'&&result.reason.code==='EEXIST').length,1);
  assert.deepEqual(await readRegularDocumentBytes(target),results[0].status==='fulfilled'?a:b);
}));

test('replacement of an open destination is denied without removing the unrelated replacement',()=>fixture(async root=>{
  const source=join(root,'upload'),target=join(root,'stored'),displaced=join(root,'displaced');
  await writeFile(source,Buffer.alloc(16*1024*1024,19));
  let done=false;
  const work=copyPrivateDocumentFile(source,target).then(()=>({ok:true}),error=>({error})).finally(()=>{done=true;});
  const deadline=Date.now()+5000;
  while(!await exists(target)&&!done&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal(await exists(target),true);
  await rename(target,displaced);
  await writeFile(target,'unrelated replacement',{mode:0o600,flag:'wx'});
  const outcome=await work;
  assert.equal(unsafe(outcome.error),true);
  assert.equal(await readFile(target,'utf8'),'unrelated replacement');
  assert.equal(await exists(displaced),true);
}));

test('operator umask preserves a separately configured read-only CHECK worker while permitting strict private volumes',()=>fixture(async root=>{
  const previous=process.umask();
  try {
    for(const [mask,expected] of [[0o022,0o644],[0o027,0o640],[0o077,0o600]]) {
      process.umask(mask);
      const source=join(root,'source-'+mask),written=join(root,'written-'+mask),copied=join(root,'copied-'+mask);
      await writeFile(source,'synthetic receiving evidence',{mode:0o600});
      await writePrivateDocumentBytes(written,Buffer.from('synthetic receiving evidence'));
      await copyPrivateDocumentFile(source,copied);
      for(const target of [written,copied]){
        assert.equal(await mode(target),expected);
        assert.equal((await mode(target)) & 0o033,0);
        assert.equal((await readRegularDocumentBytes(target)).toString(),'synthetic receiving evidence');
      }
      assert.equal(await mode(source),0o600);
    }
  } finally { process.umask(previous); }
}));
