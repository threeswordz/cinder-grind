import assert from 'node:assert/strict';
import test from 'node:test';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {assertXpRootLifecycleActor,xpRootLifecycleDigest,changeXpRoot} from './xp-root-lifecycle';
import {Prisma} from '@prisma/client';
import {captureXpDeliveryRoot,normalizeXpRootCapture} from './xp-root-capture';
import {lockXpReceivingProjects} from './xp-receiving-locks';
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

/** Exercise the real capture/family/fence adapters against a recording transaction.
 * Not a PostgreSQL constraint or HTTP admission test. */
function captureFixture(){
 const companyId=id('a'),userId=id('b'),sessionId=id('c'),projectA=id('d'),projectB=id('e'),supplierId=id('f');
 const permissions=['inventory.receiving.view','inventory.receiving.capture','inventory.receiving.link_po','inventory.receipt.view','inventory.receiving.edit','documents.document.view','inventory.receiving.check'];
 const auth={companyId,userId,sessionId,permissions,roleCodes:['PROCUREMENT_OFFICER'],csrfTokenHash:'synthetic'};
 const source=(lineId:string,projectId:string,awardId:string,quantity:string)=>({
  id:lineId,allocationCompanyId:companyId,allocationProjectId:projectId,quotationAwardId:awardId,
  lineType:'MATERIAL',materialId:id('4'),uomId:id('5'),quantity:new Prisma.Decimal(quantity),
  purchaseRequestLine:{purchaseRequest:{companyId,projectId}},rfq:{companyId,projectId},supplierQuotation:{companyId,supplierId}
 });
 const order={id:id('2'),companyId,scopeKind:'CONSOLIDATED',projectId:null,currencyCode:'THB',supplierId,poNumber:'PO-TEST',
  revisionNo:0,previousRevisionId:null,approvalInstanceId:id('9'),approvalInstance:{id:id('9'),companyId,entityType:'PURCHASE_ORDER',entityId:id('2'),approvalState:'APPROVED',completedAt:new Date('2026-11-30T01:00:00Z')},
  submittedAt:new Date('2026-11-30T00:00:00Z'),submittedByUserId:userId,cancelledAt:null,
  lines:[source(id('6'),projectA,id('a'),'18'),source(id('7'),projectB,id('b'),'2')]};
 const roots:Array<Record<string,unknown>>=[],physical:Array<Record<string,unknown>>=[],children:Array<Record<string,unknown>>=[],
  allocations:Array<Record<string,unknown>>=[],events:Array<Record<string,unknown>>=[],audits:Array<Record<string,unknown>>=[];
 const calls:string[]=[];
 const checker={...auth,userId:id('1'),sessionId:id('0')};
 const warehouseProjects=new Map<string,string|null>([[id('3'),null],[id('d'),projectA],[id('e'),projectB]]);
 let warehouseId=id('3'),blockedProject:string|null=null,linkedReceiptCount=0,driftCaptureReadback=false;
 const quantityRow=(r:Record<string,unknown>)=>({...r,observedQuantity:new Prisma.Decimal(String(r.observedQuantity)),goodQuantity:new Prisma.Decimal(String(r.goodQuantity))});
 const visible=[projectA,projectB];
 const tx={
  $queryRaw:async(parts:TemplateStringsArray,...args:unknown[])=>{
   const sql=parts.join('?');
   if(sql.includes('xp_authority_epoch_shared')){calls.push('fence');return [{epoch:1n}];}
   if(sql.includes('xp_session_effective_expiry'))return [{expiresAt:new Date(Date.now()+60000)}];
   // The commit deadline: the database clock and the transaction time limit.
   if(sql.includes('transaction_timestamp()'))return [{left_ms:'60000',armed_ms:'0',elapsed_ms:'0'}];
   if(sql.includes("set_config('transaction_timeout'"))return [];
   if(sql.includes('pg_try_advisory_xact_lock')){calls.push(String(args[0]));return [{acquired:args[0]!==('receiving-project:'+blockedProject)}];}
   if(sql.includes('FROM public.purchase_orders'))return [{id:order.id}];
   if(sql.includes('FROM public.xp_delivery_roots')){calls.push('root-row');return [{id:args[0]}];}
   if(sql.includes('FROM public.receiving_deliveries'))return children.filter(c=>c.xpRootId===args[0]).map(c=>({id:c.id})).sort((a,b)=>String(a.id).localeCompare(String(b.id)));
   if(sql.includes('erp_receiving_snapshot'))return [{facts:{id:args[0]}}];
   throw Error('Unexpected SQL: '+sql);
  },
  userSession:{findUnique:async({where}:{where:{id:string}})=>({revokedAt:null,expiresAt:new Date(Date.now()+60000),user:{
   id:where.id===checker.sessionId?checker.userId:userId,companyId,isActive:true,email:'synthetic@example.invalid',displayName:'Synthetic',
   company:{id:companyId,isActive:true},employee:{id:id('8'),companyId,isActive:true},
   userRoles:[{companyId,role:{companyId,isActive:true,roleCode:'PROCUREMENT_OFFICER',rolePermissions:permissions.map(permissionCode=>({permission:{permissionCode}}))}}]
  }})},
  purchaseOrder:{findFirst:async()=>order,findMany:async()=>[order]},
  project:{findMany:async()=>visible.map(id=>({id}))},
  supplier:{findFirst:async()=>({id:supplierId})},
  warehouse:{findFirst:async({where}:{where:{id:string}})=>warehouseProjects.has(where.id)?{id:where.id,projectId:warehouseProjects.get(where.id)}:null},
  receivingProjectPolicy:{findFirst:async()=>({projectId:projectA})},
  material:{findFirst:async()=>({id:id('4')})},unitOfMeasure:{findFirst:async()=>({id:id('5')})},
  xpDeliveryRoot:{
   findFirst:async({where,include}:{where:Record<string,unknown>;include?:unknown})=>{
    const root=roots.find(x=>Object.entries(where).every(([k,v])=>x[k]===v));
    if(!root)return null;
    const childRows=children.filter(c=>c.xpRootId===root.id).sort((a,b)=>String(a.id).localeCompare(String(b.id))).map(c=>({...c}));
    const full=!!include&&'lines' in (include as object);
    if(full){const rows=physical.filter(p=>p.rootId===root.id).map(quantityRow);
     if(driftCaptureReadback&&rows[0])rows[0].goodQuantity=rows[0].goodQuantity.add('0.0001');
     return {...root,lines:rows,children:childRows.map(c=>({...c,lines:allocations.filter(l=>l.deliveryId===c.id).map(quantityRow)}))};}
    return include?{...root,children:childRows}:{...root};
   },
   updateMany:async({where,data}:{where:Record<string,unknown>;data:Record<string,unknown>})=>{
    const matching=roots.filter(x=>Object.entries(where).every(([k,v])=>x[k]===v));for(const x of matching)Object.assign(x,data);return {count:matching.length};
   },
   count:async({where}:{where:Record<string,unknown>})=>roots.filter(x=>Object.entries(where).every(([k,v])=>x[k]===v)).length,
   create:async({data}:{data:Record<string,unknown>})=>{roots.push({...data,status:'HELD',version:1});return data;}},
  xpDeliveryRootLine:{createMany:async({data}:{data:Array<Record<string,unknown>>})=>{physical.push(...data);return {count:data.length};}},
  receivingDelivery:{create:async({data}:{data:Record<string,unknown>})=>{children.push({...data,status:'HELD',version:1,checkedByUserId:null,checkedAt:null,checkNote:null,voidReason:null,supersedesId:null});return data;},
   findMany:async({where}:{where:Record<string,unknown>})=>children.filter(x=>Object.entries(where).every(([k,v])=>x[k]===v)),
   updateMany:async({where,data}:{where:Record<string,unknown>;data:Record<string,unknown>})=>{
    const matching=children.filter(x=>Object.entries(where).every(([k,v])=>x[k]===v));for(const x of matching)Object.assign(x,data);return {count:matching.length};
   }},
  goodsReceipt:{count:async({where}:{where:Record<string,unknown>})=>{
   assert(Object.keys(where).every(k=>k==='companyId'||k==='deliveryId'),'GR freeze must not filter posted or reversed state');
   assert.deepEqual((where.deliveryId as {in:string[]}).in.slice().sort(),children.map(x=>String(x.id)).sort());
   return linkedReceiptCount;
  }},
  receivingDeliveryLine:{createMany:async({data}:{data:Array<Record<string,unknown>>})=>{allocations.push(...data.map((row,i)=>({...row,id:'fixture-line-'+(allocations.length+i+1)})));return {count:data.length};}},
  receivingDeliveryEvent:{create:async({data}:{data:Record<string,unknown>})=>{events.push(data);return data;}},
  auditLog:{create:async({data}:{data:Record<string,unknown>})=>{audits.push(data);return data;},
   findFirst:async({where}:{where:{companyId:string;actorUserId:string;entityType:string;newValues:{equals:string}}})=>audits.find(a=>a.companyId===where.companyId&&a.actorUserId===where.actorUserId&&a.entityType===where.entityType&&['RETURN','VOID'].includes(String(a.action))&&(a.newValues as Record<string,unknown>).requestKey===where.newValues.equals)??null}
 };
 const db={$transaction:async(work:(client:typeof tx)=>Promise<unknown>,opts:{isolationLevel:string})=>{
  assert.equal(opts.isolationLevel,'Serializable');
  const stores=[roots,physical,children,allocations,events,audits];const before=stores.map(rows=>rows.map(row=>({...row})));
  try{return await work(tx);}catch(error){for(let i=0;i<stores.length;i++)stores[i]!.splice(0,stores[i]!.length,...before[i]!);throw error;}
 }};
 const access={scopeWhere:async(_auth:unknown,client:unknown)=>{assert.equal(client,tx);return {id:{in:visible}};}};
 const run=(value:unknown)=>captureXpDeliveryRoot(db as never,auth as never,access as never,value);
 const input=(requestKey:string,a:number,b:number)=>({
  ...fixture(),requestKey,warehouseId,receivedAt:'2020-01-01T12:00:00.000Z',
  physicalLines:[{materialId:id('4'),uomId:id('5'),observedQuantity:String(a+b),goodQuantity:String(a+b)}],
  allocations:[{lineId:id('6'),quantity:a},{lineId:id('7'),quantity:b}].filter(x=>x.quantity>0).map(x=>({
   physicalLineNo:1,purchaseOrderLineId:x.lineId,observedQuantity:String(x.quantity),goodQuantity:String(x.quantity),
   condition:'NORMAL',note:'Synthetic delivery',qualityRequired:false
  }))
 });
 const lifecycle=(rootId:string,action:'RETURN'|'VOID',value:unknown,asChecker=false)=>changeXpRoot(db as never,(asChecker?checker:auth) as never,access as never,rootId,action,value);
 return {run,input,lifecycle,roots,physical,children,allocations,events,audits,calls,visible,projectA,projectB,
  warehouse:(p:string|null)=>{warehouseId=p??id('3');},block:(p:string|null)=>{blockedProject=p;},
  receipts:(count:number)=>{linkedReceiptCount=count;},drift:()=>{driftCaptureReadback=true;}};
}
test('central 20-unit custody creates one physical root and exact A18/B2 children; replay writes nothing',async()=>{
 const f=captureFixture(),input=f.input(id('1'),18,2);
 const saved=await f.run(input);
 assert.equal(f.roots.length,1);assert.equal(f.physical.length,1);assert.equal(f.children.length,2);
 assert.equal(f.physical[0]!.observedQuantity,'20.0000');
 assert.deepEqual(f.children.map(c=>c.projectId),[f.projectA,f.projectB]);
 assert.deepEqual(f.allocations.map(l=>l.goodQuantity),['18.0000','2.0000']);
 assert(f.children.every(c=>c.xpRootId===saved.id&&c.status==='HELD'&&c.purchaseOrderId===input.orderId));
 assert(f.allocations.every(l=>l.xpRootLineId===f.physical[0]!.id&&l.xpRootId===saved.id));
 assert.equal((f.roots[0]!.poLinkDueAt as Date).toISOString(),'2020-01-03T12:00:00.000Z');
 assert.equal(f.events.length,2);assert.equal(f.audits.length,1);assert.equal(f.calls[0],'fence');
 assert.deepEqual(await f.run(input),saved);assert.equal(f.roots.length,1);assert.equal(f.events.length,2);
 await assert.rejects(f.run({...input,reason:'different replay payload'}),ForbiddenException);
 f.visible.pop();await assert.rejects(f.run(input),ForbiddenException);assert.equal(f.roots.length,1);
});
test('direct-site and partial captures preserve each physical arrival and reject cross-site allocation',async()=>{
 const f=captureFixture();f.warehouse(f.projectA);
 await assert.rejects(f.run(f.input(id('1'),18,2)),ForbiddenException);assert.equal(f.roots.length,0);
 await f.run(f.input(id('1'),10,0));await f.run(f.input(id('2'),8,0));
 f.warehouse(f.projectB);await f.run(f.input(id('3'),0,2));
 assert.equal(f.roots.length,3);assert.equal(f.physical.length,3);assert.equal(f.children.length,3);
 assert.deepEqual(f.children.map(c=>c.projectId),[f.projectA,f.projectA,f.projectB]);
 assert.deepEqual(f.allocations.map(l=>l.goodQuantity),['10.0000','8.0000','2.0000']);
 assert.equal(new Set(f.roots.map(x=>x.id)).size,3);assert.equal(f.events.length,3);
 assert.deepEqual(f.children.map(c=>c.warehouseId),[f.projectA,f.projectA,f.projectB]);
});
test('replacement uses original physical time and 48-hour deadline, not a fresh clock',async()=>{
 const f=captureFixture(),input=f.input(id('1'),18,2),first=await f.run(input);
 await f.lifecycle(first.id,'VOID',{requestKey:id('4'),expectedRootVersion:1,reason:'Wrong entry'});
 assert.equal(f.roots[0]!.status,'VOID');assert(f.children.every(c=>c.status==='VOID'));
 const next={...input,requestKey:id('8'),supersedesId:first.id,expectedRootVersion:2};
 await assert.rejects(f.run({...next,receivedAt:'2020-01-02T12:00:00.000Z'}),ForbiddenException);
 const replaced=await f.run(next);assert.notEqual(replaced.id,first.id);
 assert.equal(f.roots[1]!.supersedesId,first.id);
 assert.deepEqual(f.roots[1]!.poLinkDueAt,f.roots[0]!.poLinkDueAt);
 assert(f.children.slice(2).every(c=>c.status==='HELD'&&c.xpRootId===replaced.id));
 await assert.rejects(f.run({...next,requestKey:id('9')}),ForbiddenException);
 assert.equal(f.roots.length,2);
});

