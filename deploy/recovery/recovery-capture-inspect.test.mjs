import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,symlink,link,rm,readdir,realpath,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {inspectCaptureRoot} from './recovery-capture-inspect.mjs';
const id='20261202T000000Z-aaaaaaaaaaaa';
async function fixture(fn){const root=await realpath(await mkdtemp(join(tmpdir(),'capture-inspect-')));try{await fn(root);}finally{await rm(root,{recursive:true,force:true});}}
const add=(root,name)=>writeFile(join(root,name),'synthetic',{mode:0o600});
test('empty root is inspected, not authorized; marker presence is not verified content',()=>fixture(async root=>{
 const empty=await inspectCaptureRoot(root);assert.equal(empty.status,'CAPTURE_ROOT_INSPECTED');assert.equal(empty.captureAuthorized,false);
 const set=join(root,id);await mkdir(set,{mode:0o700});
 for(const name of ['RECOVERY-SET.READY','database.dump','documents.tar.gz','manifest.json'])await add(set,name);
 const receipt=await inspectCaptureRoot(root);assert.equal(receipt.status,'CAPTURE_ROOT_INSPECTED');assert.deepEqual(receipt.markerOnlySetIds,[id]);assert.equal(receipt.contentVerified,false);assert.equal(receipt.productionAuthorized,false);
}));
test('interrupted lock and partial set remain intact and require explicit inspection',()=>fixture(async root=>{
 await mkdir(join(root,'.capture-in-progress'),{mode:0o700});const set=join(root,id);await mkdir(set,{mode:0o700});await add(set,'database.dump');
 const receipt=await inspectCaptureRoot(root);assert.equal(receipt.code,'CAPTURE_OPERATOR_INSPECTION_REQUIRED');assert.equal(receipt.lockPresent,true);assert.deepEqual(receipt.incompleteSetIds,[id]);assert.equal(receipt.lockReleased,false);assert.deepEqual((await readdir(root)).sort(),['.capture-in-progress',id]);assert.deepEqual(await readdir(set),['database.dump']);
}));
test('a partial set without a lock also requires inspection',()=>fixture(async root=>{
 await mkdir(join(root,id),{mode:0o700});const receipt=await inspectCaptureRoot(root);assert.equal(receipt.code,'CAPTURE_OPERATOR_INSPECTION_REQUIRED');assert.equal(receipt.lockPresent,false);
}));
test('aliases, public roots, unexpected paths, symlinks and hard links hold',()=>fixture(async root=>{
 assert.equal((await inspectCaptureRoot(root+'/')).status,'HOLD');await chmod(root,0o755);assert.equal((await inspectCaptureRoot(root)).code,'CAPTURE_ROOT_INVALID');await chmod(root,0o700);
 await add(root,'unexpected');assert.equal((await inspectCaptureRoot(root)).code,'CAPTURE_ROOT_ENTRY_UNEXPECTED');await rm(join(root,'unexpected'));
 await symlink(root,join(root,'.capture-in-progress'));assert.equal((await inspectCaptureRoot(root)).code,'CAPTURE_LOCK_UNSAFE');await rm(join(root,'.capture-in-progress'));
 const set=join(root,id);await mkdir(set,{mode:0o700});await add(set,'database.dump');await link(join(set,'database.dump'),join(set,'documents.tar.gz'));assert.equal((await inspectCaptureRoot(root)).code,'CAPTURE_ARTIFACT_UNSAFE');
}));
