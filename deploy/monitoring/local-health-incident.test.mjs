import test from 'node:test';
import assert from 'node:assert/strict';
import {conditionsFromPinnedProbe,advanceIncidentState,encodeIncidentState,decodeIncidentState,incidentEvidence,MAX_HISTORY} from './local-health-incident.mjs';
const binding='a'.repeat(64),other='b'.repeat(64);
const ok={ok:true,code:'OK'};
const fail=code=>({ok:false,code});
const flags={contentAuthenticated:false,offsiteLocationVerified:false,restoreVerified:false,productionAuthorized:false};
const backup={status:'PINNED_COPY_CAPTURE_WITHIN_24H',code:'WITHIN_24H_RPO',captureAgeSeconds:3,independentCopyBytesVerified:true,...flags};
const badBackup=code=>({status:'HOLD',code,independentCopyBytesVerified:false,...flags});
function probe({liveness=ok,readiness=ok,copy=backup}={}){
 return {status:liveness.ok&&readiness.ok&&copy.status!=='HOLD'?'LOCAL_HEALTH_PASS':'HOLD',liveness,readiness,releaseIdentityVerified:readiness.ok,backup:copy,productionAuthorized:false};
}
const at=1700000000000;
function step(previous,result,overrides={}){
 return advanceIncidentState(previous,{binding:previous?.binding??binding,observedAtMs:at+(previous?.revision??0),conditions:conditionsFromPinnedProbe(result),...overrides});
}
test('strict admission requires full canonical independent pin proof; no legacy, malformed or false claims',()=>{
 const good=probe();assert.deepEqual(conditionsFromPinnedProbe(good),{health:{status:'PASS',code:'OK'},readiness:{status:'PASS',code:'OK'},release:{status:'PASS',code:'OK'},backup:{status:'PASS',code:'WITHIN_24H_RPO'}});
 const legacy={status:'LOCAL_HEALTH_PASS',liveness:ok,readiness:ok,productionAuthorized:false};
 for(const v of [legacy,{...good,releaseIdentityVerified:false},{...good,productionAuthorized:true},{...good,status:'HOLD'},{...good,liveness:{...ok,private:'SECRET'}},{...good,backup:{...backup,captureAgeSeconds:86401}},{...good,backup:{...backup,restoreVerified:true}},{...good,backup:{...backup,independentCopyBytesVerified:false}},{...good,backup:badBackup('SECRET')},{...good,readiness:fail('HEALTH_RELEASE_MISSING')}]){
  assert.throws(()=>conditionsFromPinnedProbe(v),/^Error: MONITOR_STATE_OR_OBSERVATION_INVALID$/);
 }
});
test('open, deduplicate, changed diagnostic, unknown, and only fresh verified recovery',()=>{
 let s=step(null,probe({liveness:fail('HEALTH_HTTP_FAILURE')}));
 assert.equal(s.conditions.health.incident.openedRevision,1);assert.equal(s.history.length,4);
 const first=s;
 s=step(s,probe({liveness:fail('HEALTH_HTTP_FAILURE')}));assert.equal(s.history.length,4);assert.equal(s.conditions.health.incident.failureCount,2);assert.equal(first.conditions.health.incident.failureCount,1);
 s=step(s,probe({liveness:fail('HEALTH_TIMEOUT')}));assert.equal(s.history.at(-1).action,'CHANGED');assert.equal(s.conditions.health.incident.failureCount,3);
 s=step(s,probe({readiness:fail('HEALTH_RELEASE_MISMATCH')}));
 assert.equal(s.conditions.health.status,'UNKNOWN');assert.equal(s.conditions.health.incident.openedRevision,1);assert.equal(s.conditions.release.incident.openedRevision,4);assert.equal(incidentEvidence(s).status,'SYNTHETIC_HOLD');
 s=step(s,probe());assert.equal(s.conditions.health.incident,null);assert.equal(s.conditions.release.incident,null);
 const e=incidentEvidence(s);assert.equal(e.status,'SYNTHETIC_RECOVERED');assert.deepEqual(e.recoveredOnLastObservation,['health','release']);
 assert.equal(e.productionAuthorized,false);assert.equal(e.rtoVerified,false);
 const read=incidentEvidence(s,{historical:true});assert.equal(read.status,'HISTORICAL_READBACK');assert.equal(read.currentObservation,false);
});
test('a readiness failure cannot be closed by a different/unverified release',()=>{
 let s=step(null,probe({readiness:fail('HEALTH_HTTP_FAILURE')}));
 assert.equal(s.conditions.readiness.status,'FAIL');
 s=step(s,probe({readiness:fail('HEALTH_RELEASE_MISSING')}));
 assert.equal(s.conditions.readiness.status,'UNKNOWN');assert.equal(s.conditions.readiness.incident.openedRevision,1);
 s=step(s,probe());assert.deepEqual(incidentEvidence(s).recoveredOnLastObservation,['readiness','release']);
});
test('bound history preserves ongoing incident and transition changes, explicit dropped count',()=>{
 let s=step(null,probe({copy:badBackup('FRESHNESS_24H_EXCEEDED')}));
 for(let i=0;i<100;i++)s=step(s,probe({liveness:fail(i%2?'HEALTH_TIMEOUT':'HEALTH_HTTP_FAILURE'),copy:badBackup('FRESHNESS_24H_EXCEEDED')}));
 assert.equal(s.history.length,MAX_HISTORY);assert(s.discardedHistory>0);assert.equal(s.conditions.backup.incident.openedRevision,1);assert.equal(s.conditions.backup.incident.failureCount,101);
 assert.deepEqual(decodeIncidentState(encodeIncidentState(s)),s);
});
test('strict state decoding denies corruption, inconsistent state, arbitrary fields and clock reversal',()=>{
 const s=step(null,probe());const raw=encodeIncidentState(s);
 assert.deepEqual(decodeIncidentState(raw),s);
 for(const broken of [raw.slice(0,-12),raw.replace('WITHIN_24H_RPO','PRIVATE_MARKER'),raw.replace('"checksum":"','"checksum":"0'),raw.replace('"revision":1','"revision":1,"revision":1')])
  assert.throws(()=>decodeIncidentState(broken),/MONITOR_STATE_OR_OBSERVATION_INVALID/);
 assert.throws(()=>encodeIncidentState({...s,extra:'PRIVATE_MARKER'}),/MONITOR_STATE_OR_OBSERVATION_INVALID/);
 assert.throws(()=>encodeIncidentState({...s,history:[s.history[1],s.history[0],...s.history.slice(2)]}),/MONITOR_STATE_OR_OBSERVATION_INVALID/);
 assert.throws(()=>encodeIncidentState({...s,history:[...s.history,s.history[0]]}),/MONITOR_STATE_OR_OBSERVATION_INVALID/);
 assert.throws(()=>step(s,probe(),{observedAtMs:at-1}),/MONITOR_STATE_OR_OBSERVATION_INVALID/);
 assert.throws(()=>step(s,probe(),{binding:other}),/MONITOR_STATE_OR_OBSERVATION_INVALID/);
});
test('explicit copy-pin transition requires fresh independently verified replacement and preserves recovery history',()=>{
 const stale=step(null,probe({copy:badBackup('FRESHNESS_24H_EXCEEDED')}));
 assert.throws(()=>step(stale,probe({copy:badBackup('FRESHNESS_COPY_UNVERIFIED')}),{binding:other,replaceCopy:true}),/MONITOR_STATE_OR_OBSERVATION_INVALID/);
 const recovered=step(stale,probe(),{binding:other,replaceCopy:true});
 assert.equal(recovered.lastCopyPinChangeRevision,2);assert.equal(recovered.binding,other);
 assert.deepEqual(incidentEvidence(recovered).recoveredOnLastObservation,['backup']);
 assert.equal(recovered.history.at(-1).action,'COPY_PIN_REPLACED');
 assert(!JSON.stringify(incidentEvidence(recovered)).includes(other));
});
