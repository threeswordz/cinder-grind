import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {singleCredentialHeader} from './request-credentials.ts';
const cookie='erp_session='+'A'.repeat(43),csrf='B'.repeat(43);
test('one exact physical credential header and adapter without raw headers are supported',()=>{
 assert.equal(singleCredentialHeader({headers:{cookie},rawHeaders:['Cookie',cookie]},'cookie'),cookie);
 assert.equal(singleCredentialHeader({headers:{'x-csrf-token':csrf}},'x-csrf-token'),csrf);
});
test('physical duplicates, missing raw fields and inconsistent normalized values deny',()=>{
 for(const rawHeaders of [['Cookie',cookie,'cOoKiE','theme=dark'],[],['Cookie'],['Cookie','theme=dark']]) assert.equal(singleCredentialHeader({headers:{cookie},rawHeaders},'cookie'),undefined);
 assert.equal(singleCredentialHeader({headers:{'x-csrf-token':csrf},rawHeaders:['X-CSRF-Token',csrf,'x-csrf-token',csrf]},'x-csrf-token'),undefined);
});
test('arrays and empty header values deny even without raw headers',()=>{
 for(const v of [undefined,'',[cookie]])assert.equal(singleCredentialHeader({headers:{cookie:v}},'cookie'),undefined);
});
test('actual Node HTTP coalesces Cookie fields; credential admission still denies ambiguous physical headers',async t=>{
 const server=createServer((req,res)=>{const accepted=Boolean(singleCredentialHeader(req,'cookie')&&singleCredentialHeader(req,'x-csrf-token'));res.writeHead(accepted?200:401);res.end(JSON.stringify({cookie:req.headers.cookie,accepted}));});
 server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
 const call=headers=>new Promise((resolve,reject)=>{const req=request({hostname:'127.0.0.1',port:server.address().port,headers:['Host','127.0.0.1',...headers]},res=>{let body='';res.on('data',x=>body+=x);res.on('end',()=>resolve({status:res.statusCode,...JSON.parse(body)}));});req.on('error',reject);req.end();});
 assert.equal((await call(['Cookie',cookie,'X-CSRF-Token',csrf])).status,200);
 const duplicate=await call(['Cookie',cookie,'Cookie','theme=dark','X-CSRF-Token',csrf]);assert.equal(duplicate.cookie,cookie+'; theme=dark');assert.equal(duplicate.status,401);
 assert.equal((await call(['Cookie',cookie,'X-CSRF-Token',csrf,'x-csrf-token',csrf])).status,401);
});
