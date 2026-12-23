import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {accountingReadActor,accountingReadTransaction,pinAccountingAuth} from './acc02-canonical-read-adapter';
import {readOperationalStatutorySources} from './acc05-synthetic-tax-source';
import {readOperationalAssetSources} from './acc06-canonical-read-adapter';
import {confirmedPayrollPeriod} from '../hr/hr-payroll-canonical-input';
import {financialHold,financialPin,pinTaxReview,pinAssetReview,pinPayrollReview,reviewTaxEvidence,reviewAssetEvidence,reviewPayrollEvidence,buildPayrollEmploymentCoverage} from './operational-financial-review';

export const OPERATIONAL_PAYROLL_REVIEW='accounting.operational.payroll.review';
const day=(v:Date)=>v.toISOString().slice(0,10);
const entity='HR_PAYROLL_ALLOWANCE_SOURCE';

/** Unmounted Accounting review composition. All source reads occur in one
 * guarded PostgreSQL read-only snapshot. No new runtime grants or HR payload
 * decryption; no journal draft/write, payment, statutory or recognition act. */
export class OperationalFinancialReviewService{
 constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService){}
 async tax(auth:AuthenticatedUserContext,raw:unknown){
  const c=pinTaxReview(raw),a=pinAccountingAuth(auth);
  if(c.companyId!==a.companyId)return financialHold();
  return accountingReadTransaction(this.prisma,async tx=>{
   const sources=await readOperationalStatutorySources(tx,this.access,a,c.projectId,c.rows);
   return reviewTaxEvidence(c,sources);
  });
 }
 async asset(auth:AuthenticatedUserContext,raw:unknown){
  const c=pinAssetReview(raw),a=pinAccountingAuth(auth);
  if(c.companyId!==a.companyId)return financialHold();
  return accountingReadTransaction(this.prisma,async tx=>{
   const snapshots=await readOperationalAssetSources(tx,this.access,a,c.projectId,c.rows.map(r=>r.sourceId));
   const company=await tx.company.findFirst({where:{id:c.companyId,isActive:true,baseCurrencyCode:'THB'},select:{id:true}});
   const date=new Date(c.proposedPostingDate+'T00:00:00.000Z');
   const periods=await tx.glPeriod.findMany({where:{companyId:c.companyId,startDate:{lte:date},endDate:{gte:date}},take:2,
    select:{id:true,companyId:true,startDate:true,endDate:true,closedAt:true}});
   const period=periods[0];
   if(!company||periods.length!==1||!period||period.id!==c.periodId||period.closedAt)return financialHold();
   const accounts=await tx.glAccount.findMany({where:{companyId:c.companyId,id:{in:[...new Set(c.rows.flatMap(r=>[r.debitAccountId,r.creditAccountId]))]}},
    select:{id:true,companyId:true,isActive:true,code:true,accountType:true},orderBy:{id:'asc'}});
   const sources=snapshots.map(s=>({companyId:s.companyId,equipmentId:s.equipmentId,currentVersionId:s.currentVersionId,
    purchaseDate:s.current?.purchaseDate??null,acquisitionValueTHB:s.current?.acquisitionValueTHB??null,sourcePin:financialPin(s)}));
   return reviewAssetEvidence(c,sources,financialPin(period),accounts);
  });
 }
 async payroll(auth:AuthenticatedUserContext,raw:unknown){
  const c=pinPayrollReview(raw),a=pinAccountingAuth(auth);
  if(c.companyId!==a.companyId)return financialHold();
  return accountingReadTransaction(this.prisma,async tx=>{
   const actor=await accountingReadActor(tx,a,OPERATIONAL_PAYROLL_REVIEW);
   // Company-wide aggregate is not a bypass of HR private ACL or Project
   // isolation. No old grants are changed, no employee/ciphertext returned.
   if(!actor.permissions.includes('hr.employment.view')||!this.access.canAccessAll(actor))return financialHold();
   const grant=await tx.hrCompanyAccess.findFirst({where:{companyId:c.companyId,userId:actor.userId,category:'employment',isActive:true},select:{id:true,version:true}});
   const company=await tx.company.findFirst({where:{id:c.companyId,isActive:true,baseCurrencyCode:'THB'},select:{id:true}});
   if(!grant||!company)return financialHold();
   const period=confirmedPayrollPeriod(c.earnedMonth.slice(0,7)+'-16'),scheduledPayDate=period.scheduledPayDate;
   const rows=await tx.hrPayrollAllowanceSource.findMany({where:{companyId:c.companyId,OR:[
    {earnedMonth:new Date(c.earnedMonth+'T00:00:00.000Z')},{scheduledPayDate:new Date(scheduledPayDate+'T00:00:00.000Z')}]},
    orderBy:{id:'asc'},take:1001,select:{id:true,companyId:true,employeeId:true,employmentRevisionId:true,approvalInstanceId:true,makerUserId:true,
     version:true,earnedMonth:true,scheduledPayDate:true,effectiveFrom:true,effectiveThrough:true,createdAt:true,
     employmentRevision:{select:{id:true,companyId:true,version:true,projectId:true,startDate:true,endDate:true,
      employment:{select:{companyId:true,employeeId:true,currentVersion:true}}}},
     approvalInstance:{select:{id:true,companyId:true,entityId:true,entityType:true,approvalWorkflowId:true,approvalState:true,currentStepNo:true,completedAt:true,
      workflow:{select:{id:true,companyId:true,entityType:true}},
      actions:{take:101,orderBy:{id:'asc'},select:{id:true,action:true,actionAt:true,actionByUserId:true,
       actionByUser:{select:{companyId:true}},approvalStep:{select:{approvalWorkflowId:true,stepNo:true,requiredApprovals:true}}}}}}}});
   if(!rows.length||rows.length>1000||new Set(rows.map(r=>r.employeeId)).size!==rows.length)return financialHold();
   let approvedCount=0;
   const pins=[];
   for(const r of rows){
    const h=r.employmentRevision,instance=r.approvalInstance;
    if(r.companyId!==c.companyId||r.employmentRevisionId!==h.id||h.companyId!==c.companyId||h.employment.companyId!==c.companyId||
      h.employment.employeeId!==r.employeeId||day(r.earnedMonth)!==c.earnedMonth||day(r.scheduledPayDate)!==scheduledPayDate||
      instance.id!==r.approvalInstanceId||instance.companyId!==c.companyId||instance.entityType!==entity||instance.entityId!==r.id||
      instance.workflow.id!==instance.approvalWorkflowId||instance.workflow.companyId!==c.companyId||instance.workflow.entityType!==entity||
      instance.actions.length>100)return financialHold();
    if(h.projectId!==null)await this.access.assertAccess(actor,h.projectId,tx);
    if(instance.actions.some(x=>x.actionByUser.companyId!==c.companyId||x.approvalStep.approvalWorkflowId!==instance.approvalWorkflowId))return financialHold();
    const terminal=instance.actions.filter(x=>x.action==='APPROVE'&&x.approvalStep.stepNo===instance.currentStepNo);
    const required=terminal[0]?.approvalStep.requiredApprovals;
    const corroborated=instance.approvalState==='APPROVED'&&instance.completedAt!==null&&
      required===1&&terminal.length===1&&terminal[0]!.actionByUserId!==r.makerUserId&&terminal[0]!.actionAt<=instance.completedAt&&
      !instance.actions.some(x=>x.action==='APPROVE'&&x.actionByUserId===r.makerUserId)&&h.version===h.employment.currentVersion&&
      day(h.startDate)<=c.earnedMonth&&(h.endDate===null||day(h.endDate)>=period.end)&&
      day(r.effectiveFrom)<=c.earnedMonth&&(r.effectiveThrough===null||day(r.effectiveThrough)>=period.end);
    if(corroborated)approvedCount++;
    // Immutable source identity/version binds retained custody. Ciphertext is
    // deliberately not selected; the payload and supplied amounts stay unverified.
    pins.push([r.id,r.version,r.employeeId,r.makerUserId,r.employmentRevisionId,h.version,h.employment.currentVersion,h.projectId,
     day(h.startDate),h.endDate,r.earnedMonth,r.scheduledPayDate,r.effectiveFrom,r.effectiveThrough,r.createdAt,
     instance.id,instance.approvalWorkflowId,instance.approvalState,instance.currentStepNo,instance.completedAt,instance.actions,corroborated]);
   }
   // Independent, bounded current employment header/tip census under the
   // same HR Company ACL and read-only snapshot. Select no encrypted fields.
   const employments=await tx.hrEmployment.findMany({where:{companyId:c.companyId},orderBy:{id:'asc'},take:1001,
    select:{id:true,companyId:true,employeeId:true,currentVersion:true,revisions:{orderBy:{version:'desc'},take:1,
      select:{id:true,companyId:true,employmentId:true,version:true,startDate:true,endDate:true,projectId:true}}}});
   if(employments.length>1000)return financialHold();
   const records=[];
   for(const e of employments){
    const r=e.revisions[0];if(r?.projectId)await this.access.assertAccess(actor,r.projectId,tx);
    records.push({id:e.id,companyId:e.companyId,employeeId:e.employeeId,currentVersion:e.currentVersion,revision:r?{...r,startDate:day(r.startDate),endDate:r.endDate?day(r.endDate):null}:null});
   }
   const coverage=buildPayrollEmploymentCoverage(c.companyId,c.earnedMonth,period.end,records,rows.map(r=>({employeeId:r.employeeId,employmentRevisionId:r.employmentRevisionId})));
   return reviewPayrollEvidence(c,{sourceCount:rows.length,approvedCount,heldCount:rows.length-approvedCount,scheduledPayDate,
    sourcePin:financialPin(['ACC07_ALLOWANCE_APPROVAL_CUSTODY_V1',c.companyId,c.earnedMonth,pins])},coverage);
  });
 }
}
