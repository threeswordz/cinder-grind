import assert from 'node:assert/strict';
import test from 'node:test';
import { Prisma } from '@prisma/client';
import { AuthenticatedUserContext } from '../auth/auth.types';
import { ProjectAccessService } from '../projects/project-access.service';
import { bindXpApprovalSource } from './xp-approval-binding';
const auth:AuthenticatedUserContext={sessionId:'session',userId:'checker',companyId:'company',email:'x@example.invalid',displayName:'Synthetic',
 roleCodes:['CHECKER'],permissions:['procurement.po.approve','inventory.receipt.approve'],csrfTokenHash:'synthetic'};
function fixture(){
 const order={id:'po',companyId:'company',revisionNo:0,poNumber:'PO1',scopeKind:'SINGLE_PROJECT',projectId:'project',supplierId:'supplier',cancelledAt:null,
 approvalInstanceId:'po-approval',approvalInstance:{id:'po-approval',companyId:'company',entityType:'PURCHASE_ORDER',entityId:'po',approvalState:'APPROVED',completedAt:new Date() as Date|null},createdByUserId:'maker',submittedByUserId:'submitter',submittedAt:new Date(),previousRevisionId:null};
 const receipt={id:'gr',projectId:'project',purchaseOrderId:'po',supplierId:'supplier',approvalInstanceId:'gr-approval',
 createdByUserId:'maker',submittedByUserId:'submitter',submittedAt:new Date(),postedAt:null,reversedAt:null,deliveryId:null as string|null};
 let family=[order];
 const calls:string[]=[];
 let wrongApprovalLock=false;
 let contention=false;
 const tx={purchaseOrder:{findFirst:async()=>order,findMany:async()=>family},
 goodsReceipt:{findFirst:async()=>receipt},purchaseOrderLine:{findMany:async()=>[{quotationAwardId:'award'}]},goodsReceiptItem:{findMany:async()=>[{quotationAwardId:'award'}]},project:{findFirst:async()=>({id:'project'}),findMany:async()=>[{id:'project'}]},
 $executeRaw:async(parts:TemplateStringsArray)=>{calls.push(parts.join(''));return 0;},
 $queryRaw:async(parts:TemplateStringsArray,...values:unknown[])=>{
  const sql=parts.join('');calls.push(sql);
  if(sql.includes('pg_try_advisory_xact_lock'))return [{acquired:!contention}];
  return [{id:sql.includes('approval_instances')&&wrongApprovalLock?'foreign':values[0]}];
 },
 approvalInstance:{findFirst:async({where}: {where:{entityType:string;id:string}})=>({currentStepNo:1,workflow:{
 companyId:'company',entityType:where.entityType,isActive:true,steps:[{stepNo:1,stepRoles:[{role:{companyId:'company',roleCode:'CHECKER',isActive:true}}]}]}})}
 } as unknown as Prisma.TransactionClient;
 const access={scopeWhere:async()=>({companyId:'company'})} as unknown as ProjectAccessService;
 return {order,receipt,calls,access,context:{tx,auth:{...auth},epoch:1n},setFamily:(rows:typeof family)=>family=rows,setWrongApprovalLock:()=>wrongApprovalLock=true,contend:()=>contention=true};
}
test('canonical PO and GR derive persisted makers, approval IDs and Project',async()=>{
 const f=fixture();
 f.order.approvalInstance.approvalState='SUBMITTED';f.order.approvalInstance.completedAt=null;
 const po=await bindXpApprovalSource(f.context,f.access,'PURCHASE_ORDER','po','APPROVE');
 assert.deepEqual(po,{entityType:'PURCHASE_ORDER',entityId:'po',approvalInstanceId:'po-approval',makerUserIds:['maker','submitter'],projectIds:['project']});
 f.order.approvalInstance.approvalState='APPROVED';f.order.approvalInstance.completedAt=new Date();
 const gr=await bindXpApprovalSource(f.context,f.access,'GOODS_RECEIPT','gr','APPROVE');
 assert.equal(gr.approvalInstanceId,'gr-approval');assert.deepEqual(gr.projectIds,['project']);
 const locks=f.calls.slice(-6);
 assert.match(locks[0]!,/pg_try_advisory_xact_lock/);
 assert.match(locks[1]!,/pg_try_advisory_xact_lock/);
 assert.match(locks[2]!,/purchase_orders/);
 assert.match(locks[3]!,/pg_try_advisory_xact_lock/);
 assert.match(locks[4]!,/goods_receipts/);
 assert.match(locks[5]!,/approval_instances/);
});
test('unknown scope, mixed family, mismatched receipt, self approval and missing approval deny',async()=>{
 for(const change of [(f:ReturnType<typeof fixture>)=>{f.order.scopeKind='CONSOLIDATED';},
  (f:ReturnType<typeof fixture>)=>{f.setFamily([{...f.order,projectId:'other'}]);},
  (f:ReturnType<typeof fixture>)=>{f.receipt.supplierId='other';},
  (f:ReturnType<typeof fixture>)=>{f.receipt.submittedByUserId='checker';},
  (f:ReturnType<typeof fixture>)=>{f.receipt.approvalInstanceId='';}]){
   const f=fixture();change(f);await assert.rejects(bindXpApprovalSource(f.context,f.access,'GOODS_RECEIPT','gr','APPROVE'),{name:'ForbiddenException'});
 }
});

test('a missing or foreign approval row lock fails closed before entry',async()=>{
 const f=fixture();f.setWrongApprovalLock();
 await assert.rejects(bindXpApprovalSource(f.context,f.access,'GOODS_RECEIPT','gr','APPROVE'),{name:'ForbiddenException'});
});

test('contention fails before any row lock or decision; custody child locks before GR and approval',async()=>{
 const denied=fixture();denied.contend();await assert.rejects(bindXpApprovalSource(denied.context,denied.access,'GOODS_RECEIPT','gr','APPROVE'),{name:'ConflictException'});
 assert.equal(denied.calls.length,1);
 const allowed=fixture();allowed.receipt.deliveryId='child';await bindXpApprovalSource(allowed.context,allowed.access,'GOODS_RECEIPT','gr','APPROVE');
 const locks=allowed.calls.slice(-3);assert.match(locks[0]!,/receiving_deliveries.*NOWAIT/);assert.match(locks[1]!,/goods_receipts/);assert.match(locks[2]!,/approval_instances/);
});

test('legacy binder rejects foreign historical approval and broken revision chain',async()=>{
 for(const change of [(f:ReturnType<typeof fixture>)=>{f.order.approvalInstance.entityId='other';},(f:ReturnType<typeof fixture>)=>{f.order.revisionNo=2;},(f:ReturnType<typeof fixture>)=>{f.order.approvalInstance.approvalState='SUBMITTED';f.order.approvalInstance.completedAt=null;}]){
  const f=fixture();change(f);await assert.rejects(bindXpApprovalSource(f.context,f.access,'GOODS_RECEIPT','gr','APPROVE'),{name:'ForbiddenException'});
 }
});
