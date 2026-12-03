import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {verifyProjectProjection} from './sec03-document-projection-receipt.mjs';
import {reconcileErrors} from './sec05-error-correlation.mjs';
const privateId=randomUUID(),typeId=randomUUID();
const expected={id:randomUUID(),documentTypeId:typeId,fileName:'ordinary.pdf',storageProvider:'LOCAL',mimeType:'application/pdf',fileSizeBytes:42,checksum:'a'.repeat(64),uploadedAt:'2026-12-03T00:00:00.000Z',isActive:true,documentType:{id:typeId,documentTypeCode:'D',documentTypeName:'Synthetic'},uploadedBy:{id:randomUUID(),displayName:'Synthetic'}};
const raw=JSON.stringify({data:[expected]});
const response=body=>new Response(body,{headers:{'cache-control':'private, no-store'}});
test('actual projection verifier accepts exact ordinary row and rejects shadowed private metadata',async()=>{
 assert.equal((await verifyProjectProjection(response(raw),expected,privateId)).status,'PROJECT_PROJECTION_RECEIPT_PASS');
 const shadow=raw.replace('"fileName":','"fileName":"PRIVATE_CANARY","fileName":');
 assert.deepEqual(JSON.parse(shadow),JSON.parse(raw));
 await assert.rejects(verifyProjectProjection(response(shadow),expected,privateId),e=>e.message==='PROJECT_LIST_JSON');
});
test('actual projection verifier denies oversized response before parsing',async()=>{await assert.rejects(verifyProjectProjection(response(' '.repeat(65537)+raw),expected,privateId),/PROJECT_LIST_JSON/);});
const timestamp='2026-12-03T00:00:00.000Z',path='/api/v1/projects',correlationId=randomUUID();
const error=JSON.stringify({timestamp,event:'http.unhandled_error',errorName:'Error',path,correlationId});
const completion=JSON.stringify({timestamp,event:'http.request',method:'GET',path,status:500,durationMs:1,correlationId});
test('actual incident reconciliation holds if either log row shadows an earlier key',()=>{
 assert.equal(reconcileErrors(error+'\n'+completion).status,'ERROR_CORRELATION_PASS');
 for(const text of [error.replace('"errorName":','"errorName":"PRIVATE_CANARY","errorName":')+'\n'+completion,error+'\n'+completion.replace('"status":','"status":200,"status":')]){const result=reconcileErrors(text);assert.equal(result.status,'ERROR_CORRELATION_HOLD');assert.ok(result.gaps.includes('JSON_HOLD'));assert.ok(!JSON.stringify(result).includes('PRIVATE_CANARY'));}
});
