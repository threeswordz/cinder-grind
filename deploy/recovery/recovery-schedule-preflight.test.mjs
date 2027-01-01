// This suite is already explicitly selected by full CI. Keep the associated
// capture lifecycle/integrity checks in the same recovery validation lane.
import './recovery-capture-lock.test.mjs';
import './recovery-capture-lifecycle.test.mjs';
import './recovery-capture-integrity.test.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {encryptedCopyEvidence} from './encrypted-copy-evidence.mjs';
import {preflightRecoverySchedule as check} from './recovery-schedule-preflight.mjs';
const expectedRelease='a'.repeat(40),capturedAt='2026-12-01T00:00:00Z',capture=Date.parse(capturedAt);
async function fixture(fn){
 const root=await mkdtemp(join(await realpath(tmpdir()),'erp-schedule-'));
 try{
  const captureRoot=join(root,'capture'),copyRoot=join(root,'copy');await mkdir(captureRoot,{mode:0o700});await mkdir(copyRoot,{mode:0o700});
  for(const name of ['database.enc','documents.enc','manifest.enc','ready.enc'])await writeFile(join(copyRoot,name),name,{mode:0o600});
  const receipt=JSON.stringify({version:1,releaseCommit:expectedRelease,capturedAt});await writeFile(join(copyRoot,'receipt.json'),receipt,{mode:0o600});
  const receiptSha256=createHash('sha256').update(receipt).digest('hex');const {fingerprint:expectedFingerprint}=await encryptedCopyEvidence({root:copyRoot,receiptSha256});
  await fn({captureRoot,copyRoot,receiptSha256,expectedFingerprint,expectedRelease,leadSeconds:3600,nowMs:capture+82800000});
 }finally{await rm(root,{recursive:true,force:true});}
}
test('explicit lead time, exact RPO boundary and overdue status never authorize capture',()=>fixture(async x=>{
 assert.equal((await check({...x,nowMs:x.nowMs-1})).status,'CAPTURE_NOT_DUE_BY_BYTE_PIN');
 const due=await check(x);assert.equal(due.status,'CAPTURE_DUE_OPERATOR_ACTION_REQUIRED');assert.equal(due.secondsUntilRpo,3600);
 assert.equal(due.captureAuthorized,false);assert.equal(due.contentAuthenticated,false);assert.equal(due.offsiteLocationVerified,false);assert.equal(due.productionAuthorized,false);
 assert.equal((await check({...x,nowMs:capture+86400000})).status,'CAPTURE_DUE_OPERATOR_ACTION_REQUIRED');
 assert.equal((await check({...x,nowMs:capture+86400001})).status,'CAPTURE_OVERDUE_OPERATOR_ACTION_REQUIRED');
}));
test('locked or partial capture, overlapping roots and invalid lead hold',()=>fixture(async x=>{
 assert.equal((await check({...x,leadSeconds:0})).code,'SCHEDULE_LEAD_INVALID');assert.equal((await check({...x,copyRoot:x.captureRoot})).code,'SCHEDULE_ROOTS_INVALID');
 await mkdir(join(x.captureRoot,'.capture-in-progress'),{mode:0o700});assert.equal((await check(x)).code,'SCHEDULE_CAPTURE_ROOT_HOLD');await rm(join(x.captureRoot,'.capture-in-progress'),{recursive:true});
 await mkdir(join(x.captureRoot,'20261202T000000Z-aaaaaaaaaaaa'),{mode:0o700});assert.equal((await check(x)).code,'SCHEDULE_CAPTURE_ROOT_HOLD');
}));
test('missing or mismatched byte pins and future capture never imply schedule readiness',()=>fixture(async x=>{
 assert.equal((await check({...x,expectedFingerprint:undefined})).code,'SCHEDULE_FRESHNESS_UNVERIFIED');
 assert.equal((await check({...x,nowMs:capture-1})).code,'SCHEDULE_FRESHNESS_UNVERIFIED');
 await writeFile(join(x.copyRoot,'database.enc'),'tampered');assert.equal((await check(x)).code,'SCHEDULE_FRESHNESS_UNVERIFIED');
}));
test('schedule uses the clock after final root inspection, not the earlier freshness sample',()=>fixture(async x=>{
 const original=Date.now;
 try{
  for(const [first,last,status] of [
   [x.nowMs-1,x.nowMs,'CAPTURE_DUE_OPERATOR_ACTION_REQUIRED'],
   [capture+86400000,capture+86400001,'CAPTURE_OVERDUE_OPERATOR_ACTION_REQUIRED'],
   [x.nowMs,x.nowMs-1,'HOLD'],
  ]){
   let samples=0;Date.now=()=>samples++===0?first:last;
   const result=await check({...x,nowMs:undefined});
   assert.equal(result.status,status);
   if(status==='HOLD')assert.equal(result.code,'SCHEDULE_CLOCK_INVALID');
   assert.equal(samples,2);assert.equal(result.captureAuthorized,false);assert.equal(result.productionAuthorized,false);
  }
 }finally{Date.now=original;}
}));
