import assert from 'node:assert/strict';
import test from 'node:test';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {validateXpDispatchEvidence,downloadXpPoDispatchEvidence,readXpDispatchEvidenceInFence} from '../procurement/xp-po-dispatch';
import {currentApprovedXpOrderId,projectXpChild,readXpChild,readXpPo,readXpDispatch,projectXpAllocation,listXpProjectAllocations} from './xp-read-projections';
const id=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);

test('current consolidated approval survives a draft and never revives a superseded approval after cancellation',()=>{
 const original={id:id('1'),cancelledAt:null,approvalInstance:{approvalState:'APPROVED'}};
 const successor={...original,id:id('2')};
 const draft={id:id('3'),cancelledAt:null,approvalInstance:null};
 assert.equal(currentApprovedXpOrderId([draft]),null);
 assert.equal(currentApprovedXpOrderId([original,draft]),original.id);
 assert.equal(currentApprovedXpOrderId([original,successor,draft]),successor.id);
 assert.equal(currentApprovedXpOrderId([original,{...successor,cancelledAt:new Date()},draft]),null);
});
function fixture(){
 const companyId=id('1'),projectId=id('2'),root=id('3'),po=id('4'),warehouseId=id('5'),materialId=id('6'),uomId=id('7');
 const child={id:id('8'),companyId,projectId,warehouseId,receivedAt:new Date('2026-11-30T12:00:00Z'),
 poLinkDueAt:new Date('2026-12-02T12:00:00Z'),linkedAt:new Date('2026-12-02T12:00:00Z'),status:'HELD',version:1,qualityRequired:false,xpRootId:root,purchaseOrderId:po,
 purchaseOrder:{id:po,companyId,scopeKind:'CONSOLIDATED',projectId:null},xpRoot:{id:root,companyId,purchaseOrderId:po,warehouseId},goodsReceipt:null,
 rawEvidence:'SECRET_EVIDENCE',receiverName:'SECRET_RECEIVER',lines:[{id:id('9'),lineNo:1,materialId,uomId,
 observedQuantity:new Prisma.Decimal(4),goodQuantity:new Prisma.Decimal(3),condition:'DAMAGED',xpRootId:root,xpRootLineId:id('a'),
 xpRootLine:{rootId:root,companyId,materialId,uomId},purchaseOrderLine:{purchaseOrderId:po,allocationCompanyId:companyId,
 allocationProjectId:projectId,materialId,uomId,description:'Material',uomCodeSnapshot:'EA'}}]};
 return child;
}
test('child DTO excludes root, PO, physical identity, raw evidence and aggregate metadata',()=>{
 const child=fixture();const dto=projectXpChild(child);
 assert.equal(dto.lines[0]!.goodQuantity,'3.0000');
 assert.deepEqual(Object.keys(dto).sort(),['id','projectId','warehouseId','receivedAt','poLinkDueAt','deadline','status','version','qualityRequired','receipt','lines'].sort());
 const json=JSON.stringify(dto);
 for(const hidden of [child.xpRootId,child.purchaseOrderId,child.lines[0]!.xpRootLineId,'SECRET_EVIDENCE','SECRET_RECEIVER'])assert(!json.includes(hidden));
});
test('scoped custody reports the original 48-hour linkage deadline, including an exact-boundary link',()=>{
 const child=fixture();
 assert.equal(projectXpChild(child).deadline,'LINKED_ON_TIME');
 child.linkedAt=new Date(child.poLinkDueAt.getTime()+1);
 assert.equal(projectXpChild(child).deadline,'LINKED_LATE');
});
test('child DTO rejects source from another Project and wrong root',()=>{
 const child=fixture();child.lines[0]!.purchaseOrderLine.allocationProjectId=id('b');
 assert.throws(()=>projectXpChild(child),ForbiddenException);
 const other=fixture();other.lines[0]!.xpRootLine.rootId=id('c');
 assert.throws(()=>projectXpChild(other),ForbiddenException);
});
test('revoked session denies PO and child read before resource query',async()=>{
 const calls:string[]=[];
 const tx={$queryRaw:async()=>{calls.push('fence');return [{epoch:1n}];},userSession:{findUnique:async()=>{calls.push('session');return null;}}};
 const db={$transaction:async(work:(client:typeof tx)=>Promise<unknown>)=>work(tx)};
 const auth={sessionId:id('1'),companyId:id('2'),userId:id('3'),roleCodes:[],
 permissions:['procurement.po.view','inventory.receiving.view','inventory.receipt.view'],csrfTokenHash:'synthetic'};
 await assert.rejects(readXpPo(db as never,auth as never,{} as never,id('4')),ForbiddenException);
 await assert.rejects(readXpChild(db as never,auth as never,{} as never,id('5')),ForbiddenException);
 assert.deepEqual(calls,['fence','session','fence','session']);
});

