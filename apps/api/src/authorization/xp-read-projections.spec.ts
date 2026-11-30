import assert from 'node:assert/strict';
import test from 'node:test';
import {ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {projectXpChild,readXpChild,readXpPo} from './xp-read-projections';
const id=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
function fixture(){
 const companyId=id('1'),projectId=id('2'),root=id('3'),po=id('4'),warehouseId=id('5'),materialId=id('6'),uomId=id('7');
 const child={id:id('8'),companyId,projectId,warehouseId,receivedAt:new Date('2026-11-30T12:00:00Z'),
 poLinkDueAt:new Date('2026-12-02T12:00:00Z'),status:'HELD',version:1,qualityRequired:false,xpRootId:root,purchaseOrderId:po,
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
 assert.deepEqual(Object.keys(dto).sort(),['id','projectId','warehouseId','receivedAt','poLinkDueAt','status','version','qualityRequired','receipt','lines'].sort());
 const json=JSON.stringify(dto);
 for(const hidden of [child.xpRootId,child.purchaseOrderId,child.lines[0]!.xpRootLineId,'SECRET_EVIDENCE','SECRET_RECEIVER'])assert(!json.includes(hidden));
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
