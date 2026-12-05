import test from 'node:test';
import assert from 'node:assert/strict';
import {safeOperationalErrorName,serializeOperationalEvent,buildRequestOperationalEvent} from './operational-log.ts';
const timestamp='2026-12-04T00:00:00.000Z';
test('exception name is a bounded trusted classification, not an arbitrary string',()=>{
 const error=new Error('PRIVATE_CANARY');error.name='PRIVATE_CANARY';
 assert.equal(safeOperationalErrorName(error),'UnknownError');assert.equal(safeOperationalErrorName(new TypeError('PRIVATE_CANARY')),'TypeError');assert.equal(safeOperationalErrorName(new Error()),'Error');assert.equal(safeOperationalErrorName({name:'Error'}),'UnknownError');
 const prisma=new Error();prisma.name='PrismaClientKnownRequestError';assert.equal(safeOperationalErrorName(prisma),'PrismaClientKnownRequestError');
});
test('hostile error name getter is never invoked',()=>{
 let invoked=0;const error=new Error();Object.defineProperty(error,'name',{get(){invoked++;throw Error('PRIVATE_CANARY');}});assert.equal(safeOperationalErrorName(error),'UnknownError');assert.equal(invoked,0);
});
test('actual event serializer refuses payload override of event identity and special keys',()=>{
 const fields=JSON.parse('{"event":"PRIVATE_CANARY","timestamp":"PRIVATE_CANARY","__proto__":"PRIVATE_CANARY","constructor":"PRIVATE_CANARY","path":"/api/v1/docs"}');
 const out=serializeOperationalEvent('http.unhandled_error',fields,timestamp);assert.deepEqual(JSON.parse(out),{timestamp,event:'http.unhandled_error',path:'/api/v1/docs'});assert.ok(!out.includes('PRIVATE_CANARY'));
});
test('serializer never executes payload getters or serializes nonprimitive values',()=>{
 let invoked=0;const fields={valid:1,bad:Infinity,object:{secret:'PRIVATE_CANARY'},get password(){invoked++;return 'PRIVATE_CANARY';}};const out=serializeOperationalEvent('test',fields,timestamp);assert.equal(invoked,0);assert.deepEqual(JSON.parse(out),{timestamp,event:'test',valid:1});
});
test('ordinary login and denial completion event shapes remain compatible',()=>{
 const input={method:'POST',url:'/api/v1/auth/login?password=PRIVATE_CANARY',statusCode:401,durationMs:2.1,correlationId:'synthetic',timestamp};const event=buildRequestOperationalEvent(input);assert.deepEqual(event,{timestamp,event:'auth.login',method:'POST',path:'/api/v1/auth/login',status:401,durationMs:2.1,correlationId:'synthetic',outcome:'failure'});assert.equal(buildRequestOperationalEvent({...input,url:'/api/v1/docs',statusCode:403}).event,'http.request');
});
