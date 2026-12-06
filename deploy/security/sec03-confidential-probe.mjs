// Dedicated synthetic HTTP confidentiality matrix; never use retained actors.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const token=/^[A-Za-z0-9_-]{20,256}$/;
const denyContracts={PERMISSION_DENIED:[403,'Forbidden','You do not have permission to perform this action.'],HR_NOT_FOUND:[404,'Not found','HR resource not found.'],PROJECT_ACCESS_DENIED:[403,'Forbidden','You do not have access to this project.'],PROJECT_NOT_FOUND:[404,'Not found','Project not found.'],CSRF_TOKEN_INVALID:[403,'Forbidden','A valid CSRF token is required.']};
const keys=['type','title','status','code','detail','instance','correlationId'];
export async function probeConfidential({base,disposable,actors}){
 const url=new URL(base);
 assert.ok(disposable===true&&url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port&&url.pathname==='/api/v1'&&!url.username&&!url.password&&!url.search&&!url.hash,'DISPOSABLE_LOOPBACK_REQUIRED');
 assert.ok(Array.isArray(actors)&&actors.length===3,'ACTOR_BINDING_INVALID');
 const [a,b,c]=actors;
 for(const x of actors)assert.ok([x.userId,x.companyId,x.projectId,x.employeeId].every(v=>typeof v==='string'&&uuid.test(v))&&typeof x.email==='string'&&typeof x.password==='string','ACTOR_BINDING_INVALID');
 for(const k of ['userId','projectId','employeeId'])assert.ok(new Set(actors.map(x=>x[k])).size===3,'DISTINCT_BINDINGS_REQUIRED');
 assert.ok(a.companyId===b.companyId&&b.companyId!==c.companyId,'COMPANY_BINDINGS_REQUIRED');
 const sessions=[],rows=[];
 const call=(path,s,{method='GET',body,csrf=true}={})=>fetch(url.origin+url.pathname+path,{method,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000),headers:{...(s?{Cookie:s.cookie}:{}),...(s&&csrf?{'x-csrf-token':s.csrf}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 function check(r,status,name){assert.equal(r.status,status,name);assert.ok(/(?:^|,)\s*no-store\s*(?:,|$)/i.test(r.headers.get('cache-control')??''),name+'_CACHE');rows.push({name,status});}
 async function login(x){const r=await call('/auth/login',null,{method:'POST',body:{email:x.email,password:x.password}});check(r,201,'LOGIN');const cookie=r.headers.get('set-cookie')?.split(';')[0];const csrf=(await r.json()).data?.csrfToken;assert.ok(cookie?.startsWith('erp_session=')&&token.test(cookie.slice(12))&&token.test(csrf??''),'CREDENTIAL_SHAPE');const s={x,cookie,csrf};sessions.push(s);return s;}
 async function me(s){const r=await call('/auth/me',s);check(r,200,'IDENTITY');const data=(await r.json()).data;assert.ok(data?.id===s.x.userId&&data?.companyId===s.x.companyId,'IDENTITY_BINDING');}
 async function deny(path,s,code,name,options){await me(s);const r=await call(path,s,options);const [status,title,detail]=denyContracts[code];check(r,status,name);assert.ok(/^application\/problem\+json(?:\s*;|$)/i.test(r.headers.get('content-type')??''),'DENIAL_TYPE');assert.ok(!r.headers.has('content-disposition'),'DENIAL_ATTACHMENT');let value;try{value=await r.json();}catch{throw new Error('DENIAL_JSON');}assert.ok(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k))&&value.type==='https://construction-erp.local/problems/'+code.toLowerCase().replaceAll('_','-')&&value.status===status&&value.title===title&&value.code===code&&value.detail===detail&&value.instance==='/api/v1'+path&&typeof value.correlationId==='string'&&(value.correlationId===''||uuid.test(value.correlationId)),'DENIAL_DISCLOSURE');}
 const bank=x=>'/hr/companies/'+x.companyId+'/employees/'+x.employeeId+'/private/bank';
 const ap=x=>'/finance/projects/'+x.projectId+'/accounts-payable';
 try{
  const sa=await login(a),sb=await login(b),sc=await login(c);
  assert.ok(new Set(sessions.map(s=>s.cookie)).size===3&&new Set(sessions.map(s=>s.csrf)).size===3,'SESSION_REUSE');
  for(const s of [sb,sc]){
   await me(s);const root=bank(s.x),canary='SYNTHETIC-'+randomUUID();
   let r=await call(root+'/revisions',s,{method:'POST',body:{requestId:randomUUID(),expectedVersion:0,values:{accountNumber:canary},reason:'Synthetic confidentiality test'}});check(r,201,'BANK_FIXTURE_WRITE');
   r=await call(root,s);check(r,200,'BANK_MASKED');let d=(await r.json()).data;assert.ok(d?.version===1&&d.values?.accountNumber==='••••','MASKED_BANK_INVALID');
   r=await call(root+'/reveal',s,{method:'POST',body:{version:1}});check(r,201,'BANK_AUTHORIZED_REVEAL');d=(await r.json()).data;assert.ok(d?.version===1&&d.values?.accountNumber===canary,'BANK_POSITIVE_CONTROL');
   r=await call(ap(s.x),s);check(r,200,'AP_AUTHORIZED_SCOPE');assert.ok(Array.isArray((await r.json()).data),'AP_RESPONSE_SHAPE');
  }
  await deny(bank(b),sa,'HR_NOT_FOUND','HR_PERMISSION_DENIED');
  await deny(bank(c),sb,'HR_NOT_FOUND','HR_FOREIGN_COMPANY');
  await deny(bank(b)+'/reveal',sa,'HR_NOT_FOUND','HR_REVEAL_PERMISSION_DENIED',{method:'POST',body:{version:1}});
  await deny(bank(c)+'/reveal',sb,'HR_NOT_FOUND','HR_REVEAL_FOREIGN_COMPANY',{method:'POST',body:{version:1}});
  await deny(bank(b)+'/reveal',sb,'CSRF_TOKEN_INVALID','HR_REVEAL_MISSING_CSRF',{method:'POST',body:{version:1},csrf:false});
  for(const suffix of ['', '/export']){
   await deny(ap(b)+suffix,sa,'PERMISSION_DENIED','AP_PERMISSION_DENIED');
   await deny(ap(a)+suffix,sb,'PROJECT_ACCESS_DENIED','AP_UNASSIGNED_PROJECT');
   await deny(ap(c)+suffix,sb,'PROJECT_NOT_FOUND','AP_FOREIGN_COMPANY');
  }
  return {status:'CONFIDENTIAL_HTTP_MATRIX_PASS',rows,apPopulatedEvidence:false,productionAuthorized:false};
 }finally{
  const outcomes=await Promise.allSettled(sessions.map(async s=>{const r=await call('/auth/logout',s,{method:'POST'});assert.ok([204,401].includes(r.status),'SESSION_CLEANUP_FAILED');assert.equal((await call('/auth/me',s)).status,401,'SESSION_REPLAY_FAILED');}));
  assert.ok(outcomes.every(x=>x.status==='fulfilled'),'SESSION_CLEANUP_FAILED');
 }
}
