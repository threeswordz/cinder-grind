import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import { xpRootDigest, assertXpChildRootReady, recordXpRootCheck } from './xp-root-binding';

test('root proof digest is deterministic and separates evidence, child and fact domains',()=>{
 const tuples=[['root','child','1.0000']];
 assert.equal(xpRootDigest('facts',tuples),xpRootDigest('facts',tuples));
 assert.notEqual(xpRootDigest('facts',tuples),xpRootDigest('evidence',tuples));
 assert.notEqual(xpRootDigest('facts',tuples),xpRootDigest('child-lines',tuples));
 assert.notEqual(xpRootDigest('facts',tuples),xpRootDigest('facts',[['root','child','2.0000']]));
});
test('root release denies missing capabilities before access or storage',async()=>{
 const context={auth:{permissions:[],companyId:'company'},tx:{}} as unknown as Parameters<typeof assertXpChildRootReady>[0];
 await assert.rejects(()=>assertXpChildRootReady(context,{} as Parameters<typeof assertXpChildRootReady>[1],
  {read:async()=>{throw new Error('must not read');}},'child','APPROVE'),ForbiddenException);
});
test('legacy receiving row cannot acquire root proof through the release verifier',async()=>{
 const context={auth:{permissions:['inventory.receipt.approve','inventory.receiving.view','documents.document.view'],companyId:'company'},
  tx:{receivingDelivery:{findFirst:async()=>({id:'child',projectId:'project',xpRootId:null,purchaseOrderId:'po'})}}} as unknown as Parameters<typeof assertXpChildRootReady>[0];
 await assert.rejects(()=>assertXpChildRootReady(context,{} as Parameters<typeof assertXpChildRootReady>[1],
  {read:async()=>{throw new Error('must not read');}},'child','APPROVE'),ForbiddenException);
});

test('root check issuance denies an otherwise permitted actor without the independent checker role',async()=>{
 const context={auth:{roleCodes:['PROJECT_MANAGER'],permissions:['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'],companyId:'company'},tx:{}} as unknown as Parameters<typeof recordXpRootCheck>[0];
 await assert.rejects(()=>recordXpRootCheck(context,{} as Parameters<typeof recordXpRootCheck>[1],{read:async()=>{throw new Error('must not read');}},'child',{expectedRootVersion:1,reason:'Synthetic check'}),ForbiddenException);
});
test('root check issuance cannot manufacture a root from a legacy delivery',async()=>{
 const context={auth:{roleCodes:['PROCUREMENT_OFFICER'],permissions:['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'],companyId:'company'},tx:{receivingDelivery:{findFirst:async()=>({id:'child',projectId:'project',xpRootId:null,purchaseOrderId:'po'})}}} as unknown as Parameters<typeof recordXpRootCheck>[0];
 await assert.rejects(()=>recordXpRootCheck(context,{} as Parameters<typeof recordXpRootCheck>[1],{read:async()=>{throw new Error('must not read');}},'child',{expectedRootVersion:1,reason:'Synthetic check'}),ForbiddenException);
});

test('root issuance denies invalid expected version or empty reason before reading any row',async()=>{
 const context={auth:{roleCodes:['PROCUREMENT_OFFICER'],permissions:['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'],companyId:'company'},tx:{}} as unknown as Parameters<typeof recordXpRootCheck>[0];
 for(const command of [{expectedRootVersion:0,reason:'Valid'},{expectedRootVersion:2147483647,reason:'Valid'},{expectedRootVersion:1,reason:'  '}]){
  await assert.rejects(()=>recordXpRootCheck(context,{} as Parameters<typeof recordXpRootCheck>[1],{read:async()=>{throw Error('must not read');}},'child',command),ForbiddenException);
 }
});
