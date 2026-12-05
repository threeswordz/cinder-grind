import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import { ConflictException, ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { assertXpPoCommercial } from './xp-po-commercial';
const D=(x:string)=>new Prisma.Decimal(x);
function fixture(){
 const line=(id:string,projectId:string)=>({
   allocationCompanyId:'co',allocationProjectId:projectId,rfqId:'rfq'+id,rfqLineId:'rl'+id,
   purchaseRequestLineId:'prl'+id,supplierQuotationId:'q'+id,supplierQuotationLineId:'ql'+id,
   uomId:'EA',quantity:D('2'),unitPrice:D('3000'),amount:D('6000'),
   purchaseRequestLine:{uomId:'EA',quantity:D('2'),reviewDecision:'APPROVED',purchaseRequest:{id:'pr'+id,companyId:'co',projectId,cancelledAt:null,approvalInstanceId:'apr'+id,approvalInstance:{id:'apr'+id,companyId:'co',entityType:'PURCHASE_REQUEST',entityId:'pr'+id,approvalState:'APPROVED',completedAt:new Date() as Date|null}}},
   rfq:{companyId:'co',projectId},rfqLine:{rfqId:'rfq'+id,purchaseRequestLineId:'prl'+id,uomId:'EA'},
   supplierQuotation:{companyId:'co',supplierId:'s1',rfqId:'rfq'+id,currencyCode:'THB'},
   supplierQuotationLine:{supplierQuotationId:'q'+id,rfqLineId:'rl'+id,uomId:'EA',quantity:D('2')},
   quotationAward:{supplierId:'s1',rfqId:'rfq'+id,rfqLineId:'rl'+id,supplierQuotationId:'q'+id,supplierQuotationLineId:'ql'+id,uomId:'EA',quantity:D('2')},
 });
 const order={id:'po',projectId:null,currencyCode:'THB',cancelledAt:null,approvalInstanceId:'approval' as string|null,submittedAt:new Date() as Date|null,
  submittedByUserId:'submitter' as string|null,createdByUserId:'maker',supplierId:'s1',lines:[line('1','A'),line('2','B')],
  discountAmount:D('0'),freightAmount:D('0'),additionalChargeAmount:D('0'),vatRatePercent:D('7'),supplierQuoteExceptionReason:null as string|null};
 const quote=(id:string,supplierId:string)=>({rfqLineId:'rl'+id,uomId:'EA',quantity:D('2'),supplierQuotation:{supplierId}});
 const offers=[quote('1','s1'),quote('2','s1'),quote('1','s2'),quote('2','s2')];
 const queries:unknown[]=[];
 const tx={purchaseOrder:{findFirst:async()=>order},supplier:{findFirst:async()=>({id:'s1'})},supplierQuotationLine:{findMany:async(q:unknown)=>{queries.push(q);return offers;}}};
 const auth={companyId:'co',userId:'ben',permissions:['procurement.po.approve'],roleCodes:['MANAGEMENT']};
 const bound={entityType:'PURCHASE_ORDER' as const,entityId:'po',approvalInstanceId:'approval',makerUserIds:['maker','submitter'],projectIds:['A','B']};
 const run=()=>assertXpPoCommercial({tx,auth,epoch:1n} as never,bound);
 return {order,offers,auth,bound,queries,run,submit:()=>assertXpPoCommercial({tx,auth,epoch:1n} as never,{...bound,approvalInstanceId:null},'SUBMIT')};
}
test('whole consolidated PO compares suppliers across both exact source Projects',async()=>{
 const f=fixture();const result=await f.run();
 assert.deepEqual(result.evidence,{netExVatTHB:'12000.00',requiredSuppliers:2,comparableSuppliers:2,exceptionReason:null});
 const q=f.queries[0] as {where:{OR:Array<{supplierQuotation:{rfq:{projectId:string}}}>}};
 assert.deepEqual(q.where.OR.map(x=>x.supplierQuotation.rfq.projectId),['A','B']);
});
test('partial bids never satisfy whole PO comparison; exception requires management',async()=>{
 const f=fixture();f.offers.pop();
 await assert.rejects(f.run(),UnprocessableEntityException);
 f.order.supplierQuoteExceptionReason='Specific exceptional supplier reason';
 f.auth.roleCodes=['OTHER'];await assert.rejects(f.run(),ForbiddenException);
 f.auth.roleCodes=['MANAGEMENT'];assert.equal((await f.run()).evidence.comparableSuppliers,1);
});
test('source Project, returned demand, unknown currency, insufficient quantity and changed amount deny before offers',async()=>{
 for(const mutate of [
  (f:ReturnType<typeof fixture>)=>{f.bound.projectIds=['A'];},
  (f:ReturnType<typeof fixture>)=>{f.order.lines[0]!.purchaseRequestLine.reviewDecision='RETURNED';},
  (f:ReturnType<typeof fixture>)=>{f.order.lines[0]!.purchaseRequestLine.purchaseRequest.approvalInstance.entityId='other-request';},
  (f:ReturnType<typeof fixture>)=>{f.order.lines[0]!.purchaseRequestLine.purchaseRequest.approvalInstance.entityType='GOODS_RECEIPT';},
  (f:ReturnType<typeof fixture>)=>{f.order.lines[0]!.purchaseRequestLine.purchaseRequest.approvalInstance.completedAt=null;},
  (f:ReturnType<typeof fixture>)=>{f.order.lines[0]!.supplierQuotation.currencyCode='USD';},
  (f:ReturnType<typeof fixture>)=>{f.order.lines[0]!.quotationAward.quantity=D('1');},
  (f:ReturnType<typeof fixture>)=>{f.order.lines[0]!.amount=D('6001');},
 ]){const f=fixture();mutate(f);await assert.rejects(f.run(),e=>e instanceof ConflictException||e instanceof ForbiddenException||e instanceof UnprocessableEntityException);assert.equal(f.queries.length,0);}
});

test('submission evaluates whole PO policy and preserves independent management exception for approval',async()=>{
 const f=fixture();f.order.approvalInstanceId=null;f.order.submittedByUserId=null;f.order.submittedAt=null;
 f.auth.permissions=['procurement.po.submit'];f.auth.roleCodes=['PROCUREMENT_OFFICER'];f.offers.pop();
 await assert.rejects(f.submit(),UnprocessableEntityException);
 f.order.supplierQuoteExceptionReason='Specific exceptional supplier reason';
 assert.equal((await f.submit()).evidence.comparableSuppliers,1);
 f.order.submittedAt=new Date();await assert.rejects(f.submit(),ForbiddenException);
});
