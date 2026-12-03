import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { reconcileHrEncryptedCustody as reconcile } from './hr-orphan-reconciliation.ts';
const object = (key=randomUUID(), value='synthetic ciphertext') => ({key,checksum:createHash('sha256').update(value).digest('hex'),size:Buffer.byteLength(value)});
const ref = (row, hrAttachment=true) => ({...row,documentId:randomUUID(),hrAttachment});
const run = (before,after,references=[]) => reconcile({before,after,references,completeGlobalReferences:true});
test('read-only reconciliation of real disposable file inventory preserves every byte and recognizes general references',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'hr-r4-orphans-'));
  try {
    const files=[object(),object(),object()];
    for(const row of files) await writeFile(path.join(dir,row.key),'synthetic ciphertext');
    const scan=async()=>Promise.all((await readdir(dir)).map(async key=>{const bytes=await readFile(path.join(dir,key));return object(key,bytes.toString());}));
    const before=await scan(), after=await scan();
    const result=run(before,after,[ref(files[0]),ref(files[1],false)]);
    assert.deepEqual(result.findings.map(x=>[x.key,x.status]).sort(),[[files[0].key,'REFERENCED_VERIFIED'],[files[2].key,'UNREFERENCED_UNCLASSIFIED_HOLD']].sort());
    assert.equal(result.deletionAuthorized,false);
    assert.deepEqual(await scan(),before);
  } finally {await rm(dir,{recursive:true,force:true});}
});
test('missing and changed bytes are held, never deletion candidates',()=>{
  const a=object(),b=object(),c=object();
  const result=run([b,c],[object(b.key,'changed')],[ref(a),ref(b),ref(c)]);
  assert.deepEqual(new Map(result.findings.map(x=>[x.key,x.status])),new Map([[a.key,'REFERENCED_BYTES_MISSING'],[b.key,'INVENTORY_CHANGED_HOLD'],[c.key,'INVENTORY_CHANGED_HOLD']]));
});
test('stable wrong checksum or size and shared reference are held',()=>{
  const a=object(), b=object();
  const result=run([a,b],[a,b],[ref({...a,size:a.size+1}),ref(b),ref(b,false)]);
  assert.deepEqual(new Map(result.findings.map(x=>[x.key,x.status])),new Map([[a.key,'REFERENCED_INTEGRITY_HOLD'],[b.key,'SHARED_REFERENCE_HOLD']]));
});
test('incomplete global snapshot, duplicate keys and invalid inputs fail closed',()=>{
  const a=object(), r=ref(a);
  assert.throws(()=>reconcile({before:[a],after:[a],references:[],completeGlobalReferences:false}),/GLOBAL_REFERENCE_HOLD/);
  assert.throws(()=>run([a,a],[a]),/INVALID_INVENTORY/);
  assert.throws(()=>run([a],[a],[r,r]),/INVALID_REFERENCE/);
  assert.throws(()=>run([{...a,key:'../private'}],[]),/INVALID_INVENTORY/);
});
