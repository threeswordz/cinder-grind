import { Prisma } from '@prisma/client';
import type { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import type { PrismaService } from '../prisma/prisma.service';
import type { ProjectAccessService } from '../projects/project-access.service';
import { approvedInvoicePaymentWhere, supplierPaymentEvidence, clientReceiptEvidence } from '../finance/supplier-payment-evidence';
import { receivableBasis } from '../finance/client-billing-receivable-contract';
import { verifiedBillingConfirmationIds } from '../finance/client-billing-selected-confirmation';
import { previewSyntheticSettlementDraft, verifySyntheticSettlementDraftReview } from './settlement-draft-preview';

type Mapping=Parameters<typeof previewSyntheticSettlementDraft>[4];
type Allocation=Parameters<typeof previewSyntheticSettlementDraft>[1][number];
type Invoice=Parameters<typeof previewSyntheticSettlementDraft>[3][number];
type Fixture=Readonly<{companyId:string;projectId:string;paymentId:string;mapping:Mapping}>;
const hold=():never=>{throw Error('SYNTHETIC_SETTLEMENT_DRAFT_HOLD');};
const paymentFields={id:true,companyId:true,projectId:true,currencyCode:true,paymentDirection:true,state:true,cancelledAt:true,amount:true,paymentNumber:true,supplierId:true,customerId:true,subcontractorId:true} as const satisfies Prisma.PaymentSelect;
const selectedConfirmation={id:true,companyId:true,projectId:true,clientInvoiceId:true,confirmedByUserId:true,snapshotHash:true} as const;
const approvedTotal=(rows:readonly {allocatedAmount:Prisma.Decimal}[])=>{
 if(rows.length>1000)return hold();
 return rows.reduce((n,r)=>n.plus(r.allocatedAmount),new Prisma.Decimal(0));
};
/** Disposable composition only, never registered with runtime DI or a route.
 * Fixture allowlist plus current fenced permissions; no write or bank proof. */
export async function readSyntheticSettlementDraft(prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,fixture:Fixture){
 if(process.env.NODE_ENV!=='test'||request.companyId!==fixture.companyId||fixture.mapping.companyId!==fixture.companyId||fixture.mapping.fixtureOnly!==true)return hold();
 const {companyId,projectId,paymentId}=fixture;
 const mapping=Object.freeze({...fixture.mapping});
 return withXpAuthorityRead(prisma,request,async({tx,auth})=>{
  const permission=mapping.direction==='OUTBOUND'?'finance.ap.view':'finance.ar.view';
  if(!auth.permissions.includes('finance.payment.view')||!auth.permissions.includes(permission))return hold();
  await access.assertAccess(auth,projectId,tx);
  const company=await tx.company.findFirst({where:{id:companyId,isActive:true,baseCurrencyCode:'THB'},select:{id:true}});
  if(!company)return hold();
  const payment=await tx.payment.findFirst({where:{id:paymentId,companyId,projectId},select:{...paymentFields,approvalInstanceId:true,createdByUserId:true,approvedByUserId:true,approvedAt:true,decidedAt:true,
    approvalInstance:{select:{id:true,companyId:true,entityType:true,entityId:true,approvalWorkflowId:true,approvalState:true,currentStepNo:true,completedAt:true}},
    supplierAllocations:{take:1001,select:{id:true,paymentId:true,supplierInvoiceId:true,allocatedAmount:true}},
    clientAllocations:{take:1001,select:{id:true,paymentId:true,clientInvoiceId:true,allocatedAmount:true}},
    subcontractAllocations:{take:1,select:{id:true}}}});
  if(!payment||payment.state!=='APPROVED'||payment.cancelledAt!==null||payment.currencyCode!=='THB'||payment.paymentDirection!==mapping.direction||!payment.approvedByUserId||payment.approvedByUserId===payment.createdByUserId||!payment.approvedAt||!payment.decidedAt||payment.approvedAt.getTime()!==payment.decidedAt.getTime()||payment.subcontractorId!==null||payment.subcontractAllocations.length)return hold();
  const approval=payment.approvalInstance;
  if(!approval||approval.id!==payment.approvalInstanceId||approval.companyId!==companyId||approval.entityType!=='PAYMENT'||approval.entityId!==paymentId||approval.approvalState!=='APPROVED'||!approval.completedAt)return hold();
  const actions=await tx.approvalAction.findMany({where:{approvalInstanceId:approval.id,approvalStep:{approvalWorkflowId:approval.approvalWorkflowId,stepNo:approval.currentStepNo},action:'APPROVE',actionByUserId:payment.approvedByUserId,paymentDecisionOrder:{not:null}},take:2,select:{id:true,actionAt:true,actionByUser:{select:{id:true,companyId:true}}}});
  if(actions.length!==1||actions[0]?.actionAt.getTime()!==payment.approvedAt.getTime()||actions[0]?.actionByUser.id!==payment.approvedByUserId||actions[0]?.actionByUser.companyId!==companyId)return hold();
  const direction=mapping.direction,kind=direction==='OUTBOUND'?'AP':'AR';
  const counterpartyId=kind==='AP'?payment.supplierId:payment.customerId;
  if(!counterpartyId||(kind==='AP'?payment.customerId!==null||payment.clientAllocations.length:payment.supplierId!==null||payment.supplierAllocations.length))return hold();
  const scope={companyId,projectId,counterpartyId,currencyCode:'THB'};
  const byPayment:Allocation[]=kind==='AP'?payment.supplierAllocations.map(a=>({...scope,kind,id:a.id,paymentId:a.paymentId,invoiceId:a.supplierInvoiceId,amount:a.allocatedAmount.toFixed()})):payment.clientAllocations.map(a=>({...scope,kind,id:a.id,paymentId:a.paymentId,invoiceId:a.clientInvoiceId,amount:a.allocatedAmount.toFixed()}));
  if(!byPayment.length||byPayment.length>1000)return hold();
  const ids=[...new Set(byPayment.map(a=>a.invoiceId))].sort(),invoices:Invoice[]=[],byInvoice:Allocation[]=[];
  for(const id of ids){
   if(kind==='AP'){
    const i=await tx.supplierInvoice.findFirst({where:{id,companyId,projectId,supplierId:counterpartyId,state:'APPROVED',currencyCode:'THB'},select:{id:true,companyId:true,projectId:true,supplierId:true,state:true,currencyCode:true,totalAmount:true,paymentAllocations:{where:approvedInvoicePaymentWhere,take:1001,select:{allocatedAmount:true}}}});
    if(!i)return hold();
    const allowed=await tx.$queryRaw<{allowed:boolean}[]>`SELECT public.xp_finance_invoice_legacy_allowed(${id}::uuid,${companyId}::uuid,${projectId}::uuid,${counterpartyId}::uuid) AS allowed`;
    if(allowed.length!==1||allowed[0]?.allowed!==true)return hold();
    const rows=await tx.supplierPaymentAllocation.findMany({where:{supplierInvoiceId:id},take:1001,select:{id:true,paymentId:true,supplierInvoiceId:true,allocatedAmount:true,payment:{select:paymentFields}}});
    const evidence=supplierPaymentEvidence({...i,approvedAllocated:approvedTotal(i.paymentAllocations)},rows);
    invoices.push({...scope,id,kind,basis:'APPROVED',amount:evidence.invoiceAmount,approvedAllocated:evidence.approvedAllocated});
    for(const a of rows){if(a.paymentId!==a.payment.id)return hold();if(a.payment.state==='APPROVED')byInvoice.push({...scope,kind,id:a.id,paymentId:a.paymentId,invoiceId:a.supplierInvoiceId,amount:a.allocatedAmount.toFixed()});}
   }else{
    const i=await tx.clientInvoice.findFirst({where:{id,companyId,projectId,customerId:counterpartyId,currencyCode:'THB'},select:{id:true,companyId:true,projectId:true,customerId:true,state:true,currencyCode:true,totalAmount:true,approvalInstanceId:true,
     billingIssuances:{take:2,select:{id:true,companyId:true,projectId:true,clientInvoiceId:true,confirmationId:true,issuedByUserId:true,snapshotHash:true,confirmation:{select:selectedConfirmation}}},
     receiptAllocations:{where:approvedInvoicePaymentWhere,take:1001,select:{allocatedAmount:true}}}});
    if(!i)return hold();
    const verified=i.state==='ISSUED'?await verifiedBillingConfirmationIds(tx,companyId,projectId,[id]):new Set<string>();
    const audits=i.state==='ISSUED'?await tx.auditLog.findMany({where:{companyId,entityType:'CLIENT_INVOICE',entityId:id,action:'BILLING_ISSUED'},take:2,select:{companyId:true,entityType:true,entityId:true,action:true,actorUserId:true,newValues:true}}):[];
    const basis=receivableBasis({...i,billingConfirmationVerified:verified.has(id),billingIssuanceAudits:audits});
    if(basis!=='LEGACY_APPROVED'&&basis!=='CONFIRMED_ISSUED')return hold();
    const rows=await tx.clientReceiptAllocation.findMany({where:{clientInvoiceId:id},take:1001,select:{id:true,paymentId:true,clientInvoiceId:true,allocatedAmount:true,payment:{select:paymentFields}}});
    const evidence=clientReceiptEvidence({...i,approvedAllocated:approvedTotal(i.receiptAllocations)},rows);
    invoices.push({...scope,id,kind,basis,amount:evidence.invoiceAmount,approvedAllocated:evidence.approvedAllocated});
    for(const a of rows){if(a.paymentId!==a.payment.id)return hold();if(a.payment.state==='APPROVED')byInvoice.push({...scope,kind,id:a.id,paymentId:a.paymentId,invoiceId:a.clientInvoiceId,amount:a.allocatedAmount.toFixed()});}
   }
   if(byInvoice.length>10000)return hold();
  }
  return previewSyntheticSettlementDraft({...scope,id:paymentId,direction,state:payment.state,cancelledAt:payment.cancelledAt,amount:payment.amount.toFixed(),approvalId:approval.id,makerId:payment.createdByUserId,checkerId:payment.approvedByUserId},byPayment,byInvoice,invoices,mapping);
 });
}

/** Re-resolve current persisted sources and authorization; never accept a
 * caller-supplied preview as proof. Disposable test-only review, no posting. */
export async function verifyCurrentSyntheticSettlementDraft(prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,fixture:Fixture,expectedReviewPin:string){
 const current=await readSyntheticSettlementDraft(prisma,access,request,fixture);
 return verifySyntheticSettlementDraftReview(expectedReviewPin,current);
}
