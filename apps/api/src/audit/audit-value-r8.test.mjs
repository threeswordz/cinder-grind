import test from 'node:test';
import assert from 'node:assert/strict';
import {sanitizeAuditValue} from './audit-value.ts';

test('literal special properties remain own sanitized JSON data without prototype mutation',()=>{
 const input=JSON.parse('{"__proto__":{"password":"PRIVATE_CANARY","safe":3},"constructor":{"token":"PRIVATE_CANARY"}}');
 const result=sanitizeAuditValue(input);
 assert.equal(Object.getPrototypeOf(result),Object.prototype);
 assert.equal(Object.hasOwn(result,'__proto__'),true);
 assert.deepEqual(result.__proto__,{password:'[REDACTED]',safe:3});
 assert.deepEqual(result.constructor,{token:'[REDACTED]'});
 assert.ok(!JSON.stringify(result).includes('PRIVATE_CANARY'));
 assert.equal({}.safe,undefined);
});
test('credential accessors are redacted without executing and ordinary accessors fail closed',()=>{
 let invoked=0;
 const input={get password(){invoked++;return 'PRIVATE_CANARY';}};
 assert.deepEqual(sanitizeAuditValue(input),{password:'[REDACTED]'});
 assert.throws(()=>sanitizeAuditValue({get ordinary(){invoked++;return 'PRIVATE_CANARY';}}),/^Error: AUDIT_PAYLOAD_ACCESSOR$/);
 assert.equal(invoked,0);
});
test('cyclic structures fail closed without breaking repeated noncyclic references',()=>{
 const a={value:1};assert.deepEqual(sanitizeAuditValue({a,b:a}),{a:{value:1},b:{value:1}});
 const cycle={};cycle.self=cycle;assert.throws(()=>sanitizeAuditValue(cycle),/AUDIT_PAYLOAD_CYCLE/);
 const list=[];list.push(list);assert.throws(()=>sanitizeAuditValue(list),/AUDIT_PAYLOAD_CYCLE/);
});
test('array holes cannot inherit data or execute getters',()=>{
 const list=Array(2);Object.setPrototypeOf(list,{0:'PRIVATE_CANARY'});
 assert.deepEqual(sanitizeAuditValue(list),[null,null]);
 Object.defineProperty(list,'1',{get(){throw Error('PRIVATE_CANARY');},enumerable:true});
 assert.throws(()=>sanitizeAuditValue(list),/^Error: AUDIT_PAYLOAD_ACCESSOR$/);
});
test('ordinary dates bigint arrays binary and nested redaction retain existing audit representation',()=>{
 const date=new Date('2026-12-03T00:00:00Z');
 assert.deepEqual(sanitizeAuditValue({date,count:123n,values:[undefined,Buffer.from('PRIVATE_CANARY'),{apiSecret:'PRIVATE_CANARY',quantity:2}],skip:undefined}),{date:date.toISOString(),count:'123',values:[null,'[BINARY]',{apiSecret:'[REDACTED]',quantity:2}]});
});
