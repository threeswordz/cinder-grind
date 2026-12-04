import assert from 'node:assert/strict';
import test from 'node:test';
import {validateLoginFields} from './login-input-fields.ts';
const email='synthetic@example.invalid',password=' synthetic\0password ไทย ';
test('valid own fields preserve the exact input including password whitespace and NUL',()=>{
 for(const body of [{email,password},Object.assign(Object.create(null),{email,password}),JSON.parse(JSON.stringify({email,password,extra:'ignored'}))])assert.deepEqual(validateLoginFields(body),{ok:true,input:{email,password}});
});
test('inherited credentials cannot be accepted as submitted fields',()=>{
 const inherited=Object.create({email,password});assert.deepEqual(validateLoginFields(inherited).errors.map(x=>x.field),['email','password']);
 assert.deepEqual(validateLoginFields(Object.assign(Object.create({email}),{password})).errors.map(x=>x.field),['email']);
});
test('credential accessors are not invoked and do not disclose exception content',()=>{
 let calls=0;const body={get email(){calls++;throw Error('PRIVATE_CANARY');},get password(){calls++;return 'PRIVATE_CANARY';}};const result=validateLoginFields(body);assert.equal(calls,0);assert.equal(result.ok,false);assert.ok(!JSON.stringify(result).includes('PRIVATE_CANARY'));
});
test('NUL email is denied before database lookup while ordinary field errors remain stable',()=>{
 assert.deepEqual(validateLoginFields({email:'synthetic\0@example.invalid',password}),{ok:false,errors:[{field:'email',message:'Enter a valid email address.'}]});
 assert.deepEqual(validateLoginFields({email:'invalid',password:''}).errors.map(x=>x.field),['email','password']);
 for(const body of [null,[],false,'text'])assert.deepEqual(validateLoginFields(body),{ok:false,errors:[{field:'body',message:'Request body must be a JSON object.'}]});
});
test('malformed descriptor trap produces ordinary denial without revealing its thrown content',()=>{
 const body=new Proxy({},{getOwnPropertyDescriptor(){throw Error('PRIVATE_CANARY');}});const result=validateLoginFields(body);assert.equal(result.ok,false);assert.ok(!JSON.stringify(result).includes('PRIVATE_CANARY'));
});
