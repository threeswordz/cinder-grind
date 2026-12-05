import test from 'node:test';
import assert from 'node:assert/strict';
import {strictEvidenceJson,boundedEvidenceResponse} from './sec-r7-strict-json.mjs';
test('ordinary nested JSON, escape sequences and punctuation remain intact',()=>{
 const raw=JSON.stringify({a:[true,false,null,-2.5e4,{b:'a\\b"c}]:',c:{a:1}}],b:{a:2}});assert.deepEqual(strictEvidenceJson(raw),JSON.parse(raw));
});
test('duplicate names at any depth or via Unicode escape are rejected without echo',()=>{
 for(const raw of ['{"secret":"PRIVATE_CANARY","secret":"safe"}','{"nested":{"id":1,"id":2}}','{"a":1,"\\u0061":2}','[{"a":1,"a":2}]'])assert.throws(()=>strictEvidenceJson(raw),e=>e.message==='EVIDENCE_JSON_DUPLICATE_HOLD'&&!e.message.includes('PRIVATE_CANARY'));
});
test('malformed, excessively nested and oversized evidence holds',()=>{for(const raw of ['{"a":','[1,]','['.repeat(34)+'0'+']'.repeat(34),'"'+'x'.repeat(65536)+'"'])assert.throws(()=>strictEvidenceJson(raw));});
test('bounded response accepts exact UTF-8 including split multibyte chunks',async()=>{const bytes=Buffer.from('{"name":"ไทย"}');const stream=new ReadableStream({start(c){for(const b of bytes)c.enqueue(Uint8Array.of(b));c.close();}});assert.deepEqual(await boundedEvidenceResponse(new Response(stream)),{name:'ไทย'});});
test('oversize streaming response cancels source without returning partial data',async()=>{let cancelled=false;const stream=new ReadableStream({pull(c){c.enqueue(new Uint8Array(8));},cancel(){cancelled=true;}});await assert.rejects(boundedEvidenceResponse(new Response(stream),12),/EVIDENCE_RESPONSE_HOLD/);assert.equal(cancelled,true);});
test('invalid UTF-8 and duplicate response fields are rejected',async()=>{for(const body of [Uint8Array.from([123,34,255,34,58,49,125]),'{"data":[],"data":[1]}'])await assert.rejects(boundedEvidenceResponse(new Response(body)),/EVIDENCE_RESPONSE_HOLD/);});
