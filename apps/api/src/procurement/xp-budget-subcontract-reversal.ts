// A CANCELLED or REVERSED label alone never releases subcontract exposure. The
// retained header, its original approval and exactly one domain audit written by
// the existing cancel/reverse services must agree. No new business rule here.
type Audit=Readonly<{actorUserId:string;actorCompanyId:string;oldValues:unknown;newValues:unknown}>;
export type SubcontractRelease=Readonly<{
 companyId:string;releasedBy:string|null;releasedAt:Date|null;reason:string|null;
 // Omitted only where the header has no approver column (agreements).
 approvedBy?:string|null;approvedAt:Date|null;approvalCompletedAt:Date|null;
 oldValues:Readonly<Record<string,string>>;newValues:Readonly<Record<string,string>>;
 // Audit field names differ between a cancellation and a reversal.
 atField:'cancelledAt'|'reversedAt';reasonField:'cancellationReason'|'reason';audits:readonly Audit[]}>;
const time=(d:Date|null)=>d instanceof Date?d.getTime():NaN;
const record=(v:unknown):Record<string,unknown>|null=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
export function subcontractReleaseMatches(input:SubcontractRelease):boolean{
 const audit=input.audits[0],before=record(audit?.oldValues),after=record(audit?.newValues);
 return input.audits.length===1&&!!audit&&!!before&&!!after&&!!input.companyId&&!!input.releasedBy&&input.approvedBy!==null&&input.approvedBy!==''&&
  !!input.reason?.trim()&&audit.actorUserId===input.releasedBy&&audit.actorCompanyId===input.companyId&&
  time(input.approvalCompletedAt)<=time(input.releasedAt)&&time(input.approvedAt)<=time(input.releasedAt)&&
  after[input.atField]===input.releasedAt!.toISOString()&&after[input.reasonField]===input.reason&&
  Object.entries(input.oldValues).every(([key,value])=>before[key]===value)&&
  Object.entries(input.newValues).every(([key,value])=>after[key]===value);
}
