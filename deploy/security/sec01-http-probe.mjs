// Dedicated synthetic, non-XP security probe; never target Production.
import assert from 'node:assert/strict';
import {assertDenialEnvelope} from './sec03-denial-response.mjs';
const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const token = /^[A-Za-z0-9_-]{20,256}$/;

export async function probeSecurity({ base, disposable, actors }) {
  const url = new URL(base);
  assert.ok(disposable === true && url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.pathname === '/api/v1' && !url.username && !url.password && !url.search && !url.hash, 'DISPOSABLE_LOOPBACK_REQUIRED');
  assert.ok(Array.isArray(actors) && actors.length === 3, 'THREE_SYNTHETIC_ACTORS_REQUIRED');
  const [a,b,c] = actors;
  for (const x of actors) assert.ok([x.userId,x.companyId,x.projectId].every(v=>typeof v==='string'&&id.test(v)) && typeof x.email==='string' && typeof x.password==='string', 'INVALID_SYNTHETIC_BINDING');
  assert.ok(new Set(actors.map(x=>x.userId)).size===3 && new Set(actors.map(x=>x.projectId)).size===3 && a.companyId===b.companyId && a.companyId!==c.companyId, 'DISTINCT_SCOPE_BINDINGS_REQUIRED');
  const rows=[];
  const sessions=[];
  const call=async(path,{method='GET',cookie,csrf,body}={})=>fetch(url.origin+url.pathname+path,{method,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000),headers:{...(cookie?{Cookie:cookie}:{}),...(csrf?{'x-csrf-token':csrf}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  function check(r,name,status){assert.equal(r.status,status,name);assert.ok(/(?:^|,)\s*no-store\s*(?:,|$)/i.test(r.headers.get('cache-control')??''),name+'_CACHE');rows.push({name,status});}
  async function deny(path,name,status,code,options){const r=await call(path,options);check(r,name,status);await assertDenialEnvelope(r,code,path);}
  async function me(s){const r=await call('/auth/me',{cookie:s.cookie});check(r,'AUTHENTICATED_IDENTITY',200);const {data}=await r.json();assert.ok(data?.id===s.actor.userId&&data?.companyId===s.actor.companyId,'IDENTITY_MISMATCH');}
  async function login(actor){const r=await call('/auth/login',{method:'POST',body:{email:actor.email,password:actor.password}});check(r,'LOGIN',201);const cookie=r.headers.get('set-cookie')?.split(';')[0];const {data}=await r.json();assert.ok(cookie?.startsWith('erp_session=')&&token.test(cookie.slice(12))&&token.test(data?.csrfToken??''),'LOGIN_CREDENTIAL_SHAPE');const s={actor,cookie,csrf:data.csrfToken};sessions.push(s);await me(s);return s;}
  const project=x=>'/projects/'+x.projectId;
  try {
    await deny('/auth/me','ANONYMOUS',401,'AUTHENTICATION_REQUIRED');
    const sa=await login(a),sb=await login(b),sc=await login(c);
    assert.ok(new Set(sessions.map(s=>s.cookie)).size===3 && new Set(sessions.map(s=>s.csrf)).size===3,'SESSION_CREDENTIAL_REUSED');
    for(const s of [sa,sb,sc]){const r=await call(project(s.actor),{cookie:s.cookie});check(r,'OWN_PROJECT',200);const {data}=await r.json();assert.ok(data?.id===s.actor.projectId,'PROJECT_BINDING_MISMATCH');}
    await me(sa);await deny(project(b),'UNASSIGNED_PROJECT',403,'PROJECT_ACCESS_DENIED',{cookie:sa.cookie});
    await me(sa);await deny(project(c),'FOREIGN_COMPANY_PROJECT',404,'PROJECT_NOT_FOUND',{cookie:sa.cookie});
    await deny('/auth/logout','MISSING_CSRF',403,'CSRF_TOKEN_INVALID',{method:'POST',cookie:sa.cookie});await me(sa);
    await deny('/auth/logout','OTHER_SESSION_CSRF',403,'CSRF_TOKEN_INVALID',{method:'POST',cookie:sa.cookie,csrf:sb.csrf});await me(sa);
    const old=sa.csrf;const rotated=await call('/auth/csrf',{cookie:sa.cookie});check(rotated,'CSRF_ROTATE',200);sa.csrf=(await rotated.json()).data?.csrfToken;assert.ok(token.test(sa.csrf??'')&&sa.csrf!==old,'CSRF_NOT_ROTATED');
    await deny('/auth/logout','STALE_CSRF',403,'CSRF_TOKEN_INVALID',{method:'POST',cookie:sa.cookie,csrf:old});await me(sa);
    check(await call('/auth/logout',{method:'POST',cookie:sa.cookie,csrf:sa.csrf}),'LOGOUT',204);
    await deny('/auth/me','REVOKED_COOKIE',401,'INVALID_SESSION',{cookie:sa.cookie});
    await deny('/auth/csrf','REVOKED_CSRF',401,'INVALID_SESSION',{cookie:sa.cookie});await me(sb);await me(sc);
    return {status:'HTTP_SCENARIOS_PASS',rows,productionAuthorized:false};
  } finally {
    // Try to revoke only sessions created by this probe, even on a failed assertion.
    // Cleanup is not silently treated as proof of revocation.
    const cleanup=await Promise.allSettled(sessions.map(async s=>{const r=await call('/auth/logout',{method:'POST',cookie:s.cookie,csrf:s.csrf});assert.ok([204,401].includes(r.status),'SESSION_CLEANUP_FAILED');assert.equal((await call('/auth/me',{cookie:s.cookie})).status,401,'SESSION_CLEANUP_REPLAY_FAILED');}));
    assert.ok(cleanup.every(x=>x.status==='fulfilled'),'SESSION_CLEANUP_FAILED');
  }
}
