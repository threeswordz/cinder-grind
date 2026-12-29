import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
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

test('terminal replay binds actor, Company, originating session, receipt, action, key and exact reason/comment',()=>{
 const actor={companyId:id('1'),userId:id('2'),sessionId:id('9')};
 const hash=xpGrPayloadHash(actor,id('3'),'POST','key','comment');
 assert.match(hash,/^[0-9a-f]{64}$/);
 assert.equal(xpGrPayloadHash({...actor},id('3'),'POST','key','comment'),hash);
 const reversed=xpGrPayloadHash(actor,id('3'),'REVERSE','key','comment');
 assert.equal(xpGrPayloadHash({...actor},id('3'),'REVERSE','key','comment'),reversed);
 assert.notEqual(xpGrPayloadHash({...actor,sessionId:id('4')},id('3'),'REVERSE','key','comment'),reversed);
 for(const other of [xpGrPayloadHash({...actor,userId:id('4')},id('3'),'POST','key','comment'),
  xpGrPayloadHash({...actor,companyId:id('4')},id('3'),'POST','key','comment'),
  xpGrPayloadHash({...actor,sessionId:id('4')},id('3'),'POST','key','comment'),
  xpGrPayloadHash({...actor,sessionId:id('4')},id('3'),'REVERSE','key','comment'),
  xpGrPayloadHash(actor,id('4'),'POST','key','comment'),xpGrPayloadHash(actor,id('3'),'REVERSE','key','comment'),
  xpGrPayloadHash(actor,id('3'),'POST','other','comment'),xpGrPayloadHash(actor,id('3'),'POST','key',null)])
  assert.notEqual(other,hash);
});

test('consolidated reversal locks historical allocation Projects before root rows and aborts on busy custody lock',async()=>{
 const companyId=id('1'),userId=id('2'),sessionId=id('3'),projectA=id('4'),projectB=id('5'),poId=id('6'),receiptId=id('7'),childId=id('8');
 const permissions=['inventory.receipt.reverse','inventory.receipt.view'];
 const calls:string[]=[];
 const tx={
  $queryRaw:async(parts:TemplateStringsArray,...args:unknown[])=>{
   const sql=parts.join('?');
   if(sql.includes('xp_authority_epoch_shared')){calls.push('fence');return [{epoch:1n}];}
   if(sql.includes('xp_session_effective_expiry'))return [{expiresAt:new Date(Date.now()+60000)}];
   if(sql.includes('pg_try_advisory_xact_lock')){const key=String(args[0]);calls.push(key);return [{acquired:key!=='receiving-project:'+projectB}];}
   if(sql.includes('FROM public.purchase_orders')){calls.push('po-row');return [{id:poId}];}
   throw Error('Unexpected downstream SQL: '+sql);
  },
  userSession:{findUnique:async()=>({revokedAt:null,expiresAt:new Date(Date.now()+60000),user:{
   id:userId,companyId,isActive:true,email:'synthetic@example.invalid',displayName:'Synthetic',company:{id:companyId,isActive:true},
   employee:{id:id('9'),companyId,isActive:true},userRoles:[{companyId,role:{companyId,isActive:true,roleCode:'PROJECT_MANAGER',
    rolePermissions:permissions.map(permissionCode=>({permission:{permissionCode}}))}}]}})},
  goodsReceipt:{findFirst:async()=>({id:receiptId,projectId:projectA,deliveryId:childId,purchaseOrderId:poId})},
  project:{findFirst:async()=>({id:projectA})},
  purchaseOrder:{findFirst:async()=>({id:poId,poNumber:'PO-TEST',projectId:null})},
  purchaseOrderLine:{findMany:async()=>[
   {quotationAwardId:id('b'),allocationCompanyId:companyId,allocationProjectId:projectB},
   {quotationAwardId:id('a'),allocationCompanyId:companyId,allocationProjectId:projectA}]},
  receivingDelivery:{findFirst:async()=>{throw Error('Custody rows must not be read after busy Project lock');}}
 };
 const db={$transaction:async(work:(client:typeof tx)=>Promise<unknown>)=>work(tx)};
 const access={scopeWhere:async()=>({id:{in:[projectA]}})};
 const service=new GoodsReceiptService(db as never,access as never,{} as never,{} as never,{} as never,{} as never);
 const auth={companyId,userId,sessionId,roleCodes:['PROJECT_MANAGER'],permissions,csrfTokenHash:'synthetic'} as never;
 await assert.rejects(service.reverseConsolidatedXp({auth},receiptId,'reverse-key','Synthetic reversal'),ConflictException);
 assert.deepEqual(calls.filter(k=>k.startsWith('receiving-project:')),['receiving-project:'+projectA,'receiving-project:'+projectB]);
 assert(calls.indexOf('receiving-project:'+projectA)>calls.indexOf('receipt-award:'+id('b')));
});

test('explicit XP GR transaction abort is a reload conflict; ambiguous failure is not retried',async()=>{
 const context={auth:{sessionId:id('3'),companyId:id('4'),userId:id('5'),roleCodes:[],permissions:[],csrfTokenHash:'synthetic'} as never};
 const storage={read:async()=>{throw Error('UNEXPECTED_BYTES');}};
 for(const error of [
  new Prisma.PrismaClientKnownRequestError('Synthetic serialization abort',{code:'P2034',clientVersion:'synthetic'}),
  ...['40001','40P01','55P03'].map(code=>new Prisma.PrismaClientKnownRequestError('Synthetic database abort',{code:'P2010',clientVersion:'synthetic',meta:{code}}))
 ]){
  let attempts=0;
  const db={$transaction:async()=>{attempts++;throw error;}};
  const service=new GoodsReceiptService(db as never,{} as never,{} as never,{} as never,{} as never,{} as never);
  for(const work of [
   ()=>service.createConsolidatedXp(context,storage,input),
   ()=>service.submitConsolidatedXp(context,storage,id('6'),'GR'),
   ()=>service.decideConsolidatedXp(context,storage,id('6'),'APPROVE','post-key'),
   ()=>service.reverseConsolidatedXp(context,id('6'),'reverse-key','Synthetic reversal')
  ])await assert.rejects(work(),e=>e instanceof ConflictException&&(e.getResponse() as {code:string}).code==='XP_GR_RETRY');
  assert.equal(attempts,4);
 }
 const failure=Error('Ambiguous commit outcome');let attempts=0;
 const db={$transaction:async()=>{attempts++;throw failure;}};
 const service=new GoodsReceiptService(db as never,{} as never,{} as never,{} as never,{} as never,{} as never);
 await assert.rejects(service.decideConsolidatedXp(context,storage,id('6'),'APPROVE','post-key'),e=>e===failure);
 assert.equal(attempts,1);
});
