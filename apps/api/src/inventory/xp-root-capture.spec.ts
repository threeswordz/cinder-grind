import assert from 'node:assert/strict';
import test from 'node:test';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {normalizeXpRootCapture} from './xp-root-capture';
const id=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const fixture=()=>({requestKey:id('1'),orderId:id('2'),warehouseId:id('3'),receivedAt:'2026-11-30T12:00:00.000Z',
 receiverName:'Synthetic receiver',reason:'Synthetic capture',physicalLines:[{materialId:id('4'),uomId:id('5'),observedQuantity:'10',goodQuantity:'9'}],
 allocations:[{physicalLineNo:1,purchaseOrderLineId:id('6'),observedQuantity:'4',goodQuantity:'4',condition:'NORMAL',note:'Normal',qualityRequired:false},
 {physicalLineNo:1,purchaseOrderLineId:id('7'),observedQuantity:'6',goodQuantity:'5',condition:'DAMAGED',note:'Damage',qualityRequired:true}]});
test('physical root conserves exact observed and accepted quantities independently',()=>{
 const f=fixture();const n=normalizeXpRootCapture(f);assert.equal(n.physicalLines[0]!.observedQuantity,'10.0000');
 f.allocations.reverse();assert.deepEqual(normalizeXpRootCapture(f),n);
 f.allocations[0]!.goodQuantity='4';assert.throws(()=>normalizeXpRootCapture(f),ConflictException);
});
test('duplicate source and invented allocation Project deny before transaction',()=>{
 const f=fixture();f.allocations[0]!.purchaseOrderLineId=f.allocations[1]!.purchaseOrderLineId;
 assert.throws(()=>normalizeXpRootCapture(f),ForbiddenException);
 const g=fixture();assert.throws(()=>normalizeXpRootCapture({...g,allocations:[{...g.allocations[0],projectId:id('8')},g.allocations[1]]}),ForbiddenException);
});