function dispatchEvidence(){
 const companyId=id('1'),purchaseOrderId=id('2'),eventId=id('3'),documentId=id('4'),actorUserId=id('5'),projectIds=[id('6'),id('7')],checksum='a'.repeat(64);
 return {eventId,companyId,purchaseOrderId,documentId,checksum,event:{id:eventId,companyId,purchaseOrderId,projectIds,actorUserId},
  document:{id:documentId,companyId,fileName:'receipt.pdf',mimeType:'application/pdf',fileSizeBytes:10,checksum,storageProvider:'LOCAL',
  storageKey:'private-storage-key',isActive:true,uploadedByUserId:actorUserId,xpRootOwner:null,links:[{entityType:'XP_PO_DISPATCH_EVIDENCE',entityId:purchaseOrderId,linkedByUserId:actorUserId}]}};
}
test('dispatch evidence binds exact event, revision and complete Project set',()=>{
 const row=dispatchEvidence();
 const read=validateXpDispatchEvidence(row,row.companyId,row.purchaseOrderId,row.eventId,row.event.projectIds);
 assert.equal(read.fileName,'receipt.pdf');
 for(const [company,order,event,projects] of [
  [id('8'),row.purchaseOrderId,row.eventId,row.event.projectIds],
  [row.companyId,id('8'),row.eventId,row.event.projectIds],
  [row.companyId,row.purchaseOrderId,id('8'),row.event.projectIds],
  [row.companyId,row.purchaseOrderId,row.eventId,[row.event.projectIds[0]!]]
 ] as const)assert.throws(()=>validateXpDispatchEvidence(row,company,order,event,projects),ForbiddenException);
});
test('dispatch evidence rejects alias, wrong uploader, inactive file and metadata tamper',()=>{
 for(const mutate of [
  (r:ReturnType<typeof dispatchEvidence>)=>{r.document.links.push({...r.document.links[0]!,entityType:'PROJECT'});},
  (r:ReturnType<typeof dispatchEvidence>)=>{r.document.uploadedByUserId=id('9');},
  (r:ReturnType<typeof dispatchEvidence>)=>{r.document.isActive=false;},
  (r:ReturnType<typeof dispatchEvidence>)=>{r.document.checksum='b'.repeat(64);},
  (r:ReturnType<typeof dispatchEvidence>)=>{r.document.fileSizeBytes=0;},
  (r:ReturnType<typeof dispatchEvidence>)=>{r.document.mimeType='text/html';}
 ]){
  const row=dispatchEvidence();mutate(row);
  assert.throws(()=>validateXpDispatchEvidence(row,row.companyId,row.purchaseOrderId,row.eventId,row.event.projectIds),ForbiddenException);
 }
});
test('document permission is mandatory before attachment metadata query',async()=>{
 const row=dispatchEvidence();let reads=0;
 const ctx={auth:{companyId:row.companyId,permissions:['procurement.po.view']},tx:{xpPoDispatchAttachment:{findFirst:async()=>{reads++;return row;}}}};
 await assert.rejects(readXpDispatchEvidenceInFence(ctx as never,row.purchaseOrderId,row.event.projectIds,row.eventId),ForbiddenException);
 assert.equal(reads,0);
});
test('revoked session cannot read protected dispatch bytes or create download audit',async()=>{
 const row=dispatchEvidence();let reads=0,audits=0;
 const tx={$queryRaw:async()=>[{epoch:1n}],userSession:{findUnique:async()=>null}};
 const db={$transaction:async(work:(client:typeof tx)=>Promise<unknown>)=>work(tx)};
 const auth={sessionId:id('8'),companyId:row.companyId,userId:row.event.actorUserId,roleCodes:[],permissions:['procurement.po.view','documents.document.view'],csrfTokenHash:'synthetic'};
 await assert.rejects(downloadXpPoDispatchEvidence(db as never,auth as never,{} as never,
  {record:async()=>{audits++;}} as never,{read:async()=>{reads++;return Buffer.alloc(10);}} as never,row.purchaseOrderId,row.eventId),ForbiddenException);
 assert.equal(reads,0);assert.equal(audits,0);
});

