import type {Prisma} from '@prisma/client';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {readCanonicalPaymentSettlementSource} from './settlement-draft-reader';
import {reconcileCanonicalPaymentSettlement} from './settlement-draft-preview';
import {satangText,thbSatang} from './ledger-contract';
import {
  OPERATIONAL_GL_POST,OPERATIONAL_GL_PREVIEW,PAYMENT_POSTING_SOURCE,
  paymentPolicyDigest,paymentPolicyEvidenceReference,pinPaymentPostingSelection,operationalPostingReviewPin,pinPaymentPostingBatch,operationalPostingBatchPin,
  type PaymentPostingSelection,
} from './operational-gl-policy';
import {OperationalGlProtectedWriter,pinGlWriterCredentials,type GlWriterCredentials,type GlBatchMember} from './operational-gl-persistence';

const hold=():never=>{throw Error('OPERATIONAL_GL_POSTING_HOLD');};
const stale=():never=>{throw Error('OPERATIONAL_GL_REVIEW_CHANGED');};
const validPin=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const sameReceipt=(value:unknown,expected:Record<string,unknown>)=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===Object.keys(expected).length&&Object.entries(expected).every(([k,v])=>Object.hasOwn(value,k)&&(value as Record<string,unknown>)[k]===v);

/** Operational payment-event engine. Explicit trusted composition required.
 * Intentionally not mounted in a Nest module/controller and no grants or rules
 * installed. Activation also requires governed database writer admission.
 * The source Payment is already maker/checker approved; its maker cannot post.
 * Approval is NOT bank clearance. No automatic posting, invoice accrual,
 * reversal, cancellation settlement, opening balance or tax policy here.
 */
