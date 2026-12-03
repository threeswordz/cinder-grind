import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer,request} from 'node:http';
import {EventEmitter} from 'node:events';
import {bindHrResponseCustody as bind} from './hr-response-custody.ts';
const zero=bytes=>assert.ok(bytes.every(byte=>byte===0));
const listen=server=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port));});
const close=server=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));};
test('actual HTTP finish preserves exact delivered bytes and erases committed buffer',async()=>{
 const bytes=Buffer.from('synthetic committed protected file'),expected=Buffer.from(bytes);let finished=false;
 const server=createServer((req,res)=>{bind(bytes,res);res.once('finish',()=>{zero(bytes);finished=true;});res.writeHead(200,{'Content-Length':bytes.length});assert.deepEqual(bytes,expected);res.end(bytes);});
 const url=await listen(server);try{const result=await fetch(url);assert.deepEqual(Buffer.from(await result.arrayBuffer()),expected);assert.equal(finished,true);zero(bytes);}finally{await close(server);}
});
test('actual HTTP client disconnect releases remaining plaintext without waiting for finish',async()=>{
 const bytes=Buffer.alloc(4096,97);let closed;const done=new Promise(resolve=>{closed=resolve;});
 const server=createServer((req,res)=>{bind(bytes,res);res.once('close',()=>{zero(bytes);closed(res.writableFinished);});res.writeHead(200,{'Content-Length':bytes.length});res.write(bytes.subarray(0,32));});
 const url=await listen(server);
 try{await new Promise((resolve,reject)=>{const req=request(url,res=>{res.once('data',()=>{req.destroy();resolve();});res.on('error',()=>{});});req.on('error',reject);req.end();});assert.equal(await done,false);zero(bytes);}
 finally{await close(server);}
});
test('closed or already ending response cannot acquire custody',()=>{
 for(const state of ['destroyed','writableFinished','writableEnded']){const emitter=Object.assign(new EventEmitter(),{destroyed:false,writableFinished:false,writableEnded:false,[state]:true});const bytes=Buffer.from('synthetic');assert.throws(()=>bind(bytes,emitter),/HR_DOWNLOAD_RESPONSE_CLOSED/);zero(bytes);assert.equal(emitter.listenerCount('finish'),0);}
});
test('construction failure release is idempotent and removes both response listeners',()=>{
 const emitter=Object.assign(new EventEmitter(),{destroyed:false,writableFinished:false,writableEnded:false});const bytes=Buffer.from('synthetic');const release=bind(bytes,emitter);
 assert.equal(emitter.listenerCount('finish'),1);assert.equal(emitter.listenerCount('close'),1);release();release();zero(bytes);assert.equal(emitter.listenerCount('finish'),0);assert.equal(emitter.listenerCount('close'),0);
});
