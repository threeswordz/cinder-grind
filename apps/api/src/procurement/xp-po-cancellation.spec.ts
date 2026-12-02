import assert from 'node:assert/strict';
import test from 'node:test';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {replayXpPur10,transitionXpPur10,finalizeXpPur10} from './xp-po-cancellation';
import {planPur10Decision,assertPur10ReadyToCancel,Pur10PolicyError,type Pur10ConsolidatedOrder} from './purchase-order-cancellation-contract';
const id=(x:number)=>x.toString(16).padStart(8,'0')+'-0000-4000-8000-000000000000';
const named={jai:id(1),khaimook:id(2),ben:id(3)};
const source:Pur10ConsolidatedOrder={id:id(4),companyId:id(5),poNumber:'PO-SYNTH',revisionNo:1,scopeKind:'CONSOLIDATED',
 sourceProjects:[id(6),id(7)],updatedAt:'2026-11-30T00:00:00.000Z',configuredJaiUserId:named.jai,
 configuredKhaimookUserId:named.khaimook,configuredBenUserId:named.ben,isLatestRevision:true,isCancelled:false,isRejected:false};
const actor=(userId:string,role:string,permissions:string[])=>({userId,companyId:source.companyId,roleCodes:[role],permissions,sessionActive:true,employeeActive:true});
function chain(){
 const base={schemaVersion:2,scopeKind:'CONSOLIDATED',companyId:source.companyId,orderId:source.id,poNumber:source.poNumber,
  revisionNo:source.revisionNo,sourceProjects:[...source.sourceProjects],orderUpdatedAt:source.updatedAt,caseId:id(8),makerUserId:named.jai};
 return [
  {id:id(10),action:'PROPOSE',actorUserId:named.jai,newValues:{...base,previousEventId:null,version:1,pmUserId:null,benUserId:null,status:'PM_PENDING',effect:'NO_PO_CHANGE',note:'Propose cancellation'}},
  {id:id(11),action:'PM_FORWARD',actorUserId:named.khaimook,newValues:{...base,previousEventId:id(10),version:2,pmUserId:named.khaimook,benUserId:null,status:'BEN_PENDING',effect:'NO_PO_CHANGE',note:'Reviewed source'}},
  {id:id(12),action:'BEN_APPROVE',actorUserId:named.ben,newValues:{...base,previousEventId:id(11),version:3,pmUserId:named.khaimook,benUserId:named.ben,status:'BEN_APPROVED',effect:'NO_PO_CHANGE',note:'Approved review'}},
  {id:id(13),action:'FINALIZE',actorUserId:named.ben,newValues:{...base,previousEventId:id(12),version:4,pmUserId:named.khaimook,benUserId:named.ben,status:'FINALIZED',effect:'PO_CANCELLED',
   poCancelled:true,financePosted:false,supplierAgreementEvidence:'Synthetic supplier confirmation',supplierAgreed:true,noDepositOrPenalty:true,noDeliveryOrInvoice:true}}
 ] as Array<{id:string;action:string;actorUserId:string;newValues:Prisma.JsonObject}>;
}
test('consolidated PUR10 chain replays by predecessor, not row order; approval is not finalization',()=>{
 const rows=chain(),approved=replayXpPur10(rows.slice(0,3).reverse(),source,named);
 assert.equal(approved?.state.status,'BEN_APPROVED');assert.equal(approved?.eventId,id(12));
 const final=replayXpPur10(rows.reverse(),source,named);
 assert.equal(final?.state.status,'FINALIZED');assert.equal(final?.state.version,4);
 assert(!('projectId' in final!.state));
});
test('consolidated chain fails closed on legacy type, mutated source, fork, wrong actor and forged final evidence',()=>{
 const mutations:Array<(rows:ReturnType<typeof chain>)=>void>=[
  rows=>{rows[0]!.newValues.schemaVersion=1;},
  rows=>{rows[1]!.newValues.projectId=id(6);},
  rows=>{rows[2]!.newValues.sourceProjects=[id(6),id(9)];},
  rows=>{rows[1]!.newValues.previousEventId=null;},
  rows=>{rows[2]!.actorUserId=named.jai;},
  rows=>{rows[3]!.newValues.supplierAgreed=false;},
  rows=>{rows[3]!.newValues.financePosted=true;}
 ];
 for(const mutate of mutations){const rows=chain();mutate(rows);assert.throws(()=>replayXpPur10(rows,source,named),ConflictException);}
});
test('shared decision policy preserves named independent actors and exact consolidated scope',()=>{
 const first=planPur10Decision({action:'PROPOSE',actor:actor(named.jai,'PROCUREMENT_OFFICER',['procurement.po.create']),
  order:source,projectAuthorized:true,expectedVersion:0,note:'Propose cancellation'});
 assert.equal(first.nextStatus,'PM_PENDING');
 const current=replayXpPur10(chain().slice(0,1),source,named)!.state;
 const input={action:'PM_FORWARD' as const,actor:actor(named.khaimook,'PROJECT_MANAGER',['procurement.po.view']),
  order:source,current,projectAuthorized:true,expectedVersion:1,note:'Reviewed source'};
 assert.equal(planPur10Decision(input).nextStatus,'BEN_PENDING');
 assert.throws(()=>planPur10Decision({...input,projectAuthorized:false}),Pur10PolicyError);
 assert.throws(()=>planPur10Decision({...input,order:{...source,sourceProjects:[id(6),id(9)]}}),Pur10PolicyError);
 assert.throws(()=>planPur10Decision({...input,actor:actor(named.jai,'PROJECT_MANAGER',['procurement.po.view'])}),Pur10PolicyError);
});
test('final policy blocks posted receipt, approved invoice and any partial source or supplier exception',()=>{
 const reviewed=replayXpPur10(chain().slice(0,3),source,named)!.state;
 const risk={postedUnreversedReceipt:false,approvedInvoiceSource:false,supplierRefusesCancellation:false,depositOrPenaltyUnresolved:false,partialDeliveryOrInvoice:false};
 assert.doesNotThrow(()=>assertPur10ReadyToCancel(reviewed,source,risk));
 for(const k of Object.keys(risk) as Array<keyof typeof risk>)assert.throws(()=>assertPur10ReadyToCancel(reviewed,source,{...risk,[k]:true}),Pur10PolicyError);
 assert.throws(()=>assertPur10ReadyToCancel(reviewed,{...source,updatedAt:'2026-11-30T00:01:00.000Z'},risk),Pur10PolicyError);
});
test('revoked session blocks transition and finalization before case lookup or writes',async()=>{
 const calls:string[]=[];
 const tx={$queryRaw:async()=>{calls.push('fence');return [{epoch:1n}];},userSession:{findUnique:async()=>{calls.push('session');return null;}}};
 const prisma={$transaction:async(work:(db:typeof tx)=>Promise<unknown>)=>work(tx)};
 const auth={...actor(named.ben,'MANAGEMENT',['procurement.po.view','procurement.po.approve','procurement.po.cancel']),sessionId:id(14),csrfTokenHash:'synthetic'};
 const deps={access:{},audit:{}};
 await assert.rejects(transitionXpPur10(prisma as never,auth as never,deps as never,source.id,{action:'BEN_APPROVE',expectedVersion:2,expectedPreviousEventId:id(11),note:'Approve review'}),ForbiddenException);
 await assert.rejects(finalizeXpPur10(prisma as never,auth as never,deps as never,source.id,{expectedVersion:3,expectedPreviousEventId:id(12),
  supplierAgreementEvidence:'Synthetic supplier confirmation',supplierAgreed:true,noDepositOrPenalty:true,noDeliveryOrInvoice:true}),ForbiddenException);
 assert.deepEqual(calls,['fence','session','fence','session']);
});

