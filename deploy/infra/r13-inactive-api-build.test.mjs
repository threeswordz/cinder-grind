import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,copyFileSync,writeFileSync,readFileSync,renameSync,symlinkSync,linkSync,existsSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync,execFileSync} from 'node:child_process';
const helper=fileURLToPath(new URL('../production/clean-inactive-api-build.mjs',import.meta.url));
function fixture(fn){
 const home=mkdtempSync(join(realpathSync(tmpdir()),'erp-r13-build-'));
 try{
  const releases=join(home,'releases'),stage=join(releases,'stage');mkdirSync(join(stage,'apps/api'),{recursive:true});mkdirSync(join(stage,'deploy/production'),{recursive:true});
  copyFileSync(helper,join(stage,'deploy/production/clean-inactive-api-build.mjs'));
  writeFileSync(join(stage,'.gitignore'),'dist/\n*.tsbuildinfo\n');writeFileSync(join(stage,'apps/api/source.ts'),'source');
  const env={PATH:dirname(process.execPath)+':/usr/bin:/bin',HOME:home,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'};
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,env,encoding:'utf8'}).trim();
  git(stage,'init','-q','--object-format=sha1');git(stage,'add','.');git(stage,'-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','-qm','fixture');const sha=git(stage,'rev-parse','HEAD'),root=join(releases,sha);renameSync(stage,root);
  const prior=join(releases,'a'.repeat(40));mkdirSync(prior);symlinkSync(prior,join(home,'current'));writeFileSync(join(prior,'keep'),'previous');
  const api=join(root,'apps/api'),dist=join(api,'dist');mkdirSync(dist);writeFileSync(join(dist,'stale.js'),'old');for(const f of ['tsconfig.build.tsbuildinfo','tsconfig.tsbuildinfo','keep.tsbuildinfo'])writeFileSync(join(api,f),'cache');
  const run=(action='clean',mode='upgrade',commit=sha)=>spawnSync(process.execPath,[join(root,'deploy/production/clean-inactive-api-build.mjs'),action,commit,mode],{cwd:root,env,encoding:'utf8',timeout:5000});
  fn({root,api,dist,home,prior,run});
 }finally{rmSync(home,{recursive:true,force:true});}
}
test('actual helper checks without mutation, then clears only exact inactive ignored outputs',()=>fixture(({root,api,dist,prior,run})=>{assert.equal(run('check').status,0);assert.equal(readFileSync(join(dist,'stale.js'),'utf8'),'old');const r=run();assert.equal(r.status,0,r.stderr);assert.equal(existsSync(dist),false);for(const f of ['tsconfig.build.tsbuildinfo','tsconfig.tsbuildinfo'])assert.equal(existsSync(join(api,f)),false);assert.equal(readFileSync(join(api,'keep.tsbuildinfo'),'utf8'),'cache');assert.equal(readFileSync(join(api,'source.ts'),'utf8'),'source');assert.equal(readFileSync(join(prior,'keep'),'utf8'),'previous');}));
test('active checkout refuses before touching any output',()=>fixture(({root,home,dist,run})=>{rmSync(join(home,'current'));symlinkSync(root,join(home,'current'));assert.notEqual(run().status,0);assert.equal(readFileSync(join(dist,'stale.js'),'utf8'),'old');}));
test('missing upgrade pointer, wrong SHA and dirty checkout fail closed',()=>fixture(({api,home,dist,run})=>{rmSync(join(home,'current'));assert.notEqual(run().status,0);assert.notEqual(run('clean','fresh','0'.repeat(40)).status,0);writeFileSync(join(api,'source.ts'),'dirty');assert.notEqual(run('clean','fresh').status,0);assert.equal(existsSync(dist),true);}));
test('linked output or cache refuses all deletions, preserves other release',()=>fixture(({api,dist,prior,run})=>{symlinkSync(prior,join(dist,'linked'));assert.notEqual(run().status,0);rmSync(join(dist,'linked'));rmSync(join(api,'tsconfig.tsbuildinfo'));linkSync(join(prior,'keep'),join(api,'tsconfig.tsbuildinfo'));assert.notEqual(run().status,0);assert.equal(existsSync(dist),true);assert.equal(readFileSync(join(prior,'keep'),'utf8'),'previous');}));
test('fresh empty checkout admits absent directory and cache without a current pointer',()=>fixture(({api,home,dist,run})=>{rmSync(join(home,'current'));rmSync(dist,{recursive:true});for(const f of ['tsconfig.build.tsbuildinfo','tsconfig.tsbuildinfo'])rmSync(join(api,f));assert.equal(run('check','fresh').status,0);assert.equal(run('clean','fresh').status,0);assert.equal(existsSync(dist),false);}));