function allocationFixture(){
 const companyId=id('1'),projectId=id('2'),orderId=id('3'),supplierId=id('4');
 return {id:id('5'),allocationCompanyId:companyId,allocationProjectId:projectId,purchaseOrderId:orderId,purchaseRequestLineId:id('6'),
  materialId:id('7'),materialCodeSnapshot:'M-1',description:'Own material',quantity:new Prisma.Decimal('18.0000'),
  uomId:id('8'),uomCodeSnapshot:'EA',unitPrice:new Prisma.Decimal('25.0000'),amount:new Prisma.Decimal('450.00000000'),
  lineNo:19,remarks:'SECRET_OTHER_PROJECT',purchaseOrder:{id:orderId,companyId,scopeKind:'CONSOLIDATED',projectId:null,currencyCode:'THB',supplierId,
   cancelledAt:null,poNumber:'SECRET_FULL_PO',revisionNo:5,approvalInstance:{companyId,entityType:'PURCHASE_ORDER',entityId:orderId,
   approvalState:'APPROVED',completedAt:new Date('2026-11-30T00:00:00Z')}},
  purchaseRequestLine:{purchaseRequest:{companyId,projectId}},rfq:{companyId,projectId},supplierQuotation:{companyId,supplierId}};
}
test('Project allocation exposes exact own amounts and quantities, never full PO or revision gaps',()=>{
 const r=allocationFixture(),dto=projectXpAllocation(r,r.allocationCompanyId,r.allocationProjectId,false,'10.0000');
 assert.deepEqual(Object.keys(dto).sort(),['id','projectId','materialId','materialCode','description','quantity','uomId','uomCode','unitPrice','amount','currencyCode','approvedAt','cancelled','receivedQuantity','remainingReceiptQuantity','requestLineId'].sort());
 assert.equal(dto.quantity,'18.0000');assert.equal(dto.amount,'450.00000000');assert.equal(dto.receivedQuantity,'10.0000');
 assert.equal(dto.requestLineId,null);
 assert.equal(projectXpAllocation(r,r.allocationCompanyId,r.allocationProjectId,true,null).requestLineId,r.purchaseRequestLineId);
 for(const hidden of [r.purchaseOrderId,r.purchaseOrder.supplierId,r.purchaseOrder.poNumber,r.remarks,r.purchaseRequestLineId])
  assert(!JSON.stringify(dto).includes(hidden));
});
test('Project allocation rejects foreign source, supplier mismatch, draft and forged approval',()=>{
 for(const mutate of [
  (r:ReturnType<typeof allocationFixture>)=>{r.allocationProjectId=id('9');},
  (r:ReturnType<typeof allocationFixture>)=>{r.purchaseRequestLine.purchaseRequest.projectId=id('9');},
  (r:ReturnType<typeof allocationFixture>)=>{r.rfq.companyId=id('9');},
  (r:ReturnType<typeof allocationFixture>)=>{r.supplierQuotation.supplierId=id('9');},
  (r:ReturnType<typeof allocationFixture>)=>{r.purchaseOrder.approvalInstance.approvalState='SUBMITTED';},
  (r:ReturnType<typeof allocationFixture>)=>{r.purchaseOrder.approvalInstance.entityId=id('9');}
 ]){
  const r=allocationFixture(),company=r.allocationCompanyId,project=r.allocationProjectId;mutate(r);
  assert.throws(()=>projectXpAllocation(r,company,project,true,null),ForbiddenException);
 }
});
test('Project allocation register fences revoked session before project, allocation or receipt query',async()=>{
 const calls:string[]=[];
 const tx={$queryRaw:async()=>{calls.push('fence');return [{epoch:1n}];},userSession:{findUnique:async()=>{calls.push('session');return null;}},
  project:{findFirst:async()=>{calls.push('project');return null;}},
  purchaseOrderLine:{findMany:async()=>{calls.push('lines');return [];}},
  goodsReceiptItem:{groupBy:async()=>{calls.push('receipt');return [];}}};
 const db={$transaction:async(work:(client:typeof tx)=>Promise<unknown>)=>work(tx)};
 const auth={sessionId:id('1'),companyId:id('2'),userId:id('3'),roleCodes:[],permissions:['procurement.po.view','inventory.receipt.view'],csrfTokenHash:'synthetic'};
 await assert.rejects(listXpProjectAllocations(db as never,auth as never,{} as never,id('4')),ForbiddenException);
 assert.deepEqual(calls,['fence','session']);
});

