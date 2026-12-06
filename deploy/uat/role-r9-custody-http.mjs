// SS11: connect the existing R8 journey to a bounded, borrowed-session HTTP transport.
// Caller must independently verify disposable runtime ownership before EVERY request.
// No CLI, login, grants, automatic retry, or retained/production authorization.
import {createHash} from 'node:crypto';
import {runCustodyJourney} from './role-r8-custody-journey.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const keys=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const need=(ok,c)=>{if(!ok)throw Error('ROLE_R9_'+c);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const roles=['STORE','UNASSIGNED','VIEWER','FOREIGN'];
const view='equipment.custody.view',manage='equipment.custody.manage';
const root='/equipment/custody';
async function boundedJson(r){
 need(/^application\/(?:problem\+)?json(?:;|$)/i.test(r.headers.get('content-type')??''),'TYPE');
 const reader=r.body?.getReader();need(reader,'BODY');const chunks=[];let n=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;need(n<=262144,'LIMIT');chunks.push(Buffer.from(value));}const b=Buffer.concat(chunks);try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(b));}finally{b.fill(0);}}
 finally{for(const c of chunks)c.fill(0);await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function executeCustodyHttp({manifestBytes,expectedManifestSha256,candidateSha,treeSha,scopeBytes,expectedScopeSha256,sessions,verifyDisposable}){
 let requests=0,mutationAttempted=false,negativeProbes=0,step=0,loanId,storeFingerprint,reason;
 const stop=c=>({status:'BLOCKED',reason:c,requests,negativeProbes:0,mutationAttempted,cleanupRequired:mutationAttempted,acceptedRequirements:0,humanUatCompleted:false,productionAuthorized:false});
 const local=new Map();
 try{
  need(Buffer.isBuffer(manifestBytes)&&manifestBytes.length<=8192&&hash(manifestBytes)===expectedManifestSha256&&Buffer.isBuffer(scopeBytes)&&scopeBytes.length<=8192&&hash(scopeBytes)===expectedScopeSha256&&typeof verifyDisposable==='function','PIN');
  const manifest=Buffer.from(manifestBytes),m=JSON.parse(manifest.toString()),s=JSON.parse(scopeBytes.toString());
  need(Buffer.from(JSON.stringify(s)).equals(scopeBytes)&&keys(s,['purpose','candidateSha','treeSha','fixtureKey','baseUrl','actors'])&&s.purpose==='DISPOSABLE_SYNTHETIC_HTTP'&&s.candidateSha===candidateSha&&s.treeSha===treeSha&&s.fixtureKey===m.fixtureKey&&keys(s.actors,roles),'SCOPE');
  const u=new URL(s.baseUrl);need(u.href===s.baseUrl&&u.protocol==='http:'&&u.hostname==='127.0.0.1'&&u.port&&u.pathname==='/api/v1'&&!u.search&&!u.hash&&!u.username&&!u.password,'ORIGIN');
  const origin=u.origin;
  need(roles.every(k=>keys(s.actors[k],['userId','companyId'])&&uuid(s.actors[k].userId)&&uuid(s.actors[k].companyId))&&new Set(roles.map(k=>s.actors[k].userId)).size===4&&s.actors.STORE.userId===m.storeUserId&&roles.filter(k=>k!=='FOREIGN').every(k=>s.actors[k].companyId===m.companyId)&&s.actors.FOREIGN.companyId!==m.companyId,'ACTORS');
  need(keys(sessions,roles)&&roles.every(k=>keys(sessions[k],['cookie','csrf'])&&/^erp_session=[A-Za-z0-9_-]{20,256}$/.test(sessions[k].cookie)&&/^[A-Za-z0-9_-]{20,256}$/.test(sessions[k].csrf))&&new Set(roles.map(k=>sessions[k].cookie)).size===4&&new Set(roles.map(k=>sessions[k].csrf)).size===4,'SESSIONS');
  for(const k of roles)local.set(k,{...sessions[k]});
  const pin=Object.freeze({candidateSha,treeSha,fixtureKey:m.fixtureKey,baseUrl:s.baseUrl,manifestSha256:expectedManifestSha256,scopeSha256:expectedScopeSha256});
  const list=root+'?projectId='+m.projectId+'&equipmentId='+m.equipmentId;
  const issue={equipmentId:m.equipmentId,projectId:m.projectId,borrowerEmployeeId:m.borrowerEmployeeId,siteLabel:'SYNTHETIC_SITE',issuedOn:m.issuedOn,dueOn:m.dueOn,conditionOut:'SYNTHETIC_GOOD'};
  const ret={returnedOn:m.returnedOn,conditionIn:'SYNTHETIC_RETURNED'};
  const admit=async()=>need(await verifyDisposable(pin)===true,'DISPOSABLE_AUTHORITY');
  const send=async(role,method,path,body)=>{
   await admit();const session=local.get(role),headers={Cookie:session.cookie,Origin:origin,Accept:'application/json'};
   if(method==='POST'){headers['X-CSRF-Token']=session.csrf;headers['Content-Type']='application/json';mutationAttempted=true;}
   requests++;let r;try{r=await fetch(s.baseUrl+path,{method,headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(5000),...(body===undefined?{}:{body:JSON.stringify(body)})});}catch{throw Error('ROLE_R9_HTTP');}
   let result;try{need(!r.redirected,'REDIRECT');result={status:r.status,body:await boundedJson(r)};}finally{await r.body?.cancel().catch(()=>{});}
   await admit();return result;
  };
  const identity=r=>{const a=r.body?.data;need(r.status===200&&a&&Array.isArray(a.permissions)&&a.permissions.every(p=>typeof p==='string')&&new Set(a.permissions).size===a.permissions.length,'IDENTITY');return a;};
  function verifyActor(role,r){const a=identity(r),p=a.permissions;need(a.id===s.actors[role].userId&&a.companyId===s.actors[role].companyId&&p.includes(view)&&(role==='STORE'?p.includes(manage):!p.includes('projects.access_all')&&(role!=='VIEWER'||!p.includes(manage))),'ACTOR');return hash(JSON.stringify([...p].sort()));}
  const deny=(r,status,code)=>need(r.status===status&&r.body?.code===code&&!Object.hasOwn(r.body,'data')&&Object.keys(r.body).every(k=>['statusCode','code','detail','message','error','correlationId','timestamp','path'].includes(k)),'NEGATIVE');
  async function negative(open){
   const ids=new Map();for(const k of roles.slice(1))ids.set(k,verifyActor(k,await send(k,'GET','/auth/me')));
   // Verify the same populated row is visible to the assigned read-only actor,
   // then require denial of its return. No grant or assignment is performed here.
   const visible=await send('VIEWER','GET',list);need(visible.status===200&&same(visible.body?.data,open),'VIEWER_READ');
   deny(await send('UNASSIGNED','GET',list),403,'PROJECT_ACCESS_DENIED');negativeProbes++;
   deny(await send('FOREIGN','GET',list),404,'PROJECT_NOT_FOUND');negativeProbes++;
   deny(await send('VIEWER','POST',root+'/'+loanId+'/return',ret),403,'PERMISSION_DENIED');negativeProbes++;
   for(const k of roles.slice(1))need(verifyActor(k,await send(k,'GET','/auth/me'))===ids.get(k),'AUTHORITY_DRIFT');
   const unchanged=await send('STORE','GET',list);need(unchanged.status===200&&same(unchanged.body?.data,open),'NEGATIVE_MUTATION');
  }
  const journey=await runCustodyJourney({manifestBytes:manifest,expectedManifestSha256,candidateSha,treeSha,call:async q=>{
   try{
    need(q.role==='STORE'&&q.candidateSha===candidateSha&&q.treeSha===treeSha&&q.fixtureKey===m.fixtureKey,'BINDING');
    const n=step++,expected=[['GET','/auth/me'],['GET',list],['POST',root,issue],['GET',list],['POST',root,issue],['GET',list],['POST',root+'/'+loanId+'/return',ret],['GET',list],['POST',root+'/'+loanId+'/return',ret],['GET',list]][n];
    need(expected&&q.method===expected[0]&&q.path===expected[1]&&same(q.body,expected[2]),'ROUTE');
    const r=await send('STORE',q.method,q.path,q.body);
    if(n===0)storeFingerprint=verifyActor('STORE',r);
    if(n===2&&r.status===201){loanId=r.body?.data?.id;need(uuid(loanId)&&!Object.values(m).includes(loanId)&&!roles.some(k=>s.actors[k].userId===loanId||s.actors[k].companyId===loanId),'LOAN');}
    if(n===3&&r.status===200){const open=r.body?.data;need(Array.isArray(open)&&open.length===1&&open[0]?.id===loanId&&open[0].companyId===m.companyId&&open[0].projectId===m.projectId&&open[0].equipmentId===m.equipmentId&&open[0].returnedOn===null,'OPEN_SCOPE');await negative(open);}
    return r;
   }catch(e){reason=e?.message;throw e;}
  }});
  if(journey.status!=='SYNTHETIC_CUSTODY_JOURNEY_OBSERVED')return stop(reason&&/^ROLE_R9_[A-Z_]+$/.test(reason)?reason:'ROLE_R9_JOURNEY');
  need(step===10&&negativeProbes===3&&verifyActor('STORE',await send('STORE','GET','/auth/me'))===storeFingerprint,'FINAL');
  return {status:'SYNTHETIC_CUSTODY_HTTP_OBSERVED',candidateSha,treeSha,requests,negativeProbes,journeyCalls:journey.calls,mutationAttempted,cleanupRequired:true,requirement:'SS11',runtimeIdentityVerified:false,auditVerified:false,acceptedRequirements:0,humanUatCompleted:false,productionAuthorized:false};
 }catch(e){return stop(typeof e?.message==='string'&&/^ROLE_R9_[A-Z_]+$/.test(e.message)?e.message:'ROLE_R9_TRANSPORT');}finally{local.clear();}
}
