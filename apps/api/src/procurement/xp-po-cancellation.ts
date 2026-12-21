import {randomUUID} from 'node:crypto';
import {ConflictException,ForbiddenException} from '@nestjs/common';
import {Prisma} from '@prisma/client';
import {PrismaService} from '../prisma/prisma.service';
import {AuthenticatedUserContext} from '../auth/auth.types';
import {ProjectAccessService} from '../projects/project-access.service';
import {AuditService} from '../audit/audit.service';
import {withXpAuthorityRead,XpAuthorityReadTransaction} from '../authorization/xp-authority-transaction';
import {bindXpPoFamily} from './xp-po-lifecycle';
import {withHeldXpBudgetPoCancellation} from './xp-budget-held-submission';
import {resolveXpAffectedRevisionScope} from '../authorization/xp-allocation-source';
import {resolvePur10NamedActors} from './purchase-order-cancellation-case.service';
import {applyReviewedPoCancellation} from './po-reviewed-cancellation-effect';
import {Pur10PolicyError,planPur10Decision,assertPur10ReadyToCancel,type Pur10Action,type Pur10Status,type Pur10ConsolidatedCase,type Pur10ConsolidatedOrder} from './purchase-order-cancellation-contract';

const entity='PURCHASE_ORDER_CANCELLATION';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const actions:readonly Pur10Action[]=['PROPOSE','PM_FORWARD','PM_RETURN','BEN_APPROVE','BEN_REJECT'];
const validId=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
function deny():never{throw new ForbiddenException({code:'XP_PUR10_DENIED'});}
function fail(code:string):never{throw new ConflictException({code});}
function noteValid(v:unknown,min=3,max=2000):v is string{return typeof v==='string'&&v===v.trim()&&v.length>=min&&v.length<=max&&!/\p{Cc}/u.test(v);}
function timestamp(v:unknown):v is string{if(typeof v!=='string')return false;const at=new Date(v);return Number.isFinite(at.getTime())&&at.toISOString()===v;}
type CaseEvent={id:string;action:string;actorUserId:string;newValues:Prisma.JsonValue|null};
type Scope=Pick<Pur10ConsolidatedOrder,'companyId'|'id'|'poNumber'|'revisionNo'|'sourceProjects'>;
type Mapping={jai:string;khaimook:string;ben:string};
type Latest={state:Pur10ConsolidatedCase;eventId:string};
function validSourceProjects(v:unknown,expected:readonly string[]){
 return Array.isArray(v)&&v.length>=2&&v.every(validId)&&JSON.stringify(v)===JSON.stringify([...new Set(v)].sort())&&JSON.stringify(v)===JSON.stringify(expected);
}
// Strict separate V2 parser. A V1 event on a consolidated order, a fork,
// inconsistent scope, actor or payload fails closed instead of being skipped.
export function replayXpPur10(rows:readonly CaseEvent[],source:Scope,named:Mapping):Latest|null{
 if(rows.length>100)fail('PUR10_HISTORY_LIMIT_EXCEEDED');
 if(!rows.length)return null;
 let prior:string|null=null,state:Pur10ConsolidatedCase|null=null;
 const seen=new Set<string>();
 for(let version=1;version<=rows.length;version++){
  const matches=rows.filter(r=>r.newValues&&typeof r.newValues==='object'&&!Array.isArray(r.newValues)&&r.newValues.previousEventId===prior);
  if(matches.length!==1)fail('PUR10_HISTORY_FORK_OR_MISSING_LINK');
  const row=matches[0]!,v=row.newValues;
  if(!v||typeof v!=='object'||Array.isArray(v)||!validId(row.id)||seen.has(row.id)||
   v.schemaVersion!==2||v.scopeKind!=='CONSOLIDATED'||'projectId' in v||v.companyId!==source.companyId||
   v.orderId!==source.id||v.poNumber!==source.poNumber||v.revisionNo!==source.revisionNo||
   !validSourceProjects(v.sourceProjects,source.sourceProjects)||v.version!==version||!validId(v.caseId)||
   !timestamp(v.orderUpdatedAt)||v.makerUserId!==named.jai||
   (v.pmUserId!==null&&v.pmUserId!==named.khaimook)||(v.benUserId!==null&&v.benUserId!==named.ben)||
   new Set([named.jai,named.khaimook,named.ben]).size!==3)fail('PUR10_HISTORY_INVALID');
  if(state&&(state.caseId!==v.caseId||state.orderUpdatedAt!==v.orderUpdatedAt))fail('PUR10_HISTORY_SOURCE_MUTATED');
  const previous=state as Pur10ConsolidatedCase|null;
  const before=previous?.status??null;
  const target=v.status;
  const decision=row.action!=='FINALIZE';
  if(decision?(v.effect!=='NO_PO_CHANGE'||!noteValid(v.note)||'poCancelled' in v||'financePosted' in v):
   (v.effect!=='PO_CANCELLED'||v.poCancelled!==true||v.financePosted!==false||v.supplierAgreed!==true||
    v.noDepositOrPenalty!==true||v.noDeliveryOrInvoice!==true||!noteValid(v.supplierAgreementEvidence,10,1200)))fail('PUR10_HISTORY_EFFECT_INVALID');
  if(!(
   (before===null&&row.action==='PROPOSE'&&target==='PM_PENDING'&&row.actorUserId===named.jai&&v.pmUserId===null&&v.benUserId===null)||
   (before==='PM_PENDING'&&row.actorUserId===named.khaimook&&v.pmUserId===named.khaimook&&v.benUserId===null&&
    ((row.action==='PM_FORWARD'&&target==='BEN_PENDING')||(row.action==='PM_RETURN'&&target==='RETURNED')))||
   (before==='BEN_PENDING'&&row.actorUserId===named.ben&&v.pmUserId===previous?.pmUserId&&v.benUserId===named.ben&&
    ((row.action==='BEN_APPROVE'&&target==='BEN_APPROVED')||(row.action==='BEN_REJECT'&&target==='REJECTED')))||
   (before==='BEN_APPROVED'&&row.action==='FINALIZE'&&target==='FINALIZED'&&row.actorUserId===previous?.benUserId&&
    v.pmUserId===previous?.pmUserId&&v.benUserId===previous?.benUserId)
  ))fail('PUR10_HISTORY_STAGE_INVALID');
  state={scopeKind:'CONSOLIDATED',sourceProjects:[...source.sourceProjects],companyId:source.companyId,orderId:source.id,
   poNumber:source.poNumber,revisionNo:source.revisionNo,caseId:v.caseId,orderUpdatedAt:v.orderUpdatedAt,makerUserId:named.jai,
   pmUserId:v.pmUserId as string|null,benUserId:v.benUserId as string|null,version,status:target as Pur10Status};
  seen.add(row.id);prior=row.id;
 }
 if(!state||!prior)fail('PUR10_HISTORY_INVALID');
 return {state,eventId:prior};
}
async function lock(c:XpAuthorityReadTransaction,key:string){
 const rows=await c.tx.$queryRaw<{acquired:boolean}[]>`SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext(${key})) AS acquired`;
 if(rows.length!==1||rows[0]?.acquired!==true)fail('PUR10_CONCURRENT_SOURCE_CHANGE');
}
type Deps={access:ProjectAccessService;audit:AuditService};
// A database-aborted review is stale, never an instruction to automatically
// replay a human decision. Keep the legacy PUR10 conflict contract.
async function reviewedXpTransaction<T>(prisma:PrismaService,request:AuthenticatedUserContext,work:(c:XpAuthorityReadTransaction)=>Promise<T>):Promise<T>{
 try{return await withXpAuthorityRead(prisma,request,work);}
 catch(error){
  if(error instanceof Prisma.PrismaClientKnownRequestError&&
   (error.code==='P2034'||(error.code==='P2010'&&['40001','40P01','55P03'].includes(String(error.meta?.code)))))
   fail('PUR10_CONCURRENT_SOURCE_CHANGE');
  throw error;
 }
}
async function bind(c:XpAuthorityReadTransaction,deps:Deps,orderId:string,allowCancelled=false){
 const {tx,auth}=c;
 if(!auth.permissions.includes('procurement.po.view')||!auth.roleCodes.some(r=>['PROCUREMENT_OFFICER','PROJECT_MANAGER','MANAGEMENT'].includes(r)))deny();
 await lock(c,'pur10:'+auth.companyId+':'+orderId);
 const bound=await bindXpPoFamily(c,deps.access,orderId),o=bound.order;
 if(o.id!==bound.family.at(-1)?.id||(!allowCancelled&&o.cancelledAt)||o.approvalInstance?.approvalState!=='APPROVED')fail('PUR10_APPROVED_LATEST_PO_REQUIRED');
 const approved=await tx.approvalInstance.findFirst({where:{id:o.approvalInstanceId??'',companyId:auth.companyId,
  entityType:'PURCHASE_ORDER',entityId:o.id,approvalState:'APPROVED',completedAt:{not:null}},select:{id:true}});
 if(!approved)deny();
 const sourceProjects=[...new Set(o.lines.map(l=>l.allocationProjectId))].sort();
 if(sourceProjects.length<2||!sourceProjects.every((p):p is string=>typeof p==='string'&&bound.projectIds.includes(p)))deny();
 const named=await resolvePur10NamedActors(auth.companyId,tx);
 const order:Pur10ConsolidatedOrder={scopeKind:'CONSOLIDATED',sourceProjects,id:o.id,companyId:auth.companyId,
  poNumber:o.poNumber,revisionNo:o.revisionNo,updatedAt:o.updatedAt.toISOString(),isLatestRevision:true,isCancelled:o.cancelledAt!==null,
  isRejected:false,configuredJaiUserId:named.jai,configuredKhaimookUserId:named.khaimook,configuredBenUserId:named.ben};
 const rows=await tx.auditLog.findMany({where:{companyId:auth.companyId,entityType:entity,entityId:o.id},
  select:{id:true,action:true,actorUserId:true,newValues:true},take:101});
 const current=replayXpPur10(rows,order,named);
 if(Boolean(o.cancelledAt)!==(current?.state.status==='FINALIZED'))fail('PUR10_SOURCE_AND_FINAL_AUDIT_MISMATCH');
 if(current?.state.status==='FINALIZED'){
  const terminal=rows.find(r=>r.id===current.eventId)?.newValues;
  if(!terminal||typeof terminal!=='object'||Array.isArray(terminal)||
   !noteValid(terminal.supplierAgreementEvidence,10,1200)||o.cancelledByUserId!==current.state.benUserId||
   o.cancellationReason!=='PUR10 verified Ben cancellation; supplier evidence: '+terminal.supplierAgreementEvidence)
   fail('PUR10_SOURCE_AND_FINAL_AUDIT_MISMATCH');
 }
 if(current&&current.state.status!=='FINALIZED'&&current.state.orderUpdatedAt!==order.updatedAt)fail('PUR10_SOURCE_CHANGED_SINCE_REVIEW');
 return {bound,order,named,current};
}
type Version={expectedVersion:number;expectedPreviousEventId:string|null};
function versionValid(v:Version){if(!Number.isSafeInteger(v.expectedVersion)||v.expectedVersion<0||
 (v.expectedPreviousEventId!==null&&!validId(v.expectedPreviousEventId)))fail('PUR10_REQUEST_INVALID');}
