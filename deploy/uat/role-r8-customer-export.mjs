// Candidate-bound, read-only Customer BOQ export scenario. No session creation or grants.
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const roles=['BEN','NANCY','JAI','STORE','PORN'];
const required=['budget.cost.full_view','budget.boq.view','budget.revision.view','budget.customer.view'];
const keys=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const need=(ok,code)=>{if(!ok)throw Error('ROLE_R8_'+code);};
const max=1024*1024;
async function body(r){
 const chunks=[];let n=0;const reader=r.body?.getReader();need(reader,'BODY');
 try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;need(n<=max,'BODY_LIMIT');chunks.push(Buffer.from(value));}}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 return Buffer.concat(chunks);
}
function json(b){try{return JSON.parse(b.toString('utf8'));}catch{throw Error('ROLE_R8_JSON');}}
export async function runCustomerExport({baseUrl,manifestBytes,expectedManifestSha256,candidateSha,treeSha,sessions}){
 const evidence=[];let requests=0;
 try{
  const u=new URL(baseUrl);need(u.href===baseUrl&&u.protocol==='http:'&&u.hostname==='127.0.0.1'&&u.port&&u.pathname==='/api/v1'&&!u.search&&!u.hash&&!u.username&&!u.password,'LOOPBACK');
  need(Buffer.isBuffer(manifestBytes)&&manifestBytes.length<=16384&&digest(expectedManifestSha256)&&hash(manifestBytes)===expectedManifestSha256&&sha(candidateSha)&&sha(treeSha),'MANIFEST_PIN');
  const m=json(manifestBytes);need(Buffer.from(JSON.stringify(m)).equals(manifestBytes)&&keys(m,['candidateSha','treeSha','purpose','companyId','projectId','versionId','expectedExportSha256','actors'])&&m.candidateSha===candidateSha&&m.treeSha===treeSha&&m.purpose==='ISOLATED_SYNTHETIC_EXPORT'&&[m.companyId,m.projectId,m.versionId].every(uuid)&&digest(m.expectedExportSha256)&&keys(m.actors,roles)&&roles.every(k=>uuid(m.actors[k]))&&new Set(Object.values(m.actors)).size===roles.length,'MANIFEST');
  need(keys(sessions,roles)&&roles.every(k=>typeof sessions[k]==='string'&&/^erp_session=[A-Za-z0-9_-]{16,256}$/.test(sessions[k]))&&new Set(Object.values(sessions)).size===roles.length,'SESSIONS');
  const get=async(role,path)=>{requests++;const r=await fetch(baseUrl+path,{method:'GET',redirect:'error',signal:AbortSignal.timeout(5000),headers:{Cookie:sessions[role],Accept:path.endsWith('/export')?'text/csv, application/json':'application/json','Cache-Control':'no-cache'}});return {r,b:await body(r)};};
  const identity=async role=>{const {r,b}=await get(role,'/auth/me');need(r.status===200,'AUTH');const a=json(b).data;need(a?.id===m.actors[role]&&a.companyId===m.companyId&&Array.isArray(a.permissions)&&a.permissions.every(x=>typeof x==='string')&&new Set(a.permissions).size===a.permissions.length,'ACTOR');const full=role==='BEN'||role==='NANCY';need(full?required.every(p=>a.permissions.includes(p)):!a.permissions.includes('budget.cost.full_view')&&!a.permissions.some(p=>p.startsWith('budget.customer.')),'AUTHORITY');return hash(JSON.stringify([...a.permissions].sort()));};
  const path='/budget/customer/projects/'+m.projectId+'/versions/'+m.versionId+'/export';
  for(const role of roles){const before=await identity(role);const {r,b}=await get(role,path);const full=role==='BEN'||role==='NANCY';
   if(full){need(r.status===200&&/^text\/csv(?:;|$)/i.test(r.headers.get('content-type')??'')&&/\bprivate\b/i.test(r.headers.get('cache-control')??'')&&/\bno-store\b/i.test(r.headers.get('cache-control')??'')&&r.headers.get('content-disposition')==='attachment; filename="customer-boq.csv"'&&b.length>3&&hash(b)===m.expectedExportSha256,'EXPORT');}
   else{need(r.status===403&&/^application\/(?:problem\+)?json(?:;|$)/i.test(r.headers.get('content-type')??'')&&json(b).code==='PERMISSION_DENIED','DENIAL');const d=json(b);need(Object.keys(d).every(k=>['statusCode','code','detail','message','error','correlationId','timestamp','path'].includes(k))&&d.detail==='You do not have permission to perform this action.','DENIAL_SHAPE');}
   need(await identity(role)===before,'AUTHORITY_DRIFT');evidence.push({role,status:r.status,bodySha256:hash(b)});
  }
  return {status:'SYNTHETIC_EXPORT_SCENARIO_OBSERVED',candidateSha,treeSha,manifestSha256:expectedManifestSha256,evidence,requests,requirements:['PORN-BOQ-01','SS17'],runtimeIdentityVerified:false,humanUatCompleted:false,acceptedRequirements:0,productionAuthorized:false};
 }catch(e){return {status:'BLOCKED',reason:typeof e?.message==='string'&&/^ROLE_R8_[A-Z_]+$/.test(e.message)?e.message:'ROLE_R8_TRANSPORT',evidence:[],requests,runtimeIdentityVerified:false,humanUatCompleted:false,acceptedRequirements:0,productionAuthorized:false};}
}