test('PUR10 transaction abort becomes a reload conflict without retrying a human decision',async()=>{
 const auth={...actor(named.ben,'MANAGEMENT',['procurement.po.view','procurement.po.approve','procurement.po.cancel']),sessionId:id(14),csrfTokenHash:'synthetic'};
 const command={action:'BEN_APPROVE' as const,expectedVersion:2,expectedPreviousEventId:id(11),note:'Approve review'};
 for(const [code,meta] of [['P2034',undefined],['P2010',{code:'40001'}],['P2010',{code:'40P01'}],['P2010',{code:'55P03'}]] as const){
  let attempts=0;
  const error=new Prisma.PrismaClientKnownRequestError('Synthetic transaction abort',{code,clientVersion:'synthetic',...(meta?{meta}:{})});
  const prisma={$transaction:async()=>{attempts++;throw error;}};
  await assert.rejects(transitionXpPur10(prisma as never,auth as never,{} as never,source.id,command),
   (e:unknown)=>e instanceof ConflictException&&(e.getResponse() as {code:string}).code==='PUR10_CONCURRENT_SOURCE_CHANGE');
  assert.equal(attempts,1);
 }
 const failure=new Error('Ambiguous connection failure');let attempts=0;
 const prisma={$transaction:async()=>{attempts++;throw failure;}};
 await assert.rejects(transitionXpPur10(prisma as never,auth as never,{} as never,source.id,command),e=>e===failure);
 assert.equal(attempts,1);
});
