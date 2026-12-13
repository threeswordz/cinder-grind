import { Prisma } from '@prisma/client';
import type { AuthenticatedUserContext } from '../auth/auth.types';
import { withXpAuthorityRead } from '../authorization/xp-authority-transaction';
import type { PrismaService } from '../prisma/prisma.service';
import type { ProjectAccessService } from '../projects/project-access.service';
import { approvedInvoicePaymentWhere, supplierPaymentEvidence, clientReceiptEvidence } from '../finance/supplier-payment-evidence';
import { receivableBasis } from '../finance/client-billing-receivable-contract';
import { verifiedBillingConfirmationIds } from '../finance/client-billing-selected-confirmation';
import { previewSyntheticSettlementDraft, verifySyntheticSettlementDraftReview } from './settlement-draft-preview';

import {
  reconcileSyntheticSettlementJournalDraft,
  reconcileSyntheticSettlementLedgerBoundary,
  type SyntheticSettlementJournalDraft,
} from './settlement-ledger-boundary';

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
async function readSettlementWith<T>(prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,fixture:Fixture,finish:(tx:Prisma.TransactionClient,auth:AuthenticatedUserContext,draft:ReturnType<typeof previewSyntheticSettlementDraft>)=>Promise<T>,requireLedger=false){
 if(process.env.NODE_ENV!=='test'||request.companyId!==fixture.companyId||fixture.mapping.companyId!==fixture.companyId||fixture.mapping.fixtureOnly!==true)return hold();
 const {companyId,projectId,paymentId}=fixture;
 const mapping=Object.freeze({...fixture.mapping});
 return withXpAuthorityRead(prisma,request,async({tx,auth})=>{
  const permission=mapping.direction==='OUTBOUND'?'finance.ap.view':'finance.ar.view';
  if(!auth.permissions.includes('finance.payment.view')||!auth.permissions.includes(permission)||(requireLedger&&!auth.permissions.includes('accounting.synthetic.view')))return hold();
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
  const decision=actions[0];
  if(actions.length!==1||!decision||decision.actionAt.getTime()!==payment.approvedAt.getTime()||decision.actionByUser.id!==payment.approvedByUserId||decision.actionByUser.companyId!==companyId)return hold();
  const direction=mapping.direction,kind=direction==='OUTBOUND'?'AP':'AR';
  const counterpartyId=kind==='AP'?payment.supplierId:payment.customerId;
  if(!counterpartyId||(kind==='AP'?payment.customerId!==null||payment.clientAllocations.length:payment.supplierId!==null||payment.supplierAllocations.length))return hold();
  const scope={companyId,projectId,counterpartyId,currencyCode:'THB'};
  const byPayment:Allocation[]=kind==='AP'?payment.supplierAllocations.map(a=>({...scope,kind,id:a.id,paymentId:a.paymentId,invoiceId:a.supplierInvoiceId,amount:a.allocatedAmount.toFixed()})):payment.clientAllocations.map(a=>({...scope,kind,id:a.id,paymentId:a.paymentId,invoiceId:a.clientInvoiceId,amount:a.allocatedAmount.toFixed()}));
  if(!byPayment.length||byPayment.length>1000)return hold();
  const ids=[...new Set(byPayment.map(a=>a.invoiceId))].sort(),invoices:Invoice[]=[],byInvoice:Allocation[]=[];
  for(const id of ids){
   if(kind==='AP'){
    const i=await tx.supplierInvoice.findFirst({where:{id,companyId,projectId,supplierId:counterpartyId,state:'APPROVED',currencyCode:'THB'},select:{id:true,companyId:true,projectId:true,supplierId:true,state:true,currencyCode:true,totalAmount:true,approvalInstanceId:true,paymentAllocations:{where:approvedInvoicePaymentWhere,take:1001,select:{allocatedAmount:true}}}});
    if(!i)return hold();
    const allowed=await tx.$queryRaw<{allowed:boolean}[]>`SELECT public.xp_finance_invoice_legacy_allowed(${id}::uuid,${companyId}::uuid,${projectId}::uuid,${counterpartyId}::uuid) AS allowed`;
    if(allowed.length!==1||allowed[0]?.allowed!==true)return hold();
    const rows=await tx.supplierPaymentAllocation.findMany({where:{supplierInvoiceId:id},take:1001,select:{id:true,paymentId:true,supplierInvoiceId:true,allocatedAmount:true,payment:{select:paymentFields}}});
    const evidence=supplierPaymentEvidence({...i,approvedAllocated:approvedTotal(i.paymentAllocations)},rows);
    invoices.push({...scope,id,kind,basis:'APPROVED',basisEvidence:{type:'APPROVAL_REFERENCE',approvalInstanceId:i.approvalInstanceId},amount:evidence.invoiceAmount,approvedAllocated:evidence.approvedAllocated});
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
    const issued=i.billingIssuances[0];
    let basisEvidence:Invoice['basisEvidence'];
    if(basis==='CONFIRMED_ISSUED'){
     if(!issued?.confirmation)return hold();
     basisEvidence={type:'CONFIRMED_ISSUED',issuanceId:issued.id,confirmationId:issued.confirmationId,confirmedByUserId:issued.confirmation.confirmedByUserId,issuedByUserId:issued.issuedByUserId,snapshotHash:issued.snapshotHash};
    }else basisEvidence={type:'APPROVAL_REFERENCE',approvalInstanceId:i.approvalInstanceId};
    invoices.push({...scope,id,kind,basis,basisEvidence,amount:evidence.invoiceAmount,approvedAllocated:evidence.approvedAllocated});
    for(const a of rows){if(a.paymentId!==a.payment.id)return hold();if(a.payment.state==='APPROVED')byInvoice.push({...scope,kind,id:a.id,paymentId:a.paymentId,invoiceId:a.clientInvoiceId,amount:a.allocatedAmount.toFixed()});}
   }
   if(byInvoice.length>10000)return hold();
  }
  const draft=previewSyntheticSettlementDraft({...scope,id:paymentId,direction,state:payment.state,cancelledAt:payment.cancelledAt,amount:payment.amount.toFixed(),approvalId:approval.id,approvalActionId:decision.id,approvalWorkflowId:approval.approvalWorkflowId,approvalStepNo:approval.currentStepNo,approvedAt:payment.approvedAt.toISOString(),approvalCompletedAt:approval.completedAt.toISOString(),makerId:payment.createdByUserId,checkerId:payment.approvedByUserId},byPayment,byInvoice,invoices,mapping);
  return finish(tx,auth,draft);
 });
}

