import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {singleCredentialHeader} from './request-credentials.ts';
import {ingressClientAddress} from './client-address.ts';
const trusted=['127.0.0.1'];
const resolve=req=>ingressClientAddress(req.socket?.remoteAddress,singleCredentialHeader(req,'x-forwarded-for'),trusted);
test('single physical forwarding field preserves established rightmost trusted ingress contract',()=>{
 const forwarded='192.0.2.8, 203.0.113.10';assert.equal(resolve({headers:{'x-forwarded-for':forwarded},rawHeaders:['X-Forwarded-For',forwarded],socket:{remoteAddress:'127.0.0.1'}}),'203.0.113.10');
});
test('ambiguous, missing or mismatched physical forwarding fields fall back to the peer',()=>{
 for(const rawHeaders of [['X-Forwarded-For','192.0.2.8','X-Forwarded-For','203.0.113.10'],[],['X-Forwarded-For','192.0.2.8']])assert.equal(resolve({headers:{'x-forwarded-for':'192.0.2.8, 203.0.113.10'},rawHeaders,socket:{remoteAddress:'127.0.0.1'}}),'127.0.0.1');
});
test('actual HTTP normalization cannot select a forwarded bucket from repeated physical fields',async t=>{
 const server=createServer((req,res)=>{res.end(JSON.stringify({normalized:req.headers['x-forwarded-for'],identity:resolve(req)}));});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
 const call=headers=>new Promise((done,fail)=>{const req=request({hostname:'127.0.0.1',port:server.address().port,headers:['Host','127.0.0.1',...headers]},res=>{let body='';res.on('data',x=>body+=x);res.on('end',()=>done(JSON.parse(body)));});req.on('error',fail);req.end();});
 assert.deepEqual(await call(['X-Forwarded-For','192.0.2.8, 203.0.113.10']),{normalized:'192.0.2.8, 203.0.113.10',identity:'203.0.113.10'});
 assert.deepEqual(await call(['X-Forwarded-For','192.0.2.8','x-forwarded-for','203.0.113.10']),{normalized:'192.0.2.8, 203.0.113.10',identity:'127.0.0.1'});
});
test('untrusted peer still cannot select a forwarded bucket',()=>{
 assert.equal(resolve({headers:{'x-forwarded-for':'203.0.113.10'},rawHeaders:['X-Forwarded-For','203.0.113.10'],socket:{remoteAddress:'198.51.100.20'}}),'198.51.100.20');
});
