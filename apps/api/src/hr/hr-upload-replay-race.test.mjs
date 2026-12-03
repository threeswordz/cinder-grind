import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID,randomBytes,createHmac} from 'node:crypto';
import {mkdtemp,writeFile,readFile,unlink,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {existingHrUploadReceipt,verifyHrReplay,validateHrUploadReceipt} from './hr-replay-receipt.ts';
import {settleHrUploadCustody} from './hr-upload-custody.ts';
async function fixture(fn){
 const dir=await mkdtemp(join(tmpdir(),'hr-r8-replay-'));
 const winner=randomUUID(),loser=randomUUID(),saved={id:winner,version:2},key=randomBytes(32),body='synthetic request';
 const original=randomBytes(40),speculative=randomBytes(40);
 const sign=(bytes,keyId)=>({keyId,digest:createHmac('sha256',key).update(bytes).digest('hex')});
 const row={operation:'DOCUMENT_UPLOAD',keyId:'test-key',digest:sign(Buffer.from(body),'test-key').digest,receipt:saved};
 await writeFile(join(dir,winner),original);await writeFile(join(dir,loser),speculative);
 let checks=0,removals=0;
 const run=async (exists,override=row)=>{
  const preflight=await existingHrUploadReceipt(null,()=>Buffer.from(body),sign,1,exists);assert.equal(preflight,null);
  return settleHrUploadCustody(loser,async()=>{
   const receipt=verifyHrReplay(override,'DOCUMENT_UPLOAD',Buffer.from(body),sign);
   return validateHrUploadReceipt(receipt,1,async value=>{checks++;return exists(value);});
  },async()=>{removals++;await unlink(join(dir,loser));},e=>e.message==='HR_REPLAY_RECEIPT_INVALID');
 };
 try{await fn({run,row,saved,dir,winner,loser,original,speculative,get checks(){return checks;},get removals(){return removals;}});}finally{key.fill(0);await rm(dir,{recursive:true,force:true});}
}
test('receipt discovered after preflight is checked before only the speculative object is removed',async()=>fixture(async f=>{
 const result=await f.run(async r=>r.id===f.winner&&r.version===2);assert.deepEqual(result,f.saved);assert.equal(f.checks,1);assert.equal(f.removals,1);assert.deepEqual(await readFile(join(f.dir,f.winner)),f.original);await assert.rejects(stat(join(f.dir,f.loser)),{code:'ENOENT'});
}));
test('missing scoped winning attachment rejects receipt and does not touch winning bytes',async()=>fixture(async f=>{
 await assert.rejects(f.run(async()=>false),/HR_REPLAY_RECEIPT_INVALID/);assert.equal(f.checks,1);assert.equal(f.removals,1);assert.deepEqual(await readFile(join(f.dir,f.winner)),f.original);
}));
test('uncertain transaction-local attachment lookup retains both encrypted objects',async()=>fixture(async f=>{
 await assert.rejects(f.run(async()=>{throw Error('synthetic database disconnect');}),/synthetic database disconnect/);assert.equal(f.removals,0);assert.deepEqual(await readFile(join(f.dir,f.winner)),f.original);assert.deepEqual(await readFile(join(f.dir,f.loser)),f.speculative);
}));