export function readSyntheticSettlementDraft(prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,fixture:Fixture){
 return readSettlementWith(prisma,access,request,fixture,async(_tx,_auth,draft)=>draft);
}

type LedgerSelection = Readonly<{ periodId: string; fixturePostingDate: string }>;

/** Read persisted fixture GL rule, period and accounts within the same authority fence. */
function readSettlementLedgerWith<T>(
  prisma: PrismaService,
  access: ProjectAccessService,
  request: AuthenticatedUserContext,
  fixture: Fixture,
  selection: LedgerSelection,
  finish: (
    draft: ReturnType<typeof previewSyntheticSettlementDraft>,
    boundary: ReturnType<typeof reconcileSyntheticSettlementLedgerBoundary>,
  ) => T,
) {
 const {companyId,projectId}=fixture,{periodId,fixturePostingDate}=selection;
 const revisionId=fixture.mapping.revisionId,accountIds=[fixture.mapping.debitAccountId,fixture.mapping.creditAccountId];
 return readSettlementWith(prisma,access,request,fixture,async(tx,auth,draft)=>{
  if(!auth.permissions.includes('accounting.synthetic.view'))return hold();
  const period=await tx.glPeriod.findFirst({where:{id:periodId,companyId},select:{id:true,companyId:true,startDate:true,endDate:true,closedAt:true}});
  const rule=await tx.glRuleRevision.findFirst({where:{id:revisionId,companyId,sourceType:'SYNTHETIC_GENERAL',evidenceReference:'DISPOSABLE_NATIVE_TEST_ONLY'},select:{id:true,companyId:true,ruleCode:true,version:true,sourceType:true,evidenceReference:true,syntheticMapping:true}});
  const accounts=await tx.glAccount.findMany({where:{id:{in:accountIds},companyId,isActive:true},take:3,select:{id:true,companyId:true,code:true,accountType:true,isActive:true}});
  if(!period||!rule)return hold();
  const boundary = reconcileSyntheticSettlementLedgerBoundary(
    draft, companyId, projectId, periodId, fixturePostingDate, period, rule, accounts,
  );
  return finish(draft, boundary);
 },true);
}

export function readSyntheticSettlementLedgerBoundary(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  fixture: Fixture, selection: LedgerSelection,
) {
  return readSettlementLedgerWith(prisma, access, request, fixture, selection, (_draft, boundary) => boundary);
}

export function reviewCurrentSyntheticSettlementJournalDraft(
  prisma: PrismaService, access: ProjectAccessService, request: AuthenticatedUserContext,
  fixture: Fixture, selection: LedgerSelection, proposed: SyntheticSettlementJournalDraft,
  expectedReviewPin?: string,
) {
  return readSettlementLedgerWith(prisma, access, request, fixture, selection, (draft, boundary) =>
    reconcileSyntheticSettlementJournalDraft(draft, boundary, proposed, expectedReviewPin));
}

/** Re-resolve current persisted sources and authorization; never accept a
 * caller-supplied preview as proof. Disposable test-only review, no posting. */
export async function verifyCurrentSyntheticSettlementDraft(prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,fixture:Fixture,expectedReviewPin:string){
 const current=await readSyntheticSettlementDraft(prisma,access,request,fixture);
 return verifySyntheticSettlementDraftReview(expectedReviewPin,current);
}

/** Re-read settlement and fixture GL facts in one current authority fence. */
export async function verifyCurrentSyntheticSettlementLedgerBoundary(prisma:PrismaService,access:ProjectAccessService,request:AuthenticatedUserContext,fixture:Fixture,selection:Readonly<{periodId:string;fixturePostingDate:string}>,expectedReviewPin:string){
 const current=await readSyntheticSettlementLedgerBoundary(prisma,access,request,fixture,selection);
 if(typeof expectedReviewPin!=='string'||!/^[a-f0-9]{64}$/.test(expectedReviewPin)||current.reviewPin!==expectedReviewPin)return hold();
 return {state:'SYNTHETIC_SETTLEMENT_LEDGER_BOUNDARY_VERIFIED' as const,reviewPin:current.reviewPin,postingAuthorized:false as const,journalPosted:false as const,bankSettlementVerified:false as const};
}
