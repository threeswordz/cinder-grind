import {hasXpApprovedDemand,xpPrApprovalSelect} from '../authorization/xp-pr-approval-ancestry';
import { ConflictException, ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { XpAuthorityReadTransaction } from '../authorization/xp-authority-transaction';
import { XpApprovalSource } from '../authorization/xp-approval-entry';
import { completeSupplierCount, poQuoteBasis } from './purchase-order-quote-policy';

function deny():never {throw new ForbiddenException({code:'XP_APPROVAL_ENTRY_DENIED',detail:'Current authority does not permit this operation.'});}
function inactive():never {throw new ConflictException({code:'PO_SOURCE_DEMAND_INACTIVE'});}

// Caller owns the fenced transaction, family/award locks and full revision
// scope binding. Read only persisted source IDs; never accept a client scope,
// a header Project substitute, or a list of comparable suppliers.
export async function assertXpPoCommercial(context:XpAuthorityReadTransaction,bound:Omit<XpApprovalSource,'approvalInstanceId'>&{approvalInstanceId:string|null},mode:'APPROVE'|'SUBMIT'='APPROVE'){
 const {tx,auth}=context;
 if(bound.entityType!=='PURCHASE_ORDER'||!['APPROVE','SUBMIT'].includes(mode)||
    !auth.permissions.includes(mode==='APPROVE'?'procurement.po.approve':'procurement.po.submit')||
    !bound.projectIds.length||(mode==='APPROVE'&&bound.makerUserIds.includes(auth.userId)))deny();
 const order=await tx.purchaseOrder.findFirst({where:{id:bound.entityId,companyId:auth.companyId,scopeKind:'CONSOLIDATED'},
   include:{lines:{include:{purchaseRequestLine:{include:{purchaseRequest:{include:{approvalInstance:{select:xpPrApprovalSelect}}}}},
    rfq:{select:{companyId:true,projectId:true}},
    rfqLine:{select:{rfqId:true,purchaseRequestLineId:true,uomId:true}},
    supplierQuotation:{select:{companyId:true,supplierId:true,rfqId:true,currencyCode:true}},
    supplierQuotationLine:{select:{supplierQuotationId:true,rfqLineId:true,uomId:true,quantity:true}},
    quotationAward:{select:{supplierId:true,rfqId:true,rfqLineId:true,supplierQuotationId:true,supplierQuotationLineId:true,uomId:true,quantity:true}},
   }}}});
 if(!order||order.projectId!==null||order.currencyCode!=='THB'||order.cancelledAt||
    order.approvalInstanceId!==bound.approvalInstanceId||!bound.makerUserIds.includes(order.createdByUserId)||
    (mode==='APPROVE'&&(!bound.approvalInstanceId||!order.submittedByUserId||!bound.makerUserIds.includes(order.submittedByUserId)))||
    (mode==='SUBMIT'&&(bound.approvalInstanceId!==null||order.submittedByUserId!==null||order.submittedAt!==null)))deny();
 const projects=new Set(bound.projectIds);
 const currentProjects=new Set(order.lines.map(l=>l.allocationProjectId));
 if(currentProjects.size<2||currentProjects.has(null))deny();
 if(!await tx.supplier.findFirst({where:{id:order.supplierId,companyId:auth.companyId,isActive:true},select:{id:true}}))
   throw new ConflictException({code:'PO_SUPPLIER_INACTIVE'});
 for(const l of order.lines){
   const pr=l.purchaseRequestLine.purchaseRequest,q=l.supplierQuotation,offer=l.supplierQuotationLine,a=l.quotationAward;
   if(!l.allocationProjectId||!projects.has(l.allocationProjectId)||l.allocationCompanyId!==auth.companyId||
      pr.companyId!==auth.companyId||pr.projectId!==l.allocationProjectId||
      l.rfq.companyId!==auth.companyId||l.rfq.projectId!==l.allocationProjectId||
      l.rfqLine.rfqId!==l.rfqId||l.rfqLine.purchaseRequestLineId!==l.purchaseRequestLineId||
      l.rfqLine.uomId!==l.uomId||l.purchaseRequestLine.uomId!==l.uomId)deny();
   if(!hasXpApprovedDemand(pr,auth.companyId)||
      ![null,'APPROVED'].includes(l.purchaseRequestLine.reviewDecision))inactive();
   if(q.companyId!==auth.companyId||q.supplierId!==order.supplierId||q.rfqId!==l.rfqId||q.currencyCode!=='THB')
      throw new UnprocessableEntityException({code:'PO_SELECTED_QUOTE_THB_PROVENANCE_REQUIRED'});
   if(offer.supplierQuotationId!==l.supplierQuotationId||offer.rfqLineId!==l.rfqLineId||offer.uomId!==l.uomId||
      a.supplierId!==order.supplierId||a.rfqId!==l.rfqId||a.rfqLineId!==l.rfqLineId||
      a.supplierQuotationId!==l.supplierQuotationId||a.supplierQuotationLineId!==l.supplierQuotationLineId||a.uomId!==l.uomId||
      !l.quantity.isFinite()||l.quantity.lte(0)||!offer.quantity.isFinite()||offer.quantity.lt(l.quantity)||
      !a.quantity.isFinite()||a.quantity.lt(l.quantity)||
      !l.purchaseRequestLine.quantity.isFinite()||l.purchaseRequestLine.quantity.lt(l.quantity))
      throw new ConflictException({code:'PO_SELECTED_QUOTE_QUANTITY_INCOMPLETE'});
   if(!l.amount.isFinite()||l.amount.lt(0)||!l.unitPrice.isFinite()||l.unitPrice.lt(0)||
      l.quantity.decimalPlaces()>4||l.unitPrice.decimalPlaces()>4||l.amount.decimalPlaces()>8||
      BigInt(l.quantity.toFixed(4).replace('.',''))*BigInt(l.unitPrice.toFixed(4).replace('.',''))!==BigInt(l.amount.toFixed(8).replace('.','')))
      throw new ConflictException({code:'PO_COMMERCIAL_AMOUNT_INVALID'});
 }
 // Exact fixed-scale sum avoids Decimal's default significant-digit rounding
 // before applying the existing whole-PO policy.
 const scaled=order.lines.reduce((sum,l)=>sum+BigInt(l.amount.toFixed(8).replace('.','')),0n);
 const digits=scaled.toString().padStart(9,'0');
 const subtotal=new Prisma.Decimal(digits.slice(0,-8)+'.'+digits.slice(-8));
 const basis=poQuoteBasis(subtotal,order.discountAmount,order.freightAmount,order.additionalChargeAmount,order.vatRatePercent);
 const offers=await tx.supplierQuotationLine.findMany({where:{OR:order.lines.map(l=>({
   rfqLineId:l.rfqLineId,supplierQuotation:{companyId:auth.companyId,currencyCode:'THB',
    rfqId:l.rfqId,rfq:{companyId:auth.companyId,projectId:l.allocationProjectId!},
    supplier:{companyId:auth.companyId,isActive:true}}
 }))},select:{rfqLineId:true,uomId:true,quantity:true,supplierQuotation:{select:{supplierId:true}}}});
 const comparableSuppliers=completeSupplierCount(order.lines,offers.map(q=>({...q,supplierId:q.supplierQuotation.supplierId})));
 const exceptionReason=order.supplierQuoteExceptionReason?.trim()||null;
 if(comparableSuppliers<basis.requiredSuppliers){
   if(!exceptionReason||exceptionReason.length<10)throw new UnprocessableEntityException({code:'PO_QUOTE_SUPPLIERS_INSUFFICIENT'});
   if(mode==='APPROVE'&&!auth.roleCodes.includes('MANAGEMENT'))throw new ForbiddenException({code:'PO_QUOTE_EXCEPTION_BEN_REQUIRED'});
 }
 return {order, evidence:{netExVatTHB:basis.netExVat.toFixed(2),requiredSuppliers:basis.requiredSuppliers,comparableSuppliers,exceptionReason}};
}
