import test from 'node:test';
import assert from 'node:assert/strict';
import {canonicalClientAddress,ingressClientAddress} from './client-address.ts';
test('IPv6 spellings and mapped IPv4 converge to one identity',()=>{
 for(const v of ['::ffff:192.0.2.1','::FFFF:C000:0201','0:0:0:0:0:ffff:c000:201'])assert.equal(canonicalClientAddress(v),'192.0.2.1');
 for(const v of ['2001:0DB8:0:0:0:0:0:1','2001:db8::1'])assert.equal(canonicalClientAddress(v),'2001:db8::1');
});
test('malformed or non-address values never form a bucket',()=>{
 for(const v of ['fe80::1%eth0','192.0.2.1:80','010.0.0.1','[::1]','',undefined])assert.equal(canonicalClientAddress(v),null);
});
test('trusted ingress uses exact rightmost hop and ignores spoofed headers from untrusted peers',()=>{
 assert.equal(ingressClientAddress('::ffff:127.0.0.1','192.0.2.1, 2001:0db8::1',['0:0:0:0:0:ffff:7f00:1']),'2001:db8::1');
 assert.equal(ingressClientAddress('198.51.100.1','192.0.2.1',['127.0.0.1']),'198.51.100.1');
});
test('invalid final hop, arrays and oversized headers fall back to peer, never attacker prefix',()=>{
 for(const v of ['192.0.2.1, invalid','192.0.2.1,',['192.0.2.1','198.51.100.1'],'x'.repeat(8193)])assert.equal(ingressClientAddress('127.0.0.1',v,['127.0.0.1']),'127.0.0.1');
});
