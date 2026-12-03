import assert from 'node:assert/strict';
import test from 'node:test';
import {createHmac,randomUUID} from 'node:crypto';
import {parseHrReplayReceipt as parse,verifyHrReplay as verify,existingHrUploadReceipt as existing} from './hr-replay-receipt.ts';
const id=randomUUID(),receipt={id,version:2},body='synthetic exact file fingerprint and scoped request';
const sign=(bytes,keyId)=>({keyId,digest:createHmac('sha256','synthetic-'+keyId).update(bytes).digest('hex')});
const row={operation:'DOCUMENT_UPLOAD',keyId:'retired-but-readable',digest:sign(Buffer.from(body),'retired-but-readable').digest,receipt};
test('committed upload resolves original receipt using original key without allocating new storage',async()=>{
 let checks=0,puts=0;const bytes=Buffer.from(body);
 const result=await existing(row,()=>bytes,sign,1,async value=>{checks++;assert.deepEqual(value,receipt);return true;});
 if(!result)puts++;assert.deepEqual(result,receipt);assert.equal(checks,1);assert.equal(puts,0);assert.ok(bytes.every(v=>v===0));
});
test('fresh upload continues existing guarded write path without fingerprint or attachment lookup',async()=>{
 assert.equal(await existing(null,()=>{throw Error('unexpected canonical');},()=>{throw Error('unexpected sign');},1,async()=>{throw Error('unexpected lookup');}),null);
});
test('changed body, operation, digest, key or unavailable key fail and erase canonical bytes',()=>{
 for(const [saved,text,fn] of [[row,'changed',sign],[{...row,operation:'PRIVATE_REVISION'},body,sign],[{...row,digest:'invalid'},body,sign],[row,body,(bytes,key)=>sign(bytes,'wrong')],[row,body,()=>{throw Error('key unavailable');}]]){
  const bytes=Buffer.from(text);assert.throws(()=>verify(saved,'DOCUMENT_UPLOAD',bytes,fn));assert.ok(bytes.every(v=>v===0));
 }
});
test('receipt is exact detached DTO, not arbitrary stored JSON',()=>{
 assert.deepEqual(parse(receipt),receipt);assert.notEqual(parse(receipt),receipt);
 for(const value of [null,[],{...receipt,secret:'never return'},{id:'bad',version:2},{id,version:0},{id,version:1.5},{id,version:2147483648}])assert.throws(()=>parse(value),/HR_REPLAY_RECEIPT_INVALID/);
});
test('missing scoped attachment or wrong version cannot settle exact replay',async()=>{
 await assert.rejects(existing(row,()=>Buffer.from(body),sign,1,async()=>false),/HR_REPLAY_RECEIPT_INVALID/);
 await assert.rejects(existing(row,()=>Buffer.from(body),sign,2,async()=>{throw Error('unexpected lookup');}),/HR_REPLAY_RECEIPT_INVALID/);
});
