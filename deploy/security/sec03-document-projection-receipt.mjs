// Evidence only: compare generic Project listing to the exact permitted persisted DTO.
import assert from 'node:assert/strict';
import {boundedEvidenceResponse} from './sec-r7-strict-json.mjs';
const fields=['id','documentTypeId','fileName','storageProvider','mimeType','fileSizeBytes','checksum','uploadedAt','isActive','documentType','uploadedBy'];
const sameKeys=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===keys.slice().sort().join(',');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId=x=>typeof x==='string'&&uuid.test(x);
const scalar=fields.filter(k=>!['documentType','uploadedBy'].includes(k));
export async function verifyProjectProjection(response,expected,privateId){
 assert.ok(response.status===200&&/(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('cache-control')??''),'PROJECT_LIST_STATUS');
 assert.ok(validId(privateId)&&validId(expected?.id)&&expected.id!==privateId&&sameKeys(expected,fields)&&sameKeys(expected.documentType,['id','documentTypeCode','documentTypeName'])&&sameKeys(expected.uploadedBy,['id','displayName']),'PROJECT_EXPECTED_BINDING');
 let data;try{data=await boundedEvidenceResponse(response);}catch{throw Error('PROJECT_LIST_JSON');}
 assert.ok(sameKeys(data,['data'])&&Array.isArray(data.data)&&data.data.length===1,'PROJECT_LIST_CARDINALITY');
 const row=data.data[0];assert.ok(sameKeys(row,fields)&&sameKeys(row.documentType,['id','documentTypeCode','documentTypeName'])&&sameKeys(row.uploadedBy,['id','displayName']),'PROJECT_LIST_FIELDS');
 assert.ok(scalar.every(k=>row[k]===expected[k])&&Object.keys(expected.documentType).every(k=>row.documentType[k]===expected.documentType[k])&&Object.keys(expected.uploadedBy).every(k=>row.uploadedBy[k]===expected.uploadedBy[k]),'PROJECT_LIST_VALUE_MISMATCH');
 assert.ok(!JSON.stringify(row).includes(privateId),'PROJECT_PRIVATE_IDENTIFIER');
 return {status:'PROJECT_PROJECTION_RECEIPT_PASS',rows:1,productionAuthorized:false};
}
