import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import { xpRootDigest, assertXpChildRootReady } from './xp-root-binding';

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
