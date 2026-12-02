import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,writeFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {encryptedCopyEvidence} from './encrypted-copy-evidence.mjs';
import {checkEncryptedCopyFreshness as check} from './encrypted-copy-freshness.mjs';
const release='a'.repeat(40),capturedAt='2026-12-01T00:00:00Z',capture=Date.parse(capturedAt);
async function fixture(fn,overrides={}){
 const root=await mkdtemp(join(await realpath(tmpdir()),'erp-freshness-'));
 try{
  for(const name of ['database.enc','documents.enc','manifest.enc','ready.enc'])await writeFile(join(root,name),name,{mode:0o600});
  const receipt=JSON.stringify({version:1,releaseCommit:release,capturedAt,...overrides});
  await writeFile(join(root,'receipt.json'),receipt,{mode:0o600});
  const receiptSha256=createHash('sha256').update(receipt).digest('hex');
  const {fingerprint:expectedFingerprint}=await encryptedCopyEvidence({root,receiptSha256});
  await fn({root,receiptSha256,expectedFingerprint,expectedRelease:release,nowMs:capture+86400000});
 }finally{await rm(root,{recursive:true,force:true});}
}
test('exact 24-hour boundary passes; one millisecond older or future fails',()=>fixture(async x=>{
 const pass=await check(x);assert.equal(pass.status,'PINNED_COPY_CAPTURE_WITHIN_24H');assert.equal(pass.captureAgeSeconds,86400);
 assert.equal(pass.contentAuthenticated,false);assert.equal(pass.offsiteLocationVerified,false);assert.equal(pass.restoreVerified,false);assert.equal(pass.productionAuthorized,false);
 assert.equal((await check({...x,nowMs:x.nowMs+1})).code,'FRESHNESS_24H_EXCEEDED');
 assert.equal((await check({...x,nowMs:capture-1})).code,'FRESHNESS_CAPTURE_IN_FUTURE');
}));
test('missing pins, mismatched release and tampered artifacts never pass',()=>fixture(async x=>{
 assert.equal((await check({...x,expectedFingerprint:undefined})).code,'FRESHNESS_INPUT_INVALID');
 assert.equal((await check({...x,expectedRelease:'b'.repeat(40)})).code,'FRESHNESS_RECEIPT_INVALID');
 await writeFile(join(x.root,'database.enc'),'changed');assert.equal((await check(x)).code,'FRESHNESS_COPY_UNVERIFIED');
}));
test('impossible or noncanonical capture dates fail even with matching byte pins',async()=>{
 for(const date of ['2026-02-30T00:00:00Z','2026-12-01T00:00:00.000Z','2026-12-01'])await fixture(async x=>assert.equal((await check(x)).code,'FRESHNESS_RECEIPT_INVALID'),{capturedAt:date});
});
test('canonical nonzero milliseconds match the paired-set receipt format',()=>fixture(async x=>{
 const result=await check(x);assert.equal(result.status,'PINNED_COPY_CAPTURE_WITHIN_24H');assert.equal(result.captureAgeSeconds,86399);
},{capturedAt:'2026-12-01T00:00:00.123Z'}));
