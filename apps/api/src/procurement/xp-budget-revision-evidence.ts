// Qualify the current approved Cost BOQ revision before it can increase
// bounded headroom. No new revision authority or historical rewrite.
import {ConflictException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import type {BudgetRevision} from './xp-budget-sources';
const hold=():never=>{throw new ConflictException({code:'XP_BUDGET_D02_SOURCE_HOLD',detail:'Approved budget revision ancestry or source mismatch.'});};
const object=(v:Prisma.JsonValue):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v:{};

export async function assertHeldBudgetRevision(tx:Prisma.TransactionClient,companyId:string,projectId:string,pin:BudgetRevision){
 const row=await tx.budgetRevision.findFirst({where:{companyId,projectId,approvalInstance:{approvalState:'APPROVED'}},
   orderBy:{revisionNo:'desc'},include:{submittedBy:{select:{companyId:true}},lines:true,approvalInstance:{include:{
     workflow:{select:{companyId:true,entityType:true}},actions:{include:{actionByUser:{select:{companyId:true}},
       approvalStep:{select:{approvalWorkflowId:true,stepNo:true}}}},
   }}}});
 const a=row?.approvalInstance;
 if(!row||!a||row.id!==pin.id||row.revisionNo!==pin.revisionNo||row.currencyCode!=='THB'||
   row.approvalInstanceId!==pin.approvalInstanceId||a.id!==row.approvalInstanceId||a.companyId!==companyId||
   a.entityType!=='BUDGET_REVISION'||a.entityId!==row.id||a.workflow.companyId!==companyId||
   a.workflow.entityType!=='BUDGET_REVISION'||a.approvalState!=='APPROVED'||!a.completedAt||
   !row.submittedAt||!row.submittedByUserId||row.submittedBy?.companyId!==companyId||
   row.lines.length!==pin.lines.length)return hold();
 const pinned=new Map(pin.lines.map(l=>[l.id,l]));
 if(pinned.size!==row.lines.length||row.lines.some(l=>{
   const p=pinned.get(l.id);return !p||p.wbsId!==l.wbsId||p.costCodeId!==l.costCodeId||!l.amount.eq(p.amount);
 }))return hold();
 const actions=a.actions;
 if(!actions.length||actions.some(d=>d.action!=='APPROVE'||d.actionByUserId===row.submittedByUserId||
    d.actionByUser.companyId!==companyId||d.approvalStep.approvalWorkflowId!==a.approvalWorkflowId||
    d.approvalStep.stepNo>a.currentStepNo||d.actionAt>a.completedAt!))return hold();
 const audits=await tx.auditLog.findMany({where:{companyId,entityType:'BUDGET_REVISION',entityId:row.id,
   action:{in:['SUBMIT','APPROVAL_APPROVE']}},select:{action:true,actorUserId:true,actorUser:{select:{companyId:true}},newValues:true}});
 const submitted=audits.filter(d=>d.action==='SUBMIT');
 const finalized=audits.filter(d=>d.action==='APPROVAL_APPROVE'&&object(d.newValues).approvalState==='APPROVED');
 if(submitted.length!==1||finalized.length!==1)return hold();
 const s=submitted[0]!,f=finalized[0]!,sv=object(s.newValues),fv=object(f.newValues);
 if(s.actorUserId!==row.submittedByUserId||s.actorUser.companyId!==companyId||sv.projectId!==projectId||
   sv.revisionNo!==row.revisionNo||sv.approvalInstanceId!==a.id||sv.lineCount!==row.lines.length||
   f.actorUser.companyId!==companyId||fv.approvalInstanceId!==a.id||
   !actions.some(d=>d.actionByUserId===f.actorUserId&&d.approvalStep.stepNo===a.currentStepNo))return hold();
}
