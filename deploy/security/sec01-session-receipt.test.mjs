import test from 'node:test';import assert from 'node:assert/strict';import {verifyExpiry,verifyReset} from './sec01-session-receipt.mjs';
const now=new Date('2026-12-03T00:00:00Z'),future=new Date(+now+60000),past=new Date(+now-1000),end=new Date(+now+1000);
function row(id,userId,revokedAt=null){return {id,userId,tokenHash:'a'.repeat(64),csrfTokenHash:'b'.repeat(64),expiresAt:future,revokedAt};}
const before=()=>[row('1','target'),row('2','target'),row('3','peer'),row('4','target',past)];
const expiry=rows=>rows.map(r=>r.id==='1'?{...r,expiresAt:past}:{...r});
const reset=rows=>rows.map(r=>r.userId==='target'&&!r.revokedAt?{...r,revokedAt:now}:{...r});
test('expiry transition binds only one existing unrevoked session and no peers',()=>{const b=before();assert.equal(verifyExpiry(b,expiry(b),'1',now),true);});
test('expiry rejects future expiry, changed hash, revoked target, missing and changed peer',()=>{for(const mutate of [a=>a[0].expiresAt=future,a=>a[0].csrfTokenHash='c'.repeat(64),a=>a[0].revokedAt=now,a=>a.pop(),a=>a[2].expiresAt=past]){const b=before(),a=expiry(b);mutate(a);assert.throws(()=>verifyExpiry(b,a,'1',now));}});
test('reset verifies exact target revocations including expired-but-unrevoked rows and preserves peers',()=>{const b=expiry(before()),a=reset(b);assert.deepEqual(verifyReset(b,a,'target',past,end),{revoked:2,peers:1,productionAuthorized:false});});
test('reset rejects missing, late, unrelated, re-revoked or mutated sessions',()=>{for(const mutate of [a=>a[0].revokedAt=null,a=>a[1].revokedAt=future,a=>a[2].revokedAt=now,a=>a[3].revokedAt=now,a=>a[0].tokenHash='c'.repeat(64),a=>a.pop(),a=>a.push(a[0])]){const b=before(),a=reset(b);mutate(a);assert.throws(()=>verifyReset(b,a,'target',past,end));}});
test('reset cannot pass with no active peer or less than two target sessions',()=>{for(const b of [[row('1','target'),row('2','target')],[row('1','target'),row('3','peer')]])assert.throws(()=>verifyReset(b,reset(b),'target',past,end));});
