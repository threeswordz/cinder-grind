import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {probeConfidential} from './sec03-confidential-probe.mjs';
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const actors=[1,2,3].map(n=>({userId:id(n),companyId:id(n===3?12:11),employeeId:id(n+30),projectId:id(n+20),email:'actor'+n+'@example.invalid',password:'synthetic'}));
async function fixture(t,flaw){
 const sessions=new Map(),bank=new Map();let requests=0,seq=0;
 const server=createServer(async(req,res)=>{
  requests++;res.setHeader('Cache-Control','private, no-store');
  const path=req.url.slice(7),s=sessions.get(req.headers.cookie);
  const reply=(status,data)=>{res.statusCode=status;res.end(data===undefined?undefined:JSON.stringify({data}));};
  const deny=(status,code,title,detail)=>{res.statusCode=status;res.setHeader('Content-Type','application/problem+json');res.end(JSON.stringify({type:'https://construction-erp.local/problems/'+code.toLowerCase().replaceAll('_','-'),title,status,code,detail,instance:req.url,correlationId:id(90),...(flaw==='leak'?{data:{secret:'PRIVATE_CANARY'}}:{})}));};
  let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):{};
  if(path==='/auth/login'){const x=actors.find(a=>a.email===body.email);const cookie='erp_session='+String(++seq).padStart(43,'a'),csrf=String(seq).padStart(43,'b');sessions.set(cookie,{x,csrf});res.setHeader('Set-Cookie',cookie+'; HttpOnly');return reply(201,{csrfToken:csrf});}
  if(!s)return reply(401);
  if(path==='/auth/me')return reply(200,{id:s.x.userId,companyId:s.x.companyId});
  if(path==='/auth/logout'){sessions.delete(req.headers.cookie);return reply(204);}
  const x=actors.find(a=>path.includes(a.employeeId)||path.includes(a.projectId));
  if(path.startsWith('/hr/')){
   if(req.method==='POST'&&req.headers['x-csrf-token']!==s.csrf)return deny(403,'CSRF_TOKEN_INVALID','Forbidden','A valid CSRF token is required.');
   if(s.x===actors[0]||x.companyId!==s.x.companyId){if(flaw==='hr')return reply(200,{version:1,values:{accountNumber:'PRIVATE_CANARY'}});return deny(404,'HR_NOT_FOUND','Not found','HR resource not found.');}
   if(path.endsWith('/revisions')){bank.set(x.employeeId,body.values.accountNumber);return reply(201,{version:1});}
   if(path.endsWith('/reveal'))return reply(201,{version:1,values:{accountNumber:flaw==='positive'?'wrong':bank.get(x.employeeId)}});
   return reply(200,{version:1,values:{accountNumber:'••••'}});
  }
  if(s.x===actors[0])return deny(403,'PERMISSION_DENIED','Forbidden','You do not have permission to perform this action.');
  if(s.x===x)return reply(200,[]);
  if(flaw==='ap')return reply(200,[]);
  return x.companyId===s.x.companyId?deny(403,'PROJECT_ACCESS_DENIED','Forbidden','You do not have access to this project.'):deny(404,'PROJECT_NOT_FOUND','Not found','Project not found.');
 });server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(r=>server.close(r)));return {input:{base:'http://127.0.0.1:'+server.address().port+'/api/v1',disposable:true,actors},sessions,requests:()=>requests};
}
test('real local HTTP positive bank canaries, scoped AP, negative HR and Finance matrix',async t=>{const f=await fixture(t);const out=await probeConfidential(f.input);assert.equal(out.status,'CONFIDENTIAL_HTTP_MATRIX_PASS');assert.equal(out.rows.filter(r=>r.status>=400).length,11);assert.equal(out.apPopulatedEvidence,false);assert.equal(f.sessions.size,0);assert.ok(!JSON.stringify(out).includes('SYNTHETIC-'));});
for(const flaw of ['leak','hr','ap','positive'])test('detects '+flaw+' defect and revokes sessions',async t=>{const f=await fixture(t,flaw);await assert.rejects(probeConfidential(f.input),e=>!e.message.includes('PRIVATE_CANARY'));assert.equal(f.sessions.size,0);});
test('rejects non-disposable and mismatched binding before any network',async t=>{const f=await fixture(t);for(const patch of [{disposable:false},{base:'https://example.invalid/api/v1'},{actors:[actors[0],actors[0],actors[2]]}])await assert.rejects(probeConfidential({...f.input,...patch}));assert.equal(f.requests(),0);});
