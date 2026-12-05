import {createHash} from 'node:crypto';
export type XpDispatchReplayMetadata=Readonly<{fileName:string;mimeType:string;fileSizeBytes:number;checksum:string}>;
export type XpDispatchReplayPin=XpDispatchReplayMetadata&Readonly<{documentId:string;storageKey:string}>;
const hold=():never=>{throw Error('XP_DISPATCH_REPLAY_EVIDENCE_HOLD');};
const match=(a:XpDispatchReplayMetadata,b:XpDispatchReplayMetadata)=>a.fileName===b.fileName&&a.mimeType===b.mimeType&&a.fileSizeBytes===b.fileSizeBytes&&a.checksum===b.checksum;
// Replay is not a download and does not create another event. The caller
// revalidates live authority, exact request digest and canonical attachment
// ownership in each snapshot. Never return storage identity or document bytes.
export async function verifyXpDispatchReplayEvidence(expected:XpDispatchReplayMetadata,snapshot:()=>Promise<XpDispatchReplayPin>,read:(key:string)=>Promise<Uint8Array>):Promise<void>{
 const prepared=Object.freeze({...await snapshot()});
 if(!prepared.documentId||!prepared.storageKey||!Number.isSafeInteger(prepared.fileSizeBytes)||prepared.fileSizeBytes<=0||
  !/^[0-9a-f]{64}$/.test(prepared.checksum)||!match(prepared,expected))hold();
 const bytes=await read(prepared.storageKey);
 if(bytes.byteLength!==prepared.fileSizeBytes||createHash('sha256').update(bytes).digest('hex')!==prepared.checksum)hold();
 const current=await snapshot();
 if(current.documentId!==prepared.documentId||current.storageKey!==prepared.storageKey||!match(current,prepared))hold();
}
