import assert from 'node:assert/strict';
import {boundedEvidenceResponse} from './sec-r7-strict-json.mjs';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const keys='code,correlationId,detail,instance,status,title,type';
// Exact denial, no attachment, unique server correlation, no persisted changes.
export async function verifyDenied({response,method,path,status,code,detail,before,after,logs}){
 assert.ok([401,403,404,422].includes(status)&&response.status===status,'DENIAL_STATUS');
 assert.ok(/^application\/problem\+json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')&&!response.headers.has('content-disposition')&&!response.headers.has('set-cookie')&&/(?:^|,)\s*no-store\s*(?:,|$)/i.test(response.headers.get('cache-control')??''),'DENIAL_HEADERS');
 const id=response.headers.get('x-correlation-id');assert.ok(uuid.test(id??''),'CORRELATION_INVALID');
 let p;try{p=await boundedEvidenceResponse(response);}catch{throw Error('DENIAL_JSON');}
 const title={401:'Unauthorized',403:'Forbidden',404:'Not found',422:'Validation failed'}[status];
 assert.ok(p&&Object.keys(p).sort().join(',')===keys&&p.code===code&&p.detail===detail&&p.status===status&&p.title===title&&p.instance===path&&p.correlationId===id&&p.type==='https://construction-erp.local/problems/'+code.toLowerCase().replaceAll('_','-'),'DENIAL_DISCLOSURE');
 const matches=logs.filter(x=>x.correlationId===id);
 assert.ok(matches.length===1&&matches[0].event==='http.request'&&matches[0].method===method&&matches[0].path===path&&matches[0].status===status&&Object.keys(matches[0]).sort().join(',')==='correlationId,durationMs,event,method,path,status,timestamp','DENIAL_LOG_MISMATCH');
 assert.ok(before&&after&&typeof before==='object'&&typeof after==='object'&&JSON.stringify(before)===JSON.stringify(after),'DENIAL_STATE_CHANGED');
 return {status:'DENIAL_RECEIPT_PASS',productionAuthorized:false};
}
