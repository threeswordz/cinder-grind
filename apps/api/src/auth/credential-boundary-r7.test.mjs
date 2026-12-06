import test from 'node:test';
import assert from 'node:assert/strict';
import {randomOpaqueToken,sha256Hex,safeHashEquals} from './crypto.util.ts';
import {readSessionCookie,buildSessionCookie} from './cookie.util.ts';
const token=randomOpaqueToken(),hash=sha256Hex(token),cookie='erp_session='+token;
test('malformed persisted SHA256 hashes cannot match through permissive hex decoding',()=>{
 assert.equal(Buffer.from(hash+'zz','hex').equals(Buffer.from(hash,'hex')),true);
 for(const v of [hash+'zz',hash+'0',hash+'00',hash.toUpperCase(),hash.slice(0,-1),' '+hash,undefined])assert.equal(safeHashEquals(v,token),false);
});
test('canonical hash accepts only its exact candidate',()=>{assert.equal(safeHashEquals(hash,token),true);assert.equal(safeHashEquals(hash,token+'x'),false);assert.equal(safeHashEquals(hash,null),false);});
test('malformed session-name variants cannot be ignored alongside valid credentials',()=>{
 for(const variant of ['erp_session ='+token,'erp_session\t='+token,'erp_session','erp_session='])for(const header of [cookie+'; '+variant,variant+'; '+cookie])assert.equal(readSessionCookie(header),null);
});
test('ordinary unrelated cookies are still accepted',()=>{assert.equal(readSessionCookie('theme=dark; '+cookie+'; erp_session_other=x'),token);});
test('cookie age cannot serialize NaN or infinity',()=>{for(const age of [NaN,Infinity,-Infinity])assert.throws(()=>buildSessionCookie(token,age,true),/finite/);assert.match(buildSessionCookie(token,23.9,true),/Max-Age=23; Secure$/);});
