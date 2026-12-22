import type {Prisma} from '@prisma/client';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {AuditService} from '../audit/audit.service';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {readCanonicalPaymentSettlementSource} from './settlement-draft-reader';
import {reconcileCanonicalPaymentSettlement} from './settlement-draft-preview';
import {thbSatang} from './ledger-contract';
import {
  OPERATIONAL_GL_POST,OPERATIONAL_GL_PREVIEW,PAYMENT_POSTING_SOURCE,OperationalGlPolicyRegistry,
  paymentPolicyDigest,paymentPolicyEvidenceReference,pinPaymentPostingSelection,operationalPostingReviewPin,
  type PaymentPostingSelection,
} from './operational-gl-policy';

const hold=():never=>{throw Error('OPERATIONAL_GL_POSTING_HOLD');};
const stale=():never=>{throw Error('OPERATIONAL_GL_REVIEW_CHANGED');};
const validPin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const sameReceipt=(value:unknown,expected:Record<string,string>)=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===Object.keys(expected).length&&Object.entries(expected).every(([k,v])=>Object.hasOwn(value,k)&&(value as Record<string,unknown>)[k]===v);

/** Operational payment-event engine. Explicit trusted composition required.
 * Intentionally not mounted in a Nest module/controller and no grants or rules
 * installed. Activation also requires governed database writer admission.
 * The source Payment is already maker/checker approved; its maker cannot post.
 * Approval is NOT bank clearance. No automatic posting, invoice accrual,
 * reversal, cancellation settlement, opening balance or tax policy here.
 */
