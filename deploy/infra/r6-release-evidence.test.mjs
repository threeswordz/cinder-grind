import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyArtifactInventory, verifyRollbackReadback } from './r6-release-evidence.mjs';

const current = {commit:'a'.repeat(40),tree:'b'.repeat(40)};
const previous = {commit:'c'.repeat(40),tree:'d'.repeat(40)};
const entry = (path, body) => ({path, bytes:Buffer.byteLength(body), sha256:createHash('sha256').update(body).digest('hex')});
const fixture = t => {
  const root = mkdtempSync(join(tmpdir(),'erp-r6-artifact-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'assets'));
  writeFileSync(join(root,'index.html'),'ERP');
  writeFileSync(join(root,'assets/app.js'),'app');
  const manifest = {source:current,files:[entry('index.html','ERP'),entry('assets/app.js','app')]};
  return {root,manifest,check:()=>verifyArtifactInventory(root,manifest,current)};
};
test('exact nested bytes and source pin match without production authorization',t=>{
  const f=fixture(t);
  assert.deepEqual(f.check(),{status:'CANDIDATE_ARTIFACT_BYTES_MATCH',source:current,files:2,productionAuthorized:false});
  assert.equal(verifyArtifactInventory(f.root,f.manifest,previous).code,'ARTIFACT_MANIFEST_OR_PIN');
});
test('same-length tampering is rejected by digest',t=>{
  const f=fixture(t);writeFileSync(join(f.root,'index.html'),'BAD');assert.equal(f.check().code,'ARTIFACT_DIGEST_MISMATCH');
});
test('truncation fails size comparison',t=>{
  const f=fixture(t);writeFileSync(join(f.root,'index.html'),'X');assert.equal(f.check().code,'ARTIFACT_TYPE_OR_SIZE');
});
test('missing file holds',t=>{
  const f=fixture(t);rmSync(join(f.root,'assets/app.js'));assert.equal(f.check().code,'ARTIFACT_MISSING_ENTRY');
});
test('unexpected file or directory holds',t=>{
  const f=fixture(t);mkdirSync(join(f.root,'extra'));assert.equal(f.check().code,'ARTIFACT_UNEXPECTED_ENTRY');
  rmSync(join(f.root,'extra'),{recursive:true});writeFileSync(join(f.root,'extra'),'x');assert.equal(f.check().code,'ARTIFACT_UNEXPECTED_ENTRY');
});
test('symlink and hard link are not accepted even with matching bytes',t=>{
  const f=fixture(t);rmSync(join(f.root,'index.html'));symlinkSync('assets/app.js',join(f.root,'index.html'));assert.equal(f.check().code,'ARTIFACT_LINK');
  rmSync(join(f.root,'index.html'));linkSync(join(f.root,'assets/app.js'),join(f.root,'index.html'));assert.equal(f.check().code,'ARTIFACT_TYPE_OR_SIZE');
});
test('duplicate, traversal and file-directory collision fail manifest validation',t=>{
  const f=fixture(t);for(const bad of [f.manifest.files[0],entry('../outside','X'),entry('assets','X')]){
    assert.equal(verifyArtifactInventory(f.root,{...f.manifest,files:[...f.manifest.files,bad]},current).code,'ARTIFACT_MANIFEST_INVALID');
  }
});
test('missing root or malformed manifest does not leak path',t=>{
  const f=fixture(t);assert.equal(verifyArtifactInventory(join(f.root,'secret-path'),f.manifest,current).code,'ARTIFACT_READ_FAILED');
  assert.equal(verifyArtifactInventory(f.root,null,current).code,'ARTIFACT_MANIFEST_OR_PIN');
});
const stages=['traffic-offline','api-stopped','compatibility-pass','pointer-readback','api-ready','https-smoke-pass'];
const receipt=()=>({current,previous,migrationHistoryUnchanged:true,events:stages.map((stage,i)=>({stage,at:new Date(1700000000000+i*1000).toISOString(),source:i<2?current:previous,ok:true}))});
test('ordered rollback declaration never grants authorization or actual RTO proof',()=>{
  assert.deepEqual(verifyRollbackReadback(receipt()),{status:'SYNTHETIC_ROLLBACK_RECEIPT_MATCH',source:previous,productionAuthorized:false,hostExecutionVerified:false,rtoVerified:false});
});
test('migration difference or unknown compatibility holds',()=>{
  for(const v of [false,undefined])assert.equal(verifyRollbackReadback({...receipt(),migrationHistoryUnchanged:v}).code,'ROLLBACK_COMPATIBILITY_REQUIRED');
});
test('incomplete, replayed, swapped, wrong-pin and failed stages hold',()=>{
  const a=receipt();a.events.pop();assert.equal(verifyRollbackReadback(a).code,'ROLLBACK_SEQUENCE_INCOMPLETE');
  const b=receipt();b.events[3].at=b.events[2].at;assert.equal(verifyRollbackReadback(b).code,'ROLLBACK_EVENT_ORDER');
  const c=receipt();[c.events[0],c.events[1]]=[c.events[1],c.events[0]];assert.equal(verifyRollbackReadback(c).code,'ROLLBACK_STAGE_OR_PIN');
  const d=receipt();d.events[3].source=current;assert.equal(verifyRollbackReadback(d).code,'ROLLBACK_STAGE_OR_PIN');
  const e=receipt();e.events[5].ok=false;assert.equal(verifyRollbackReadback(e).code,'ROLLBACK_STAGE_OR_PIN');
});
test('malformed receipt and extra fields fail closed',()=>{
  for(const bad of [null,undefined,[],{...receipt(),extra:true}])assert.equal(verifyRollbackReadback(bad).code,'ROLLBACK_RECEIPT_INVALID');
});
test('symlink directory and root fail closed',t=>{
  const f=fixture(t);rmSync(join(f.root,'assets'),{recursive:true});symlinkSync('.',join(f.root,'assets'));assert.equal(f.check().code,'ARTIFACT_LINK');
  assert.equal(verifyArtifactInventory(join(f.root,'assets'),f.manifest,current).code,'ARTIFACT_DIRECTORY_INVALID');
});
