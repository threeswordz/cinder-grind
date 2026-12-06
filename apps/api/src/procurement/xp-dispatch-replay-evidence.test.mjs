import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {verifyXpDispatchReplayEvidence as verify} from './xp-dispatch-replay-evidence.ts';
async function fixture(t){
 const dir=await mkdtemp(join(tmpdir(),'xp-dispatch-replay-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const bytes=Buffer.from('%PDF-1.7\nsynthetic evidence'),key=join(dir,'original.pdf');await writeFile(key,bytes,{mode:0o600});
 const expected={fileName:'proof.pdf',mimeType:'application/pdf',fileSizeBytes:bytes.length,checksum:createHash('sha256').update(bytes).digest('hex')};
 const pin={...expected,documentId:'doc',storageKey:key},calls=[];
 const snapshot=async()=>{calls.push('snapshot');return {...pin};},read=async k=>{calls.push('read');assert.equal(k,key);return readFile(k);};
 return {expected,pin,calls,key,bytes,snapshot,read,run:()=>verify(expected,snapshot,read)};
}
test('exact persisted bytes and twice-authorized metadata support replay without exposing storage identity',async t=>{
 const f=await fixture(t);assert.equal(await f.run(),undefined);assert.deepEqual(f.calls,['snapshot','read','snapshot']);
});
test('metadata mismatch holds before reading storage',async t=>{
 const f=await fixture(t);f.pin.fileName='foreign.pdf';await assert.rejects(f.run(),/HOLD/);assert.deepEqual(f.calls,['snapshot']);
});
test('missing or altered bytes cannot return successful replay',async t=>{
 const f=await fixture(t);await writeFile(f.key,Buffer.alloc(f.bytes.length,1));await assert.rejects(f.run(),/HOLD/);assert.deepEqual(f.calls,['snapshot','read']);
 await rm(f.key);await assert.rejects(f.run(),{code:'ENOENT'});
});
test('changed attachment identity or live authority denial after read fails closed',async t=>{
 const f=await fixture(t);for(const patch of [{documentId:'other'},{storageKey:'other'},{checksum:'0'.repeat(64)}]){
  let n=0;await assert.rejects(verify(f.expected,async()=>++n===1?{...f.pin}:{...f.pin,...patch},f.read),/HOLD/);
 }
 let n=0;await assert.rejects(verify(f.expected,async()=>{if(++n===2)throw Error('authority denied');return f.pin;},f.read),/authority denied/);
});
