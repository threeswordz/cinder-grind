import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {probeSecurity} from './sec01-http-probe.mjs';
const uuid=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0');
const actors=[1,2,3].map(n=>({userId:uuid(n),companyId:uuid(n===3?12:11),projectId:uuid(n+20),email:'fixture'+n+'@example.invalid',password:'synthetic-only'}));
async function fixture(t,flaw){
 const sessions=new Map();let seq=0;let requests=0;
 const server=createServer(async(req,res)=>{
  requests++;res.setHeader('Cache-Control','private, no-store');
  const reply=(status,data)=>{res.statusCode=status;res.end(data===undefined?undefined:JSON.stringify({data}));};
  const path=req.url.slice('/api/v1'.length);const s=sessions.get(req.headers.cookie);
  if(path==='/auth/login'){let body='';for await(const chunk of req)body+=chunk;const x=actors.find(a=>a.email===JSON.parse(body).email);if(!x)return reply(401);const cookie='erp_session='+String(++seq).padStart(43,'a');const csrf=String(seq).padStart(43,'b');sessions.set(cookie,{x,csrf});res.setHeader('Set-Cookie',cookie+'; HttpOnly');return reply(201,{csrfToken:csrf});}
  const deny=(status,code,title,detail)=>{res.statusCode=status;res.setHeader('Content-Type','application/problem+json');res.end(JSON.stringify({type:'https://construction-erp.local/problems/'+code.toLowerCase().replaceAll('_','-'),title,status,code,detail,instance:req.url,correlationId:uuid(99),...(flaw==='disclosure'&&code==='PROJECT_NOT_FOUND'?{data:{protected:'SYNTHETIC_PRIVATE_VALUE'}}:{})}));};
  if(!s)return req.headers.cookie?deny(401,'INVALID_SESSION','Unauthorized','The session is invalid or has expired.'):deny(401,'AUTHENTICATION_REQUIRED','Unauthorized','Authentication is required.');
  if(path==='/auth/me')return reply(200,{id:s.x.userId,companyId:s.x.companyId});
  if(path==='/auth/csrf'){s.csrf=String(++seq).padStart(43,'c');return reply(200,{csrfToken:s.csrf});}
  if(path==='/auth/logout'){if(req.headers['x-csrf-token']!==s.csrf)return flaw==='csrf'?reply(204):deny(403,'CSRF_TOKEN_INVALID','Forbidden','A valid CSRF token is required.');if(flaw!=='revocation')sessions.delete(req.headers.cookie);return reply(204);}
  const p=actors.find(a=>path==='/projects/'+a.projectId);
  if(p===s.x)return reply(200,{id:p.projectId});
  if(p?.companyId===s.x.companyId)return flaw==='scope'?reply(401):deny(403,'PROJECT_ACCESS_DENIED','Forbidden','You do not have access to this project.');
  return flaw==='foreign'?reply(200,{id:p?.projectId}):deny(404,'PROJECT_NOT_FOUND','Not found','Project not found.');
 });server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));
 return {input:{base:'http://127.0.0.1:'+server.address().port+'/api/v1',disposable:true,actors},requests:()=>requests,sessions};
}
test('real loopback HTTP exercises positive identity, project scope, CSRF rotation and replay denial',async t=>{const f=await fixture(t);const result=await probeSecurity(f.input);assert.equal(result.status,'HTTP_SCENARIOS_PASS');assert.ok(result.rows.length>=20);assert.equal(f.sessions.size,0);assert.ok(!JSON.stringify(result).includes('synthetic-only'));});
for(const flaw of ['csrf','revocation','scope','foreign','disclosure'])test('rejects synthetic HTTP '+flaw+' defect',async t=>{const f=await fixture(t,flaw);await assert.rejects(probeSecurity(f.input));});
test('rejects nonlocal, non-disposable and duplicate actor bindings before network',async t=>{const f=await fixture(t);for(const patch of [{base:'http://example.invalid/api/v1'},{disposable:false},{actors:[actors[0],actors[0],actors[2]]}])await assert.rejects(probeSecurity({...f.input,...patch}));assert.equal(f.requests(),0);});
