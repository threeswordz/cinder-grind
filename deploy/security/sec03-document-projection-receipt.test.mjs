import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {verifyProjectProjection} from './sec03-document-projection-receipt.mjs';
const privateId=randomUUID(),typeId=randomUUID();
const expected={id:randomUUID(),documentTypeId:typeId,fileName:'ordinary.pdf',storageProvider:'LOCAL',mimeType:'application/pdf',fileSizeBytes:42,checksum:'a'.repeat(64),uploadedAt:'2026-12-03T00:00:00.000Z',isActive:true,documentType:{id:typeId,documentTypeCode:'D',documentTypeName:'Synthetic'},uploadedBy:{id:randomUUID(),displayName:'Synthetic'}};
function response(body){return new Response(typeof body==='string'?body:JSON.stringify(body),{headers:{'cache-control':'private, no-store'}});}
const fixture=()=>({data:[structuredClone(expected)]});
test('exact ordinary persisted DTO accepted independent of JSON property order',async()=>{const row=Object.fromEntries(Object.entries(expected).reverse());assert.equal((await verifyProjectProjection(response({data:[row]}),expected,privateId)).status,'PROJECT_PROJECTION_RECEIPT_PASS');});
test('rejects private storage key, ciphertext, nested metadata, counts and additional rows',async()=>{for(const mutate of [f=>f.data[0].storageKey='PRIVATE_CANARY',f=>f.data[0].encryptedMetadata='PRIVATE_CANARY',f=>f.data[0].uploadedBy.privateValue='PRIVATE_CANARY',f=>f.total=2,f=>f.data.push({...expected,id:privateId})]){const f=fixture();mutate(f);await assert.rejects(verifyProjectProjection(response(f),expected,privateId),e=>!e.message.includes('PRIVATE_CANARY'));}});
test('rejects value substitution including JSON-escaped secret text in an allowed field',async()=>{const f=fixture();f.data[0].fileName='PRIVATE_CANARY';const raw=JSON.stringify(f).replace('PRIVATE_CANARY','\\u0050RIVATE_CANARY');assert.ok(!raw.includes('PRIVATE_CANARY'));await assert.rejects(verifyProjectProjection(response(raw),expected,privateId));});
test('rejects wrong nested identity and missing ordinary positive control',async()=>{for(const mutate of [f=>f.data=[],f=>f.data[0].uploadedBy.id=privateId,f=>f.data[0].documentType.id=randomUUID(),f=>delete f.data[0].checksum]){const f=fixture();mutate(f);await assert.rejects(verifyProjectProjection(response(f),expected,privateId));}});
