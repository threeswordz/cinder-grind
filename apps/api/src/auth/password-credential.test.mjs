import test from 'node:test';
import assert from 'node:assert/strict';
import {hashCredential,parseCredential,verifyCredential,consumeCredentialCost} from './password-credential.ts';
const prefix='scrypt$131072$8$1$';
const valid=prefix+Buffer.alloc(16).toString('base64url')+'$'+Buffer.alloc(32).toString('base64url');
test('canonical persisted format and fixed cost parameters only',()=>{
 assert.ok(parseCredential(valid));
 for(const v of [valid.replace('131072','0131072'),valid.replace('131072','1e5'),valid+'=',valid.replace('$8$','$08$'),valid.replace('$1$','$2$'),valid+'$extra',valid.replace('AAAAAAAAAAAAAAAAAAAAAA','AAAAAAAAAAAAAAAAAAAAAB'),valid.slice(0,-1)+'B',''])assert.equal(parseCredential(v),null);
});
test('actual scrypt generation, correct and incorrect password verification',async()=>{
 const password='synthetic credential fixture';const hash=await hashCredential(password);assert.ok(parseCredential(hash));assert.ok(await verifyCredential(password,hash));assert.equal(await verifyCredential('wrong password',hash),false);
});
test('invalid persisted credential denies after dummy scrypt; no parser exception',async()=>{
 assert.equal(await verifyCredential('synthetic','malformed'),false);await consumeCredentialCost('synthetic');
});