function policy<T>(work:()=>T):T{try{return work();}catch(e){if(e instanceof Pur10PolicyError)fail(e.code);throw e;}}
function baseEvent(order:Pur10ConsolidatedOrder,caseId:string,version:number,previousEventId:string|null){
 return {schemaVersion:2,scopeKind:'CONSOLIDATED',sourceProjects:[...order.sourceProjects],caseId,
  companyId:order.companyId,orderId:order.id,poNumber:order.poNumber,revisionNo:order.revisionNo,orderUpdatedAt:order.updatedAt,version,previousEventId};
}
function outcome(orderId:string,state:Pur10ConsolidatedCase|null,eventId:string|null){
 return {orderId,case:state,expectedPreviousEventId:eventId};
}
export async function readXpPur10(prisma:PrismaService,request:AuthenticatedUserContext,deps:Deps,orderId:string){
 if(!validId(orderId))deny();
 return reviewedXpTransaction(prisma,request,async c=>{
  const {current,order,named}=await bind(c,deps,orderId,true);
  const state=current?.state??null;
  // UI hints are derived from the same named-actor policy, not a role label.
  // A fresh write still validates every predecessor, actor and risk guard.
  const allowedActions=actions.filter(action=>{
   try{planPur10Decision({action,actor:{...c.auth,sessionActive:true,employeeActive:true},order,
    projectAuthorized:true,current:state,expectedVersion:state?.version??0,note:'Read capability probe'});return true;}
   catch(error){if(error instanceof Pur10PolicyError)return false;throw error;}
  });
  const canRequestFinalization=!order.isCancelled&&state?.status==='BEN_APPROVED'&&state.benUserId===c.auth.userId&&
   named.ben===c.auth.userId&&c.auth.roleCodes.includes('MANAGEMENT')&&
   ['procurement.po.view','procurement.po.approve','procurement.po.cancel'].every(p=>c.auth.permissions.includes(p));
  return {...outcome(orderId,state,current?.eventId??null),allowedActions,canRequestFinalization};
 });
}
export async function transitionXpPur10(prisma:PrismaService,request:AuthenticatedUserContext,deps:Deps,orderId:string,input:Version&{action:Pur10Action;note:string}){
 if(!validId(orderId)||!actions.includes(input.action)||!noteValid(input.note))deny();
 versionValid(input);
 return reviewedXpTransaction(prisma,request,async c=>{
  const {tx,auth}=c,{order,current}=await bind(c,deps,orderId);
  if((current?.eventId??null)!==input.expectedPreviousEventId)fail('PUR10_STALE_EVENT');
  const decision=policy(()=>planPur10Decision({action:input.action,actor:{...auth,sessionActive:true,employeeActive:true},
   order,projectAuthorized:true,current:current?.state??null,expectedVersion:input.expectedVersion,note:input.note}));
  const caseId=current?.state.caseId??randomUUID();
  const event=await tx.auditLog.create({data:{companyId:auth.companyId,entityType:entity,entityId:orderId,action:input.action,actorUserId:auth.userId,
   newValues:{...baseEvent(order,caseId,decision.version,current?.eventId??null),makerUserId:decision.makerUserId,pmUserId:decision.pmUserId,
    benUserId:decision.benUserId,status:decision.nextStatus,effect:decision.effect,note:input.note}},select:{id:true}});
  return {id:orderId,caseId,status:decision.nextStatus,version:decision.version,expectedPreviousEventId:event.id,poCancelled:false,financePosted:false};
 });
}
type Final=Version&{supplierAgreementEvidence:string;supplierAgreed:boolean;noDepositOrPenalty:boolean;noDeliveryOrInvoice:boolean};
function assertFinalInput(orderId:string,input:Final){
 if(!validId(orderId)||!validId(input.expectedPreviousEventId)||!noteValid(input.supplierAgreementEvidence,10,1200)||
  input.supplierAgreed!==true||input.noDepositOrPenalty!==true||input.noDeliveryOrInvoice!==true)fail('PUR10_EXPLICIT_BEN_SUPPLIER_AND_NO_EXCEPTION_ATTESTATION_REQUIRED');
 versionValid(input);
}
export async function finalizeXpPur10(prisma:PrismaService,request:AuthenticatedUserContext,deps:Deps,orderId:string,input:Final){
 assertFinalInput(orderId,input);
 return reviewedXpTransaction(prisma,request,c=>finalizeXpPur10InTransaction(c,deps,orderId,input));
}
// Fixture-only protected counterpart of the existing reviewed finalizer.
export function finalizeXpPur10HeldXpBudget(prisma:PrismaService,request:AuthenticatedUserContext,deps:Deps,
 orderId:string,input:Final,identity:string){
 assertFinalInput(orderId,input);
 let discovered:readonly string[]|undefined;
 return withHeldXpBudgetPoCancellation(prisma,deps.access,request,identity,orderId,async c=>{
   const {tx,auth}=c;
   const anchor=await tx.purchaseOrder.findFirst({where:{companyId:auth.companyId,id:orderId,scopeKind:'CONSOLIDATED'},
    select:{poNumber:true,projectId:true,currencyCode:true}});
   if(!anchor||anchor.projectId!==null||anchor.currencyCode!=='THB')deny();
   const family=await tx.purchaseOrder.findMany({where:{companyId:auth.companyId,poNumber:anchor.poNumber},
    select:{id:true,scopeKind:true,projectId:true,currencyCode:true}});
   if(!family.length||family.some(r=>r.scopeKind!=='CONSOLIDATED'||r.projectId!==null||r.currencyCode!=='THB'))deny();
   discovered=await resolveXpAffectedRevisionScope(c,deps.access,orderId,family.map(r=>r.id));
   if(discovered.length<2)deny();
   return discovered;
 },async c=>{
   if(!discovered)deny();
   const result=await finalizeXpPur10InTransaction(c,deps,orderId,input,discovered);
   if(!result.poCancelled)fail('XP_BUDGET_CANCELLATION_EFFECT_HOLD');
   return result;
 });
}
async function finalizeXpPur10InTransaction(c:XpAuthorityReadTransaction,deps:Deps,orderId:string,input:Final,
 protectedProjects?:readonly string[]){
  const {tx,auth}=c,{bound,order,current,named}=await bind(c,deps,orderId);
  if(protectedProjects&&(protectedProjects.length<2||
   JSON.stringify([...protectedProjects].sort())!==JSON.stringify([...bound.projectIds].sort())))deny();
  if(auth.userId!==named.ben||!auth.roleCodes.includes('MANAGEMENT')||
   !['procurement.po.approve','procurement.po.cancel'].every(p=>auth.permissions.includes(p)))deny();
  if(!current||current.eventId!==input.expectedPreviousEventId||current.state.version!==input.expectedVersion||
   current.state.status!=='BEN_APPROVED'||current.state.benUserId!==auth.userId)fail('PUR10_FINALIZATION_REVIEW_STALE_OR_NOT_APPROVED');
  // Same canonical locks and guards as legacy cancellation, across ALL
  // historical revisions; no exception for draft AP or reversed receipts.
  const family={companyId:auth.companyId,poNumber:order.poNumber};
  const lineIds=bound.family.flatMap(o=>o.lines.map(l=>l.id)).sort();
  for(const line of lineIds)await lock(c,'finance-source:po-line:'+line);
  const [invoice,receipt,delivery,root,posted,approvedInvoice]=await Promise.all([
   tx.supplierInvoiceItem.findFirst({where:{purchaseOrderLine:{purchaseOrder:family}},select:{id:true}}),
   tx.goodsReceipt.findFirst({where:{purchaseOrder:family},select:{id:true}}),
   tx.receivingDelivery.findFirst({where:{companyId:auth.companyId,purchaseOrder:family},select:{id:true}}),
   tx.xpDeliveryRoot.findFirst({where:{companyId:auth.companyId,purchaseOrderId:{in:bound.family.map(o=>o.id)}},select:{id:true}}),
   tx.goodsReceipt.findFirst({where:{purchaseOrder:family,postedAt:{not:null},reversedAt:null},select:{id:true}}),
   tx.supplierInvoiceItem.findFirst({where:{purchaseOrderLine:{purchaseOrder:family},supplierInvoice:{state:'APPROVED'}},select:{id:true}})
  ]);
  policy(()=>assertPur10ReadyToCancel(current.state,order,{postedUnreversedReceipt:Boolean(posted),approvedInvoiceSource:Boolean(approvedInvoice),
   supplierRefusesCancellation:false,depositOrPenaltyUnresolved:false,partialDeliveryOrInvoice:Boolean(invoice||receipt||delivery||root)}));
  // Explicit Ben event identity is read from the complete validated chain;
  // cancellation and final audit are in this same fenced transaction.
  const reason='PUR10 verified Ben cancellation; supplier evidence: '+input.supplierAgreementEvidence;
  const cancelled=await applyReviewedPoCancellation(tx,deps.audit,{auth},orderId,reason,'APPROVED');
  const final=await tx.auditLog.create({data:{companyId:auth.companyId,entityType:entity,entityId:orderId,action:'FINALIZE',actorUserId:auth.userId,
   newValues:{...baseEvent(order,current.state.caseId,current.state.version+1,current.eventId),makerUserId:current.state.makerUserId,
    pmUserId:current.state.pmUserId,benUserId:current.state.benUserId,status:'FINALIZED',effect:'PO_CANCELLED',poCancelled:true,
    financePosted:false,supplierAgreementEvidence:input.supplierAgreementEvidence,supplierAgreed:true,noDepositOrPenalty:true,noDeliveryOrInvoice:true}},select:{id:true}});
  return {id:orderId,caseId:current.state.caseId,status:'FINALIZED' as const,version:current.state.version+1,
   expectedPreviousEventId:final.id,poCancelled:cancelled.lifecycleState==='CANCELLED',financePosted:false};
 }
