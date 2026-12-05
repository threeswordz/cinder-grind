// SEC05: summarize bounded, already-extracted operational request JSONL.
// Never output raw log records, identity, URLs, correlation IDs or secret values.
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {strictEvidenceJson} from './sec-r7-strict-json.mjs';
const MAX_BYTES=2_000_000, MAX_ROWS=10_000;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fields=['timestamp','event','method','path','status','durationMs','correlationId'];
const methods=new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS']);
export function assessRequestLogs(text){
 const gaps=new Set(),seen=new Set(),counts={requests:0,loginSuccess:0,loginFailure:0,unauthorized:0,forbidden:0,notFound:0,rateLimited:0,serverError:0};
 if(typeof text!=='string'||Buffer.byteLength(text)>MAX_BYTES)return {status:'LOG_EVIDENCE_HOLD',gaps:['INPUT_SIZE_OR_TYPE_INVALID'],counts,completeAuditVerified:false,incidentThresholdApplied:false,productionAuthorized:false};
 const rows=text.trim().split(/\r?\n/);
 if(!text.trim()||rows.length>MAX_ROWS)gaps.add('INPUT_ROW_COUNT_INVALID');
 else for(const line of rows){
  let x;try{x=strictEvidenceJson(line,MAX_BYTES);}catch{gaps.add('INVALID_JSON_RECORD');continue;}
  if(!x||typeof x!=='object'||Array.isArray(x)||!['auth.login','http.request'].includes(x.event)){gaps.add('UNSUPPORTED_REQUEST_RECORD');continue;}
  const login=x.event==='auth.login',expected=login?[...fields,'outcome']:fields;
  if(Object.keys(x).length!==expected.length||expected.some(k=>!Object.hasOwn(x,k))){gaps.add('REQUEST_FIELDS_INVALID');continue;}
  if(typeof x.timestamp!=='string'||!Number.isFinite(Date.parse(x.timestamp))||new Date(x.timestamp).toISOString()!==x.timestamp||!methods.has(x.method)||typeof x.path!=='string'||!x.path.startsWith('/api/v1/')||x.path.length>2048||/[?#\s\x00-\x1f\x7f]/.test(x.path)||!Number.isInteger(x.status)||x.status<100||x.status>599||typeof x.durationMs!=='number'||!Number.isFinite(x.durationMs)||x.durationMs<0||typeof x.correlationId!=='string'||!uuid.test(x.correlationId)){gaps.add('REQUEST_VALUE_INVALID');continue;}
  if(login!==(x.path==='/api/v1/auth/login')||(login&&x.outcome!==(x.status<400?'success':'failure'))){gaps.add('LOGIN_EVENT_INCONSISTENT');continue;}
  const key=x.correlationId.toLowerCase();if(seen.has(key)){gaps.add('DUPLICATE_CORRELATION');continue;}seen.add(key);
  counts.requests++;if(login)counts[x.outcome==='success'?'loginSuccess':'loginFailure']++;
  if(x.status===401)counts.unauthorized++;if(x.status===403)counts.forbidden++;if(x.status===404)counts.notFound++;if(x.status===429)counts.rateLimited++;if(x.status>=500)counts.serverError++;
 }
 return {status:gaps.size?'LOG_EVIDENCE_HOLD':'REQUEST_LOG_SHAPE_VERIFIED',gaps:[...gaps].sort(),counts,completeAuditVerified:false,incidentThresholdApplied:false,productionAuthorized:false};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let bytes=0,chunks=[];for await(const chunk of process.stdin){bytes+=chunk.length;if(bytes>MAX_BYTES){chunks=[];break;}chunks.push(chunk);}
 const result=assessRequestLogs(bytes>MAX_BYTES?null:Buffer.concat(chunks).toString('utf8'));
 process.stdout.write(JSON.stringify(result)+'\n');if(result.status!=='REQUEST_LOG_SHAPE_VERIFIED')process.exitCode=1;
}
