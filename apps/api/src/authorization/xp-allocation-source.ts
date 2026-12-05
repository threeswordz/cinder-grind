import {hasXpApprovedDemand,xpPrApprovalSelect} from './xp-pr-approval-ancestry';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {ProjectAccessService} from '../projects/project-access.service';
import {XpAuthorityReadTransaction} from './xp-authority-transaction';

function deny():never {throw new ForbiddenException({code:'XP_ALLOCATION_DENIED',detail:'Current authority does not permit this operation.'});}
const canonical=(ids:readonly string[])=>[...new Set(ids)].sort();
const same=(a:readonly string[],b:readonly string[])=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const awardShape=Prisma.validator<Prisma.QuotationAwardInclude>()({
 supplier:{select:{id:true,companyId:true,isActive:true}},
 rfq:{select:{id:true,companyId:true,projectId:true}},
 rfqLine:{include:{purchaseRequestLine:{include:{
  purchaseRequest:{include:{approvalInstance:{select:xpPrApprovalSelect}}},
  material:{select:{companyId:true,isActive:true}},
  uom:{select:{companyId:true,isActive:true}},
  wbs:{select:{projectId:true,isActive:true}},
  costCode:{select:{companyId:true,isActive:true}},
 }}}},
 supplierQuotation:{select:{id:true,companyId:true,rfqId:true,supplierId:true,currencyCode:true}},
 supplierQuotationLine:{select:{id:true,supplierQuotationId:true,rfqLineId:true,uomId:true,quantity:true}},
});
type Award=Prisma.QuotationAwardGetPayload<{include:typeof awardShape}>;

