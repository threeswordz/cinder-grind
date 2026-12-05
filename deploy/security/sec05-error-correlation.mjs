// Reconcile a bounded, already-extracted operational request/error slice.
// Do not print raw log fields, identifiers or paths; no containment claim.
import {assessRequestLogs} from './sec05-request-log-preflight.mjs';
import {strictEvidenceJson} from './sec-r7-strict-json.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const maxBytes=2_000_000,maxRows=10_000;
export function reconcileErrors(text){
 const gaps=new Set(),counts={requests:0,serverErrors:0,unhandled:0,paired:0,serverErrorsWithoutUnhandled:0};
 const result=()=>({status:gaps.size?'ERROR_CORRELATION_HOLD':'ERROR_CORRELATION_PASS',gaps:[...gaps].sort(),counts,logAuthenticityVerified:false,incidentContained:false,productionAuthorized:false});
 if(typeof text!=='string'||!text.trim()||Buffer.byteLength(text)>maxBytes){gaps.add('INPUT_HOLD');return result();}
 const lines=text.trim().split(/\r?\n/);if(lines.length>maxRows){gaps.add('INPUT_HOLD');return result();}
 const requests=[],errors=new Map(),completed=new Map();
 for(const line of lines){
  let x;try{x=strictEvidenceJson(line);}catch{gaps.add('JSON_HOLD');continue;}
  if(!x||typeof x!=='object'||Array.isArray(x)){gaps.add('RECORD_HOLD');continue;}
  if(x.event==='http.unhandled_error'){
   if(Object.keys(x).sort().join(',')!=='correlationId,errorName,event,path,timestamp'||typeof x.errorName!=='string'||!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(x.errorName)||typeof x.correlationId!=='string'||!uuid.test(x.correlationId)||typeof x.path!=='string'||!x.path.startsWith('/api/v1/')||x.path.length>2048||/[?#\s\x00-\x1f\x7f]/.test(x.path)||typeof x.timestamp!=='string'||!Number.isFinite(Date.parse(x.timestamp))||new Date(x.timestamp).toISOString()!==x.timestamp){gaps.add('ERROR_SHAPE_HOLD');continue;}
   if(errors.has(x.correlationId)){gaps.add('DUPLICATE_ERROR');continue;}errors.set(x.correlationId,x);counts.unhandled++;
  }else requests.push(line);
 }
 const shape=assessRequestLogs(requests.join('\n'));if(shape.status!=='REQUEST_LOG_SHAPE_VERIFIED'){gaps.add('REQUEST_SHAPE_HOLD');return result();}
 for(const line of requests){const x=JSON.parse(line);completed.set(x.correlationId,x);counts.requests++;if(x.status>=500)counts.serverErrors++;}
 for(const [id,e] of errors){const r=completed.get(id);if(!r){gaps.add('ORPHAN_ERROR');continue;}
  if(r.status!==500||e.path!==r.path||Date.parse(e.timestamp)>Date.parse(r.timestamp)){gaps.add('ERROR_COMPLETION_MISMATCH');continue;}
  counts.paired++;
 }
 counts.serverErrorsWithoutUnhandled=counts.serverErrors-counts.paired;
 // An explicit HttpException can return 5xx without an unhandled-error event.
 // Count it rather than inventing a policy or treating it as a paired exception.
 return result();
}
