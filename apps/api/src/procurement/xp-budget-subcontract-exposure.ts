// Bounded held read of fully allocated subcontract ceilings. Never prorate
// an unallocated agreement or a partial claim; keep unsupported states held.
import {ConflictException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {certificationRejectionReleases,terminalReservationDecision} from './xp-budget-terminal-reservation';
import {subcontractReleaseMatches,type SubcontractRelease} from './xp-budget-subcontract-reversal';
import {sumCostControlDecimals,remainingCostCommitment} from '../cost-control/cost-control.service';

type D=Prisma.Decimal;
const zero=()=>new Prisma.Decimal(0);
const sum=(v:D[])=>sumCostControlDecimals(v);
const hold=(detail:string):never=>{throw new ConflictException({code:'XP_BUDGET_D02_SOURCE_HOLD',detail:'Subcontract: '+detail});};
type Approval={id:string;companyId:string;entityType:string;entityId:string;approvalState:string;completedAt:Date|null}|null;
type Source={id:string;companyId:string;projectId:string;approvalInstanceId:string|null;approvalInstance:Approval};
type Version=Source&{agreementId:string;versionNo:number;approvalState:string;originalValue:D;currencyCode:string};
type WorkOrder=Source&{agreementId:string;approvalState:string;amount:D;wbsElementId:string|null;costCodeId:string|null};
type Variation=Source&{agreementId:string;state:string;currencyCode:string;valueDelta:D};
type Certification=Source&{agreementId:string;state:string;currencyCode:string;certifiedGross:D;claimId:string;assessmentId:string;
  claim:{id:string;companyId:string;projectId:string;agreementId:string;currencyCode:string;lines:readonly {
    id:string;companyId:string;projectId:string;agreementId:string;claimId:string;workOrderId:string|null;amount:D}[]};
  assessment:{id:string;companyId:string;projectId:string;agreementId:string;claimId:string;assessedAmount:D}};
type Agreement={id:string;companyId:string;projectId:string;approvalState:string;cancelledAt:Date|null;originalValue:D;currencyCode:string;
  versions:readonly Version[];workOrders:readonly WorkOrder[];variations:readonly Variation[];certifications:readonly Certification[]};
function amount(x:D,negative=false){if(!x.isFinite()||(!negative&&x.isNegative()))hold('invalid amount');}
function reciprocal(row:Source,companyId:string,projectId:string,type:string,state:string){
 const a=row.approvalInstance;
 if(row.companyId!==companyId||row.projectId!==projectId||!a||a.id!==row.approvalInstanceId||a.companyId!==companyId||
   a.entityType!==type||a.entityId!==row.id||a.approvalState!==state||
   (state==='APPROVED'?!(a.completedAt instanceof Date)||!Number.isFinite(a.completedAt.getTime()):a.completedAt!==null))
   hold('non-reciprocal approval source');
}
export function allocateHeldSubcontractExposure(companyId:string,projectId:string,agreements:readonly Agreement[]){
 const categories=new Map<string,{actual:D;remaining:D}>();
 const ids=new Set<string>(),seenClaims=new Set<string>(),seenLines=new Set<string>();
 function unique(id:string){if(!id||ids.has(id))hold('duplicate source');ids.add(id);}
 const scope=(r:{companyId:string;projectId:string;agreementId:string},aid:string)=>r.companyId===companyId&&r.projectId===projectId&&r.agreementId===aid;
 for(const a of agreements){
  unique(a.id);
  if(a.companyId!==companyId||a.projectId!==projectId||a.currencyCode!=='THB'||a.cancelledAt||a.approvalState!=='APPROVED')
    hold('unresolved agreement lifecycle');
  amount(a.originalValue);
  if(a.versions.some(v=>v.approvalState!=='APPROVED'))hold('pending agreement revision');
  for(const v of a.versions){unique(v.id);if(!scope(v,a.id))hold('foreign agreement version');reciprocal(v,companyId,projectId,'SUBCONTRACT_AGREEMENT','APPROVED');}
  const head=[...a.versions].sort((x,y)=>y.versionNo-x.versionNo)[0];
  if(!head||head.currencyCode!=='THB'||!head.originalValue.eq(a.originalValue))hold('agreement version mismatch');
  const changes:D[]=[];
  for(const v of a.variations){
   unique(v.id);
   if(!scope(v,a.id)||v.currencyCode!=='THB'||v.state!=='APPROVED')hold('pending or unresolved variation');
   reciprocal(v,companyId,projectId,'SUBCONTRACT_VARIATION','APPROVED');amount(v.valueDelta,true);changes.push(v.valueDelta);
  }
  const ceiling=sum([a.originalValue,...changes]);amount(ceiling);
  const orders=new Map<string,{category:string;value:D;actual:D;pending:D}>();
  for(const w of a.workOrders){
   unique(w.id);
   if(!scope(w,a.id)||w.approvalState!=='APPROVED'||!w.wbsElementId||!w.costCodeId)hold('pending or unmapped work order');
   reciprocal(w,companyId,projectId,'SUBCONTRACT_WORK_ORDER','APPROVED');amount(w.amount);
   orders.set(w.id,{category:JSON.stringify([w.wbsElementId,w.costCodeId]),value:w.amount,actual:zero(),pending:zero()});
  }
  if(!sum([...orders.values()].map(w=>w.value)).eq(ceiling))hold('ceiling is not fully allocated to approved work orders');
  for(const c of a.certifications){
   unique(c.id);
   if(!scope(c,a.id)||c.currencyCode!=='THB'||!['APPROVED','SUBMITTED'].includes(c.state))hold('unresolved certification');
   reciprocal(c,companyId,projectId,'SUBCONTRACT_CERTIFICATION',c.state);
   amount(c.certifiedGross);
   const claim=c.claim,assessment=c.assessment;
   if(!scope(claim,a.id)||claim.currencyCode!=='THB'||claim.id!==c.claimId||seenClaims.has(claim.id)||
      !scope(assessment,a.id)||assessment.id!==c.assessmentId||assessment.claimId!==claim.id||
      !assessment.assessedAmount.eq(c.certifiedGross)||!claim.lines.length||
      !sum(claim.lines.map(l=>l.amount)).eq(c.certifiedGross))hold('certification has no exact reviewed work-order allocation');
   seenClaims.add(claim.id);
   for(const l of claim.lines){
    if(!scope(l,a.id)||l.claimId!==claim.id||seenLines.has(l.id))hold('duplicate or foreign claim line');
    seenLines.add(l.id);amount(l.amount);
    const w=l.workOrderId&&orders.get(l.workOrderId);
    if(!w)return hold('unmapped certification claim line');
    const key=c.state==='APPROVED'?'actual':'pending';
    w[key]=sum([w[key],l.amount]);
   }
  }
  for(const w of orders.values()){
   if(sum([w.actual,w.pending]).gt(w.value))hold('work-order certification exceeds mapped commitment');
   const row=categories.get(w.category)??{actual:zero(),remaining:zero()};
   row.actual=sum([row.actual,w.actual]);
   // Submitted certifications are within the existing remaining commitment,
   // not an additional commitment; they cannot be counted twice.
   row.remaining=sum([row.remaining,remainingCostCommitment(w.value,w.actual)]);
   categories.set(w.category,row);
  }
 }
 return categories;
}

export type SubcontractReleaseTarget=Readonly<{entityType:'SUBCONTRACT_CERTIFICATION'|'SUBCONTRACT_VARIATION'|'SUBCONTRACT_AGREEMENT';id:string}>;
// Commitment falls by "released" and rises by "restored"; actual only falls.
type ReleaseAmounts={actual:D;released:D;restored:D};
export async function readHeldSubcontractExposure(tx:Prisma.TransactionClient, companyId:string,projectId:string){
 return (await readSubcontracts(tx,companyId,projectId)).categories;
}
// The exposure this Project must have once ONE live approved target has been
// released. An approved variation or an agreement without work orders is held
// by the ordinary read, so the lane pins this result before its real command
// and requires the ordinary read to equal it afterwards. Nothing else unlocks.
export function readHeldSubcontractRelease(tx:Prisma.TransactionClient,companyId:string,projectId:string,target:SubcontractReleaseTarget){
 return readSubcontracts(tx,companyId,projectId,target);
}
async function readSubcontracts(tx:Prisma.TransactionClient,companyId:string,projectId:string,target?:SubcontractReleaseTarget){
 const found:ReleaseAmounts[]=[];
 const releasing=(entityType:SubcontractReleaseTarget['entityType'],id:string)=>target?.entityType===entityType&&target.id===id;
 const agreements=await tx.subcontractAgreement.findMany({where:{companyId,projectId,OR:[
   {approvalState:{in:['APPROVED','SUBMITTED','CANCELLED']}},
   {cancelledAt:{not:null}},
   {certifications:{some:{state:{in:['APPROVED','SUBMITTED']},reversedAt:null}}},
 ]},include:{
   versions:{where:{approvalState:{in:['APPROVED','SUBMITTED']}},include:{approvalInstance:true}},
   workOrders:{where:{approvalState:{in:['APPROVED','SUBMITTED']}},include:{approvalInstance:true}},
   variations:{where:{OR:[{state:{in:['APPROVED','SUBMITTED','REVERSED']}},{reversedAt:{not:null}}]},include:{approvalInstance:true}},
   certifications:{where:{OR:[{state:{in:['APPROVED','SUBMITTED','REJECTED','REVERSED']}},{reversedAt:{not:null}},
       {approvalInstance:{approvalState:'REJECTED'}}]},include:{
     approvalInstance:true,claim:{include:{lines:true}},assessment:true}},
 }});
 // A rejected history row is not active usage, but it must not vanish
 // merely because its state label changed. A reversal or cancellation
 // releases exposure only with its own reciprocal header, approval and audit.
 const proveRelease=async(entityType:string,entityId:string,action:'CANCEL'|'REVERSE',
   facts:Omit<SubcontractRelease,'companyId'|'audits'>)=>{
   const audits=await tx.auditLog.findMany({where:{companyId,entityType,entityId,action},take:2,
     select:{actorUserId:true,actorUser:{select:{companyId:true}},oldValues:true,newValues:true}});
   if(!subcontractReleaseMatches({...facts,companyId,audits:audits.map(a=>({actorUserId:a.actorUserId,
     actorCompanyId:a.actorUser.companyId,oldValues:a.oldValues,newValues:a.newValues}))}))
     hold('missing or contradictory '+(action==='CANCEL'?'agreement cancellation':'reversal')+' history');
 };
 const qualified=await Promise.all(agreements.map(async agreement=>{
   const variations:typeof agreement.variations=[];
   for(const v of agreement.variations){
     if(releasing('SUBCONTRACT_VARIATION',v.id)){
       if(v.state!=='APPROVED'||v.reversedAt!==null||v.agreementId!==agreement.id||v.currencyCode!=='THB')hold('variation is not a live approved release target');
       reciprocal(v,companyId,projectId,'SUBCONTRACT_VARIATION','APPROVED');amount(v.valueDelta,true);
       found.push(v.valueDelta.isNegative()?{actual:zero(),released:zero(),restored:v.valueDelta.negated()}:
         {actual:zero(),released:v.valueDelta,restored:zero()});
       continue;
     }
     if(v.state!=='REVERSED'&&v.reversedAt===null){variations.push(v);continue;}
     if(v.state!=='REVERSED'||v.agreementId!==agreement.id||v.currencyCode!=='THB')hold('contradictory variation reversal');
     reciprocal(v,companyId,projectId,'SUBCONTRACT_VARIATION','APPROVED');
     await proveRelease('SUBCONTRACT_VARIATION',v.id,'REVERSE',{releasedBy:v.reversedByUserId,releasedAt:v.reversedAt,
       reason:v.reversalReason,approvedBy:v.approvedByUserId,approvedAt:v.approvedAt,approvalCompletedAt:v.approvalInstance!.completedAt,
       oldValues:{state:'APPROVED',valueDelta:v.valueDelta.toFixed(2)},newValues:{state:'REVERSED'},atField:'reversedAt',reasonField:'reason'});
   }
   const active:typeof agreement.certifications=[];
   for(const c of agreement.certifications){
     if(releasing('SUBCONTRACT_CERTIFICATION',c.id)){
       if(c.state!=='APPROVED'||c.reversedAt!==null||c.agreementId!==agreement.id||c.currencyCode!=='THB')hold('certification is not a live approved release target');
       reciprocal(c,companyId,projectId,'SUBCONTRACT_CERTIFICATION','APPROVED');amount(c.certifiedGross);
       found.push({actual:c.certifiedGross,released:zero(),restored:c.certifiedGross});
       continue;
     }
     if(c.state==='REVERSED'||c.reversedAt!==null){
       if(c.state!=='REVERSED'||c.agreementId!==agreement.id||c.currencyCode!=='THB')hold('contradictory certification reversal');
       reciprocal(c,companyId,projectId,'SUBCONTRACT_CERTIFICATION','APPROVED');
       await proveRelease('SUBCONTRACT_CERTIFICATION',c.id,'REVERSE',{releasedBy:c.reversedByUserId,releasedAt:c.reversedAt,
         reason:c.reversalReason,approvedBy:c.approvedByUserId,approvedAt:c.approvedAt,approvalCompletedAt:c.approvalInstance!.completedAt,
         oldValues:{state:'APPROVED',certifiedGross:c.certifiedGross.toFixed(2)},newValues:{state:'REVERSED'},atField:'reversedAt',reasonField:'reason'});
       // The reversal service refuses an active payment; one appearing later contradicts the release.
       if(await tx.subcontractPaymentAllocation.count({where:{subcontractCertificationId:c.id,
         payment:{state:{in:['DRAFT','SUBMITTED','APPROVED']}}}}))hold('reversed certification still has an active payment');
       continue;
     }
     if(c.state!=='REJECTED'&&c.approvalInstance?.approvalState!=='REJECTED'){
       active.push(c);continue;
     }
     const a=c.approvalInstance;
     if(c.state!=='REJECTED'||!a||a.approvalState!=='REJECTED'||
       c.companyId!==companyId||c.projectId!==projectId||c.agreementId!==agreement.id||
       c.currencyCode!=='THB'||a.id!==c.approvalInstanceId||a.companyId!==companyId||
       a.entityType!=='SUBCONTRACT_CERTIFICATION'||a.entityId!==c.id)
       return hold('non-reciprocal rejected certification source');
     const [actions,audits]=await Promise.all([
       tx.approvalAction.findMany({where:{approvalInstanceId:a.id,action:'REJECT'},take:2,
         select:{action:true,actionByUserId:true,actionAt:true,actionByUser:{select:{companyId:true}},
           approvalStep:{select:{approvalWorkflowId:true,stepNo:true,workflow:{select:{companyId:true,entityType:true}}}}}}),
       tx.auditLog.findMany({where:{companyId,entityType:'SUBCONTRACT_CERTIFICATION',entityId:c.id,action:'APPROVAL_REJECT'},take:2,
         select:{actorUserId:true,actorUser:{select:{companyId:true}},occurredAt:true,newValues:true}}),
     ]);
     const decision=terminalReservationDecision({companyId,entityType:a.entityType,workflowId:a.approvalWorkflowId,
       stepNo:a.currentStepNo,completedAt:a.completedAt,action:'REJECT',makerId:c.createdByUserId,
       decisions:actions.map(d=>({action:d.action,actorId:d.actionByUserId,actorCompanyId:d.actionByUser.companyId,
         stepWorkflowId:d.approvalStep.approvalWorkflowId,workflowCompanyId:d.approvalStep.workflow.companyId,
         workflowEntityType:d.approvalStep.workflow.entityType,stepNo:d.approvalStep.stepNo,actionAt:d.actionAt}))});
     if(!certificationRejectionReleases({decision,companyId,approvalInstanceId:a.id,completedAt:a.completedAt,
       makerId:c.createdByUserId,submittedBy:c.submittedByUserId,rejectedBy:c.rejectedByUserId,rejectedAt:c.rejectedAt,
       decidedAt:c.decidedAt,approvedBy:c.approvedByUserId,approvedAt:c.approvedAt,reversedAt:c.reversedAt,
       audits:audits.map(d=>({actorUserId:d.actorUserId,actorCompanyId:d.actorUser.companyId,occurredAt:d.occurredAt,newValues:d.newValues}))}))
       hold('missing or contradictory certification rejection history');
   }
   const cancelling=releasing('SUBCONTRACT_AGREEMENT',agreement.id);
   if(cancelling&&(agreement.approvalState!=='APPROVED'||agreement.cancelledAt!==null))hold('agreement is not a live approved release target');
   if(!cancelling&&agreement.approvalState!=='CANCELLED')return {...agreement,variations,certifications:active};
   // Same blockers as the cancellation service: nothing committed or pending may remain.
   if(agreement.companyId!==companyId||agreement.projectId!==projectId||agreement.currencyCode!=='THB'||
     active.length||agreement.workOrders.length||variations.some(v=>v.state!=='APPROVED')||
     agreement.versions.some(v=>v.approvalState!=='APPROVED'))hold('cancelled agreement still has active usage');
   const head=[...agreement.versions].sort((x,y)=>y.versionNo-x.versionNo)[0];
   if(!head||head.agreementId!==agreement.id)return hold('cancelled agreement has no approved version');
   reciprocal(head,companyId,projectId,'SUBCONTRACT_AGREEMENT','APPROVED');
   if(cancelling){
     for(const v of variations)reciprocal(v,companyId,projectId,'SUBCONTRACT_VARIATION','APPROVED');
     const ceiling=sum([agreement.originalValue,...variations.map(v=>v.valueDelta)]);amount(ceiling);
     found.push({actual:zero(),released:ceiling,restored:zero()});return null;
   }
   await proveRelease('SUBCONTRACT_AGREEMENT',agreement.id,'CANCEL',{releasedBy:agreement.cancelledByUserId,releasedAt:agreement.cancelledAt,
     reason:agreement.cancellationReason,approvedAt:agreement.firstApprovedAt,
     approvalCompletedAt:head.approvalInstance!.completedAt,oldValues:{approvalState:'APPROVED'},newValues:{approvalState:'CANCELLED'},
     atField:'cancelledAt',reasonField:'cancellationReason'});
   return null;
 }));
 if(found.length>1)hold('ambiguous release target');
 return {categories:allocateHeldSubcontractExposure(companyId,projectId,qualified.filter(a=>a!==null)),target:found[0]??null};
}
