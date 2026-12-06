import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {createServer} from 'node:http';import {once} from 'node:events';import {verifyDenied} from './sec05-denial-receipt.mjs';
function fixture(){const id=randomUUID(),path='/api/v1/admin/users/'+randomUUID()+'/roles',code='SELF_ROLE_CHANGE_DENIED',detail='You cannot change your own role assignments through User Management.',body={code,correlationId:id,detail,instance:path,status:403,title:'Forbidden',type:'https://construction-erp.local/problems/self-role-change-denied'},headers={'content-type':'application/problem+json','cache-control':'no-store','x-correlation-id':id},logs=[{correlationId:id,durationMs:1,event:'http.request',method:'PUT',path,status:403,timestamp:new Date().toISOString()}],before={roles:['fixture'],auditCount:0,sessions:['unrevoked']};return {method:'PUT',path,status:403,code,detail,body,headers,logs,before,after:structuredClone(before)};}
const response=f=>new Response(JSON.stringify(f.body),{status:f.status,headers:f.headers});
test('exact denial receipt binds response and unchanged persisted snapshot',async()=>{const f=fixture();assert.equal((await verifyDenied({...f,response:response(f)})).status,'DENIAL_RECEIPT_PASS');});
test('rejects private data in denial or misleading correlation',async()=>{for(const mutate of [f=>f.body.data='CANARY',f=>f.body.detail='CANARY',f=>f.body.correlationId=randomUUID(),f=>f.headers['content-disposition']='attachment',f=>f.headers['set-cookie']='CANARY']){const f=fixture();mutate(f);await assert.rejects(verifyDenied({...f,response:response(f)}),e=>!e.message.includes('CANARY'));}});
test('rejects missing, duplicated, wrong and secret-bearing logs',async()=>{for(const mutate of [f=>f.logs=[],f=>f.logs.push(f.logs[0]),f=>f.logs[0].status=200,f=>f.logs[0].cookie='CANARY',f=>f.logs[0].path='/wrong']){const f=fixture();mutate(f);await assert.rejects(verifyDenied({...f,response:response(f)}));}});
test('rejects any persisted grant, session or audit changes on denial',async()=>{for(const mutate of [f=>f.after.roles.push('admin'),f=>f.after.sessions=[],f=>f.after.auditCount++]){const f=fixture();mutate(f);await assert.rejects(verifyDenied({...f,response:response(f)}));}});
test('actual local HTTP denial matches completion log',async t=>{const f=fixture();f.logs=[];const server=createServer((req,res)=>{res.writeHead(403,f.headers);res.once('finish',()=>f.logs.push({correlationId:f.body.correlationId,durationMs:0,event:'http.request',method:req.method,path:req.url,status:403,timestamp:new Date().toISOString()}));res.end(JSON.stringify(f.body));});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));const r=await fetch('http://127.0.0.1:'+server.address().port+f.path,{method:'PUT'});assert.equal((await verifyDenied({...f,response:r})).status,'DENIAL_RECEIPT_PASS');});
test('raw denial refuses shadowed status and confidential detail members',async()=>{
 const f=fixture(),raw=JSON.stringify(f.body);
 for(const body of [raw.replace('"status":','"status":200,"status":'),raw.replace('"detail":','"\\u0064etail":"PRIVATE_CANARY","detail":')]){
  assert.deepEqual(JSON.parse(body),f.body);
  await assert.rejects(verifyDenied({...f,response:new Response(body,{status:f.status,headers:f.headers})}),e=>e.message==='DENIAL_JSON'&&!e.message.includes('PRIVATE_CANARY'));
 }
});
test('denial refuses oversized JSON even when final parsed object is valid',async()=>{
 const f=fixture(),body=' '.repeat(65537)+JSON.stringify(f.body);
 await assert.rejects(verifyDenied({...f,response:new Response(body,{status:f.status,headers:f.headers})}),/DENIAL_JSON/);
});
test('denial rejects malformed UTF-8 rather than accepting replacement characters',async()=>{
 const f=fixture();f.detail='Refused �';f.body.detail=f.detail;
 const bytes=Buffer.from(JSON.stringify(f.body)),needle=Buffer.from('�'),offset=bytes.indexOf(needle);
 assert.ok(offset>=0);const body=Buffer.concat([bytes.subarray(0,offset),Buffer.from([255]),bytes.subarray(offset+needle.length)]);
 await assert.rejects(verifyDenied({...f,response:new Response(body,{status:f.status,headers:f.headers})}),/DENIAL_JSON/);
});
