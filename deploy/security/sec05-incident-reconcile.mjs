// Match synthetic incident HTTP observations to completion-log evidence.
// Correlation is not proof of actor identity, log authenticity or containment.
import {assessRequestLogs} from './sec05-request-log-preflight.mjs';
const matrix=[['LOGIN_FAILURE','POST','/api/v1/auth/login',401],['IDENTITY_BEFORE','GET','/api/v1/auth/me',200],['CSRF_DENIAL','POST','/api/v1/auth/logout',403],['LOGOUT','POST','/api/v1/auth/logout',204],['REVOKED_REPLAY','GET','/api/v1/auth/me',401],['PEER_PRESERVED','GET','/api/v1/auth/me',200]];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const keys=['scenario','correlationId','method','path','status','startedMs','endedMs'];
export function reconcileIncident({receipts,logText}={}){
 const gaps=new Set(),matched=[];
 const summary=()=>({status:gaps.size?'INCIDENT_RECONCILIATION_HOLD':'SYNTHETIC_INCIDENT_CORRELATION_PASS',gaps:[...gaps].sort(),matched:matched.length,expected:matrix.length,actorIdentityVerified:false,logAuthenticityVerified:false,incidentContained:false,productionAuthorized:false});
 const shape=assessRequestLogs(logText);
 if(shape.status!=='REQUEST_LOG_SHAPE_VERIFIED'){gaps.add('REQUEST_LOG_SHAPE_HOLD');return summary();}
 if(!Array.isArray(receipts)||receipts.length!==matrix.length){gaps.add('RECEIPT_MATRIX_INCOMPLETE');return summary();}
 const index=new Map(logText.trim().split(/\r?\n/).map(line=>{const r=JSON.parse(line);return [r.correlationId,r];}));
 const seen=new Set();let previousEnd=0;
 for(let i=0;i<matrix.length;i++){
  const r=receipts[i],[scenario,method,path,status]=matrix[i];
  if(!r||typeof r!=='object'||Array.isArray(r)||Object.keys(r).length!==keys.length||keys.some(k=>!Object.hasOwn(r,k))||r.scenario!==scenario||r.method!==method||r.path!==path||r.status!==status||typeof r.correlationId!=='string'||!uuid.test(r.correlationId)||!Number.isSafeInteger(r.startedMs)||!Number.isSafeInteger(r.endedMs)||r.startedMs<=0||r.endedMs<r.startedMs||r.endedMs-r.startedMs>30_000||r.startedMs<previousEnd){gaps.add('RECEIPT_INVALID');continue;}
  previousEnd=r.endedMs;
  if(seen.has(r.correlationId)){gaps.add('RECEIPT_CORRELATION_REUSED');continue;}seen.add(r.correlationId);
  const log=index.get(r.correlationId);
  if(!log){gaps.add('REQUEST_LOG_MISSING');continue;}
  const completed=Date.parse(log.timestamp);
  // Completion is expected inside the client-observed request interval. No
  // unapproved clock-skew allowance; the same synthetic host supplies both.
  if(log.method!==method||log.path!==path||log.status!==status||completed<r.startedMs||completed>r.endedMs){gaps.add('REQUEST_LOG_MISMATCH');continue;}
  matched.push(scenario);
 }
 return summary();
}
