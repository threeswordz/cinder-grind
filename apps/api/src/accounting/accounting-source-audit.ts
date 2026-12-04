// Read-only source provenance. These are observations, not accounting approvals.
export type SourceAuditRow = {id:string;companyId:string;entityType:string;entityId:string;action:string;actorUserId:string;occurredAt:Date;newValues?:unknown};
type ApprovalSource = {id:string;companyId:string;entityType:string;entityId:string;approvalState:string;completedAt:Date|null};
type ApSource = {id:string;companyId:string;state:string;approvalInstanceId:string|null;createdByUserId:string;approvedByUserId:string|null;approvedAt:Date|null;decidedAt:Date|null};
type AssetVersion = {id:string;version:number;previousVersionId:string|null;recordedByUserId:string};
const invalid=():never=>{throw Error('ACC_SOURCE_AUDIT_INVALID')};
const id=(x:unknown):x is string=>typeof x==='string'&&x.length>0&&x.length<=200&&x.trim()===x;
const iso=(x:Date)=>{if(!(x instanceof Date)||!Number.isFinite(x.getTime()))return invalid();return x.toISOString()};
const date=(x:Date|null)=>x===null?null:iso(x);
function auditPins(rows:SourceAuditRow[],companyId:string,entityType:string,entityId:string,action:string,limit:number){
 if(!Array.isArray(rows)||rows.length>limit)return invalid();
 const seen=new Set<string>();
 return rows.map(r=>{
  if(!r||!id(r.id)||seen.has(r.id)||r.companyId!==companyId||r.entityType!==entityType||r.entityId!==entityId||r.action!==action||!id(r.actorUserId))return invalid();
  seen.add(r.id);
  return {row:r,pin:{id:r.id,actorUserId:r.actorUserId,occurredAt:iso(r.occurredAt)}};
 }).sort((a,b)=>a.pin.id<b.pin.id?-1:1);
}
export function apApprovalAuditEvidence(source:ApSource,approval:ApprovalSource|null,rows:SourceAuditRow[]){
 if(!id(source.id)||!id(source.companyId)||!id(source.createdByUserId)||!['DRAFT','SUBMITTED','APPROVED','REJECTED'].includes(source.state))return invalid();
 if(source.approvalInstanceId!==null&&!id(source.approvalInstanceId))return invalid();
 if(approval&&(approval.id!==source.approvalInstanceId||approval.companyId!==source.companyId||approval.entityType!=='SUPPLIER_INVOICE'||approval.entityId!==source.id||!id(approval.approvalState)))return invalid();
 const pins=auditPins(rows,source.companyId,'SUPPLIER_INVOICE',source.id,'APPROVE',100).map(r=>r.pin);
 const approvedAt=date(source.approvedAt),decidedAt=date(source.decidedAt);
 const completedAt=approval?date(approval.completedAt):null;
 if(source.approvedByUserId!==null&&!id(source.approvedByUserId))return invalid();
 if(source.state==='APPROVED'&&(source.approvedByUserId===source.createdByUserId||approvedAt!==decidedAt))return invalid();
 if(source.state!=='APPROVED'&&(approvedAt!==null||source.approvedByUserId!==null))return invalid();
 const recorded=source.state==='APPROVED'&&id(source.approvedByUserId)&&approvedAt!==null&&approval?.approvalState==='APPROVED'&&completedAt!==null&&pins.some(p=>p.actorUserId===source.approvedByUserId);
 return {invoiceId:source.id,invoiceState:source.state,approvalInstanceId:source.approvalInstanceId,approvalState:approval?.approvalState??null,approvalCompletedAt:completedAt,creatorUserId:source.createdByUserId,approvedByUserId:source.approvedByUserId,approvedAt,decidedAt,approvalAuditPins:pins,
  status:source.state!=='APPROVED'?'NOT_APPROVED':recorded?'SOURCE_RECORDED':'HOLD_MISSING_OR_UNCONFIRMED_SOURCE',
  finalActionUniquelyIdentified:false,recognitionAuthorized:false,journalPosted:false};
}
export function assetRegisterAuditEvidence(companyId:string,equipmentId:string,versions:AssetVersion[],rows:SourceAuditRow[]){
 if(!id(companyId)||!id(equipmentId)||!Array.isArray(versions)||versions.length>100)return invalid();
 const byVersion=new Map<string,AssetVersion>();
 for(const v of versions){if(!v||!id(v.id)||byVersion.has(v.id)||!Number.isSafeInteger(v.version)||v.version<1||!id(v.recordedByUserId))return invalid();byVersion.set(v.id,v)}
 const matched=new Map<string,{id:string;actorUserId:string;occurredAt:string}>();
 for(const {row,pin} of auditPins(rows,companyId,'EQUIPMENT_ASSET_REGISTER',equipmentId,'RECORD_VERSION',100)){
  const raw=row.newValues;
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return invalid();
  const v=raw as Record<string,unknown>;
  if(!id(v.versionId))return invalid();
  const source=byVersion.get(v.versionId);
  if(!source||matched.has(source.id)||v.version!==source.version||v.previousVersionId!==source.previousVersionId||v.financeEffect!==false||pin.actorUserId!==source.recordedByUserId)return invalid();
  matched.set(source.id,pin);
 }
 const versionAuditPins=[...versions].sort((a,b)=>a.version-b.version).map(v=>({versionId:v.id,version:v.version,audit:matched.get(v.id)??null}));
 return {versionAuditPins,status:versions.length===0?'NO_REGISTER_VERSION':matched.size===versions.length?'SOURCE_RECORDED':'HOLD_MISSING_SOURCE',depreciationAuthorized:false,journalPosted:false};
}
