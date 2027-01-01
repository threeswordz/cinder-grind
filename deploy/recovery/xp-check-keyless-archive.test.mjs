import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {assertKeylessArchiveListing} from './xp-check-keyless-archive.mjs';
const header=';     Archive created at 2026-12-02 12:00:00 UTC';
const legacy=[';','; Archive Contents',header,'42; 1259 123 TABLE public users postgres','88; 0 123 TABLE DATA public users postgres'];
test('legacy and successor DDL-only key tables remain recoverable',async()=>{
 await assertKeylessArchiveListing(legacy);
 await assertKeylessArchiveListing([...legacy,'49; 1259 543 TABLE xp_check_private signing_keys postgres','90; 0 777 TABLE DATA public xp_receiving_check_origins postgres']);
});
test('key TABLE DATA is rejected even when empty; complete listing is consumed',async()=>{
 let consumed=false;
 async function* listing(){yield* legacy;yield '  95; 0 543 TABLE DATA xp_check_private signing_keys postgres';yield '96; 0 123 TABLE DATA public projects postgres';consumed=true;}
 await assert.rejects(assertKeylessArchiveListing(listing()),/XP_CHECK_ARCHIVE_HOLD/);
 assert.equal(consumed,true);
});
test('unrelated names are not confused with the exact private key table',async()=>{
 await assertKeylessArchiveListing([...legacy,'91; 0 1 TABLE DATA public signing_keys postgres','92; 0 2 TABLE DATA xp_check_private signing_keys_history postgres']);
});
test('empty, truncated or non-TOC input fails closed',async()=>{
 for(const lines of [[],[header],['not a dump'],['1; 0 1 TABLE DATA public users postgres']])await assert.rejects(assertKeylessArchiveListing(lines),/XP_CHECK_ARCHIVE_HOLD/);
});
// The shell guard pipes pg_restore into this file. A checkout reached through a
// symlink (a "current" release link, macOS /var) must not skip the check.
test('command line check still runs through a symlinked path',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'xp-keyless-link-'));
 try{
  const link=join(dir,'linked');await symlink(dirname(fileURLToPath(import.meta.url)),link);
  const run=lines=>spawnSync(process.execPath,[join(link,'xp-check-keyless-archive.mjs')],{input:lines.join('\n')+'\n',encoding:'utf8'});
  assert.equal(run(legacy).status,0);
  for(const lines of [[],[...legacy,'95; 0 543 TABLE DATA xp_check_private signing_keys postgres']]){
   const result=run(lines);assert.equal(result.status,1);assert.match(result.stderr,/XP_CHECK_ARCHIVE_HOLD/);
  }
 }finally{await rm(dir,{recursive:true,force:true});}
});
