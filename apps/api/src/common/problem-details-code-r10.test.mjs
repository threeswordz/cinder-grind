import test from 'node:test';
import assert from 'node:assert/strict';
import {problemDetailsEnvelope} from './problem-details-envelope.ts';
const request={url:'/api/v1/documents?token=PRIVATE_CANARY',correlationId:'synthetic'};
test('server code accessors cannot execute, throw or disclose confidential fields',()=>{
 let calls=0;const body={get code(){calls++;throw Error('PRIVATE_CANARY');}};
 const result=problemDetailsEnvelope(503,body,request);assert.equal(result.code,'SERVICE_UNAVAILABLE');assert.equal(calls,0);assert.ok(!JSON.stringify(result).includes('PRIVATE_CANARY'));
});
test('server code never inherits arbitrary property values',()=>{
 const body=Object.create({code:'PRIVATE_CANARY'});const result=problemDetailsEnvelope(500,body,request);assert.equal(result.code,'INTERNAL_SERVER_ERROR');assert.ok(!JSON.stringify(result).includes('PRIVATE_CANARY'));
});
test('own stable domain codes and ordinary client error semantics remain compatible',()=>{
 assert.equal(problemDetailsEnvelope(503,{code:'DOCUMENT_STORAGE_UNAVAILABLE'},request).code,'DOCUMENT_STORAGE_UNAVAILABLE');
 assert.equal(problemDetailsEnvelope(422,{code:'VALIDATION_ERROR',detail:'Invalid',errors:[{field:'email'}]},request).code,'VALIDATION_ERROR');
 assert.equal(problemDetailsEnvelope(503,{code:'invalid text'},request).code,'SERVICE_UNAVAILABLE');
});
test('descriptor trap failure cannot escape the server error envelope',()=>{
 const body=new Proxy({},{getOwnPropertyDescriptor(){throw Error('PRIVATE_CANARY');}});
 const result=problemDetailsEnvelope(500,body,request);assert.equal(result.code,'INTERNAL_SERVER_ERROR');assert.ok(!JSON.stringify(result).includes('PRIVATE_CANARY'));
});
