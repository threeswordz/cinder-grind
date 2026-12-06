import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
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
 const approved={id:'current',companyId:'company',approvalInstanceId:'approval',approvalInstance:{id:'approval',companyId:'company',entityType:'PURCHASE_ORDER',entityId:'current',approvalState:'APPROVED',completedAt:new Date()},cancelledAt:null as Date|null,scopeKind:'CONSOLIDATED',projectId:null as string|null};
 let row:typeof approved|null=approved;
 const tx={purchaseOrder:{findFirst:async(query:unknown)=>{
  assert.deepEqual(query,{where:{companyId:'company',poNumber:'PO-1',approvalInstance:{approvalState:'APPROVED'}},orderBy:{revisionNo:'desc'},select:{id:true,companyId:true,approvalInstanceId:true,approvalInstance:{select:{id:true,companyId:true,entityType:true,entityId:true,approvalState:true,completedAt:true}},cancelledAt:true,scopeKind:true,projectId:true}});
  return row;
 }}};
 const run=(orderId:string)=>assertXpRootCurrentOrder(tx as never,'company','PO-1',orderId);
 await run('current');await assert.rejects(run('old'),ForbiddenException);
 row={...approved,cancelledAt:new Date()};await assert.rejects(run('current'),ForbiddenException);await assert.rejects(run('old'),ForbiddenException);
 row={...approved,scopeKind:'SINGLE_PROJECT',projectId:'other'};await assert.rejects(run('current'),ForbiddenException);
 row={...approved,approvalInstance:{...approved.approvalInstance,entityId:'different'}};await assert.rejects(run('current'),ForbiddenException);
 row=null;await assert.rejects(run('current'),ForbiddenException);
});

/** Recording-transaction proof of the actual check adapter. No PostgreSQL
 * constraint, persisted RETURN transaction or HTTP admission is inferred. */
