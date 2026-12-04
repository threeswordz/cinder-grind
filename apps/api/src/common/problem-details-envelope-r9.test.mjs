import test from 'node:test';
import assert from 'node:assert/strict';
import {problemDetailsEnvelope} from './problem-details-envelope.ts';
const request={url:'/api/v1/documents?token=PRIVATE_CANARY',correlationId:'synthetic-correlation'};
test('explicit server failure never includes attached field errors or raw exception text',()=>{
 const body={code:'DOCUMENT_STORAGE_UNAVAILABLE',detail:'PRIVATE_CANARY',message:['PRIVATE_CANARY'],errors:[{field:'db',message:'PRIVATE_CANARY'}]};
 const out=problemDetailsEnvelope(503,body,request,'PRIVATE_CANARY');
 assert.deepEqual(out,{type:'https://construction-erp.local/problems/document-storage-unavailable',title:'Server error',status:503,code:'DOCUMENT_STORAGE_UNAVAILABLE',detail:'An unexpected server error occurred.',instance:'/api/v1/documents',correlationId:'synthetic-correlation'});
 assert.ok(!JSON.stringify(out).includes('PRIVATE_CANARY'));
});
test('malformed server error code falls back without exposing database text',()=>{
 for(const body of [{code:'database password=PRIVATE_CANARY'},{code:'X'.repeat(97)},{code:42},{}])assert.equal(problemDetailsEnvelope(500,body,request).code,'INTERNAL_SERVER_ERROR');
});
test('server errors do not inspect attached errors, detail or message getters',()=>{
 let called=0;const body={get errors(){called++;return [];},get detail(){called++;return 'PRIVATE_CANARY';},get message(){called++;return 'PRIVATE_CANARY';}};
 assert.equal(problemDetailsEnvelope(500,body,request).detail,'An unexpected server error occurred.');assert.equal(called,0);
});
test('422 validation retains existing fields, code and details',()=>{
 const errors=[{field:'email',message:'Enter a valid email address.'}];const out=problemDetailsEnvelope(422,{code:'VALIDATION_ERROR',detail:'One or more fields are invalid.',errors},request);
 assert.deepEqual(out.errors,errors);assert.equal(out.detail,'One or more fields are invalid.');assert.equal(out.title,'Validation failed');assert.equal(out.status,422);
});
test('401, 403 and 404 keep canonical denial contracts and fallback message',()=>{
 for(const [status,code,title] of [[401,'UNAUTHORIZED','Unauthorized'],[403,'FORBIDDEN','Forbidden'],[404,'NOT_FOUND','Not found']]){
  const out=problemDetailsEnvelope(status,{},request,'Denied');assert.equal(out.code,code);assert.equal(out.title,title);assert.equal(out.detail,'Denied');assert.ok(!Object.hasOwn(out,'errors'));
 }
 assert.equal(problemDetailsEnvelope(400,{message:['first',null,'second']},request).detail,'first second');
});
