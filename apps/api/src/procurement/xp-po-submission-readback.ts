// Fresh submission only. Historical replays retain their existing ancestry
// rules; do not invalidate an approved order when its workflow later changes.
type Approval=Readonly<{id:string;companyId:string;entityType:string;entityId:string;approvalState:string;completedAt:Date|null;approvalWorkflowId:string;currentStepNo:number|null}>;
type Submission=Readonly<{id:string;companyId:string;scopeKind:string;projectId:string|null;approvalInstanceId:string|null;approvalInstance:Approval|null;submittedByUserId:string|null;submittedAt:Date|null;cancelledAt:Date|null}>;
type Pin=Readonly<{companyId:string;orderId:string;actorUserId:string;submittedAt:Date;instance:Approval}>;
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const validDate=(d:unknown):d is Date=>d instanceof Date&&Number.isFinite(d.getTime());
function approvalMatches(a:Approval,pin:Pin){
 return a.id===pin.instance.id&&a.companyId===pin.companyId&&a.entityType==='PURCHASE_ORDER'&&a.entityId===pin.orderId&&a.approvalState==='SUBMITTED'&&a.completedAt===null&&a.approvalWorkflowId===pin.instance.approvalWorkflowId&&a.currentStepNo===pin.instance.currentStepNo;
}
export function matchesXpPoFreshSubmission(row:Submission|null,pin:Pin):boolean{
 const instance=pin.instance;
 if(![pin.companyId,pin.orderId,pin.actorUserId,instance.id,instance.approvalWorkflowId].every(id=>uuid.test(id))||!validDate(pin.submittedAt)||!Number.isInteger(instance.currentStepNo)||!approvalMatches(instance,pin))return false;
 return !!row&&row.id===pin.orderId&&row.companyId===pin.companyId&&row.scopeKind==='CONSOLIDATED'&&row.projectId===null&&row.cancelledAt===null&&row.approvalInstanceId===instance.id&&row.submittedByUserId===pin.actorUserId&&validDate(row.submittedAt)&&row.submittedAt.getTime()===pin.submittedAt.getTime()&&!!row.approvalInstance&&approvalMatches(row.approvalInstance,pin);
}
