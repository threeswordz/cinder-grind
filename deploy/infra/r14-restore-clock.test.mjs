// Exercise the actual producer's bounded clock and receipt-writing blocks.
// Deliberately do not execute any of the restore/database/storage commands.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync,existsSync,statSync,lstatSync,chmodSync,symlinkSync,mkdirSync,readdirSync,copyFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const source=readFileSync(new URL('../recovery/restore-drill.sh',import.meta.url),'utf8');
function block(from,to){const start=source.indexOf(from),end=source.indexOf(to,start+from.length);assert.ok(start>=0&&end>start);return source.slice(start+from.length,end);}
const start=block('DATABASE_URL="$RESTORE_DATABASE_URL" DEPLOYMENT_MODE=fresh node apps/api/scripts/verify-production-target.mjs\n','\nPGPASSFILE="$restore_pgpass_file" pg_restore');
const end=block('    xp_restore_fingerprint=""\n  fi\nfi\n','\ncleanup_native_postgres_auth\ntrap - EXIT');
const digest='manifest_digest() {'+block('manifest_digest() {','\nEXPECTED_RECOVERY_RELEASE_COMMIT=');
const hash=b=>createHash('sha256').update(b).digest('hex');
function run(mode,late='none'){
 const root=mkdtempSync(join(tmpdir(),'erp-r14-clock-'));
 try{
  writeFileSync(join(root,'manifest.json'),'{}');
  const p=join(root,'restore-drill-evidence.json'),victim=join(root,'victim');
  writeFileSync(victim,'prior bytes',{mode:0o644});chmodSync(victim,0o644);
  const mutation={none:'',file:'cp "$set_dir/victim" "$evidence_file"',symlink:'ln -s "$set_dir/victim" "$evidence_file"',dangling:'ln -s "$set_dir/missing" "$evidence_file"',hardlink:'ln "$set_dir/victim" "$evidence_file"',directory:'mkdir "$evidence_file"',manifest:'printf changed > "$set_dir/manifest.json"',manifestLink:'rm "$set_dir/manifest.json"; ln -s "$set_dir/other-manifest" "$set_dir/manifest.json"'}[late];
  writeFileSync(join(root,'other-manifest'),'{}');
  const clock=mode==='real'?'':`date(){
    local n=0; [[ ! -f "$set_dir/count" ]] || read -r n < "$set_dir/count"
    printf '%s\\n' "$((n+1))" > "$set_dir/count"
    # Distinct samples advance on every call. The old split sampler straddles
    # the boundary; the fixed producer obtains both fields atomically per call.
    local t=$((1796396400+n))
    if [[ "$MODE" == backwards && "$n" == 1 ]]; then t=$((t-2)); fi
    if [[ "$MODE" == error && "$n" == 1 ]]; then return 9; fi
    if [[ "$MODE" == malformed && "$n" == 1 ]]; then printf 'bad sample\\n'; return; fi
    case "$*" in
      '+%s') printf '%s\\n' "$t";;
      '-u +%Y-%m-%dT%H:%M:%SZ') node -e 'console.log(new Date(Number(process.argv[1])*1000).toISOString().replace(".000Z","Z"))' "$t";;
      '-u +%s %Y-%m-%dT%H:%M:%SZ') node -e 'console.log(process.argv[1]+" "+new Date(Number(process.argv[1])*1000).toISOString().replace(".000Z","Z"))' "$t";;
      *) return 8;;
    esac
  }`;
  const script=`set -euo pipefail\nset_dir="$1"\nevidence_file="$set_dir/restore-drill-evidence.json"\nfail(){ printf '%s\\n' "$*" >&2; exit 1; }\nxp_restore_fingerprint=''\n${clock}\n${digest}\n${start}\n${mutation}\n${end}\n`;
  const out=spawnSync('bash',['-c',script,'fixture',root],{env:{...process.env,MODE:mode,RESTORE_ENVIRONMENT:'drill'},encoding:'utf8',timeout:5000});
  let entry;try{entry=lstatSync(p);}catch(e){if(e.code!=='ENOENT')throw e;}
  const raw=entry?.isFile()?readFileSync(p,'utf8'):null;
  return {status:out.status,stderr:out.stderr,count:existsSync(join(root,'count'))?Number(readFileSync(join(root,'count'),'utf8')):null,receipt:raw?.startsWith('{')?JSON.parse(raw):null,mode:entry?entry.mode&0o777:null,raw,symlink:entry?.isSymbolicLink()??false,directory:entry?.isDirectory()??false,victim:readFileSync(victim,'utf8'),victimMode:statSync(victim).mode&0o777,createdDanglingTarget:existsSync(join(root,'missing')),temporary:readdirSync(root).filter(n=>n.startsWith('.restore-drill-receipt-'))};
 }finally{rmSync(root,{recursive:true,force:true});}
}
function assertReceipt(r){assert.equal(r.status,0,r.stderr);assert.equal(r.mode,0o600);assert.equal(Date.parse(r.receipt.completedAt)-Date.parse(r.receipt.startedAt),r.receipt.durationSeconds*1000);assert.equal(r.receipt.xpRuntimeRoleAdmission,'PENDING_SEPARATE_VERIFICATION');assert.equal(r.receipt.xpRestoreIdentitySha256,null);assert.equal(r.receipt.recoveryManifestSha256,hash('{}'));assert.deepEqual(r.temporary,[]);}
test('R14 real producer samples epoch and ISO together across advancing seconds',()=>{const r=run('boundary');assertReceipt(r);assert.equal(r.count,2);assert.equal(r.receipt.durationSeconds,1);});
test('R14 real system clock produces internally consistent private receipt',()=>{const r=run('real');assertReceipt(r);assert.ok(r.receipt.durationSeconds>=0);});
test('R14 backwards clock prevents physical receipt',()=>{const r=run('backwards');assert.notEqual(r.status,0);assert.equal(r.receipt,null);assert.match(r.stderr,/clock moved backwards/);});
test('R14 failed or malformed completion sample prevents physical receipt',()=>{for(const mode of ['error','malformed']){const r=run(mode);assert.notEqual(r.status,0);assert.equal(r.receipt,null);}});

