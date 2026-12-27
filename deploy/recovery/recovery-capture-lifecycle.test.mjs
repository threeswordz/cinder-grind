import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFile,mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
const here=fileURLToPath(new URL('.',import.meta.url));
const setName='20261202T000000Z-aaaaaaaaaaaa';
async function fixture(fn){
 const dir=await mkdtemp(join(tmpdir(),'capture-lifecycle-'));
 const root=join(dir,'recovery'),storage=join(dir,'storage'),bin=join(dir,'bin');
 try{
  for(const path of [root,storage,bin])await mkdir(path,{mode:0o700});
  for(const name of ['create-recovery-set.sh','recovery-capture-lock.sh'])await copyFile(join(here,name),join(dir,name));
  await writeFile(join(storage,'synthetic.txt'),'fixture');
  await writeFile(join(dir,'common.sh'),`RECOVERY_DIR="$FIXTURE_DIR"\nREPO_ROOT="$FIXTURE_DIR"\nRELEASE_COMMIT=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\nDATABASE_URL=synthetic\nfail(){ echo "$*" >&2; exit 1; }\nrequire_env(){ :; }\nassert_source_storage_identity(){ :; }\nassert_xp_check_keyless_archive(){ :; }\nprepare_native_postgres_auth(){ native_database_url=synthetic; source_pgpass_file=synthetic; }\ncleanup_native_postgres_auth(){ :; }\numask 077\n`);
  const commands={
   node:`case "$1" in */path-safety.mjs) printf '%s\\n' "$3";; */manifest.mjs) case "$2" in create) printf fixture > "$3/manifest.json";; seal) test -f "$3/manifest.json"; [[ "$FAIL_VERIFY" != YES ]] || exit 1; printf '%s\\n' "$(basename "$3")" > "$3/RECOVERY-SET.READY";; verify) [[ "$FAIL_VERIFY" != YES ]] && test -f "$3/RECOVERY-SET.READY";; *) exit 1;; esac;; *) :;; esac`,
   pg_dump:`if [[ "$1" == --version ]]; then echo 'pg_dump fixture'; else printf synthetic-dump; fi`,
   pg_restore:':',psql:`echo fixture`,date:`case "$*" in *%Y%m%d*) echo 20261202T000000Z;; *) echo 2026-12-02T00:00:00Z;; esac`,
  };
  for(const [name,body] of Object.entries(commands))await writeFile(join(bin,name),'#!/usr/bin/env bash\nset -eu\n'+body+'\n',{mode:0o700});
  const run=(extra={})=>spawnSync('bash',[join(dir,'create-recovery-set.sh')],{cwd:dir,env:{...process.env,PATH:bin+':'+process.env.PATH,FIXTURE_DIR:dir,RECOVERY_ROOT:root,STORAGE_ROOT:storage,RECOVERY_SITE_OFFLINE_CONFIRMED:'YES',FAIL_VERIFY:'NO',...extra},encoding:'utf8',timeout:5000});
  await fn({root,run});
 }finally{await rm(dir,{recursive:true,force:true});}
}
test('existing incomplete capture is preserved, retry holds and lock releases',()=>fixture(async({root,run})=>{
 const existing=join(root,setName);await mkdir(existing);await writeFile(join(existing,'evidence'),'preserve');
 const result=run();assert.equal(result.status,1,result.stderr);assert.equal(await readFile(join(existing,'evidence'),'utf8'),'preserve');assert.deepEqual(await readdir(root),[setName]);
}));
test('failed final verification cleans only newly created set; offline gate and lock hold',()=>fixture(async({root,run})=>{
 assert.equal(run({RECOVERY_SITE_OFFLINE_CONFIRMED:'NO'}).status,1);assert.deepEqual(await readdir(root),[]);
 await mkdir(join(root,'.capture-in-progress'));assert.equal(run().status,1);assert.deepEqual(await readdir(root),['.capture-in-progress']);await rm(join(root,'.capture-in-progress'),{recursive:true});
 assert.equal(run({FAIL_VERIFY:'YES'}).status,1);assert.deepEqual(await readdir(root),[]);
}));
test('successful synthetic capture retains verified set and releases lock',()=>fixture(async({root,run})=>{
 const result=run();assert.equal(result.status,0,result.stderr);assert.deepEqual(await readdir(root),[setName]);
 assert.equal(await readFile(join(root,setName,'RECOVERY-SET.READY'),'utf8'),setName+'\n');assert.equal(await readFile(join(root,setName,'database.dump'),'utf8'),'synthetic-dump');
}));
