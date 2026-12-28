// INF-05 synthetic monitor: fixed vocabulary, bounded incident state, no
// transport, scheduler, production admission or assertion of measured RTO.
import {createHash} from 'node:crypto';

export const CONDITIONS=Object.freeze(['health','readiness','release','backup']);
export const MAX_HISTORY=64; // technical storage bound, not an SLA/retention policy
const HEALTH_FAILURES=['HEALTH_HTTP_FAILURE','HEALTH_RESPONSE_INVALID','HEALTH_TIMEOUT','HEALTH_TRANSPORT_OR_RESPONSE_FAILURE'];
const RELEASE_FAILURES=['HEALTH_RELEASE_MISSING','HEALTH_RELEASE_MISMATCH'];
const BACKUP_FAILURES=['FRESHNESS_INPUT_INVALID','FRESHNESS_RECEIPT_INVALID','FRESHNESS_CAPTURE_IN_FUTURE','FRESHNESS_24H_EXCEEDED','FRESHNESS_COPY_UNVERIFIED'];
const UNKNOWN='EXPECTED_RELEASE_UNVERIFIED';
const SHA=/^[a-f0-9]{64}$/u;
const DAY_SECONDS=86400;
const fail=()=>{throw Error('MONITOR_STATE_OR_OBSERVATION_INVALID');};
const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const integer=(n,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const flags={contentAuthenticated:false,offsiteLocationVerified:false,restoreVerified:false,productionAuthorized:false};
const signal=(status,code)=>({status,code});
const same=(a,b)=>a.status===b.status&&a.code===b.code;
const knownSignal=(condition,v)=>{
 if(!v||!['PASS','FAIL','UNKNOWN'].includes(v.status)||typeof v.code!=='string')return false;
 if(v.status==='PASS')return v.code===(condition==='backup'?'WITHIN_24H_RPO':'OK');
 if(v.status==='UNKNOWN')return condition!=='backup'&&v.code===UNKNOWN;
 return (condition==='release'?RELEASE_FAILURES:condition==='backup'?BACKUP_FAILURES:HEALTH_FAILURES).includes(v.code);
};
function exactEndpoint(v,ready){
 if(!shape(v,['ok','code'])||typeof v.ok!=='boolean')fail();
 if(v.ok?v.code!=='OK':![...HEALTH_FAILURES,...(ready?RELEASE_FAILURES:[])].includes(v.code))fail();
}
function exactBackup(v){
 if(!v||!Object.keys(flags).every(k=>v[k]===false))fail();
 if(v.status==='PINNED_COPY_CAPTURE_WITHIN_24H'){
  if(!shape(v,['status','code','captureAgeSeconds','independentCopyBytesVerified',...Object.keys(flags)])||
     v.code!=='WITHIN_24H_RPO'||v.independentCopyBytesVerified!==true||!integer(v.captureAgeSeconds,0,DAY_SECONDS))fail();
  return signal('PASS','WITHIN_24H_RPO');
 }
 if(!shape(v,['status','code','independentCopyBytesVerified',...Object.keys(flags)])||v.status!=='HOLD'||
    v.independentCopyBytesVerified!==false||!BACKUP_FAILURES.includes(v.code))fail();
 return signal('FAIL',v.code);
}
/** Admit ONLY the full canonical pinned probe envelope. Never take an
 * observation from a legacy declaration, CLI stdout, or saved receipt. */
export function conditionsFromPinnedProbe(result){
 if(!shape(result,['status','liveness','readiness','releaseIdentityVerified','backup','productionAuthorized'])||
    result.productionAuthorized!==false||result.releaseIdentityVerified!==result.readiness?.ok)fail();
 exactEndpoint(result.liveness,false);exactEndpoint(result.readiness,true);
 const backup=exactBackup(result.backup);
 if(result.status!==(result.liveness.ok&&result.readiness.ok&&backup.status==='PASS'?'LOCAL_HEALTH_PASS':'HOLD'))fail();
 const release=result.readiness.ok?signal('PASS','OK'):
  RELEASE_FAILURES.includes(result.readiness.code)?signal('FAIL',result.readiness.code):signal('UNKNOWN',UNKNOWN);
 // A healthy-looking response at the address cannot establish expected
 // instance health while release identity is unverified. Failures are visible,
 // but success cannot clear an incident in this circumstance.
 const health=result.liveness.ok?(release.status==='PASS'?signal('PASS','OK'):signal('UNKNOWN',UNKNOWN)):signal('FAIL',result.liveness.code);
 const readiness=result.readiness.ok?signal('PASS','OK'):
  RELEASE_FAILURES.includes(result.readiness.code)?signal('UNKNOWN',UNKNOWN):signal('FAIL',result.readiness.code);
 return {health,readiness,release,backup};
}
function validIncident(condition,v,revision,observedAtMs){
 return shape(v,['openedRevision','openedAtMs','failureCount','lastFailureCode'])&&
  integer(v.openedRevision,1,revision)&&integer(v.openedAtMs,0,observedAtMs)&&
  integer(v.failureCount,1,revision-v.openedRevision+1)&&knownSignal(condition,signal('FAIL',v.lastFailureCode));
}
function validEvent(v,revision,observedAtMs){
 if(!shape(v,['revision','observedAtMs','condition','action','status','code','incident'])||
    !integer(v.revision,1,revision)||!integer(v.observedAtMs,0,observedAtMs)||
    !CONDITIONS.includes(v.condition)||!knownSignal(v.condition,v)||
    !['OPENED','CHANGED','RECOVERED','OBSERVED','COPY_PIN_REPLACED'].includes(v.action))return false;
 if(v.incident!==null&&!validIncident(v.condition,v.incident,v.revision,v.observedAtMs))return false;
 if(v.action==='OPENED')return v.status==='FAIL'&&v.incident?.openedRevision===v.revision&&v.incident.failureCount===1&&v.incident.lastFailureCode===v.code;
 if(v.action==='RECOVERED')return v.status==='PASS'&&v.incident!==null&&v.incident.openedRevision<v.revision;
 if(v.action==='COPY_PIN_REPLACED')return v.revision>1&&v.condition==='backup'&&v.status==='PASS'&&v.incident===null;
 if(v.action==='OBSERVED')return v.status!=='FAIL'&&v.incident===null;
 return v.status!=='PASS'&&v.incident!==null&&v.incident.openedRevision<v.revision&&
  (v.status!=='FAIL'||v.incident.failureCount>=2&&v.incident.lastFailureCode===v.code);
}
/** Strict schema and cross-field checks for locally persisted state. Digest
 * protects accidental corruption, not an adversarial owner of the private dir. */
export function validateIncidentState(s){
 if(!shape(s,['version','binding','revision','observedAtMs','conditions','history','discardedHistory','lastCopyPinChangeRevision'])||
    s.version!==1||typeof s.binding!=='string'||!SHA.test(s.binding)||!integer(s.revision,1)||
    !integer(s.observedAtMs,0,8640000000000000)||!integer(s.discardedHistory)||!integer(s.lastCopyPinChangeRevision,0,s.revision)||
    s.lastCopyPinChangeRevision===1||!shape(s.conditions,CONDITIONS)||!Array.isArray(s.history)||
    s.history.length<1||s.history.length>MAX_HISTORY||
    (s.discardedHistory>0&&s.history.length!==MAX_HISTORY)||
    BigInt(s.discardedHistory)+BigInt(s.history.length)>BigInt(s.revision)*5n||
    (s.discardedHistory===0&&(s.history.length<4||s.history[0]?.revision!==1)))fail();
 for(const condition of CONDITIONS){
  const v=s.conditions[condition];
  if(!shape(v,['status','code','incident'])||!knownSignal(condition,v)||
     (v.incident!==null&&!validIncident(condition,v.incident,s.revision,s.observedAtMs))||
     (v.status==='PASS'&&v.incident!==null)||
     (v.status==='FAIL'&&(v.incident===null||v.incident.lastFailureCode!==v.code)))fail();
 }
 let prior,lastChange=0;
 const latest=new Map();
 for(const e of s.history){
  if(!validEvent(e,s.revision,s.observedAtMs)||prior&&(e.revision<prior.revision||e.observedAtMs<prior.observedAtMs||
      (e.revision===prior.revision&&(e.observedAtMs!==prior.observedAtMs||
       prior.action==='COPY_PIN_REPLACED'||(e.action!=='COPY_PIN_REPLACED'&&CONDITIONS.indexOf(e.condition)<=CONDITIONS.indexOf(prior.condition))))))fail();
  if(e.action==='COPY_PIN_REPLACED'){
   if(e.revision>s.lastCopyPinChangeRevision)fail();lastChange=e.revision;
  }else{
   if(latest.get(e.condition)?.revision===e.revision)fail();
   latest.set(e.condition,e);
  }
  prior=e;
 }
 if(s.lastCopyPinChangeRevision>=s.history[0].revision&&lastChange!==s.lastCopyPinChangeRevision)fail();
 for(const condition of CONDITIONS){
  const e=latest.get(condition),v=s.conditions[condition];
  if(e){
   if(!same(e,v))fail();
   if(e.action==='RECOVERED'){if(v.incident!==null)fail();}
   else if((e.incident===null)!==(v.incident===null)||
    e.incident&&(v.incident.openedRevision!==e.incident.openedRevision||v.incident.openedAtMs!==e.incident.openedAtMs||
      v.incident.failureCount<e.incident.failureCount||v.incident.lastFailureCode!==e.incident.lastFailureCode))fail();
  }else if(s.discardedHistory===0)fail();
 }
 return s;
}
export function encodeIncidentState(s){
 validateIncidentState(s);return JSON.stringify({state:s,checksum:digest(s)})+'\n';
}
export function decodeIncidentState(raw){
 let envelope;
 try{envelope=JSON.parse(raw);}catch{fail();}
 if(!shape(envelope,['state','checksum'])||typeof envelope.checksum!=='string'||
    envelope.checksum!==digest(envelope.state)||encodeIncidentState(envelope.state)!==raw)fail();
 return envelope.state;
}
/** No time-based escalation, automatic retry, or hidden pin changes. Unknown
 * samples keep an incident open; repeated identical failures increment its
 * count without manufacturing a new incident or filling the transition log. */
export function advanceIncidentState(previous,{binding,observedAtMs,conditions,replaceCopy=false}){
 if(typeof binding!=='string'||!SHA.test(binding)||!integer(observedAtMs,0,8640000000000000)||!shape(conditions,CONDITIONS)||
    typeof replaceCopy!=='boolean'||!CONDITIONS.every(k=>shape(conditions[k],['status','code'])&&knownSignal(k,conditions[k])))fail();
 if(previous!==null){
  validateIncidentState(previous);
  if(observedAtMs<previous.observedAtMs||previous.revision===Number.MAX_SAFE_INTEGER||
     (binding!==previous.binding)!==replaceCopy||(replaceCopy&&conditions.backup.status!=='PASS'))fail();
 }else if(replaceCopy)fail();
 const revision=(previous?.revision??0)+1;
 const next={version:1,binding,revision,observedAtMs,conditions:{},history:[...(previous?.history??[])],
  discardedHistory:previous?.discardedHistory??0,lastCopyPinChangeRevision:replaceCopy?revision:(previous?.lastCopyPinChangeRevision??0)};
 const add=(condition,action,v,incident)=>next.history.push({revision,observedAtMs,condition,action,status:v.status,code:v.code,incident});
 for(const condition of CONDITIONS){
  const v=conditions[condition],before=previous?.conditions[condition];let incident=before?.incident??null;
  if(v.status==='FAIL'){
   if(incident===null){incident={openedRevision:revision,openedAtMs:observedAtMs,failureCount:1,lastFailureCode:v.code};add(condition,'OPENED',v,incident);}
   else{
    incident={...incident,failureCount:incident.failureCount+1,lastFailureCode:v.code};
    if(!same(v,before))add(condition,'CHANGED',v,incident);
   }
  }else if(v.status==='PASS'&&incident!==null){add(condition,'RECOVERED',v,incident);incident=null;}
  else if(!before||!same(v,before))add(condition,incident===null?'OBSERVED':'CHANGED',v,incident);
  next.conditions[condition]={...v,incident};
 }
 if(replaceCopy)add('backup','COPY_PIN_REPLACED',conditions.backup,null);
 const excess=Math.max(0,next.history.length-MAX_HISTORY);
 next.history=next.history.slice(excess);next.discardedHistory+=excess;
 return validateIncidentState(next);
}
const guidance={
 'OK':'No action from this condition; this is a synthetic observation only.',
 'WITHIN_24H_RPO':'Pinned copy bytes and capture age only; separately verify real off-host custody and measured restore.',
 'HEALTH_HTTP_FAILURE':'Inspect the owned local health endpoint and service readiness.',
 'HEALTH_RESPONSE_INVALID':'Check the local response shape and timestamp; do not trust stale or malformed health.',
 'HEALTH_TIMEOUT':'Inspect the owned local service responsiveness.',
 'HEALTH_TRANSPORT_OR_RESPONSE_FAILURE':'Check the owned loopback listener and response.',
 'HEALTH_RELEASE_MISSING':'Check that the running release was stamped independently.',
 'HEALTH_RELEASE_MISMATCH':'Check the running release against the independently retained release pin.',
 'EXPECTED_RELEASE_UNVERIFIED':'Verify expected release readiness before treating health as recovered.',
 'FRESHNESS_INPUT_INVALID':'Check the independently retained copy pins.',
 'FRESHNESS_RECEIPT_INVALID':'Check the pinned receipt and release association.',
 'FRESHNESS_CAPTURE_IN_FUTURE':'Check the capture clock and pinned receipt.',
 'FRESHNESS_24H_EXCEEDED':'Obtain a new independently pinned verified copy; the existing capture is outside 24h.',
 'FRESHNESS_COPY_UNVERIFIED':'Check the pinned encrypted-copy custody and bytes.'
};
/** Safe deterministic handoff: no origin, path, pin, raw body, secret, or
 * claim that historical readback proves current health. */
export function incidentEvidence(state,{historical=false}={}){
 validateIncidentState(state);
 const ongoing=CONDITIONS.filter(k=>state.conditions[k].incident!==null);
 const unknown=CONDITIONS.filter(k=>state.conditions[k].status==='UNKNOWN');
 const failed=CONDITIONS.filter(k=>state.conditions[k].status==='FAIL');
 const recovered=state.history.filter(e=>e.revision===state.revision&&e.action==='RECOVERED').map(e=>e.condition);
 return {status:historical?'HISTORICAL_READBACK':ongoing.length||unknown.length||failed.length?'SYNTHETIC_HOLD':recovered.length?'SYNTHETIC_RECOVERED':'SYNTHETIC_HEALTH_VERIFIED',
  currentObservation:!historical,revision:state.revision,observedAt:new Date(state.observedAtMs).toISOString(),
  ongoing,unknown,failed,recoveredOnLastObservation:recovered,copyPinReplacedOnLastObservation:state.lastCopyPinChangeRevision===state.revision,
  conditions:Object.fromEntries(CONDITIONS.map(k=>[k,{...state.conditions[k],diagnostic:guidance[state.conditions[k].code]}])),
  history:state.history.map(e=>({...e,incident:e.incident&&{...e.incident}})),discardedHistory:state.discardedHistory,
  contentAuthenticated:false,offsiteLocationVerified:false,restoreVerified:false,rtoVerified:false,
  alertDelivered:false,productionAuthorized:false,gatesClosed:0};
}
