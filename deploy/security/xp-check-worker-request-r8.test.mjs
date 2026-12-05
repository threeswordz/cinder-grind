import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readCheckRequest} from './xp-check-worker-io.mjs';
const request={companyId:randomUUID(),childId:randomUUID(),sessionToken:'A'.repeat(43),csrfToken:'B'.repeat(43),command:{requestKey:randomUUID(),expectedRootVersion:2,reason:'ตรวจสอบ'}};
const raw=JSON.stringify(request);
const denied=async text=>{const input=Buffer.from(text);await assert.rejects(readCheckRequest([input]),e=>e.message==='XP_CHECK_WORKER_HOLD');assert.ok(input.every(x=>x===0));};
test('actual worker accepts a split UTF-8 request and erases its input buffers',async()=>{
 const bytes=Buffer.from(raw),chunks=Array.from(bytes,b=>Buffer.from([b]));assert.deepEqual(await readCheckRequest(chunks),request);assert.ok(chunks.every(b=>b[0]===0));
});
test('worker denies duplicate credentials even when the final credential is valid',async()=>{
 const shadow=raw.replace('"sessionToken":','"sessionToken":"PRIVATE_CANARY","sessionToken":');assert.deepEqual(JSON.parse(shadow),request);await denied(shadow);
});
test('worker denies nested duplicate version and escaped equivalent identity names',async()=>{
 await denied(raw.replace('"expectedRootVersion":','"expectedRootVersion":1,"expectedRootVersion":'));
 await denied(raw.replace('"companyId":','"\\u0063ompanyId":"PRIVATE_CANARY","companyId":'));
});
test('worker maps invalid JSON and UTF-8 to fixed denial and wipes buffers',async()=>{
 await denied('{"sessionToken":"PRIVATE_CANARY"');await denied(Buffer.from([0xff]));
});
test('worker denies oversized and over-depth inputs without leaking partial input',async()=>{
 await denied(' '.repeat(8193)+raw);await denied('['.repeat(33)+raw+']'.repeat(33));
});