export class OperationalGlPostingService {
  constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService,
    private readonly writer:OperationalGlProtectedWriter=new OperationalGlProtectedWriter()){}

  private async resolve(tx:Prisma.TransactionClient,auth:AuthenticatedUserContext,selection:PaymentPostingSelection,posting:boolean,credentials:GlWriterCredentials){
    const {companyId,projectId,paymentId}=selection;
    if(auth.companyId!==companyId||!auth.permissions.includes(OPERATIONAL_GL_PREVIEW)||(posting&&!auth.permissions.includes(OPERATIONAL_GL_POST)))return hold();
    const project=await tx.project.findFirst({where:{id:projectId,companyId,isActive:true},select:{id:true}});
    if(!project)return hold();
    const source=await readCanonicalPaymentSettlementSource(tx,auth,this.access,selection);
    if(posting&&auth.userId===source.payment.makerId)return hold();
    const canonical=reconcileCanonicalPaymentSettlement(source.payment,source.byPayment,source.byInvoice,source.invoices);
    const persisted=await this.writer.plan(tx,auth,credentials,selection);
    const rule=persisted.policy;
    if(persisted.postingDate!==source.paymentDate||persisted.makerId!==source.payment.makerId||thbSatang(persisted.amount)!==thbSatang(canonical.total))return hold();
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
    if(periods.length!==1||!period||period.id!==persisted.periodId)return hold();
    const sourceEventKey='OPERATIONAL_PAYMENT:'+paymentId;
    const reviewPin=operationalPostingReviewPin(rule,selection,period.id,source.paymentDate,[canonical.sourceHeader,canonical.sourceInvoices,canonical.sourceAllocations,canonical.pins,persisted.sourcePin]);
    const lines=[{accountId:rule.debitAccountId,projectId,side:'DEBIT' as const,amount:canonical.total},
      {accountId:rule.creditAccountId,projectId,side:'CREDIT' as const,amount:canonical.total}];
    const preview={companyId,projectId,paymentId,direction:selection.direction,sourceEventKey,sourceType:PAYMENT_POSTING_SOURCE,
      periodId:period.id,postingDate:source.paymentDate,ruleRevisionId:rule.revisionId,ruleDigest,reviewPin,
      currencyCode:'THB' as const,totalDebit:canonical.total,totalCredit:canonical.total,lines,
      allocationPins:canonical.pins,invoiceBalances:canonical.invoiceBalances,bankSettlementVerified:false as const};
    return {preview,period,date,selection,sourcePin:persisted.sourcePin};
  }

  async preview(auth:AuthenticatedUserContext,raw:PaymentPostingSelection,rawCredentials:GlWriterCredentials){
    const credentials=pinGlWriterCredentials(rawCredentials);
    const selection=pinPaymentPostingSelection(raw);
    return withXpAuthorityRead(this.prisma,auth,async({tx,auth:effective})=>{
      const {preview,period}=await this.resolve(tx,effective,selection,false,credentials);
      if(period.closedAt||await tx.glJournal.findUnique({where:{companyId_sourceEventKey:{companyId:selection.companyId,sourceEventKey:preview.sourceEventKey}},select:{id:true}}))return hold();
      return {...preview,state:'READY_FOR_REVIEW' as const,journalPosted:false as const};
    });
  }

  private async append(tx:Prisma.TransactionClient,effective:AuthenticatedUserContext,resolved:Awaited<ReturnType<OperationalGlPostingService['resolve']>>,credentials:GlWriterCredentials,batchReviewPin?:string,batchMembers?:readonly GlBatchMember[]){
      const {preview:p,period,date}=resolved;
      const receipt={sourceEventKey:p.sourceEventKey,ruleRevisionId:p.ruleRevisionId,
        ruleDigest:p.ruleDigest,reviewPin:p.reviewPin,periodId:p.periodId,postingDate:p.postingDate,paymentId:p.paymentId,...(batchReviewPin===undefined?{}:{batchReviewPin})};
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
      const journalId=await this.writer.append(tx,effective,credentials,resolved.selection,resolved.sourcePin,p.reviewPin,batchReviewPin,batchMembers);
      return {journalId,state:'POSTED' as const,...receipt,bankSettlementVerified:false as const};
  }

  async post(auth:AuthenticatedUserContext,raw:PaymentPostingSelection,expectedReviewPin:string,rawCredentials:GlWriterCredentials){
    const credentials=pinGlWriterCredentials(rawCredentials);
    const selection=pinPaymentPostingSelection(raw);
    if(!validPin(expectedReviewPin))return stale();
    return withXpAuthorityRead(this.prisma,auth,async({tx,auth:effective})=>{
      const resolved=await this.resolve(tx,effective,selection,true,credentials);
      if(expectedReviewPin!==resolved.preview.reviewPin)return stale();
      return this.append(tx,effective,resolved,credentials);
    });
  }

  private async resolveBatch(tx:Prisma.TransactionClient,auth:AuthenticatedUserContext,selections:readonly PaymentPostingSelection[],posting:boolean,credentials:GlWriterCredentials){
    const entries=[];
    for(const selection of selections)entries.push({selection,resolved:await this.resolve(tx,auth,selection,posting,credentials)});
    const batchReviewPin=operationalPostingBatchPin(entries.map(({selection,resolved:r})=>({selection,reviewPin:r.preview.reviewPin,periodId:r.preview.periodId})));
    const total=satangText(entries.reduce((sum,{resolved:r})=>sum+thbSatang(r.preview.totalDebit),0n));
    const first=entries[0]!.resolved.preview;
    const existing=await tx.glJournal.count({where:{companyId:first.companyId,sourceEventKey:{in:entries.map(({resolved:r})=>r.preview.sourceEventKey)}}});
    return {entries,batchReviewPin,total,companyId:first.companyId,projectId:first.projectId,periodId:first.periodId,existing};
  }

  async previewBatch(auth:AuthenticatedUserContext,raw:readonly PaymentPostingSelection[],rawCredentials:GlWriterCredentials){
    const credentials=pinGlWriterCredentials(rawCredentials);
    const selections=pinPaymentPostingBatch(raw);
    return withXpAuthorityRead(this.prisma,auth,async({tx,auth:effective})=>{
      const batch=await this.resolveBatch(tx,effective,selections,false,credentials);
      if(batch.existing!==0||batch.entries.some(({resolved:r})=>r.period.closedAt))return hold();
      return {state:'BATCH_READY_FOR_REVIEW' as const,companyId:batch.companyId,projectId:batch.projectId,periodId:batch.periodId,
        batchReviewPin:batch.batchReviewPin,totalDebit:batch.total,totalCredit:batch.total,currencyCode:'THB' as const,
        payments:batch.entries.map(({resolved:r})=>r.preview),journalPosted:false as const,bankSettlementVerified:false as const};
    });
  }

  /** All reviewed events append or replay in one authority/DB transaction.
   * A mixture of existing and new events is never treated as an exact retry.
   * The journal audit receipt binds each member to this complete command. */
  async postBatch(auth:AuthenticatedUserContext,raw:readonly PaymentPostingSelection[],expectedBatchReviewPin:string,rawCredentials:GlWriterCredentials){
    const credentials=pinGlWriterCredentials(rawCredentials);
    const selections=pinPaymentPostingBatch(raw);
    if(!validPin(expectedBatchReviewPin))return stale();
    return withXpAuthorityRead(this.prisma,auth,async({tx,auth:effective})=>{
      const batch=await this.resolveBatch(tx,effective,selections,true,credentials);
      if(expectedBatchReviewPin!==batch.batchReviewPin||(batch.existing!==0&&batch.existing!==selections.length))return stale();
      if(batch.existing===0&&batch.entries.some(({resolved:r})=>r.period.closedAt))return hold();
      const members=batch.entries.map(({selection,resolved:r})=>({paymentId:selection.paymentId,direction:selection.direction,reviewPin:r.preview.reviewPin}));
      const payments=[];
      for(const {resolved} of batch.entries)payments.push(await this.append(tx,effective,resolved,credentials,batch.batchReviewPin,members));
      if(payments.some(p=>p.state!==(batch.existing===0?'POSTED':'REPLAYED')))return stale();
      return {state:batch.existing===0?'BATCH_POSTED' as const:'BATCH_REPLAYED' as const,companyId:batch.companyId,projectId:batch.projectId,
        periodId:batch.periodId,batchReviewPin:batch.batchReviewPin,totalDebit:batch.total,totalCredit:batch.total,currencyCode:'THB' as const,payments,bankSettlementVerified:false as const};
    });
  }
}