test('central root check verifies actual bytes, creates independent child bindings and rechecks a returned version',async()=>{
 const uuid=(n:string)=>n.repeat(8)+'-'+n.repeat(4)+'-4'+n.repeat(3)+'-8'+n.repeat(3)+'-'+n.repeat(12);
 const companyId=uuid('1'),maker=uuid('2'),checker=uuid('3'),projectA=uuid('4'),projectB=uuid('5'),poId=uuid('6'),rootId=uuid('7'),warehouseId=uuid('8'),supplierId=uuid('9'),materialId=uuid('a'),uomId=uuid('b'),physicalId=uuid('c');
 const permissions=['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'];
 const auth={companyId,userId:checker,sessionId:uuid('d'),roleCodes:['PROCUREMENT_OFFICER'],permissions};
 const decimal=(value:number)=>new Prisma.Decimal(value);
 const receivedAt=new Date('2026-11-30T12:00:00.000Z'),poLinkDueAt=new Date('2026-12-02T12:00:00.000Z');
 const poLines=[projectA,projectB].map((projectId,i)=>{
  const key=(suffix:string)=>String(i+1)+'-'+suffix;
  const rfqId=key('rfq'),rfqLineId=key('rfq-line'),purchaseRequestLineId=key('pr-line'),supplierQuotationId=key('quote'),supplierQuotationLineId=key('quote-line');
  const quantity=decimal(i===0?18:2);
  return {id:key('po-line'),allocationCompanyId:companyId,allocationProjectId:projectId,quotationAwardId:key('award'),lineType:'MATERIAL',materialId,uomId,quantity,
   purchaseRequestLineId,rfqId,rfqLineId,supplierQuotationId,supplierQuotationLineId,
   purchaseRequestLine:{materialId,lineType:'MATERIAL',uomId,purchaseRequest:{companyId,projectId}},
   rfq:{companyId,projectId},rfqLine:{rfqId,purchaseRequestLineId,uomId,lineType:'MATERIAL'},
   supplierQuotation:{companyId,rfqId,supplierId},supplierQuotationLine:{supplierQuotationId,rfqLineId,uomId},
   quotationAward:{rfqId,rfqLineId,supplierQuotationId,supplierQuotationLineId,supplierId,uomId,quantity},
   material:{isActive:true,companyId},uom:{isActive:true,companyId}};
 });
 const po={id:poId,companyId,scopeKind:'CONSOLIDATED',projectId:null,poNumber:'PO-SYNTHETIC',revisionNo:0,supplierId,cancelledAt:null,approvalInstanceId:'po-approval',approvalInstance:{id:'po-approval',companyId,entityType:'PURCHASE_ORDER',entityId:poId,approvalState:'APPROVED',completedAt:receivedAt},lines:poLines};
 const children=poLines.map((p,i)=>({
  id:i===0?uuid('e'):uuid('f'),companyId,projectId:p.allocationProjectId,xpRootId:rootId,purchaseOrderId:poId,supplierId,warehouseId,
  receivedAt,poLinkDueAt,status:'HELD',version:1,createdByUserId:maker,checkedByUserId:null as string|null,checkedAt:null as Date|null,checkNote:null as string|null,qualityRequired:false,
  lines:[{id:String(i)+'-child-line',xpRootId:rootId,xpRootLineId:physicalId,purchaseOrderLineId:p.id,lineNo:1,materialId,uomId,observedQuantity:p.quantity,goodQuantity:p.quantity,condition:'NORMAL',note:'Synthetic'}]
 }));
 const bytes=Buffer.from('%PDF-synthetic'),checksum=createHash('sha256').update(bytes).digest('hex');
 const owners=['DELIVERY_NOTE','RECEIVER_SIGNATURE','CONDITION_PHOTO'].map((purpose,i)=>{
  const documentId='doc-'+i;
  return {documentId,evidence:[{id:'evidence-'+i,documentId,purpose,checksum,signatureConfirmed:purpose==='RECEIVER_SIGNATURE',recordedByUserId:maker,recordedAt:receivedAt,supersedesId:null}],
   document:{isActive:true,companyId,storageProvider:'LOCAL',mimeType:'application/pdf',checksum,storageKey:documentId,fileSizeBytes:bytes.length,links:[{entityType:'XP_DELIVERY_ROOT',entityId:rootId}]}};
 });
 const root={id:rootId,companyId,purchaseOrderId:poId,purchaseOrder:po,supplierId,warehouseId,receivedAt,poLinkDueAt,createdByUserId:maker,
  receiverName:'Synthetic',externalReference:null,captureDigest:'a'.repeat(64),status:'HELD',version:1,supplier:{isActive:true},warehouse:{isActive:true,projectId:null},
  lines:[{id:physicalId,physicalLineNo:1,materialId,uomId,observedQuantity:decimal(20),goodQuantity:decimal(20)}],children,owners};
 const checks:Array<Record<string,unknown>>=[],bindings:Array<Record<string,unknown>>=[],events:Array<Record<string,unknown>>=[],audits:Array<Record<string,unknown>>=[];
 let originCount=0,reads=0,tamper=false;
 const tx={
  $queryRaw:async(parts:TemplateStringsArray,...args:unknown[])=>{
   const sql=parts.join('?');
   if(sql.includes('pg_try_advisory_xact_lock'))return [{acquired:true}];
   if(sql.includes('FROM public.purchase_orders'))return [{id:poId}];
   if(sql.includes('FROM public.xp_delivery_roots'))return [{id:rootId}];
   if(sql.includes('FROM public.receiving_deliveries'))return children.map(c=>({id:c.id}));
   if(sql.includes('FROM public.documents'))return [{id:args[0]}];
   if(sql.includes('erp_receiving_snapshot'))return [{facts:{id:args[0]}}];
   throw Error('Unexpected SQL '+sql);
  },
  $executeRaw:async(parts:TemplateStringsArray)=>{assert(parts.join('').includes('xp_check_origin_record'));originCount++;return 1;},
  receivingDelivery:{findFirst:async()=>children[0],updateMany:async({where,data}:{where:{id:string;version:number};data:Record<string,unknown>})=>{
   const c=children.find(x=>x.id===where.id&&x.version===where.version);if(!c)return {count:0};Object.assign(c,data);return {count:1};}},
  project:{findFirst:async()=>({id:projectA}),findMany:async()=>[{id:projectA},{id:projectB}]},
  purchaseOrder:{findFirst:async()=>po},purchaseOrderLine:{findMany:async()=>poLines},
  xpDeliveryRoot:{findFirst:async()=>root,updateMany:async({where,data}:{where:{version:number};data:Record<string,unknown>})=>{
   if(root.version!==where.version)return {count:0};Object.assign(root,data);return {count:1};}},
  xpRootCheck:{findFirst:async({where}:{where:Record<string,unknown>})=>checks.find(c=>Object.entries(where).every(([k,v])=>c[k]===v))??null,
   create:async({data}:{data:Record<string,unknown>})=>{checks.push(data);return data;}},
  xpReceivingCheckOrigin:{findFirst:async({where}:{where:{checkId:string}})=>checks.some(c=>c.id===where.checkId)?{
   checkId:where.checkId,checkerUserId:checker,originSessionId:auth.sessionId,authorityEpoch:1n,projectIds:[projectA,projectB],
   roleCodes:auth.roleCodes,permissionCodes:permissions,invalidation:null,checker:{id:checker,companyId,isActive:true,email:'synthetic@example.invalid',displayName:'Checker',
   company:{isActive:true},employee:{id:uuid('0'),companyId,isActive:true},userRoles:[{companyId,role:{companyId,isActive:true,roleCode:'PROCUREMENT_OFFICER',
    rolePermissions:permissions.map(permissionCode=>({permission:{permissionCode}}))}}]}}:null},
  goodsReceipt:{count:async()=>0},receivingProjectPolicy:{findFirst:async()=>({projectId:projectA})},
  xpChildVerifiedBinding:{findFirst:async({where}:{where:Record<string,unknown>})=>bindings.find(b=>Object.entries(where).every(([k,v])=>b[k]===v))??null,
   createMany:async({data}:{data:Array<Record<string,unknown>>})=>{bindings.push(...data);return {count:data.length};}},
  receivingDeliveryEvent:{create:async({data}:{data:Record<string,unknown>})=>{events.push(data);return data;}},
  auditLog:{create:async({data}:{data:Record<string,unknown>})=>{audits.push(data);return data;}}
 };
 const context={tx,auth,epoch:1n} as never,access={scopeWhere:async()=>({id:{in:[projectA,projectB]}})} as never;
 const storage={read:async()=>{reads++;return tamper?Buffer.from('changed'):bytes;}};
 const command={requestKey:uuid('1'),expectedRootVersion:1,reason:'Independent check'};
 await recordXpRootCheck(context,access,storage,children[0]!.id,command);
 assert.equal(root.status,'CHECKED');assert.equal(root.version,2);assert.equal(checks.length,1);assert.equal(originCount,1);
 assert.equal(bindings.length,2);assert.equal(events.length,2);assert.equal(audits.length,1);assert.equal(reads,3);
 assert(children.every(c=>c.status==='CHECKED'&&c.checkedByUserId===checker&&c.version===2));
 await recordXpRootCheck(context,access,storage,children[0]!.id,command);
 assert.equal(checks.length,1);assert.equal(bindings.length,2);assert.equal(events.length,2);assert.equal(reads,6);
 tamper=true;await assert.rejects(recordXpRootCheck(context,access,storage,children[0]!.id,command),ForbiddenException);
 tamper=false;
 // Model the persisted state after RETURN; the actual lifecycle adapter has
 // its own regression. Historical proof/bindings must not be reused.
 root.status='HELD';root.version=3;for(const c of children)Object.assign(c,{status:'HELD',version:3,checkedByUserId:null,checkedAt:null,checkNote:null});
 await assert.rejects(recordXpRootCheck(context,access,storage,children[0]!.id,command),ForbiddenException);
 await recordXpRootCheck(context,access,storage,children[0]!.id,{...command,requestKey:uuid('2'),expectedRootVersion:3});
 assert.equal(root.version,4);assert.equal(checks.length,2);assert.equal(originCount,2);
 assert.equal(bindings.length,4);assert.equal(events.length,4);assert.equal(audits.length,2);
 assert(children.every(c=>c.status==='CHECKED'&&c.version===4));
 assert.notEqual(checks[0]!.id,checks[1]!.id);
});
