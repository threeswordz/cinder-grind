// Retained V2 consolidated PUR10 evidence; never infer release from a
// cancelled header or reinterpret the single-Project V1 case.
type Event=Readonly<{id:string;action:string;actorUserId:string;actorCompanyId:string;newValues:unknown}>;
type Audit=Readonly<{actorUserId:string|null;actorCompanyId:string;oldValues:unknown;newValues:unknown}>;
type Input=Readonly<{companyId:string;orderId:string;poNumber:string;revisionNo:number;sourceProjects:readonly string[];
 state:string;cancelledBy:string|null;cancelledAt:Date|null;reason:string|null;audits:readonly Audit[];events:readonly Event[]}>;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const note=(v:unknown,min:number,max:number):v is string=>typeof v==='string'&&v.trim()===v&&v.length>=min&&v.length<=max&&!/\p{Cc}/u.test(v);
const projects=(v:unknown,expected:readonly string[])=>Array.isArray(v)&&v.length>=2&&v.every(uuid)&&
 JSON.stringify(v)===JSON.stringify([...new Set(v)].sort())&&JSON.stringify(v)===JSON.stringify(expected);
export function validD02ConsolidatedCancellation(input:Input):boolean {
 const {cancelledBy,cancelledAt,reason}=input;
 if(input.state!=='APPROVED'||!uuid(cancelledBy)||!(cancelledAt instanceof Date)||!Number.isFinite(cancelledAt.getTime())||
   !uuid(input.companyId)||!uuid(input.orderId)||!input.poNumber||!Number.isSafeInteger(input.revisionNo)||input.revisionNo<0||
   !projects(input.sourceProjects,input.sourceProjects)||input.audits.length!==1||input.events.length!==4||
   new Set(input.events.map(e=>e.id)).size!==4)return false;
 const a=input.audits[0]!;
 if(a.actorUserId!==cancelledBy||a.actorCompanyId!==input.companyId||!record(a.oldValues)||!record(a.newValues)||
   a.oldValues.lifecycleState!=='APPROVED'||a.newValues.lifecycleState!=='CANCELLED'||
   a.newValues.cancelledAt!==cancelledAt.toISOString()||a.newValues.cancellationReason!==reason)return false;
 const ordered=['PROPOSE','PM_FORWARD','BEN_APPROVE','FINALIZE'].map(action=>input.events.find(e=>e.action===action));
 if(ordered.some(e=>!e))return false;
 const [maker,pm,ben,final]=ordered as [Event,Event,Event,Event];
 if(!uuid(maker.actorUserId)||!uuid(pm.actorUserId)||!uuid(ben.actorUserId)||
   new Set([maker.actorUserId,pm.actorUserId,ben.actorUserId]).size!==3||ben.actorUserId!==cancelledBy||final.actorUserId!==cancelledBy)return false;
 const statuses=['PM_PENDING','BEN_PENDING','BEN_APPROVED','FINALIZED'];
 let caseId:unknown,reviewedAt:unknown,previous:string|null=null;
 for(const [i,event] of [maker,pm,ben,final].entries()){
  const v=event.newValues;
  if(!uuid(event.id)||event.actorCompanyId!==input.companyId||!record(v))return false;
  if(i===0){caseId=v.caseId;reviewedAt=v.orderUpdatedAt;}
  if(!uuid(caseId)||typeof reviewedAt!=='string'||!Number.isFinite(Date.parse(reviewedAt))||
   new Date(reviewedAt).toISOString()!==reviewedAt||Date.parse(reviewedAt)>cancelledAt.getTime()||
   v.schemaVersion!==2||v.scopeKind!=='CONSOLIDATED'||'projectId' in v||!projects(v.sourceProjects,input.sourceProjects)||
   v.companyId!==input.companyId||v.orderId!==input.orderId||v.poNumber!==input.poNumber||v.revisionNo!==input.revisionNo||
   v.caseId!==caseId||v.orderUpdatedAt!==reviewedAt||v.version!==i+1||v.previousEventId!==previous||
   v.status!==statuses[i]||v.makerUserId!==maker.actorUserId||v.pmUserId!==(i===0?null:pm.actorUserId)||
   v.benUserId!==(i<2?null:ben.actorUserId))return false;
  if(i<3){
   if(v.effect!=='NO_PO_CHANGE'||!note(v.note,3,2000)||'poCancelled' in v||'financePosted' in v)return false;
  }else if(v.effect!=='PO_CANCELLED'||v.poCancelled!==true||v.financePosted!==false||
   v.supplierAgreed!==true||v.noDepositOrPenalty!==true||v.noDeliveryOrInvoice!==true||
   !note(v.supplierAgreementEvidence,10,1200)||reason!=='PUR10 verified Ben cancellation; supplier evidence: '+v.supplierAgreementEvidence)return false;
  previous=event.id;
 }
 return true;
}