test('busy canonical Project lock denies capture before any custody write; keys are sorted and deduplicated',async()=>{
 const f=captureFixture(),input=f.input(id('1'),18,2);f.block(f.projectB);
 await assert.rejects(f.run(input),ConflictException);
 assert.equal(f.roots.length,0);assert.equal(f.children.length,0);assert.equal(f.audits.length,0);
 assert.deepEqual(f.calls.filter(k=>k.startsWith('receiving-project:')),['receiving-project:'+f.projectA,'receiving-project:'+f.projectB]);
 f.block(null);await f.run(input);
 const keys:string[]=[];
 const context={auth:{companyId:id('a'),userId:id('b'),sessionId:id('c')},epoch:1n,tx:{$queryRaw:async(_parts:TemplateStringsArray,key:string)=>{keys.push(key);return [{acquired:true}];}}};
 await lockXpReceivingProjects(context as never,[f.projectB,f.projectA,f.projectB]);
 assert.deepEqual(keys,['receiving-project:'+f.projectA,'receiving-project:'+f.projectB]);
});
test('independent root return clears all child check markers, versions and receipt; exact replay has no extra writes',async()=>{
 const f=captureFixture(),saved=await f.run(f.input(id('1'),18,2));
 f.roots[0]!.status='CHECKED';f.roots[0]!.version=2;
 for(const child of f.children)Object.assign(child,{status:'CHECKED',version:2,checkedByUserId:id('1'),checkedAt:new Date(),checkNote:'Old check'});
 const cmd={requestKey:id('4'),expectedRootVersion:2,reason:'Correct delivery evidence'};
 await assert.rejects(f.lifecycle(saved.id,'RETURN',cmd),ForbiddenException);
 f.calls.length=0;await f.lifecycle(saved.id,'RETURN',cmd,true);
 assert.equal(f.roots[0]!.status,'HELD');assert.equal(f.roots[0]!.version,3);
 assert(f.children.every(c=>c.status==='HELD'&&c.version===3&&c.checkedAt===null&&c.checkedByUserId===null&&c.checkNote===null));
 assert.equal(f.events.length,4);assert.equal(f.audits.length,2);
 const lockIndex=f.calls.indexOf('root-row');assert(lockIndex>f.calls.indexOf('receiving-project:'+f.projectB));
 assert.deepEqual(await f.lifecycle(saved.id,'RETURN',cmd,true),saved);assert.equal(f.events.length,4);assert.equal(f.audits.length,2);
 await assert.rejects(f.lifecycle(saved.id,'RETURN',{...cmd,reason:'Changed payload'},true),ForbiddenException);
});

