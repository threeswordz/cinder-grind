// SS11 synthetic fixture adapter. No network, session creation or real-data authority.
// The caller must supply a disposable fixture transport; never use retained data.
import {createHash} from 'node:crypto';
const hash=b=>createHash('sha256').update(b).digest('hex');
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const date=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&!Number.isNaN(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
const keys=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const need=(ok,c)=>{if(!ok)throw Error('ROLE_R8_CUSTODY_'+c);};
const day=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(x)?x.slice(0,10):x;
export async function runCustodyJourney({manifestBytes,expectedManifestSha256,candidateSha,treeSha,call}){
 let calls=0,started=false;const observed=[];
 const stop=c=>({status:'BLOCKED',reason:c,calls,syntheticMutationAttempted:started,cleanupRequired:started,observed:[],acceptedRequirements:0,humanUatCompleted:false,productionAuthorized:false});
 try{
  need(Buffer.isBuffer(manifestBytes)&&manifestBytes.length<=8192&&sha(candidateSha)&&sha(treeSha)&&hash(manifestBytes)===expectedManifestSha256&&typeof call==='function','PIN');
  const m=JSON.parse(manifestBytes.toString());need(Buffer.from(JSON.stringify(m)).equals(manifestBytes)&&keys(m,['purpose','candidateSha','treeSha','fixtureKey','companyId','projectId','equipmentId','borrowerEmployeeId','storeUserId','issuedOn','dueOn','returnedOn'])&&m.purpose==='DISPOSABLE_SYNTHETIC_CUSTODY'&&m.candidateSha===candidateSha&&m.treeSha===treeSha&&/^SYN_[A-Z0-9]{4,40}$/.test(m.fixtureKey)&&[m.companyId,m.projectId,m.equipmentId,m.borrowerEmployeeId,m.storeUserId].every(uuid)&&new Set([m.companyId,m.projectId,m.equipmentId,m.borrowerEmployeeId,m.storeUserId]).size===5&&[m.issuedOn,m.dueOn,m.returnedOn].every(date)&&m.issuedOn<=m.dueOn&&m.issuedOn<=m.returnedOn,'MANIFEST');
  const ask=async(role,method,path,body,status,code)=>{calls++;const r=await call({role,method,path,...(body===undefined?{}:{body}),fixtureKey:m.fixtureKey,candidateSha,treeSha});need(r?.status===status,'STATUS');if(code)need(r.body?.code===code,'DENIAL');observed.push({step:observed.length+1,role,status});return r.body?.data;};
  const root='/equipment/custody',list=root+'?projectId='+m.projectId+'&equipmentId='+m.equipmentId;
  const actor=await ask('STORE','GET','/auth/me',undefined,200);need(actor?.id===m.storeUserId&&actor.companyId===m.companyId&&Array.isArray(actor.permissions)&&actor.permissions.includes('equipment.custody.view')&&actor.permissions.includes('equipment.custody.manage'),'ACTOR');
  const initial=await ask('STORE','GET',list,undefined,200);need(Array.isArray(initial)&&initial.length===0,'NOT_EMPTY');
  const issue={equipmentId:m.equipmentId,projectId:m.projectId,borrowerEmployeeId:m.borrowerEmployeeId,siteLabel:'SYNTHETIC_SITE',issuedOn:m.issuedOn,dueOn:m.dueOn,conditionOut:'SYNTHETIC_GOOD'};
  started=true;const created=await ask('STORE','POST',root,issue,201);need(uuid(created?.id)&&![m.companyId,m.projectId,m.equipmentId,m.borrowerEmployeeId,m.storeUserId].includes(created.id),'LOAN_ID');
  const verify=async returned=>{const rows=await ask('STORE','GET',list,undefined,200);need(Array.isArray(rows)&&rows.length===1,'CARDINALITY');const r=rows[0];need(r?.id===created.id&&r.companyId===m.companyId&&r.projectId===m.projectId&&r.equipmentId===m.equipmentId&&r.borrowerEmployeeId===m.borrowerEmployeeId&&r.issuedByUserId===m.storeUserId&&r.siteLabel===issue.siteLabel&&day(r.issuedOn)===m.issuedOn&&day(r.dueOn)===m.dueOn&&r.conditionOut===issue.conditionOut,'READBACK');need(returned?day(r.returnedOn)===m.returnedOn&&r.conditionIn==='SYNTHETIC_RETURNED'&&r.returnedByUserId===m.storeUserId:r.returnedOn===null&&r.conditionIn===null&&r.returnedByUserId===null,'RETURN_STATE');return hash(JSON.stringify(r));};
  const open=await verify(false);await ask('STORE','POST',root,issue,409,'EQUIPMENT_ALREADY_CHECKED_OUT');need(await verify(false)===open,'DUPLICATE_MUTATION');
  const path=root+'/'+created.id+'/return',ret={returnedOn:m.returnedOn,conditionIn:'SYNTHETIC_RETURNED'};
  const returned=await ask('STORE','POST',path,ret,201);need(returned?.id===created.id&&day(returned.returnedOn)===m.returnedOn&&returned.conditionIn===ret.conditionIn,'RETURN_RECEIPT');
  const closed=await verify(true);need(closed!==open,'UNCHANGED');await ask('STORE','POST',path,ret,409,'EQUIPMENT_CUSTODY_ALREADY_RETURNED');need(await verify(true)===closed,'REPLAY_MUTATION');
  return {status:'SYNTHETIC_CUSTODY_JOURNEY_OBSERVED',candidateSha,treeSha,manifestSha256:expectedManifestSha256,requirement:'SS11',calls,observed,syntheticMutationAttempted:true,cleanupRequired:true,runtimeIdentityVerified:false,auditVerified:false,acceptedRequirements:0,humanUatCompleted:false,productionAuthorized:false};
 }catch(e){return stop(typeof e?.message==='string'&&/^ROLE_R8_CUSTODY_[A-Z_]+$/.test(e.message)?e.message:'ROLE_R8_CUSTODY_TRANSPORT');}
}
