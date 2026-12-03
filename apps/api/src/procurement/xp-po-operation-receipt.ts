// Internal persisted lifecycle receipt verification. Does not authorize a
// mutation or change the existing draft replay response (current version).
type Action='CREATE_REVISION'|'SUBMIT'|'EDIT_DRAFT';
export type XpPoOperationPin=Readonly<{companyId:string;actorUserId:string;requestKey:string;originSessionId:string;action:Action;bodyDigest:string;purchaseOrderId:string}>;
type Receipt=Omit<XpPoOperationPin,'action'>&Readonly<{action:string;createdAt:Date;affectedProjectIds:readonly string[];editedVersionAt:Date|null}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const date=(d:unknown):d is Date=>d instanceof Date&&Number.isFinite(d.getTime());
const scope=(ids:readonly string[])=>ids.length>0&&ids.every((id,i)=>uuid.test(id)&&(i===0||ids[i-1]!<id));
const same=(a:readonly string[],b:readonly string[])=>a.length===b.length&&a.every((v,i)=>v===b[i]);
const fields=['companyId','actorUserId','requestKey','originSessionId','action','bodyDigest','purchaseOrderId'] as const;
export function matchesXpPoOperation(row:Receipt,pin:XpPoOperationPin):boolean{
 if(!fields.every(k=>row[k]===pin[k])||!date(row.createdAt)||!['CREATE_REVISION','SUBMIT','EDIT_DRAFT'].includes(pin.action)||
  ![pin.companyId,pin.actorUserId,pin.requestKey,pin.originSessionId,pin.purchaseOrderId].every(id=>uuid.test(id))||! /^[0-9a-f]{64}$/.test(pin.bodyDigest))return false;
 return pin.action==='EDIT_DRAFT'?date(row.editedVersionAt)&&scope(row.affectedProjectIds):row.editedVersionAt===null&&row.affectedProjectIds.length===0;
}
export function matchesXpPoEditVersion(row:Receipt,pin:XpPoOperationPin,expectedUpdatedAt:string,currentUpdatedAt:Date,insertedScope?:readonly string[]):boolean{
 if(pin.action!=='EDIT_DRAFT'||!matchesXpPoOperation(row,pin)||!date(row.editedVersionAt)||!date(currentUpdatedAt))return false;
 const expected=new Date(expectedUpdatedAt);
 if(!date(expected)||expected.toISOString()!==expectedUpdatedAt||row.editedVersionAt<=expected||row.editedVersionAt>currentUpdatedAt)return false;
 return insertedScope===undefined|| (scope(insertedScope)&&same(row.affectedProjectIds,insertedScope)&&row.editedVersionAt.getTime()===currentUpdatedAt.getTime());
}
type Revision=Readonly<{id:string;companyId:string;previousRevisionId:string|null;revisionNo:number;revisionReason:string|null;createdByUserId:string;submittedByUserId:string|null;submittedAt:Date|null;approvalInstanceId:string|null}>;
export function matchesXpPoLifecycleResult(pin:XpPoOperationPin,source:Revision,result:Revision,detail:string):boolean{
 if(source.companyId!==pin.companyId||result.companyId!==pin.companyId||result.id!==pin.purchaseOrderId)return false;
 if(pin.action==='CREATE_REVISION')return result.id!==source.id&&result.previousRevisionId===source.id&&result.revisionNo===source.revisionNo+1&&result.createdByUserId===pin.actorUserId&&result.revisionReason===detail;
 if(pin.action==='SUBMIT')return result.id===source.id&&result.submittedByUserId===pin.actorUserId&&date(result.submittedAt)&&typeof result.approvalInstanceId==='string'&&uuid.test(result.approvalInstanceId);
 return false;
}
