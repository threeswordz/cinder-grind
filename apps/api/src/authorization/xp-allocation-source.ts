import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {ProjectAccessService} from '../projects/project-access.service';
import {XpAuthorityReadTransaction} from './xp-authority-transaction';

const deny=():never=>{throw new ForbiddenException({code:'XP_ALLOCATION_DENIED',detail:'Current authority does not permit this operation.'});};
const canonical=(ids:readonly string[])=>[...new Set(ids)].sort();
const same=(a:readonly string[],b:readonly string[])=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const awardShape=Prisma.validator<Prisma.QuotationAwardInclude>()({
 supplier:{select:{id:true,companyId:true,isActive:true}},
 rfq:{select:{id:true,companyId:true,projectId:true}},
 rfqLine:{include:{purchaseRequestLine:{include:{
  purchaseRequest:{include:{approvalInstance:{select:{approvalState:true}}}},
  material:{select:{companyId:true,isActive:true}},
  uom:{select:{companyId:true,isActive:true}},
  wbs:{select:{projectId:true,isActive:true}},
  costCode:{select:{companyId:true,isActive:true}},
 }}}},
 supplierQuotation:{select:{id:true,companyId:true,rfqId:true,supplierId:true}},
 supplierQuotationLine:{select:{id:true,supplierQuotationId:true,rfqLineId:true,uomId:true,quantity:true}},
});
type Award=Prisma.QuotationAwardGetPayload<{include:typeof awardShape}>;

// Internal only. New-family creation has no existing family lock; use sorted
// shared award keys, then the existing Company sequence in the future writer.
// No number, document, approval, route or order is created by this resolver.
export async function resolveXpNewOrderAllocations(
 context:XpAuthorityReadTransaction,access:ProjectAccessService,requested:readonly string[],
){
 const {tx,auth}=context;
 if(!auth.permissions.includes('procurement.po.create')||!Array.isArray(requested)||!requested.length||
    requested.some(id=>typeof id!=='string'||!uuid.test(id))||canonical(requested).length!==requested.length)deny();
 const awardIds=canonical(requested);
 for(const id of awardIds){
  const rows=await tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${'po-award:'+id})) AS acquired`;
  if(rows.length!==1||rows[0]?.acquired!==true)throw new ConflictException({code:'XP_ALLOCATION_RETRY',detail:'Retry the complete operation.'});
 }
 const awards=await tx.quotationAward.findMany({where:{id:{in:awardIds},rfq:{companyId:auth.companyId}},include:awardShape});
 if(awards.length!==awardIds.length||!same(awards.map(a=>a.id),awardIds))deny();
 const projects=canonical(awards.map(a=>a.rfq.projectId));
 if(projects.length<2||projects.some(id=>!id))deny();
 const scope=await access.scopeWhere(auth,tx);
 const visible=await tx.project.findMany({where:{AND:[scope,{companyId:auth.companyId,isActive:true,id:{in:projects}}]},select:{id:true}});
 if(visible.length!==projects.length||!same(visible.map(x=>x.id),projects))deny();
 const supplierId=awards[0]!.supplierId;
 for(const a of awards)assertAward(a,auth.companyId,supplierId);
 // Do not disclose another family's existence until all selected Projects
 // have been authorized; still use a generic denial on reused source.
 if(await tx.purchaseOrderLine.findFirst({where:{quotationAwardId:{in:awardIds}},select:{id:true}}))deny();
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
 return {companyId:auth.companyId,supplierId,scopeKind:'CONSOLIDATED' as const,projectId:null,projectIds:projects,lines};
}
function assertAward(a:Award,companyId:string,supplierId:string):void{
 const source=a.rfqLine.purchaseRequestLine,request=source.purchaseRequest,pid=a.rfq.projectId;
 const quote=a.supplierQuotation,ql=a.supplierQuotationLine;
 if(a.supplierId!==supplierId||a.supplier.id!==supplierId||a.supplier.companyId!==companyId||!a.supplier.isActive||
   a.rfq.id!==a.rfqId||a.rfq.companyId!==companyId||a.rfqLine.id!==a.rfqLineId||a.rfqLine.rfqId!==a.rfqId||
   source.id!==a.rfqLine.purchaseRequestLineId||request.companyId!==companyId||request.projectId!==pid||
   request.cancelledAt||request.approvalInstance?.approvalState!=='APPROVED'||
   ![null,'APPROVED'].includes(source.reviewDecision)||
   quote.id!==a.supplierQuotationId||quote.companyId!==companyId||quote.rfqId!==a.rfqId||quote.supplierId!==supplierId||
   ql.id!==a.supplierQuotationLineId||ql.supplierQuotationId!==quote.id||ql.rfqLineId!==a.rfqLineId||ql.uomId!==a.uomId||
   source.lineType!==a.rfqLine.lineType||source.uomId!==a.uomId||a.rfqLine.uomId!==a.uomId||
   !source.uom.isActive||source.uom.companyId!==companyId||
   (source.materialId!==null&&(!source.material?.isActive||source.material.companyId!==companyId))||
   (source.lineType==='MATERIAL'&&!source.materialId)||
   (source.wbsId!==null&&(!source.wbs?.isActive||source.wbs.projectId!==pid))||
   (source.costCodeId!==null&&(!source.costCode?.isActive||source.costCode.companyId!==companyId))||
   !a.quantity.isFinite()||a.quantity.lte(0)||a.quantity.gt(ql.quantity)||a.quantity.gt(a.rfqLine.quantity)||a.quantity.gt(source.quantity)||
   !a.unitPrice.isFinite()||a.unitPrice.lt(0)||!a.amount.eq(a.quantity.mul(a.unitPrice)))deny();
}