export class OperationalGlPostingService {
  constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService,
    private readonly audit:AuditService,private readonly policies:OperationalGlPolicyRegistry){}

  private async resolve(tx:Prisma.TransactionClient,auth:AuthenticatedUserContext,selection:PaymentPostingSelection,posting:boolean){
    const {companyId,projectId,paymentId}=selection;
    if(auth.companyId!==companyId||!auth.permissions.includes(OPERATIONAL_GL_PREVIEW)||(posting&&!auth.permissions.includes(OPERATIONAL_GL_POST)))return hold();
    const project=await tx.project.findFirst({where:{id:projectId,companyId,isActive:true},select:{id:true}});
    if(!project)return hold();
    const source=await readCanonicalPaymentSettlementSource(tx,auth,this.access,selection);
    if(posting&&auth.userId===source.payment.makerId)return hold();
    const canonical=reconcileCanonicalPaymentSettlement(source.payment,source.byPayment,source.byInvoice,source.invoices);
    const rule=this.policies.resolve(selection,source.paymentDate,new Date());
    const ruleDigest=paymentPolicyDigest(rule);
    const revision=await tx.glRuleRevision.findFirst({where:{id:rule.revisionId,companyId},select:{ruleCode:true,version:true,sourceType:true,evidenceReference:true,syntheticMapping:true}});
    if(!revision||revision.ruleCode!==rule.ruleCode||revision.version!==rule.version||revision.sourceType!==PAYMENT_POSTING_SOURCE||
      revision.evidenceReference!==paymentPolicyEvidenceReference(rule)||revision.syntheticMapping!==null)return hold();
    // Distinct, same-Company historic preparer and approver identities.
    if(await tx.user.count({where:{companyId,id:{in:[rule.preparedByUserId,rule.approvedByUserId]}}})!==2)return hold();
    if(await tx.glAccount.count({where:{companyId,isActive:true,id:{in:[rule.debitAccountId,rule.creditAccountId]}}})!==2)return hold();
    const date=new Date(source.paymentDate+'T00:00:00.000Z');
    const periods=await tx.glPeriod.findMany({where:{companyId,startDate:{lte:date},endDate:{gte:date}},take:2,select:{id:true,closedAt:true}});
    const period=periods[0];
    if(periods.length!==1||!period)return hold();
    const sourceEventKey='OPERATIONAL_PAYMENT:'+paymentId;
    const reviewPin=operationalPostingReviewPin(rule,selection,period.id,source.paymentDate,[canonical.sourceHeader,canonical.sourceInvoices,canonical.sourceAllocations,canonical.pins]);
    const lines=[{accountId:rule.debitAccountId,projectId,side:'DEBIT' as const,amount:canonical.total},
      {accountId:rule.creditAccountId,projectId,side:'CREDIT' as const,amount:canonical.total}];
    const preview={companyId,projectId,paymentId,direction:selection.direction,sourceEventKey,sourceType:PAYMENT_POSTING_SOURCE,
      periodId:period.id,postingDate:source.paymentDate,ruleRevisionId:rule.revisionId,ruleDigest,reviewPin,
      currencyCode:'THB' as const,totalDebit:canonical.total,totalCredit:canonical.total,lines,
      allocationPins:canonical.pins,invoiceBalances:canonical.invoiceBalances,bankSettlementVerified:false as const};
    return {preview,period,date};
  }

  async preview(auth:AuthenticatedUserContext,raw:PaymentPostingSelection){
    const selection=pinPaymentPostingSelection(raw);
    return withXpAuthorityRead(this.prisma,auth,async({tx,auth:effective})=>{
      const {preview,period}=await this.resolve(tx,effective,selection,false);
      if(period.closedAt||await tx.glJournal.findUnique({where:{companyId_sourceEventKey:{companyId:selection.companyId,sourceEventKey:preview.sourceEventKey}},select:{id:true}}))return hold();
      return {...preview,state:'READY_FOR_REVIEW' as const,journalPosted:false as const};
    });
  }

  async post(auth:AuthenticatedUserContext,raw:PaymentPostingSelection,expectedReviewPin:string){
    const selection=pinPaymentPostingSelection(raw);
    if(!validPin(expectedReviewPin))return stale();
    return withXpAuthorityRead(this.prisma,auth,async({tx,auth:effective})=>{
      const {preview:p,period,date}=await this.resolve(tx,effective,selection,true);
      if(expectedReviewPin!==p.reviewPin)return stale();
      const receipt={sourceEventKey:p.sourceEventKey,ruleRevisionId:p.ruleRevisionId,
        ruleDigest:p.ruleDigest,reviewPin:p.reviewPin,periodId:p.periodId,postingDate:p.postingDate,paymentId:p.paymentId};
      const existing=await tx.glJournal.findUnique({where:{companyId_sourceEventKey:{companyId:p.companyId,sourceEventKey:p.sourceEventKey}},include:{lines:{orderBy:{lineNo:'asc'}}}});
      if(existing){
        // Exact replay only; changed source evidence/rules/actor never posts a
        // second economic event, even if the original period has since closed.
        if(!existing.sealedAt||existing.actorUserId!==effective.userId||existing.periodId!==p.periodId||
          existing.ruleRevisionId!==p.ruleRevisionId||existing.sourceType!==p.sourceType||existing.postingDate.getTime()!==date.getTime()||
          existing.currencyCode!==p.currencyCode||existing.reversesJournalId!==null||existing.draftRevisionId!==null||
          existing.lines.length!==p.lines.length||existing.lines.some((line,i)=>{
            const plan=p.lines[i]!;
            return line.lineNo!==i+1||line.companyId!==p.companyId||line.accountId!==plan.accountId||line.projectId!==plan.projectId||line.side!==plan.side||line.amountSatang!==thbSatang(plan.amount);
          }))return stale();
        const audits=await tx.auditLog.findMany({where:{companyId:p.companyId,entityType:'GL_OPERATIONAL_JOURNAL',entityId:existing.id,action:'POST'},take:2,select:{actorUserId:true,newValues:true}});
        if(audits.length!==1||audits[0]?.actorUserId!==effective.userId||!sameReceipt(audits[0]?.newValues,receipt))return stale();
        return {journalId:existing.id,state:'REPLAYED' as const,...receipt,bankSettlementVerified:false as const};
      }
      if(period.closedAt)return hold();
      const journal=await tx.glJournal.create({data:{companyId:p.companyId,periodId:p.periodId,ruleRevisionId:p.ruleRevisionId,
        sourceEventKey:p.sourceEventKey,sourceType:p.sourceType,currencyCode:p.currencyCode,postingDate:date,actorUserId:effective.userId}});
      await tx.glJournalLine.createMany({data:p.lines.map((line,i)=>({companyId:p.companyId,journalId:journal.id,lineNo:i+1,
        accountId:line.accountId,projectId:line.projectId,side:line.side,amountSatang:thbSatang(line.amount)}))});
      await tx.glJournal.update({where:{id:journal.id},data:{sealedAt:new Date()}});
      await this.audit.record({auth:effective,entityType:'GL_OPERATIONAL_JOURNAL',entityId:journal.id,action:'POST',newValues:receipt},tx);
      return {journalId:journal.id,state:'POSTED' as const,...receipt,bankSettlementVerified:false as const};
    });
  }
}
