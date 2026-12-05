import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyMountObservation,verifyRestoreReceiptJoin} from './r7-preflight.mjs';
const mount={mountId:'22',device:'8:2',root:'/',mountPoint:'/srv/erp documents',fsType:'ext4'};
const base='20 19 8:1 / / rw - ext4 /dev/root rw\n';
const row='22 20 8:2 / /srv/erp\\040documents rw,nosuid shared:1 - ext4 /dev/data rw\n';
const check=(raw=base+row,expected=mount)=>verifyMountObservation(expected,raw);
test('mount observation decodes escaped spaces and does not claim actual host proof',()=>{
 assert.deepEqual(check(),{status:'MOUNT_OBSERVATION_MATCH',productionAuthorized:false,hostExecutionVerified:false,rtoVerified:false});
});
test('ordinary underlying directory or missing root holds',()=>{
 assert.equal(check(base).code,'MOUNT_MISSING_OR_AMBIGUOUS');assert.equal(check(row).code,'MOUNT_OBSERVATION_INVALID');
});
test('wrong mount identity, bind root, filesystem or device holds',()=>{
 for(const [a,b] of [['22 20','23 20'],['8:2','8:3'],['8:2 / ','8:2 /subdir '],['- ext4','- xfs']])assert.equal(check(base+row.replace(a,b)).code,'MOUNT_IDENTITY_MISMATCH');
});
test('read-only at mount or superblock holds',()=>{
 for(const r of [row.replace('rw,nosuid','ro,nosuid'),row.replace('data rw','data ro'),row.replace('rw,nosuid','rw,ro')])assert.equal(check(base+r).code,'MOUNT_READ_ONLY');
});
test('stacked or nested mounts hold; sibling prefix is fine',()=>{
 for(const p of ['/srv/erp\\040documents','/srv/erp\\040documents/child'])assert.equal(check(base+row+`23 22 8:3 / ${p} rw - ext4 /dev/other rw\n`).code,'MOUNT_MISSING_OR_AMBIGUOUS');
 assert.equal(check(base+row+'23 20 8:3 / /srv/erp\\040documents-other rw - ext4 /dev/other rw\n').status,'MOUNT_OBSERVATION_MATCH');
});
test('malformed observation and unsafe path fail closed',()=>{
 for(const r of [base+row+row,base+row.trimEnd(),base+row.replace('\\040','\\099'),base+row.replace('erp\\040documents','../data'),base+row.replace(' - ',' ')])assert.equal(check(r).code,'MOUNT_OBSERVATION_INVALID');
 assert.equal(check(undefined,{...mount,mountPoint:'/'}).code,'MOUNT_EXPECTATION_INVALID');
});
test('missing parent, unrelated parent and shadowed ancestor hold',()=>{
 assert.equal(check(base+row.replace('22 20','22 99')).code,'MOUNT_ANCESTRY_AMBIGUOUS');
 assert.equal(check(base+row+'23 20 8:3 / /srv rw - ext4 /dev/other rw\n').code,'MOUNT_ANCESTRY_AMBIGUOUS');
 assert.equal(check(base+row.replace('22 20','22 23')+'23 20 8:3 / /srv rw - ext4 /dev/other rw\n').status,'MOUNT_OBSERVATION_MATCH');
});
const hash=b=>createHash('sha256').update(b).digest('hex');
const raw=v=>Buffer.from(JSON.stringify(v)+'\n');
const releaseCommit='a'.repeat(40),storageDeploymentId='SYN_test',identity='b'.repeat(64);
function fixture(change=()=>{}){
 const m={version:1,recoverySetId:'SYN-123',releaseCommit,storageDeploymentId,createdAt:'2026-12-01T00:00:00Z',documentFileCount:3,artifacts:{database:{file:'database.dump',bytes:100,sha256:'d'.repeat(64)},documents:{file:'documents.tar.gz',bytes:200,sha256:'e'.repeat(64)}}};
 const p={version:1,environment:'drill',startedAt:'2026-12-01T01:00:00Z',completedAt:'2026-12-01T01:30:00Z',durationSeconds:1800,databaseRestore:'PASS',migrationStatus:'PASS',documentMetadataContentConsistency:'PASS',documentRuntimeOwnership:'PASS',xpRuntimeRoleAdmission:'PENDING_SEPARATE_VERIFICATION',xpRestoreIdentitySha256:identity};
 const r={status:'XP_RESTORED_RUNTIME_PREFLIGHT_PASS',xpRestoreIdentitySha256:identity,verifiedAt:'2026-12-01T02:00:00.000Z',fullSecurityAdmission:false};
 change(m,p,r);
 const manifest=raw(m);p.recoveryManifestSha256??=hash(manifest);
 const physical=raw(p);r.recoveryManifestSha256??=hash(manifest);r.physicalReceiptSha256??=hash(physical);
 const runtime=raw(r);
 return {expected:{releaseCommit,storageDeploymentId,manifestSha256:hash(manifest),physicalSha256:hash(physical),runtimeSha256:hash(runtime),notBefore:'2026-12-01T01:00:00Z',observedAt:'2026-12-01T10:00:00Z'},bytes:{manifest,physical,runtime}};
}
const verify=(f=fixture())=>verifyRestoreReceiptJoin(f.expected,f.bytes);
test('links all three byte pins and distinct restricted runtime stage without claiming RTO',()=>{
 assert.deepEqual(verify(),{status:'RESTORE_RECEIPTS_LINKED_ONLY',declaredPhysicalSeconds:1800,declaredThroughRuntimePreflightMs:3600000,productionAuthorized:false,hostExecutionVerified:false,rtoVerified:false,fullSecurityAdmission:false});
});
test('any altered receipt bytes fail independent pins even when semantically unchanged',()=>{
 for(const n of ['manifest','physical','runtime']){const f=fixture();f.bytes[n]=Buffer.concat([f.bytes[n],Buffer.from(' ')]);assert.equal(verify(f).code,'RESTORE_BYTES_PIN_MISMATCH');}
});
test('repinned but mismatched receipt ancestry or restored database fingerprint holds',()=>{
 for(const change of [(m,p,r)=>{p.recoveryManifestSha256='c'.repeat(64)},(m,p,r)=>{r.recoveryManifestSha256='c'.repeat(64)},(m,p,r)=>{r.physicalReceiptSha256='c'.repeat(64)},(m,p,r)=>{r.xpRestoreIdentitySha256='c'.repeat(64)}])assert.equal(verify(fixture(change)).code,'RESTORE_RECEIPT_LINK_MISMATCH');
});
test('wrong release, storage or unpopulated manifest holds',()=>{
 for(const change of [m=>{m.releaseCommit='c'.repeat(40)},m=>{m.storageDeploymentId='other'},m=>{m.documentFileCount=0},m=>{m.emptyLocalStore='uat-empty-local-v1'}])assert.equal(verify(fixture(change)).code,'RESTORE_MANIFEST_SCOPE');
});
test('invalid paired manifest metadata holds even with repinned bytes',()=>{
 for(const change of [m=>{delete m.artifacts.documents},m=>{m.artifacts.database.bytes=0},m=>{m.artifacts.documents.file='wrong'},m=>{m.artifacts.database.sha256='invalid'}])assert.equal(verify(fixture(change)).code,'RESTORE_MANIFEST_ARTIFACTS_INVALID');
});
test('physical-only, failed physical stage, or elevated runtime admission holds',()=>{
 for(const change of [(m,p)=>{p.databaseRestore='FAIL'},(m,p)=>{p.documentRuntimeOwnership='FAIL'},(m,p)=>{p.xpRestoreIdentitySha256=null},(m,p)=>{p.xpRuntimeRoleAdmission='PASS'}])assert.equal(verify(fixture(change)).code,'RESTORE_PHYSICAL_INCOMPLETE');
 for(const change of [(m,p,r)=>{r.status='HOLD'},(m,p,r)=>{r.fullSecurityAdmission=true},(m,p,r)=>{r.extra='credential-like'}])assert.equal(verify(fixture(change)).code,'RESTORE_RUNTIME_INCOMPLETE');
});
test('prior drill, stale runtime, future runtime, false duration and invalid time hold',()=>{
 for(const change of [(m,p)=>{p.startedAt='2026-12-01T00:59:00Z'},(m,p,r)=>{r.verifiedAt='2026-12-01T01:29:59Z'},(m,p,r)=>{r.verifiedAt='2026-12-01T10:00:01Z'},(m,p)=>{p.durationSeconds=1},(m,p)=>{p.startedAt='2026-02-30T01:00:00Z'}])assert.equal(verify(fixture(change)).code,'RESTORE_TIMELINE_INVALID');
});
test('physical fast but runtime later than 8 hours holds; exact boundary remains declaration only',()=>{
 assert.equal(verify(fixture((m,p,r)=>{r.verifiedAt='2026-12-01T09:00:00.001Z'})).code,'RESTORE_DECLARED_WINDOW_EXCEEDS_RTO');
 assert.equal(verify(fixture((m,p,r)=>{r.verifiedAt='2026-12-01T09:00:00.000Z'})).rtoVerified,false);
});
test('malformed bytes, missing runtime or invalid expectation fail without leaking inputs',()=>{
 const f=fixture();f.bytes.runtime=Buffer.from([0xff]);f.expected.runtimeSha256=hash(f.bytes.runtime);assert.equal(verify(f).code,'RESTORE_BYTES_INVALID');
 const g=fixture();delete g.bytes.runtime;assert.equal(verify(g).code,'RESTORE_BYTES_INVALID');
 const h=fixture();h.expected.notBefore='bad';assert.equal(verify(h).code,'RESTORE_EXPECTATION_INVALID');
});
