import assert from 'node:assert/strict';
import test from 'node:test';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {assertXpRootLifecycleActor,xpRootLifecycleDigest,changeXpRoot} from './xp-root-lifecycle';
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

test('replacement input requires exact predecessor and version without changing ordinary capture digest shape',()=>{
 const f=fixture(),original=normalizeXpRootCapture(f);
 assert(!('supersedesId' in original));
 assert.throws(()=>normalizeXpRootCapture({...f,supersedesId:id('8')}),Error);
 assert.throws(()=>normalizeXpRootCapture({...f,expectedRootVersion:2}),ForbiddenException);
 const next=normalizeXpRootCapture({...f,supersedesId:id('8'),expectedRootVersion:2});
 assert.equal(next.supersedesId,id('8'));assert.equal(next.expectedRootVersion,2);assert.equal(next.receivedAt,f.receivedAt);
});
test('root return is independent; void belongs only to original root and child maker',()=>{
 const maker=id('1'),checker=id('2'),base=['inventory.receiving.view','inventory.receipt.view','documents.document.view'];
 const auth={userId:checker,permissions:[...base,'inventory.receiving.check','inventory.receiving.edit'],roleCodes:['PROCUREMENT_OFFICER']};
 assert.doesNotThrow(()=>assertXpRootLifecycleActor(auth,[maker,maker],'RETURN'));
 assert.throws(()=>assertXpRootLifecycleActor({...auth,userId:maker},[maker],'RETURN'),ForbiddenException);
 assert.throws(()=>assertXpRootLifecycleActor(auth,[maker],'VOID'),ForbiddenException);
 assert.doesNotThrow(()=>assertXpRootLifecycleActor({...auth,userId:maker},[maker,maker],'VOID'));
 assert.throws(()=>assertXpRootLifecycleActor({...auth,userId:maker},[maker,checker],'VOID'),ForbiddenException);
 assert.throws(()=>assertXpRootLifecycleActor({...auth,permissions:base},[maker],'RETURN'),ForbiddenException);
});
test('return and void operation receipts bind exact root, action, origin session and version',()=>{
 const auth={companyId:id('1'),userId:id('2'),sessionId:id('3')},root=id('4'),input={requestKey:id('5'),expectedRootVersion:3,reason:'Correction'};
 const digest=xpRootLifecycleDigest(auth,root,'RETURN',input);
 assert.match(digest,/^[0-9a-f]{64}$/);assert.equal(digest,xpRootLifecycleDigest(auth,root,'RETURN',input));
 for(const d of [xpRootLifecycleDigest(auth,root,'VOID',input),xpRootLifecycleDigest(auth,id('6'),'RETURN',input),
  xpRootLifecycleDigest({...auth,sessionId:id('7')},root,'RETURN',input),xpRootLifecycleDigest(auth,root,'RETURN',{...input,expectedRootVersion:4})])assert.notEqual(d,digest);
});
test('revoked session blocks return and void before custody access',async()=>{
 const calls:string[]=[];
 const tx={$queryRaw:async()=>{calls.push('fence');return [{epoch:1n}];},userSession:{findUnique:async()=>{calls.push('session');return null;}}};
 const db={$transaction:async(work:(txArg:typeof tx)=>Promise<unknown>)=>work(tx)};
 const auth={companyId:id('1'),userId:id('2'),sessionId:id('3'),permissions:[],roleCodes:[],csrfTokenHash:'synthetic'};
 for(const action of ['RETURN','VOID'] as const)await assert.rejects(changeXpRoot(db as never,auth as never,{} as never,id('4'),action,
  {requestKey:id('5'),expectedRootVersion:1,reason:'Correction'}),ForbiddenException);
 assert.deepEqual(calls,['fence','session','fence','session']);
});
