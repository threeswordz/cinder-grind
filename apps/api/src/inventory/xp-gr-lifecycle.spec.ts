import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {ForbiddenException} from '@nestjs/common';
import {normalizeXpGrCreate,GoodsReceiptService,xpGrPayloadHash} from './goods-receipt.service';
const id=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
const input={requestKey:id('1'),childId:id('2'),expectedChildVersion:2,remarks:' Synthetic '};
test('consolidated GR derives source quantities from the checked child, never caller lines or Project',()=>{
 assert.deepEqual(normalizeXpGrCreate(input),{...input,remarks:'Synthetic'});
 for(const extra of [{projectId:id('3')},{lines:[{quantity:'100'}]},{purchaseOrderId:id('4')},{warehouseId:id('5')}])
  assert.throws(()=>normalizeXpGrCreate({...input,...extra}),ForbiddenException);
});
test('revoked session denies consolidated create, submit, approve and reverse before receipt or root lookup',async()=>{
 const calls:string[]=[];
 const tx={$queryRaw:async()=>{calls.push('fence');return [{epoch:1n}];},userSession:{findUnique:async()=>{calls.push('session');return null;}}};
 const db={$transaction:async(work:(client:typeof tx)=>Promise<unknown>)=>work(tx)};
 const service=new GoodsReceiptService(db as never,{} as never,{} as never,{} as never,{} as never,{} as never);
 const auth={sessionId:id('3'),companyId:id('4'),userId:id('5'),roleCodes:['PROCUREMENT_OFFICER'],
  permissions:['inventory.receipt.create','inventory.receipt.submit','inventory.receipt.approve','inventory.receipt.reverse'],csrfTokenHash:'synthetic'} as never;
 const ctx={auth},storage={read:async()=>{throw Error('UNEXPECTED_BYTES');}};
 await assert.rejects(service.createConsolidatedXp(ctx,storage,input),ForbiddenException);
 await assert.rejects(service.submitConsolidatedXp(ctx,storage,id('6'),'GR','2026-11-30'),ForbiddenException);
 await assert.rejects(service.decideConsolidatedXp(ctx,storage,id('6'),'APPROVE','post'),ForbiddenException);
 await assert.rejects(service.reverseConsolidatedXp(ctx,id('6'),'reverse','Synthetic reversal'),ForbiddenException);
 assert.deepEqual(calls,['fence','session','fence','session','fence','session','fence','session']);
});

test('terminal replay binds actor, Company, receipt, action, key and exact reason/comment',()=>{
 const actor={companyId:id('1'),userId:id('2')};
 const hash=xpGrPayloadHash(actor,id('3'),'POST','key','comment');
 assert.match(hash,/^[0-9a-f]{64}$/);
 assert.equal(xpGrPayloadHash({...actor},id('3'),'POST','key','comment'),hash);
 for(const other of [xpGrPayloadHash({...actor,userId:id('4')},id('3'),'POST','key','comment'),
  xpGrPayloadHash({...actor,companyId:id('4')},id('3'),'POST','key','comment'),
  xpGrPayloadHash(actor,id('4'),'POST','key','comment'),xpGrPayloadHash(actor,id('3'),'REVERSE','key','comment'),
  xpGrPayloadHash(actor,id('3'),'POST','other','comment'),xpGrPayloadHash(actor,id('3'),'POST','key',null)])
  assert.notEqual(other,hash);
});