function allocationDb(permissions:string[],visible:boolean,currentOnly=false,corrupt=false,currentReceived='10.0000'){
 const row=allocationFixture(),companyId=row.allocationCompanyId,projectId=row.allocationProjectId,userId=id('a');
 const rows=Array.from({length:51},(_,i)=>{
  const purchaseOrderId=i%2===0?row.purchaseOrderId:id('e');
  return {...row,id:String(i+1).padStart(8,'0')+'-0000-4000-8000-000000000000',purchaseOrderId,
   purchaseOrder:{...row.purchaseOrder,id:purchaseOrderId,approvalInstance:{...row.purchaseOrder.approvalInstance,entityId:purchaseOrderId}}};
 });
 const calls:string[]=[];
 const currentRows=rows.filter((_,i)=>i%2===0);
 const tx={$queryRaw:async(query:unknown)=>{
  // The commit deadline: the database clock and the transaction time limit.
  if(Array.isArray(query)&&query.join('?').includes('transaction_timestamp()'))return [{left_ms:'60000',armed_ms:'0',elapsed_ms:'0'}];
  if(Array.isArray(query)&&query.join('?').includes("set_config('transaction_timeout'"))return [];
  if(Array.isArray(query))return query.join('?').includes('xp_session_effective_expiry')?[{expiresAt:new Date(Date.now()+60000)}]:[{epoch:1n}];
  const sql=(query as Prisma.Sql).text;
  if(sql.includes('SUM(item.quantity)')){
   calls.push('current-receipt');
   for(const clause of ['original_line.quotation_award_id=current_line.quotation_award_id','original_line.allocation_project_id=current_line.allocation_project_id','original_order.po_number=current_order.po_number','receipt.purchase_order_id=original_order.id','receipt.project_id=current_line.allocation_project_id','receipt.posted_at IS NOT NULL','receipt.reversed_at IS NULL','original_line.uom_id=current_line.uom_id'])assert(sql.includes(clause),clause);
   assert.deepEqual((query as Prisma.Sql).values,[currentRows.map(r=>r.id),companyId,projectId]);
   return [{id:currentRows[0]!.id,quantity:new Prisma.Decimal(currentReceived)}];
  }
  calls.push('current');
  assert(sql.includes('l.allocation_project_id')&&sql.includes('o.cancelled_at IS NULL')&&sql.includes('newer.revision_no>o.revision_no')&&sql.includes("na.approval_state='APPROVED'")&&sql.includes('ORDER BY l.id LIMIT 51'));
  return currentRows.map(r=>({id:r.id}));
 },userSession:{findUnique:async()=>({revokedAt:null,expiresAt:new Date(Date.now()+60000),
  user:{id:userId,companyId,isActive:true,email:'synthetic@example.invalid',displayName:'Synthetic',company:{id:companyId,isActive:true},
   employee:{id:id('b'),companyId,isActive:true},userRoles:[{companyId,role:{companyId,isActive:true,roleCode:'TEST',
    rolePermissions:permissions.map(permissionCode=>({permission:{permissionCode}}))}}]}})},
  project:{findFirst:async()=>{calls.push('project');return visible?{id:projectId}:null;}},
  purchaseOrderLine:{findMany:async(q:Prisma.PurchaseOrderLineFindManyArgs)=>{
   calls.push('lines');assert.equal(q.where?.allocationCompanyId,companyId);assert.equal(q.where?.allocationProjectId,projectId);
   assert.deepEqual(q.where?.id,currentOnly?{in:currentRows.map(r=>r.id)}:{gt:id('0')});assert.equal(q.take,51);assert.deepEqual(q.orderBy,{id:'asc'});
   return currentOnly?(corrupt?currentRows.slice(1):currentRows):rows;
  }},
  goodsReceiptItem:{groupBy:async(q:Prisma.GoodsReceiptItemGroupByArgs)=>{
   calls.push('receipt');assert.deepEqual(q.by,['purchaseOrderLineId']);
   assert.deepEqual(q.where?.goodsReceipt,{is:{companyId,projectId,postedAt:{not:null},reversedAt:null}});
   assert.deepEqual(q.where?.OR,rows.slice(0,50).map(r=>({purchaseOrderLineId:r.id,goodsReceipt:{is:{purchaseOrderId:r.purchaseOrderId}}})));
   return rows.slice(0,2).map((r,i)=>({purchaseOrderLineId:r.id,_sum:{quantity:new Prisma.Decimal(i+2)}}));
  }}};
 const db={$transaction:async(work:(client:typeof tx)=>Promise<unknown>)=>work(tx)};
 const auth={sessionId:id('c'),companyId,userId,roleCodes:['TEST'],permissions,csrfTokenHash:'synthetic'};
 const access={scopeWhere:async()=>({companyId,id:{in:[projectId]}})};
 return {db,auth,access,calls,projectId};
}
test('allocation register pages own lines before projection and omits receipt/source links without permission',async()=>{
 const f=allocationDb(['procurement.po.view'],true);
 const result=await listXpProjectAllocations(f.db as never,f.auth as never,f.access as never,f.projectId,id('0'));
 assert.equal(result.items.length,50);assert.equal(result.nextCursor,result.items[49]!.id);
 assert(result.items.every(i=>i.receivedQuantity===null&&i.remainingReceiptQuantity===null&&i.requestLineId===null));
 assert.deepEqual(f.calls,['project','lines']);
});
test('allocation register denies unavailable Project before line query and only queries receipts with permission',async()=>{
 const denied=allocationDb(['procurement.po.view'],false);
 await assert.rejects(listXpProjectAllocations(denied.db as never,denied.auth as never,denied.access as never,denied.projectId,id('0')),ForbiddenException);
 assert.deepEqual(denied.calls,['project']);
 const allowed=allocationDb(['procurement.po.view','inventory.receipt.view','procurement.pr.view'],true);
 const result=await listXpProjectAllocations(allowed.db as never,allowed.auth as never,allowed.access as never,allowed.projectId,id('0'));
 assert.deepEqual(result.items.slice(0,3).map(i=>i.receivedQuantity),['2.0000','3.0000','0.0000']);
 assert(result.items.every(i=>i.requestLineId!==null&&i.remainingReceiptQuantity===null));
 assert.deepEqual(allowed.calls,['project','lines','receipt']);
});

