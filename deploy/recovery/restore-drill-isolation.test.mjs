import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,rm,cp,readdir,symlink,rename,stat,lstat,chmod} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const recovery=fileURLToPath(new URL('.',import.meta.url));
const run=(command,args,options={})=>spawnSync(command,args,{encoding:'utf8',timeout:30000,...options});
function ok(r){assert.equal(r.status,0,r.stderr+r.stdout);return r.stdout.trim();}
async function fixture(fn){
 const root=await mkdtemp(join(tmpdir(),'restore-drill-isolation-'));
 try{
  const repo=join(root,'repo'),live=join(root,'live'),stage=join(root,'20261227T000000Z-123456789abc'), bin=join(root,'bin'), log=join(root,'db-operation-log');
  await mkdir(join(repo,'deploy','recovery'),{recursive:true});
  await mkdir(join(repo,'deploy','production'),{recursive:true});
  await mkdir(join(repo,'apps','api','scripts'),{recursive:true});
  for(const n of ['restore-drill.sh','common.sh','path-safety.mjs','postgres-url.mjs','postgres-url-lib.mjs',
   'postgres-identity.mjs','verify-empty-database.mjs','xp-check-keyless-archive.mjs','manifest.mjs',
   'verify-recovery-set.sh','verify-documents-archive.sh']){
    await cp(join(recovery,n),join(repo,'deploy','recovery',n));
  }
  await cp(join(recovery,'..','production','load-env.mjs'),join(repo,'deploy','production','load-env.mjs'));
  // Only database-specific tools/readers are simulated. Real Git, shell,
  // realpath, manifest, archive listing/extraction and filesystem are used.
  await writeFile(join(repo,'apps','api','scripts','verify-production-target.mjs'),
    'if (!process.env.DATABASE_URL.includes("/target")) process.exit(1);\n');
  await writeFile(join(repo,'apps','api','scripts','verify-restored-documents.mjs'),
    'import {readFileSync} from "node:fs"; import {join} from "node:path"; if(readFileSync(join(process.env.RESTORE_STORAGE_ROOT,"document-a"),"utf8")!=="synthetic bytes") process.exit(1);\n');
  ok(run('git',['init','-q',repo]));ok(run('git',['-C',repo,'add','.']));
  ok(run('git',['-C',repo,'-c','user.name=Synthetic','-c','user.email=synthetic@example.invalid','commit','-qm','fixture']));
  const sha=ok(run('git',['-C',repo,'rev-parse','HEAD']));
  await mkdir(live);await mkdir(stage);await mkdir(bin);
  await writeFile(join(live,'.construction-erp-storage-ready'),'construction-erp-production-storage-v1:synthetic-storage\n');
  await writeFile(join(live,'document-a'),'synthetic bytes');
  await writeFile(join(stage,'database.dump'),'synthetic DB dump');
  ok(run('tar',['--create','--gzip','--directory='+live,'--file='+join(stage,'documents.tar.gz'),'.'],{env:{...process.env,TAR_OPTIONS:''}}));
  const envFile=join(root,'environment');
  await writeFile(envFile,['NODE_ENV=production','RELEASE_COMMIT='+sha,
    'DATABASE_URL=postgresql://synthetic:fixture@localhost:5432/source',
    'STORAGE_ROOT='+live,'STORAGE_DEPLOYMENT_ID=synthetic-storage'].join('\n')+'\n',{mode:0o600});
  const env={...process.env,PATH:bin+':'+process.env.PATH,PRODUCTION_ENV_FILE:envFile,
    RESTORE_ENVIRONMENT:'drill',RESTORE_DATABASE_URL:'postgresql://synthetic:fixture@localhost:5432/target',
    RESTORE_RUNTIME_UID:String(process.getuid()),RESTORE_RUNTIME_GID:String(process.getgid()),
    TEST_DB_LOG:log,TAR_OPTIONS:''};
  const mEnv={...env,DATABASE_URL:'postgresql://synthetic:fixture@localhost:5432/source',
    RELEASE_COMMIT:sha,STORAGE_DEPLOYMENT_ID:'synthetic-storage',
    RECOVERY_SET_ID:'20261227T000000Z-123456789abc',RECOVERY_CREATED_AT:'2026-12-27T00:00:00Z',
    RECOVERY_DOCUMENT_FILE_COUNT:'2',POSTGRES_SERVER_VERSION:'17.11',PG_DUMP_VERSION:'synthetic'};
  ok(run('node',[join(repo,'deploy','recovery','manifest.mjs'),'create',stage],{env:mEnv}));
  await writeFile(join(stage,'RECOVERY-SET.READY'),mEnv.RECOVERY_SET_ID+'\n',{mode:0o600});
  const shim=async(n,s)=>writeFile(join(bin,n),'#!/usr/bin/env bash\nset -euo pipefail\n'+s+'\n',{mode:0o700});
  await shim('psql',`echo psql >> "$TEST_DB_LOG"
if [[ -n "${'$'}{TEST_TAMPER_MANIFEST:-}" ]]; then printf "\\n" >> "$TEST_TAMPER_MANIFEST"; fi
case "$*" in
  *json_build_array*) case "$1" in */source) echo '["127.0.0.1",5432,"source"]';; */target) echo '["127.0.0.1",5432,"target"]';; *) exit 9;; esac;;
  *pg_largeobject_metadata*) :;;
  *to_regclass*) echo f;;
  *) exit 10;;
esac`);
  await shim('pg_dump','echo pg_dump >> "$TEST_DB_LOG"; printf "%s\\n" "-- empty fixture"');
  await shim('pg_restore',`if [[ "${'\$'}{1:-}" == --list ]]; then
    cat >/dev/null; printf "%s\\n" "; Archive created at synthetic" "1; 1 1 TABLE public synthetic owner";
  else
    echo pg_restore >> "$TEST_DB_LOG"; cat >/dev/null;
    if [[ -n "${'$'}{TEST_OCCUPY_TARGET:-}" ]]; then printf "do not overwrite" > "$TEST_OCCUPY_TARGET/document-a"; fi
  fi`);
  await shim('pnpm','echo pnpm >> "$TEST_DB_LOG"');
  const restored=(storage,source=stage,extra={})=>run('bash',[join(repo,'deploy','recovery','restore-drill.sh'),source],
   {cwd:repo,env:{...env,RESTORE_STORAGE_ROOT:storage,...extra}});
  await fn({root,repo,live,stage,bin,log,env,restored});
 }finally{await rm(root,{recursive:true,force:true});}
}
async function noDb(f){await assert.rejects(lstat(f.log),{code:'ENOENT'});}
async function missing(path){await assert.rejects(lstat(path),{code:'ENOENT'});}
test('restore target nested in verified recovery stage is refused before native DB access',()=>fixture(async f=>{
 const target=join(f.stage,'new-storage');const r=f.restored(target);
 assert.notEqual(r.status,0,r.stdout);assert.match(r.stderr,/disjoint.*recovery stage|recovery stage.*disjoint/);
 await noDb(f);await missing(target);await missing(join(f.stage,'restore-drill-evidence.json'));
}));
test('restore target alias resolving into recovery stage is refused',()=>fixture(async f=>{
 const alias=join(f.root,'stage-alias');await symlink(f.stage,alias);
 const r=f.restored(join(alias,'new-storage'));assert.notEqual(r.status,0,r.stdout);
 assert.match(r.stderr,/disjoint.*recovery stage|recovery stage.*disjoint/);
 await noDb(f);await missing(join(f.stage,'new-storage'));
}));
test('restore target inside checkout is refused before native DB access',()=>fixture(async f=>{
 const target=join(f.repo,'isolated-storage');const r=f.restored(target);
 assert.notEqual(r.status,0,r.stdout);assert.match(r.stderr,/disjoint.*repository|repository.*disjoint/);
 await noDb(f);await missing(target);
}));
test('recovery staging set inside live Documents is refused',()=>fixture(async f=>{
 const stage=join(f.live,'stage');await rename(f.stage,stage);
 const target=join(f.root,'target');const r=f.restored(target,stage);
 assert.notEqual(r.status,0,r.stdout);assert.match(r.stderr,/RECOVERY_ROOT must be outside Documents storage/);
 await noDb(f);await missing(target);await missing(join(stage,'restore-drill-evidence.json'));
}));
test('nonempty target is refused before native DB access and existing bytes survive',()=>fixture(async f=>{
 const target=join(f.root,'target');await mkdir(target);await writeFile(join(target,'keep'),'preserve');
 const r=f.restored(target);assert.notEqual(r.status,0);assert.match(r.stderr,/must be empty/);
 await noDb(f);assert.equal(await readFile(join(target,'keep'),'utf8'),'preserve');
}));
test('invalid backup artifact is refused before native DB calls or mkdir',()=>fixture(async f=>{
 const target=join(f.root,'target');await writeFile(join(f.stage,'database.dump'),'tampered');
 const r=f.restored(target);assert.notEqual(r.status,0);assert.match(r.stderr,/database.dump does not match manifest/);
 await noDb(f);await missing(target);
}));
test('isolated restore keeps source bytes, ignores ambient tar exclusions and writes receipt',()=>fixture(async f=>{
 const target=join(f.root,'target');const result=f.restored(target,f.stage,{TAR_OPTIONS:'--exclude=./document-a'});
 ok(result);
 assert.equal(await readFile(join(target,'document-a'),'utf8'),'synthetic bytes');
 assert.equal(await readFile(join(f.live,'document-a'),'utf8'),'synthetic bytes');
 const receiptPath=join(f.stage,'restore-drill-evidence.json');
 const receipt=JSON.parse(await readFile(receiptPath,'utf8'));
 assert.equal(receipt.databaseRestore,'PASS');assert.equal(receipt.xpRuntimeRoleAdmission,'PENDING_SEPARATE_VERIFICATION');
 assert.equal((await stat(receiptPath)).mode&0o777,0o600);
 assert.match(await readFile(f.log,'utf8'),/pg_restore/);
}));
test('manifest drift during native read-only probes prevents target creation and pg_restore',()=>fixture(async f=>{
 const target=join(f.root,'target');
 const r=f.restored(target,f.stage,{TEST_TAMPER_MANIFEST:join(f.stage,'manifest.json')});
 assert.notEqual(r.status,0);assert.match(r.stderr,/manifest changed before restore/);
 assert.doesNotMatch(await readFile(f.log,'utf8'),/pg_restore/);
 await missing(target);await missing(join(f.stage,'restore-drill-evidence.json'));
}));
test('late target occupancy after simulated database restoration prevents tar overwrite',()=>fixture(async f=>{
 const target=join(f.root,'target');
 const r=f.restored(target,f.stage,{TEST_OCCUPY_TARGET:target});
 assert.notEqual(r.status,0);assert.match(r.stderr,/must be empty/);
 assert.match(await readFile(f.log,'utf8'),/pg_restore/);
 assert.equal(await readFile(join(target,'document-a'),'utf8'),'do not overwrite');
 await missing(join(f.stage,'restore-drill-evidence.json'));
}));
test('unreadable target cannot be mistaken for an empty directory',t=>fixture(async f=>{
 if(process.getuid()===0){t.skip('root bypasses directory read mode');return;}
 const target=join(f.root,'target');await mkdir(target);await writeFile(join(target,'keep'),'preserve');
 await chmod(target,0o000);
 try{
   const r=f.restored(target);assert.notEqual(r.status,0);
   assert.match(r.stderr,/unable to inspect RESTORE_STORAGE_ROOT/);
   await noDb(f);
 } finally {await chmod(target,0o700);}
 assert.equal(await readFile(join(target,'keep'),'utf8'),'preserve');
}));

test('target nested in another staged recovery set or its canonical alias is refused',()=>fixture(async f=>{
 const another=join(f.root,'20261227T000001Z-123456789abc');await mkdir(another);
 await writeFile(join(another,'manifest.json'),'synthetic other manifest');
 await writeFile(join(another,'RECOVERY-SET.READY'),'synthetic other marker');
 const alias=join(f.root,'another-set-alias');await symlink(another,alias);
 for(const target of [join(another,'restore'),join(alias,'restore')]){
   const r=f.restored(target);assert.notEqual(r.status,0,r.stdout);
   assert.match(r.stderr,/outside every recovery set/);
   await noDb(f);await missing(join(another,'restore'));
 }
 assert.equal(await readFile(join(another,'manifest.json'),'utf8'),'synthetic other manifest');
}));
