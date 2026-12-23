import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {OPERATIONAL_CLOSE_REVIEW} from './operational-close-review';
import {readOperationalPaymentHandoffInSnapshot} from './operational-payment-handoff.service';
import {bankCommand,bankHold,buildBankReview} from './operational-bank-review';
const day=(d:Date)=>d.toISOString().slice(0,10);
export class OperationalBankReviewService{
 constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService){}
 async review(auth:AuthenticatedUserContext,raw:unknown){
  const cmd=bankCommand(raw);
  if(cmd.companyId!==auth.companyId)return bankHold();
  return withXpAuthorityRead(this.prisma,auth,async context=>{
   const {tx,auth:a}=context;
   if(![OPERATIONAL_CLOSE_REVIEW,'projects.access_all','finance.supplier_invoice.view','finance.client_invoice.view'].every(p=>a.permissions.includes(p)))return bankHold();
   const handoff=await readOperationalPaymentHandoffInSnapshot(context,this.access,cmd.projectId,cmd.periodId);
   if(handoff.snapshotPin!==cmd.expectedHandoffPin)throw Error('OPERATIONAL_BANK_REVIEW_CHANGED');
   const rows=await tx.payment.findMany({where:{companyId:a.companyId,projectId:cmd.projectId,state:'APPROVED',
    paymentDate:{gte:new Date(handoff.scope.from),lte:new Date(handoff.scope.through)}},orderBy:{id:'asc'},take:1001,
    select:{id:true,paymentDate:true,paymentDirection:true,amount:true,reference:true,paymentMethod:true,updatedAt:true,cancelledAt:true,approvedAt:true,approvedByUserId:true,createdByUserId:true}});
   if(rows.length>1000)return bankHold();
   const sources=rows.map(p=>{
    if(p.cancelledAt||!p.approvedAt||!p.approvedByUserId||p.approvedByUserId===p.createdByUserId)return bankHold();
    return {id:p.id,date:day(p.paymentDate),direction:p.paymentDirection,amount:p.amount.toFixed(2),reference:p.reference,method:p.paymentMethod,updatedAt:p.updatedAt.toISOString(),
     approvedAt:p.approvedAt.toISOString(),approvedBy:p.approvedByUserId,createdBy:p.createdByUserId};
   });
   return buildBankReview(cmd,handoff,sources);
  });
 }
}
