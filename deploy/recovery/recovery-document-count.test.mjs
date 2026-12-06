import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const script=fileURLToPath(new URL('./verify-documents-archive.sh',import.meta.url));
const run=(archive,...count)=>spawnSync('bash',[script,archive,...count],{encoding:'utf8',timeout:10000});
async function fixture(fn){const root=await mkdtemp(join(tmpdir(),'recovery-count-'));try{const src=join(root,'src');await mkdir(src);await mkdir(join(src,'nested'));const archive=join(root,'docs.tar.gz');const pack=()=>{const result=spawnSync('tar',['--create','--gzip','--file='+archive,'--directory='+src,'.'],{encoding:'utf8',timeout:10000});assert.equal(result.status,0,result.stderr);};await fn({src,archive,pack});}finally{await rm(root,{recursive:true,force:true});}}
test('real populated archive counts regular files, not directories',()=>fixture(async({src,archive,pack})=>{await writeFile(join(src,'one'),'synthetic');await writeFile(join(src,'nested','two'),'synthetic');pack();assert.equal(run(archive,'2').status,0);for(const n of ['0','1','3']){const v=run(archive,n);assert.equal(v.status,1);assert.match(v.stderr,/file count does not match manifest/);}assert.equal(run(archive).status,0);}));
test('empty directory-only archive matches zero, not one',()=>fixture(async({archive,pack})=>{pack();assert.equal(run(archive,'0').status,0);assert.equal(run(archive,'1').status,1);}));
test('invalid counts and extra arguments are denied',()=>fixture(async({archive,pack})=>{pack();for(const n of ['','-1','01','1.0','1e3'])assert.equal(run(archive,n).status,1);assert.equal(run(archive,'0','extra').status,1);}));
test('matching count cannot bypass existing link rejection or invalid gzip',()=>fixture(async({src,archive,pack})=>{await writeFile(join(src,'one'),'synthetic');await symlink('one',join(src,'link'));pack();const v=run(archive,'1');assert.equal(v.status,1);assert.match(v.stderr,/symbolic or hard link/);await writeFile(archive,'invalid gzip');assert.notEqual(run(archive,'1').status,0);}));
