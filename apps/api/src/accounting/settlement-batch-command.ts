import {createHash} from 'node:crypto';
type Member=Readonly<{paymentId:string;draftId:string;expectedVersion:number;expectedBoundaryReviewPin:string}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const digest=/^[0-9a-f]{64}$/;
const validId=(x:unknown):x is string=>typeof x==='string'&&uuid.test(x);
const hold=():never=>{throw Error('SYNTHETIC_SETTLEMENT_BATCH_SAVE_HOLD');};
/** Bind exact actor, selection and membership to every immutable SAVE audit.
 * Normalized input order is immaterial, but a partial or mixed replay is not. */
export function settlementBatchCommandPin(companyId:string,actorId:string,projectId:string,periodId:string,postingDate:string,members:readonly Member[]){
 if(![companyId,actorId,projectId,periodId].every(validId)||typeof postingDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(postingDate)||
    !Array.isArray(members)||members.length<1||members.length>20)return hold();
 const date=new Date(postingDate+'T00:00:00.000Z');
 if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==postingDate)return hold();
 const payments=new Set<string>(),drafts=new Set<string>();
 const ordered=members.map(m=>{
  if(!m||!validId(m.paymentId)||!validId(m.draftId)||payments.has(m.paymentId)||drafts.has(m.draftId)||
     !Number.isSafeInteger(m.expectedVersion)||m.expectedVersion<0||m.expectedVersion>=2147483647||
     typeof m.expectedBoundaryReviewPin!=='string'||!digest.test(m.expectedBoundaryReviewPin))return hold();
  payments.add(m.paymentId);drafts.add(m.draftId);
  return [m.paymentId,m.draftId,m.expectedVersion,m.expectedBoundaryReviewPin] as const;
 }).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
 return createHash('sha256').update(JSON.stringify(['SYNTHETIC_SETTLEMENT_BATCH_COMMAND_V1',companyId,actorId,projectId,periodId,postingDate,ordered])).digest('hex');
}
