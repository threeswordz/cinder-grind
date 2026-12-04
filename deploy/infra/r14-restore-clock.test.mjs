// Exercise the actual producer's bounded clock and receipt-writing blocks.
// Deliberately do not execute any of the restore/database/storage commands.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,writeFileSync,rmSync,existsSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
const source=readFileSync(new URL('../recovery/restore-drill.sh',import.meta.url),'utf8');
function block(from,to){const start=source.indexOf(from),end=source.indexOf(to,start+from.length);assert.ok(start>=0&&end>start);return source.slice(start+from.length,end);}
const start=block('DATABASE_URL="$RESTORE_DATABASE_URL" DEPLOYMENT_MODE=fresh node apps/api/scripts/verify-production-target.mjs\n','\nPGPASSFILE="$restore_pgpass_file" pg_restore');
const end=block('    xp_restore_fingerprint=""\n  fi\nfi\n','\ncleanup_native_postgres_auth\ntrap - EXIT');
function run(mode){
 const root=mkdtempSync(join(tmpdir(),'erp-r14-clock-'));
 try{
  writeFileSync(join(root,'manifest.json'),'{}');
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
      '-u +%Y-%m-%dT%H:%M:%SZ') command date -u -d "@$t" '+%Y-%m-%dT%H:%M:%SZ';;
      '-u +%s %Y-%m-%dT%H:%M:%SZ') command date -u -d "@$t" '+%s %Y-%m-%dT%H:%M:%SZ';;
      *) return 8;;
    esac
  }`;
  const script=`set -euo pipefail\nset_dir="$1"\nfail(){ printf '%s\\n' "$*" >&2; exit 1; }\nxp_restore_fingerprint=''\n${clock}\n${start}\n${end}\n`;
  const out=spawnSync('bash',['-c',script,'fixture',root],{env:{...process.env,MODE:mode,RESTORE_ENVIRONMENT:'drill'},encoding:'utf8',timeout:5000});
  const p=join(root,'restore-drill-evidence.json'),exists=existsSync(p);
  return {status:out.status,stderr:out.stderr,count:existsSync(join(root,'count'))?Number(readFileSync(join(root,'count'),'utf8')):null,receipt:exists?JSON.parse(readFileSync(p,'utf8')):null,mode:exists?statSync(p).mode&0o777:null};
 }finally{rmSync(root,{recursive:true,force:true});}
}
function assertReceipt(r){assert.equal(r.status,0,r.stderr);assert.equal(r.mode,0o600);assert.equal(Date.parse(r.receipt.completedAt)-Date.parse(r.receipt.startedAt),r.receipt.durationSeconds*1000);assert.equal(r.receipt.xpRuntimeRoleAdmission,'PENDING_SEPARATE_VERIFICATION');assert.equal(r.receipt.xpRestoreIdentitySha256,null);}
test('R14 real producer samples epoch and ISO together across advancing seconds',()=>{const r=run('boundary');assertReceipt(r);assert.equal(r.count,2);assert.equal(r.receipt.durationSeconds,1);});
test('R14 real system clock produces internally consistent private receipt',()=>{const r=run('real');assertReceipt(r);assert.ok(r.receipt.durationSeconds>=0);});
test('R14 backwards clock prevents physical receipt',()=>{const r=run('backwards');assert.notEqual(r.status,0);assert.equal(r.receipt,null);assert.match(r.stderr,/clock moved backwards/);});
test('R14 failed or malformed completion sample prevents physical receipt',()=>{for(const mode of ['error','malformed']){const r=run(mode);assert.notEqual(r.status,0);assert.equal(r.receipt,null);}});