test('current Project allocation register selects own current IDs before hydration and never exposes family metadata',async()=>{
 const f=allocationDb(['procurement.po.view'],true,true);
 const result=await listXpProjectAllocations(f.db as never,f.auth as never,f.access as never,f.projectId,id('0'),true);
 assert.equal(result.items.length,26);assert.equal(result.nextCursor,null);
 assert.deepEqual(f.calls,['project','current','lines']);
 assert(result.items.every(i=>!i.cancelled&&i.receivedQuantity===null&&i.remainingReceiptQuantity===null&&i.requestLineId===null));
 assert(!JSON.stringify(result).includes('SECRET_FULL_PO'));
});
test('current register denies missing hydrated candidate and denies foreign Project before candidate lookup',async()=>{
 const bad=allocationDb(['procurement.po.view'],true,true,true);
 await assert.rejects(listXpProjectAllocations(bad.db as never,bad.auth as never,bad.access as never,bad.projectId,id('0'),true),ForbiddenException);
 const denied=allocationDb(['procurement.po.view'],false,true);
 await assert.rejects(listXpProjectAllocations(denied.db as never,denied.auth as never,denied.access as never,denied.projectId,id('0'),true),ForbiddenException);
 assert.deepEqual(denied.calls,['project']);
});

test('current allocation totals use award-family receipt history and retain exact historical mode',async()=>{
 const f=allocationDb(['procurement.po.view','inventory.receipt.view'],true,true);
 const result=await listXpProjectAllocations(f.db as never,f.auth as never,f.access as never,f.projectId,id('0'),true);
 assert.deepEqual(result.items.slice(0,2).map(i=>i.receivedQuantity),['10.0000','0.0000']);
 assert.deepEqual(result.items.slice(0,2).map(i=>i.remainingReceiptQuantity),['8.0000','18.0000']);
 assert.deepEqual(f.calls,['project','current','lines','current-receipt']);
 assert(!JSON.stringify(result).includes('SECRET_FULL_PO'));
});
test('current allocation rejects cumulative receipt quantities above the approved ceiling',async()=>{
 const f=allocationDb(['procurement.po.view','inventory.receipt.view'],true,true,false,'18.0001');
 await assert.rejects(listXpProjectAllocations(f.db as never,f.auth as never,f.access as never,f.projectId,id('0'),true),ForbiddenException);
 assert.deepEqual(f.calls,['project','current','lines','current-receipt']);
});