test('any linked canonical GR freezes root lifecycle before writes even if the GR was reversed',async()=>{
 const f=captureFixture(),saved=await f.run(f.input(id('1'),18,2));
 // The service deliberately counts all linked GR rows, not only posted/unreversed rows.
 f.receipts(1);
 const cmd={requestKey:id('4'),expectedRootVersion:1,reason:'Correction after GR'};
 await assert.rejects(f.lifecycle(saved.id,'RETURN',cmd,true),ForbiddenException);
 await assert.rejects(f.lifecycle(saved.id,'VOID',cmd),ForbiddenException);
 assert.equal(f.roots[0]!.status,'HELD');assert.equal(f.roots[0]!.version,1);
 assert(f.children.every(c=>c.status==='HELD'&&c.version===1));
 assert.equal(f.events.length,2);assert.equal(f.audits.length,1);
});
test('replacement of a void root with a linked canonical GR denies before any new custody write',async()=>{
 const f=captureFixture(),input=f.input(id('1'),18,2),saved=await f.run(input);
 await f.lifecycle(saved.id,'VOID',{requestKey:id('4'),expectedRootVersion:1,reason:'Wrong entry'});
 f.receipts(1);
 await assert.rejects(f.run({...input,requestKey:id('8'),supersedesId:saved.id,expectedRootVersion:2}),ForbiddenException);
 assert.equal(f.roots.length,1);assert.equal(f.physical.length,1);assert.equal(f.children.length,2);
 assert.equal(f.events.length,4);assert.equal(f.audits.length,2);
});

test('fresh capture denies persisted physical quantity drift before success and audit',async()=>{
 const f=captureFixture();f.drift();
 await assert.rejects(f.run(f.input(id('1'),18,2)),ForbiddenException);
 // Recording transaction emulates rollback; actual PostgreSQL proof is separate.
 assert.deepEqual([f.roots.length,f.physical.length,f.children.length,f.allocations.length,f.events.length,f.audits.length],[0,0,0,0,0,0]);
});
