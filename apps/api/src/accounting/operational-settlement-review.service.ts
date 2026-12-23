import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {OPERATIONAL_CLOSE_REVIEW} from './operational-close-review';
import {readOperationalPaymentHandoffInSnapshot} from './operational-payment-handoff.service';
import {readCanonicalPaymentSettlementSource} from './settlement-draft-reader';
import {buildSettlementReview,MAX_SETTLEMENT_PAYMENTS,settlementCommand,settlementHold,type AllocationSource} from './operational-settlement-review';

export class OperationalSettlementReviewService{
 constructor(private readonly prisma:PrismaService,private readonly access:ProjectAccessService){}
 async review(auth:AuthenticatedUserContext,raw:unknown){
  const cmd=settlementCommand(raw);
  if(cmd.companyId!==auth.companyId)return settlementHold();
  return withXpAuthorityRead(this.prisma,auth,async context=>{
   const {tx,auth:a}=context;
   if(![OPERATIONAL_CLOSE_REVIEW,'projects.access_all','finance.supplier_invoice.view','finance.client_invoice.view'].every(p=>a.permissions.includes(p)))return settlementHold();
   const handoff=await readOperationalPaymentHandoffInSnapshot(context,this.access,cmd.projectId,cmd.periodId);
   if(handoff.snapshotPin!==cmd.expectedHandoffPin)throw Error('OPERATIONAL_SETTLEMENT_REVIEW_CHANGED');
   if(handoff.rows.length>MAX_SETTLEMENT_PAYMENTS)return settlementHold();
   const census=await tx.payment.findMany({where:{companyId:a.companyId,projectId:cmd.projectId,state:'APPROVED',
    paymentDate:{gte:new Date(handoff.scope.from),lte:new Date(handoff.scope.through)}},take:MAX_SETTLEMENT_PAYMENTS+1,
    select:{id:true,_count:{select:{supplierAllocations:true,clientAllocations:true,subcontractAllocations:true}}}});
   const byId=new Map(census.map(p=>[p.id,p._count]));
   if(byId.size!==census.length||census.length!==handoff.rows.length)return settlementHold();
   const sources:AllocationSource[]=[];let proofRows=0;
   for(const row of handoff.rows){
    const count=byId.get(row.paymentId);
    if(!count)return settlementHold();
    if(row.kind==='OTHER'){sources.push({paymentId:row.paymentId,source:null,heldReason:'UNSUPPORTED_PAYMENT_SOURCE'});continue;}
    if(count.supplierAllocations+count.clientAllocations+count.subcontractAllocations===0){sources.push({paymentId:row.paymentId,source:null,heldReason:'NO_AP_AR_ALLOCATIONS'});continue;}
    if(row.kind==='AP'?count.clientAllocations||count.subcontractAllocations:count.supplierAllocations||count.subcontractAllocations)return settlementHold();
    if(row.direction!=='INBOUND'&&row.direction!=='OUTBOUND')return settlementHold();
    const source=await readCanonicalPaymentSettlementSource(tx,a,this.access,{companyId:a.companyId,projectId:cmd.projectId,paymentId:row.paymentId,direction:row.direction});
    if(source.byPayment.length!==(row.kind==='AP'?count.supplierAllocations:count.clientAllocations))return settlementHold();
    proofRows+=source.byInvoice.length;if(proofRows>10000)return settlementHold();
    sources.push({paymentId:row.paymentId,source,heldReason:null});
   }
   return buildSettlementReview(cmd,handoff,sources);
  });
 }
}