test('dispatch history reports only known rolled-back database conflicts as a reload hint',async()=>{
 const auth={sessionId:id('1'),companyId:id('2'),userId:id('3'),roleCodes:[],
  permissions:['procurement.po.view'],csrfTokenHash:'synthetic'};
 for(const error of [
  new Prisma.PrismaClientKnownRequestError('Synthetic serialization abort',{code:'P2034',clientVersion:'synthetic'}),
  ...['40001','40P01','55P03'].map(code=>new Prisma.PrismaClientKnownRequestError('Synthetic SQL abort',{code:'P2010',clientVersion:'synthetic',meta:{code}}))
 ]){
  let attempts=0;const db={$transaction:async()=>{attempts++;throw error;}};
  await assert.rejects(readXpDispatch(db as never,auth as never,{} as never,id('4')),
   (e:unknown)=>e instanceof ConflictException&&(e.getResponse() as {code:string}).code==='XP_PO_RETRY');
  assert.equal(attempts,1);
 }
 for(const failure of [Error('Connection failure'),new ForbiddenException({code:'XP_READ_DENIED'}),
  new Prisma.PrismaClientKnownRequestError('Synthetic insufficient privilege',{code:'P2010',clientVersion:'synthetic',meta:{code:'42501'}})]){
  let attempts=0;const db={$transaction:async()=>{attempts++;throw failure;}};
  await assert.rejects(readXpDispatch(db as never,auth as never,{} as never,id('4')),e=>e===failure);
  assert.equal(attempts,1);
 }
});
