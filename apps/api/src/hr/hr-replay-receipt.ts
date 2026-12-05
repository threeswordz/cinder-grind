import { timingSafeEqual } from 'node:crypto';
export type HrReceipt={id:string;version:number};
type Replay={operation:string;keyId:string;digest:string;receipt:unknown};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest=/^[0-9a-f]{64}$/;
export function parseHrReplayReceipt(value:unknown):HrReceipt {
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='id,version')throw Error('HR_REPLAY_RECEIPT_INVALID');
 const row=value as Record<string,unknown>;
 if(typeof row.id!=='string'||!uuid.test(row.id)||typeof row.version!=='number'||!Number.isSafeInteger(row.version)||row.version<1||row.version>2147483647)throw Error('HR_REPLAY_RECEIPT_INVALID');
 return {id:row.id,version:row.version};
}
/** Caller must resolve actor and Company permissions in the same transaction.
 * No storage action, replay insert or mutation occurs in this helper. */
export function verifyHrReplay(row:Replay,operation:string,canonical:Uint8Array,fingerprint:(bytes:Uint8Array,keyId:string)=>{keyId:string;digest:string}):HrReceipt {
 try {
  if(row.operation!==operation||!digest.test(row.digest))throw Error('HR_REPLAY_MISMATCH');
  const actual=fingerprint(canonical,row.keyId);
  if(actual.keyId!==row.keyId||!digest.test(actual.digest)||!timingSafeEqual(Buffer.from(row.digest,'hex'),Buffer.from(actual.digest,'hex')))throw Error('HR_REPLAY_MISMATCH');
  return parseHrReplayReceipt(row.receipt);
 }finally{canonical.fill(0);}
}
/** The existing write transaction remains mandatory for new requests and
 * races after preflight; only an authenticated exact saved receipt skips put. */
export async function existingHrUploadReceipt(row:Replay|null,canonical:()=>Uint8Array,fingerprint:(bytes:Uint8Array,keyId:string)=>{keyId:string;digest:string},expectedVersion:number,attachmentExists:(receipt:HrReceipt)=>Promise<boolean>){
 if(!row)return null;
 const receipt=verifyHrReplay(row,'DOCUMENT_UPLOAD',canonical(),fingerprint);
 return validateHrUploadReceipt(receipt,expectedVersion,attachmentExists);
}
/** Same invariant for early replay and a receipt discovered inside the
 * serialized write after preflight. The callback is transaction-local. */
export async function validateHrUploadReceipt(receipt:HrReceipt,expectedVersion:number,attachmentExists:(receipt:HrReceipt)=>Promise<boolean>){
 if(receipt.version!==expectedVersion+1||!await attachmentExists(receipt))throw Error('HR_REPLAY_RECEIPT_INVALID');
 return receipt;
}