// Internal only. New-family creation has no existing family lock; use sorted
// shared award keys, then the existing Company sequence in the future writer.
// No number, document, approval, route or order is created by this resolver.
export async function resolveXpNewOrderAllocations(
 context:XpAuthorityReadTransaction,access:ProjectAccessService,requested:readonly string[],
){
 return resolveAwards(context,access,requested);
}
// Caller must already hold the validated current draft family and sorted
// old/new award union. Same-family historical reuse is permitted, never
// another family's award. No caller-supplied Project or supplier in HTTP.
export async function resolveXpDraftAdditionalAllocations(
 context:XpAuthorityReadTransaction,access:ProjectAccessService,requested:readonly string[],
 family:Readonly<{id:string;poNumber:string;supplierId:string}>,
){
 return resolveAwards(context,access,requested,family);
}
async function resolveAwards(
 context:XpAuthorityReadTransaction,access:ProjectAccessService,requested:readonly string[],
 family?:Readonly<{id:string;poNumber:string;supplierId:string}>,
){
 const {tx,auth}=context;
 if(!auth.permissions.includes(family?'procurement.po.edit':'procurement.po.create')||!Array.isArray(requested)||!requested.length||
    requested.some(id=>typeof id!=='string'||!uuid.test(id))||canonical(requested).length!==requested.length)deny();
 const awardIds=canonical(requested);
 for(const id of awardIds){
  const rows=await tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${'po-award:'+id})) AS acquired`;
  if(rows.length!==1||rows[0]?.acquired!==true)throw new ConflictException({code:'XP_ALLOCATION_RETRY',detail:'Retry the complete operation.'});
 }
 const awards=await tx.quotationAward.findMany({where:{id:{in:awardIds},rfq:{companyId:auth.companyId}},include:awardShape});
 if(awards.length!==awardIds.length||!same(awards.map(a=>a.id),awardIds))deny();
 const projects=canonical(awards.map(a=>a.rfq.projectId));
 if(!projects.length||projects.some(id=>!id))deny();
 const scope=await access.scopeWhere(auth,tx);
 const visible=await tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true,id:{in:projects}}]},select:{id:true}});
 if(visible.length!==projects.length||!same(visible.map(x=>x.id),projects))deny();
 const supplierId=family?.supplierId??awards[0]!.supplierId;
 for(const a of awards)assertAward(a,auth.companyId,supplierId);
 // Do not disclose another family's existence until all selected Projects
 // have been authorized; still use a generic denial on reused source.
 if(await tx.purchaseOrderLine.findFirst({where:{quotationAwardId:{in:awardIds},
  ...(family?{OR:[{purchaseOrderId:family.id},{purchaseOrder:{NOT:{companyId:auth.companyId,poNumber:family.poNumber,scopeKind:'CONSOLIDATED'}}}]}:{})},
  select:{id:true}}))deny();
 const lines=[...awards].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0).map((a,index)=>{
  const source=a.rfqLine.purchaseRequestLine;
  return {allocationCompanyId:auth.companyId,allocationProjectId:a.rfq.projectId,lineNo:index+1,
   quotationAwardId:a.id,purchaseRequestLineId:source.id,rfqId:a.rfqId,rfqLineId:a.rfqLineId,
   supplierQuotationId:a.supplierQuotationId,supplierQuotationLineId:a.supplierQuotationLineId,
   lineType:source.lineType,materialId:source.materialId,materialCodeSnapshot:source.materialCodeSnapshot,
   description:source.description,quantity:a.quantity,uomId:a.uomId,uomCodeSnapshot:a.uomCodeSnapshot,
   unitPrice:a.unitPrice,amount:a.amount,wbsId:source.wbsId,costCodeId:source.costCodeId,requiredOnSite:source.requiredOnSite};
 });
 // Detached internal allocation plan, never a full/partial API DTO.
 return {companyId:auth.companyId,supplierId,currencyCode:'THB' as const,scopeKind:'CONSOLIDATED' as const,projectId:null,projectIds:projects,lines};
}
function assertAward(a:Award,companyId:string,supplierId:string):void{
 const source=a.rfqLine.purchaseRequestLine,request=source.purchaseRequest,pid=a.rfq.projectId;
 const quote=a.supplierQuotation,ql=a.supplierQuotationLine;
 if(a.supplierId!==supplierId||a.supplier.id!==supplierId||a.supplier.companyId!==companyId||!a.supplier.isActive||
   a.rfq.id!==a.rfqId||a.rfq.companyId!==companyId||a.rfqLine.id!==a.rfqLineId||a.rfqLine.rfqId!==a.rfqId||
   source.id!==a.rfqLine.purchaseRequestLineId||request.companyId!==companyId||request.projectId!==pid||
   !hasXpApprovedDemand(request,companyId)||
   ![null,'APPROVED'].includes(source.reviewDecision)||
   quote.id!==a.supplierQuotationId||quote.companyId!==companyId||quote.rfqId!==a.rfqId||quote.supplierId!==supplierId||quote.currencyCode!=='THB'||
   ql.id!==a.supplierQuotationLineId||ql.supplierQuotationId!==quote.id||ql.rfqLineId!==a.rfqLineId||ql.uomId!==a.uomId||
   source.lineType!==a.rfqLine.lineType||source.uomId!==a.uomId||a.rfqLine.uomId!==a.uomId||
   !source.uom.isActive||source.uom.companyId!==companyId||
   (source.materialId!==null&&(!source.material?.isActive||source.material.companyId!==companyId))||
   (source.lineType==='MATERIAL'&&!source.materialId)||
   (source.wbsId!==null&&(!source.wbs?.isActive||source.wbs.projectId!==pid))||
   (source.costCodeId!==null&&(!source.costCode?.isActive||source.costCode.companyId!==companyId))||
   !a.quantity.isFinite()||a.quantity.lte(0)||a.quantity.gt(ql.quantity)||a.quantity.gt(a.rfqLine.quantity)||a.quantity.gt(source.quantity)||
   !a.unitPrice.isFinite()||a.unitPrice.lt(0)||!exactAwardAmount(a.quantity,a.unitPrice,a.amount))deny();
}

function exactAwardAmount(quantity:Prisma.Decimal,price:Prisma.Decimal,amount:Prisma.Decimal):boolean{
 if(!amount.isFinite()||amount.lt(0)||quantity.decimalPlaces()>4||price.decimalPlaces()>4||amount.decimalPlaces()>8)return false;
 const scaled=(value:Prisma.Decimal,scale:number)=>BigInt(value.toFixed(scale).replace('.',''));
 return scaled(quantity,4)*scaled(price,4)===scaled(amount,8);
}

// Exact persisted revision union, for future mutation adapters after the
// family/award locks. The caller supplies the affected revisions from the
// canonical command, never from an HTTP Project list. Remains internal-only.
export async function resolveXpAffectedRevisionScope(
 context:XpAuthorityReadTransaction,access:ProjectAccessService,orderId:string,
 affectedRevisionIds:readonly string[],
):Promise<readonly string[]>{
 const {tx,auth}=context;
 const expected=canonical(affectedRevisionIds);
 if(!uuid.test(orderId)||!expected.includes(orderId)||expected.length!==affectedRevisionIds.length||
    expected.some(id=>!uuid.test(id)))deny();
 const anchor=await tx.purchaseOrder.findFirst({where:{id:orderId,companyId:auth.companyId},select:{poNumber:true,supplierId:true}});
 if(!anchor)deny();
 const revisions=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,poNumber:anchor.poNumber,id:{in:expected}},
  select:{id:true,companyId:true,scopeKind:true,projectId:true,supplierId:true,approvalInstanceId:true,submittedAt:true,submittedByUserId:true,cancelledAt:true,lines:{select:{
   allocationCompanyId:true,allocationProjectId:true,purchaseRequestLine:{select:{purchaseRequest:{select:{companyId:true,projectId:true}}}},
   rfq:{select:{companyId:true,projectId:true}},supplierQuotation:{select:{companyId:true,supplierId:true}},
  }}}});
 if(revisions.length!==expected.length||!same(revisions.map(r=>r.id),expected))deny();
 const union:string[]=[];
 for(const r of revisions){
  if(r.companyId!==auth.companyId||r.supplierId!==anchor.supplierId||!r.lines.length)deny();
  if(r.scopeKind==='SINGLE_PROJECT'){
   if(!r.projectId||r.lines.some(l=>l.allocationCompanyId!==null||l.allocationProjectId!==null||
       l.purchaseRequestLine.purchaseRequest.companyId!==auth.companyId||l.purchaseRequestLine.purchaseRequest.projectId!==r.projectId||
       l.rfq.companyId!==auth.companyId||l.rfq.projectId!==r.projectId||
       l.supplierQuotation.companyId!==auth.companyId||l.supplierQuotation.supplierId!==r.supplierId))deny();
   union.push(r.projectId);
  }else if(r.scopeKind==='CONSOLIDATED'){
   if(r.projectId!==null)deny();
   const ids:string[]=[];
   for(const l of r.lines){
    const pid=l.allocationProjectId;
    if(!pid||l.allocationCompanyId!==auth.companyId||l.purchaseRequestLine.purchaseRequest.companyId!==auth.companyId||
       l.purchaseRequestLine.purchaseRequest.projectId!==pid||l.rfq.companyId!==auth.companyId||l.rfq.projectId!==pid||
       l.supplierQuotation.companyId!==auth.companyId||l.supplierQuotation.supplierId!==r.supplierId)deny();
    ids.push(pid);
   }
   const draft=r.approvalInstanceId===null&&r.submittedAt===null&&r.submittedByUserId===null&&r.cancelledAt===null;
   if(canonical(ids).length<(draft?1:2))deny();
   union.push(...ids);
  }else deny();
 }
 const projects=canonical(union);
 if(!projects.length)deny();
 const scope=await access.scopeWhere(auth,tx);
 const visible=await tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true,id:{in:projects}}]},select:{id:true}});
 if(visible.length!==projects.length||!same(visible.map(x=>x.id),projects))deny();
 return projects;
}
