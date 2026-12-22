import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead,type XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';
import {PAYMENT_POSTING_SOURCE,postingUuid} from './operational-gl-policy';
import {satangText,type Side} from './ledger-contract';
import {buildOperationalPaymentHandoff} from './operational-payment-handoff';

export const OPERATIONAL_PAYMENT_HANDOFF_VIEW='accounting.operational.handoff.view';
const hold=():never=>{throw Error('OPERATIONAL_PAYMENT_HANDOFF_HOLD');};
const day=(value:Date)=>value.toISOString().slice(0,10);
const permission=[OPERATIONAL_PAYMENT_HANDOFF_VIEW,'finance.payment.view','finance.ap.view','finance.ar.view'];

/** Shared read, only inside an existing live-authority snapshot. */
export async function readOperationalPaymentHandoffInSnapshot({tx,auth:a}:XpAuthorityReadTransaction,access:ProjectAccessService,projectId:string,periodId:string){
      if(!postingUuid(projectId)||!postingUuid(periodId))return hold();
      if(!permission.every(p=>a.permissions.includes(p)))return hold();
      await access.assertAccess(a,projectId,tx);
      const project=await tx.project.findFirst({where:{id:projectId,companyId:a.companyId,isActive:true},select:{id:true}});
      const period=await tx.glPeriod.findFirst({where:{id:periodId,companyId:a.companyId}});
      if(!project||!period)return hold();
      const overlapping=await tx.glPeriod.count({where:{companyId:a.companyId,startDate:{lte:period.endDate},endDate:{gte:period.startDate}}});
      if(overlapping!==1)return hold();
      const payments=await tx.payment.findMany({where:{companyId:a.companyId,projectId,state:'APPROVED',
        paymentDate:{gte:period.startDate,lte:period.endDate}},take:1001,
        select:{id:true,companyId:true,projectId:true,paymentDate:true,paymentDirection:true,currencyCode:true,amount:true,
          supplierId:true,customerId:true,subcontractorId:true,cancelledAt:true,approvedAt:true,approvedByUserId:true,createdByUserId:true}});
      if(payments.length>1000||payments.some(p=>p.cancelledAt||!p.approvedAt||!p.approvedByUserId||p.approvedByUserId===p.createdByUserId))return hold();
      // Either a scoped line or a scoped approved payment key qualifies for
      // internal inspection. Any mixed/missing scope fails closed; nothing
      // from another Project is returned. Inspect unsealed rows too.
      const postings=await tx.glJournal.findMany({where:{companyId:a.companyId,sourceType:PAYMENT_POSTING_SOURCE,
        OR:[{periodId,lines:{some:{projectId}}},{sourceEventKey:{in:payments.map(p=>'OPERATIONAL_PAYMENT:'+p.id)}}]},
        take:1001,include:{lines:{orderBy:{lineNo:'asc'},take:1001,include:{account:true}}}});
      if(postings.length>1000)return hold();
      const audits=await tx.auditLog.findMany({where:{companyId:a.companyId,entityType:'GL_OPERATIONAL_JOURNAL',
        entityId:{in:postings.map(j=>j.id)},action:'POST'},take:1001,select:{entityId:true,actorUserId:true,newValues:true}});
      if(audits.length!==postings.length)return hold();
      const accounts=new Map<string,typeof postings[number]['lines'][number]['account']>();
      const mapped=postings.map(j=>{
        const matches=audits.filter(x=>x.entityId===j.id);
        const receipt=matches[0]?.newValues as Record<string,unknown>|null;
        if(matches.length!==1||matches[0]?.actorUserId!==j.actorUserId||!receipt||receipt.sourceEventKey!==j.sourceEventKey||
          receipt.ruleRevisionId!==j.ruleRevisionId||receipt.periodId!==j.periodId||receipt.postingDate!==day(j.postingDate)||
          receipt.paymentId!==(j.sourceEventKey.slice('OPERATIONAL_PAYMENT:'.length))||typeof receipt.reviewPin!=='string'||typeof receipt.ruleDigest!=='string'||!/^[a-f0-9]{64}$/.test(receipt.ruleDigest)||
          (Object.hasOwn(receipt,'batchReviewPin')&&(typeof receipt.batchReviewPin!=='string'||!/^[a-f0-9]{64}$/.test(receipt.batchReviewPin))))return hold();
        const lines=j.lines.map(l=>{
          if(!['DEBIT','CREDIT'].includes(l.side))return hold();
          accounts.set(l.accountId,l.account);
          return {companyId:l.companyId,projectId:l.projectId,lineNo:l.lineNo,accountId:l.accountId,side:l.side as Side,amount:satangText(l.amountSatang)};
        });
        return {id:j.id,companyId:j.companyId,periodId:j.periodId,eventKey:j.sourceEventKey,sourceType:j.sourceType,date:day(j.postingDate),
          currency:j.currencyCode,sealed:!!j.sealedAt,ruleRevisionId:j.ruleRevisionId,lines,receiptPin:receipt.reviewPin,actorUserId:j.actorUserId,
          batchReviewPin:typeof receipt.batchReviewPin==='string'?receipt.batchReviewPin:null};
      });
      return buildOperationalPaymentHandoff({companyId:a.companyId,projectId,periodId,from:day(period.startDate),through:day(period.endDate),locked:!!period.closedAt},
        payments.map(p=>({id:p.id,companyId:p.companyId,projectId:p.projectId,direction:p.paymentDirection,date:day(p.paymentDate),currency:p.currencyCode,amount:p.amount.toFixed(2),
          kind:p.supplierId&&!p.customerId&&!p.subcontractorId?'AP':p.customerId&&!p.supplierId&&!p.subcontractorId?'AR':'OTHER'})),
        mapped,[...accounts.values()]);
}

/** Held Project-scoped handoff; no complete close or bank claim. */
export class OperationalPaymentHandoffService{
  constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService){}
  async prepare(auth:AuthenticatedUserContext,projectId:string,periodId:string){
    if(!postingUuid(projectId)||!postingUuid(periodId))return hold();
    return withXpAuthorityRead(this.prisma,auth,scope=>readOperationalPaymentHandoffInSnapshot(scope,this.access,projectId,periodId));
  }
  /** Re-read all sources in a fresh single authority transaction, then
   * require the reviewed snapshot exactly. No write or bank status changes. */
  async recheck(auth:AuthenticatedUserContext,projectId:string,periodId:string,expectedSnapshotPin:string){
    if(typeof expectedSnapshotPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedSnapshotPin))return hold();
    const report=await this.prepare(auth,projectId,periodId);
    if(report.snapshotPin!==expectedSnapshotPin)throw Error('OPERATIONAL_PAYMENT_HANDOFF_REVIEW_CHANGED');
    return report;
  }
}
