import assert from 'node:assert/strict';
import test from 'node:test';
import {resolveLoginIdentity} from './login-identity.ts';
const email='synthetic@example.invalid', password='Synthetic password';
const first={id:'user-1',companyId:'company-1',email,passwordHash:'fixture-1'};
const second={id:'user-2',companyId:'company-2',email,passwordHash:'fixture-2'};
async function attempt(rows, valid=true, entered=' SYNTHETIC@EXAMPLE.INVALID '){
 const calls=[];
 const result=await resolveLoginIdentity(entered,password,async normalized=>{calls.push(['lookup',normalized]);return rows;},async (candidate,hash)=>{calls.push(['verify',candidate,hash]);return valid;},async candidate=>{calls.push(['dummy',candidate]);});
 return {result,calls};
}
test('one active identity preserves normalized login and exact credential binding',async()=>{
 const {result,calls}=await attempt([first]);assert.deepEqual(result,first);assert.notEqual(result,first);assert.deepEqual(calls,[['lookup',email],['verify',password,first.passwordHash]]);
});
test('duplicate Company identities deny regardless of query ordering or matching credential',async()=>{
 for(const rows of [[first,second],[second,first],[first,first]]){const {result,calls}=await attempt(rows);assert.equal(result,null);assert.deepEqual(calls,[['lookup',email],['dummy',password]]);}
});
test('missing or mismatched identities use the same dummy verification branch',async()=>{
 for(const rows of [[],[{...first,email:'other@example.invalid'}]]){const {result,calls}=await attempt(rows);assert.equal(result,null);assert.deepEqual(calls,[['lookup',email],['dummy',password]]);}
});
test('wrong password on unique identity denies without selecting another account',async()=>{
 const {result,calls}=await attempt([first],false);assert.equal(result,null);assert.deepEqual(calls,[['lookup',email],['verify',password,first.passwordHash]]);
});
test('credential snapshot cannot drift during asynchronous verification',async()=>{
 const source={...first};const result=await resolveLoginIdentity(email,password,async()=>[source],async(_,hash)=>{assert.equal(hash,first.passwordHash);source.companyId='company-2';source.passwordHash='replacement';return true;},async()=>assert.fail('dummy verification unexpected'));assert.deepEqual(result,first);
});
test('lookup or verification infrastructure failures propagate and never admit identity',async()=>{
 const failure=new Error('synthetic failure');await assert.rejects(resolveLoginIdentity(email,password,async()=>{throw failure;},async()=>true,async()=>{}),e=>e===failure);await assert.rejects(resolveLoginIdentity(email,password,async()=>[first],async()=>{throw failure;},async()=>{}),e=>e===failure);
});
