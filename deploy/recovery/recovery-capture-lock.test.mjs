import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
const lib=fileURLToPath(new URL('./recovery-capture-lock.sh',import.meta.url));
const run=(root,script)=>spawnSync('bash',['-c','set -eu; source "$1"; '+script,'bash',lib,root],{encoding:'utf8',timeout:5000});
async function fixture(fn){const root=await mkdtemp(join(tmpdir(),'capture-lock-'));try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}}
test('exclusive acquisition prevents concurrent capture and normal exit releases',()=>fixture(async root=>{
 const child=spawn('bash',['-c','set -eu; source "$1"; acquire_recovery_capture_lock "$2"; trap release_recovery_capture_lock EXIT; echo READY; read -r line','bash',lib,root]);
 const exited=once(child,'exit');
 try{
  const [ready]=await once(child.stdout,'data');assert.equal(String(ready).trim(),'READY');
  assert.equal((await stat(join(root,'.capture-in-progress'))).mode&0o777,0o700);
  assert.equal(run(root,'acquire_recovery_capture_lock "$2"').status,1);
  assert.equal(run(root,'release_recovery_capture_lock').status,0);
  child.stdin.end('done\n');assert.deepEqual(await exited,[0,null]);
  assert.equal(run(root,'acquire_recovery_capture_lock "$2"; release_recovery_capture_lock').status,0);
 }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}
}));
test('stale lock and unexpected contents fail closed; never delete another capture',()=>fixture(async root=>{
 const lock=join(root,'.capture-in-progress');await mkdir(lock,{mode:0o700});
 assert.equal(run(root,'acquire_recovery_capture_lock "$2"').status,1);
 assert.equal(run(root,'release_recovery_capture_lock').status,0);assert.ok((await stat(lock)).isDirectory());
 await rm(lock,{recursive:true});
 const result=run(root,'acquire_recovery_capture_lock "$2"; printf evidence > "$recovery_capture_lock/unknown"; release_recovery_capture_lock');
 assert.equal(result.status,1);assert.ok((await stat(join(lock,'unknown'))).isFile());
}));
test('non-directory collision and failed capture never remove an unrelated file',()=>fixture(async root=>{
 const lock=join(root,'.capture-in-progress');await writeFile(lock,'preserve',{mode:0o600});
 assert.equal(run(root,'acquire_recovery_capture_lock "$2"').status,1);assert.ok((await stat(lock)).isFile());
 await rm(lock);
 assert.equal(run(root,'acquire_recovery_capture_lock "$2"; trap release_recovery_capture_lock EXIT; false').status,1);
 assert.equal(run(root,'acquire_recovery_capture_lock "$2"; release_recovery_capture_lock').status,0);
}));
test('abrupt process death leaves a lock that prevents unattended retry',()=>fixture(async root=>{
 const child=spawn('bash',['-c','set -eu; source "$1"; acquire_recovery_capture_lock "$2"; trap release_recovery_capture_lock EXIT; echo READY; read -r line','bash',lib,root]);
 const exited=once(child,'exit');
 try{
  const [ready]=await once(child.stdout,'data');assert.equal(String(ready).trim(),'READY');
  child.kill('SIGKILL');assert.deepEqual(await exited,[null,'SIGKILL']);
  assert.equal(run(root,'acquire_recovery_capture_lock "$2"').status,1);
 }finally{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');}
}));
