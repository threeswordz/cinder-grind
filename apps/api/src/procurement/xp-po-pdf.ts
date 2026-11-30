import {ConflictException,ForbiddenException,UnprocessableEntityException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {withXpAuthorityRead} from '../authorization/xp-authority-transaction';
import {bindXpPoFamily} from './xp-po-lifecycle';
import {approvedPoPdfFilename,ApprovedPoPdfText,PoPdfUnsupportedTextError,renderApprovedPoAsciiPdf} from './purchase-order-pdf';
import {renderApprovedPoUnicodePdf} from './purchase-order-unicode-pdf';

function deny():never{throw new ForbiddenException({code:'XP_PO_PDF_DENIED',detail:'Current authority does not permit this operation.'});}
type CommercialOrder={discountAmount:Prisma.Decimal|null;freightAmount:Prisma.Decimal|null;additionalChargeAmount:Prisma.Decimal|null;vatRatePercent:Prisma.Decimal|null};
export function xpPdfMoney(order:CommercialOrder,amounts:readonly Prisma.Decimal[]){
 const ExactDecimal=Prisma.Decimal.clone({precision:60,rounding:Prisma.Decimal.ROUND_HALF_UP});
 const subtotal=amounts.reduce((sum,a)=>sum.plus(a.toFixed()),new ExactDecimal(0));
 const {discountAmount:discount,freightAmount:freight,additionalChargeAmount:charges,vatRatePercent:vat}=order;
 const net=discount!==null&&freight!==null&&charges!==null?subtotal.minus(discount.toFixed()).plus(freight.toFixed()).plus(charges.toFixed()):null;
 if(net?.isNegative())throw new ConflictException({code:'PO_PDF_NEGATIVE_NET_TOTAL'});
 return {subtotal:subtotal.toFixed(2,Prisma.Decimal.ROUND_HALF_UP),discount:discount?.toFixed(2)??null,freight:freight?.toFixed(2)??null,
  charges:charges?.toFixed(2)??null,vatPercent:vat?.toFixed(2)??null,total:net!==null&&vat!==null?
   net.mul(new ExactDecimal(1).plus(new ExactDecimal(vat.toFixed()).div(100))).toFixed(2,Prisma.Decimal.ROUND_HALF_UP):null};
}
async function snapshot(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,orderId:string){
 return withXpAuthorityRead(prisma,request,async context=>{
  const {tx,auth}=context;
  if(!auth.permissions.includes('procurement.po.view'))deny();
  const bound=await bindXpPoFamily(context,access,orderId),o=bound.order;
  if(o.cancelledAt||o.approvalInstance?.approvalState!=='APPROVED'||!o.approvalInstanceId||!o.submittedByUserId||
    bound.family.some(r=>r.revisionNo>o.revisionNo&&r.approvalInstance?.approvalState==='APPROVED'))deny();
  const approval=await tx.approvalInstance.findFirst({where:{id:o.approvalInstanceId,companyId:auth.companyId,entityType:'PURCHASE_ORDER',entityId:o.id,approvalState:'APPROVED'},
   select:{completedAt:true,currentStepNo:true,approvalWorkflowId:true,actions:{where:{action:'APPROVE'},select:{actionByUserId:true,approvalStep:{select:{stepNo:true,approvalWorkflowId:true}}}}}});
  if(!approval?.completedAt||!approval.actions.some(a=>a.approvalStep.stepNo===approval.currentStepNo&&
    a.approvalStep.approvalWorkflowId===approval.approvalWorkflowId&&a.actionByUserId!==o.createdByUserId&&a.actionByUserId!==o.submittedByUserId))deny();
  const awards=await tx.quotationAward.findMany({where:{id:{in:o.lines.map(l=>l.quotationAwardId)},supplierId:o.supplierId,
   rfq:{companyId:auth.companyId},supplierQuotation:{companyId:auth.companyId,currencyCode:'THB'}},
   select:{id:true,supplierNameSnapshot:true}});
  const legalNames=new Set(awards.map(a=>a.supplierNameSnapshot.trim()));
  if(awards.length!==o.lines.length||legalNames.size!==1||legalNames.has(''))deny();
  const projectIds=[...new Set(o.lines.map(l=>l.allocationProjectId))];
  if(projectIds.length<2||projectIds.some(p=>!p||!bound.projectIds.includes(p)))deny();
  const projects=await tx.project.findMany({where:{companyId:auth.companyId,id:{in:projectIds as string[]}},
   select:{id:true,projectCode:true,projectName:true},orderBy:[{projectCode:'asc'},{id:'asc'}]});
  if(projects.length!==projectIds.length)deny();
  const byId=new Map(projects.map(p=>[p.id,p]));
  const pdf:ApprovedPoPdfText={number:o.displayNumber??o.poNumber,revision:o.revisionNo,company:auth.companyId,
   project:projects.map(p=>p.projectCode+' - '+p.projectName).join('; '),supplierLegalName:[...legalNames][0]!,
   approvedAt:approval.completedAt.toISOString(),currency:'THB',
   lines:o.lines.map(l=>{
    const project=l.allocationProjectId?byId.get(l.allocationProjectId):undefined;if(!project)deny();
    return {number:l.lineNo,description:'['+project.projectCode+'] '+l.description,quantity:l.quantity.toString(),uom:l.uomCodeSnapshot,
     unitPrice:l.unitPrice.toFixed(Math.max(2,l.unitPrice.decimalPlaces())),amount:l.amount.toFixed(2,Prisma.Decimal.ROUND_HALF_UP)};
   }),deliveryLocation:o.deliveryLocation,deliveryContact:o.deliveryContact,deliveryTerms:o.deliveryTerms,paymentTerms:o.paymentTerms,creditTerms:o.creditTerms,
   ...xpPdfMoney(o,o.lines.map(l=>l.amount))};
  return {fileName:approvedPoPdfFilename(o.poNumber,o.displayNumber,o.revisionNo),pdf};
 });
}
export async function approvedXpPoPdf(prisma:PrismaService,request:AuthenticatedUserContext,access:ProjectAccessService,orderId:string){
 const prepared=await snapshot(prisma,request,access,orderId);
 let bytes:Buffer;
 try{bytes=renderApprovedPoAsciiPdf(prepared.pdf);}
 catch(e){
  if(!(e instanceof PoPdfUnsupportedTextError))throw e;
  try{bytes=await renderApprovedPoUnicodePdf(prepared.pdf);}
  catch{throw new UnprocessableEntityException({code:'PO_PDF_UNICODE_RENDERER_UNAVAILABLE',detail:'The approved Unicode PDF could not be rendered. No partial document was exported.'});}
 }
 // Rendering is external to the fence. Re-resolve live authority and the exact
 // revision before disclosing bytes, including cancellation/supersession.
 const current=await snapshot(prisma,request,access,orderId);
 if(JSON.stringify(prepared)!==JSON.stringify(current))deny();
 return {bytes,fileName:prepared.fileName};
}