test('R16 late receipt occupancy never overwrites prior bytes, follows a link or leaves temporary publication files',()=>{
 for(const late of ['file','symlink','dangling','hardlink','directory']){
  const r=run('real',late);assert.notEqual(r.status,0,late);assert.match(r.stderr,/Physical restore receipt publication failed/);assert.equal(r.receipt,null);assert.equal(r.victim,'prior bytes');assert.equal(r.victimMode,0o644);assert.equal(r.createdDanglingTarget,false);assert.deepEqual(r.temporary,[]);
  if(late==='file'||late==='hardlink')assert.equal(r.raw,'prior bytes');
  if(late==='symlink'||late==='dangling')assert.equal(r.symlink,true);
  if(late==='directory')assert.equal(r.directory,true);
 }
});
test('R16 changed manifest bytes or replacement with symlink stop receipt production',()=>{
 for(const late of ['manifest','manifestLink']){const r=run('real',late);assert.notEqual(r.status,0);assert.match(r.stderr,/Recovery manifest changed/);assert.equal(r.receipt,null);assert.equal(r.mode,null);assert.deepEqual(r.temporary,[]);}
});
test('R16 actual restore operator rejects prior receipt before native commands or target mutation',()=>{
 const root=mkdtempSync(join(realpathSync(tmpdir()),'erp-r16-restore-'));
 try{
  const repo=join(root,'repo'),set=join(root,'set'),storage=join(root,'restore'),victim=join(root,'victim'),scratch=join(root,'scratch');
  mkdirSync(join(repo,'deploy/recovery'),{recursive:true});mkdirSync(join(repo,'deploy/production'),{recursive:true});mkdirSync(set);mkdirSync(scratch);
  for(const name of ['recovery/restore-drill.sh','recovery/common.sh','production/load-env.mjs'])copyFileSync(fileURLToPath(new URL('../'+name,import.meta.url)),join(repo,'deploy',name));
  const env={PATH:process.env.PATH,HOME:root,TMPDIR:scratch,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',LC_ALL:'C'};
  const git=(...args)=>execFileSync('git',args,{cwd:repo,env,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:5000}).trim();
  git('init','-q','--object-format=sha1');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','-qm','operator');const commit=git('rev-parse','HEAD');
  const file=join(root,'fixture.env');writeFileSync(file,['NODE_ENV=production','RELEASE_COMMIT='+commit,'DATABASE_URL=postgresql://fixture@127.0.0.1:1/source','STORAGE_ROOT='+join(root,'source'),'STORAGE_DEPLOYMENT_ID=fixture-only'].join('\n')+'\n',{mode:0o600});
  writeFileSync(victim,'prior bytes',{mode:0o644});const p=join(set,'restore-drill-evidence.json');
  for(const mode of ['file','symlink','dangling','directory']){
   if(mode==='file')writeFileSync(p,'prior receipt',{mode:0o600});else if(mode==='symlink')symlinkSync(victim,p);else if(mode==='dangling')symlinkSync(join(root,'missing'),p);else mkdirSync(p);
   const out=spawnSync('bash',[join(repo,'deploy/recovery/restore-drill.sh'),set],{cwd:repo,env:{...env,PRODUCTION_ENV_FILE:file,RESTORE_ENVIRONMENT:'drill',RESTORE_DATABASE_URL:'postgresql://fixture@127.0.0.1:1/restore',RESTORE_STORAGE_ROOT:storage,RESTORE_RUNTIME_UID:String(process.getuid()),RESTORE_RUNTIME_GID:String(process.getgid())},encoding:'utf8',timeout:5000});
   assert.equal(out.status,1,out.stderr);assert.match(out.stderr,/restore receipt path is occupied/);assert.equal(existsSync(storage),false);assert.deepEqual(readdirSync(scratch),[]);assert.equal(readFileSync(victim,'utf8'),'prior bytes');assert.equal(existsSync(join(root,'missing')),false);if(mode==='file')assert.equal(readFileSync(p,'utf8'),'prior receipt');rmSync(p,{recursive:true});
  }
 }finally{rmSync(root,{recursive:true,force:true});}
});
