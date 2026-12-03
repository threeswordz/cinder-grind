/** Metadata only. A separate audited action is required to reveal a correction reason. */
export function privateMetadataConsistent(maskedVersion:number,history:readonly {id:string;version:number}[]) {
  return Number.isSafeInteger(maskedVersion)&&maskedVersion>=0&&maskedVersion===history.length&&new Set(history.map(r=>r.id)).size===history.length&&history.every((row,i)=>row.version===i+1);
}
export function parsePrivateCorrectionReason(raw:unknown) {
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).join(',')!=='data')throw Error('HR_PRIVATE_REASON_INVALID');
  const data=(raw as {data:unknown}).data;
  if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).join(',')!=='reason')throw Error('HR_PRIVATE_REASON_INVALID');
  const reason=(data as {reason:unknown}).reason;
  if(typeof reason!=='string'||!reason.trim()||reason.length>1000)throw Error('HR_PRIVATE_REASON_INVALID');
  return reason;
}
export function privateWriteOutcome(status:number|undefined) {
  return status!==undefined&&[401,403,404].includes(status)?'DENIED':status!==undefined&&[400,409,422].includes(status)?'REJECTED':'UNCERTAIN';
}
export function privateReceiptVersion(expectedVersion:number,returnedVersion:number) {
  if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0||returnedVersion!==expectedVersion+1)throw Error('HR_PRIVATE_RECEIPT_VERSION');
}
