// The documented layout is current -> releases/<sha>. An operator check reached
// through that link must still run, not print nothing and exit 0.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const checkout=fileURLToPath(new URL('../../',import.meta.url));
const commands=[
 'deploy/monitoring/local-health-probe.mjs',
 'deploy/recovery/encrypted-copy-evidence.mjs',
 'deploy/recovery/encrypted-copy-freshness.mjs',
 'deploy/recovery/encrypted-copy-publish.mjs',
 'deploy/recovery/encrypted-paired-recovery-set.mjs',
 'deploy/recovery/gl08-evidence-preflight.mjs',
 'deploy/recovery/postcapture-encrypted-publication.mjs',
 'deploy/recovery/recovery-capture-inspect.mjs',
 'deploy/recovery/recovery-schedule-preflight.mjs',
];
// No arguments: every command refuses before it reads or writes anything.
const run=path=>{
 const {status,stdout,stderr}=spawnSync(process.execPath,[path],{encoding:'utf8',timeout:30000});
 return {status,stdout,stderr};
};

for(const command of commands)test(command+' refuses through a symlinked checkout as it does directly',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'cli-entry-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const current=join(directory,'current');
 await symlink(checkout,current,'dir');
 const direct=run(join(checkout,command));
 assert.ok(Number.isInteger(direct.status)&&direct.status!==0,'direct run must refuse');
 assert.ok((direct.stdout+direct.stderr).trim(),'direct run must say why');
 assert.deepEqual(run(join(current,command)),direct);
});
