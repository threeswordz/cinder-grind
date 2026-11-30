import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import { xpRootDigest, assertXpChildRootReady, recordXpRootCheck, xpRootCheckOperationDigest, executeXpRootCheck, assertXpRootCurrentOrder } from './xp-root-binding';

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
 await assert.rejects(()=>recordXpRootCheck(context,{} as Parameters<typeof recordXpRootCheck>[1],{read:async()=>{throw new Error('must not read');}},'child',{requestKey:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',expectedRootVersion:1,reason:'Synthetic check'}),ForbiddenException);
});
test('root check issuance cannot manufacture a root from a legacy delivery',async()=>{
 const context={auth:{roleCodes:['PROCUREMENT_OFFICER'],permissions:['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'],companyId:'company'},tx:{receivingDelivery:{findFirst:async()=>({id:'child',projectId:'project',xpRootId:null,purchaseOrderId:'po'})}}} as unknown as Parameters<typeof recordXpRootCheck>[0];
 await assert.rejects(()=>recordXpRootCheck(context,{} as Parameters<typeof recordXpRootCheck>[1],{read:async()=>{throw new Error('must not read');}},'child',{requestKey:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',expectedRootVersion:1,reason:'Synthetic check'}),ForbiddenException);
});

test('root issuance denies invalid expected version or empty reason before reading any row',async()=>{
 const context={auth:{roleCodes:['PROCUREMENT_OFFICER'],permissions:['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'],companyId:'company'},tx:{}} as unknown as Parameters<typeof recordXpRootCheck>[0];
 for(const command of [{requestKey:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',expectedRootVersion:0,reason:'Valid'},{requestKey:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',expectedRootVersion:2147483647,reason:'Valid'},{requestKey:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',expectedRootVersion:1,reason:'  '}]){
  await assert.rejects(()=>recordXpRootCheck(context,{} as Parameters<typeof recordXpRootCheck>[1],{read:async()=>{throw Error('must not read');}},'child',command),ForbiddenException);
 }
});

test('root check operation digest binds root, child, version and exact reason',()=>{
 const command={requestKey:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',expectedRootVersion:1,reason:'Synthetic check'};
 const actor={companyId:'company',userId:'checker',sessionId:'session'};
 const digest=xpRootCheckOperationDigest(actor,'root','child',command);
 assert.match(digest,/^[0-9a-f]{64}$/);
 assert.equal(digest,xpRootCheckOperationDigest(actor,'root','child',{...command}));
 for(const other of [xpRootCheckOperationDigest(actor,'different','child',command),xpRootCheckOperationDigest(actor,'root','different',command),xpRootCheckOperationDigest(actor,'root','child',{...command,expectedRootVersion:2}),xpRootCheckOperationDigest(actor,'root','child',{...command,reason:'Other'}),xpRootCheckOperationDigest({...actor,sessionId:'other'},'root','child',command),xpRootCheckOperationDigest({...actor,userId:'other'},'root','child',command),xpRootCheckOperationDigest({...actor,companyId:'other'},'root','child',command)])assert.notEqual(other,digest);
});
test('root check denies malformed operation key before database access',async()=>{
 const context={auth:{roleCodes:['PROCUREMENT_OFFICER'],permissions:['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'],companyId:'company'},tx:{}} as unknown as Parameters<typeof recordXpRootCheck>[0];
 await assert.rejects(()=>recordXpRootCheck(context,{} as Parameters<typeof recordXpRootCheck>[1],{read:async()=>{throw Error('must not read');}},'child',{requestKey:'invalid',expectedRootVersion:1,reason:'Synthetic check'}),ForbiddenException);
});


test('root check command acquires Company fence before live-session denial and never reads custody or bytes',async()=>{
 const calls:string[]=[];
 const tx={
  $queryRaw:async(parts:TemplateStringsArray)=>{assert.match(parts.join(''),/xp_authority_epoch_shared/);calls.push('fence');return [{epoch:1n}];},
  userSession:{findUnique:async()=>{calls.push('session');return null;}},
  receivingDelivery:{findFirst:async()=>{throw Error('UNEXPECTED_CHILD_READ');}},
 };
 const prisma={$transaction:async(work:(client:typeof tx)=>Promise<unknown>,options:{isolationLevel:string})=>{
  assert.equal(options.isolationLevel,'Serializable');return work(tx);
 }};
 const request={companyId:'company',userId:'checker',sessionId:'session',roleCodes:['PROCUREMENT_OFFICER'],
  permissions:['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'],csrfTokenHash:'synthetic'};
 await assert.rejects(executeXpRootCheck(prisma as never,request as never,{} as never,
  {read:async()=>{throw Error('UNEXPECTED_STORAGE_READ');}},'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  {requestKey:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',expectedRootVersion:1,reason:'Synthetic check'}),ForbiddenException);
 assert.deepEqual(calls,['fence','session']);
});

test('root check and release cannot revive a cancelled latest approval',async()=>{
 const approved={id:'current',cancelledAt:null as Date|null,scopeKind:'CONSOLIDATED',projectId:null as string|null};
 let row:typeof approved|null=approved;
 const tx={purchaseOrder:{findFirst:async(query:unknown)=>{
  assert.deepEqual(query,{where:{companyId:'company',poNumber:'PO-1',approvalInstance:{approvalState:'APPROVED'}},orderBy:{revisionNo:'desc'},select:{id:true,cancelledAt:true,scopeKind:true,projectId:true}});
  return row;
 }}};
 const run=(orderId:string)=>assertXpRootCurrentOrder(tx as never,'company','PO-1',orderId);
 await run('current');await assert.rejects(run('old'),ForbiddenException);
 row={...approved,cancelledAt:new Date()};await assert.rejects(run('current'),ForbiddenException);await assert.rejects(run('old'),ForbiddenException);
 row={...approved,scopeKind:'SINGLE_PROJECT',projectId:'other'};await assert.rejects(run('current'),ForbiddenException);
 row=null;await assert.rejects(run('current'),ForbiddenException);
});
