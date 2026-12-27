import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(new URL('../../apps/api/package.json',import.meta.url));
require('reflect-metadata');
const {Module}=require('@nestjs/common');
const {NestFactory}=require('@nestjs/core');
const {PrismaService}=require('./dist/prisma/prisma.service.js');
const {ProjectAccessService}=require('./dist/projects/project-access.service.js');
const {storeCoverToday}=require('./dist/authorization/store-cover.js');
const {ProjectScopeService}=require('./dist/authorization/project-scope.service.js');
const {AuthorizationService}=require('./dist/authorization/authorization.service.js');
const {ApAccountingReadService}=require('./dist/accounting/ap-accounting-read.service.js');
const {AssetAccountingReadService}=require('./dist/accounting/asset-accounting-read.service.js');

const auth={companyId:'c',userId:'u',sessionId:'sess',email:'test@example.invalid',displayName:'Synthetic',csrfTokenHash:'synthetic',roleCodes:['FINANCE_MANAGER'],permissions:['finance.supplier_invoice.view','equipment.equipment.view']};
const stamp='2026-12-01T00:00:00.000Z';
async function fixture(){
 const state={amount:'90071992547409.93',asset:'100.01',assignmentCompany:'c',member:true,session:true,readOnly:true,invoiceState:'APPROVED',approvalAudit:true,assetAudit:true,auditId:'log-ap',badAssetAudit:false,auditActorCompany:'c',actionId:'terminal',actionCompany:'c',hasAction:true};
 const calls=[];
 const role=()=>({companyId:state.assignmentCompany,role:{companyId:'c',isActive:true,roleCode:'FINANCE_MANAGER',rolePermissions:auth.permissions.map(permissionCode=>({permission:{permissionCode}}))}});
 const tx={
  $executeRaw:async(strings,...values)=>{assert.equal(strings.join(''),'SET TRANSACTION READ ONLY');assert.deepEqual(values,[]);calls.push('guard')},
  $queryRaw:async(strings,...values)=>{
   if(strings.join('').startsWith('SELECT current_setting'))return [{readOnly:state.readOnly?'on':'off',isolation:'repeatable read'}];
   assert.match(strings.join('?'),/FROM equipment_asset_register_versions\s+WHERE company_id=\?::uuid AND equipment_id=\?::uuid/);
   assert.deepEqual(values,['c','e']);calls.push('versions');
   return [{id:'v1',companyId:'c',equipmentId:'e',equipmentCode:'CG12345',version:1,previousVersionId:null,purchaseDate:'2026-01-01',acquisitionValueTHB:state.asset,evidenceReference:'synthetic',recordedBaseLocation:null,reason:'initial',recordedByUserId:'u',createdAt:new Date(stamp),createdAtExact:'2026-12-01T00:00:00.000000Z'}];
  },
  userSession:{findFirst:async q=>{assert.equal(q.where.user.companyId,'c');assert.equal(q.where.id,'sess');calls.push('session');return state.session?{user:{employee:{companyId:'c',isActive:true},userRoles:[role()]}}:null}},
  user:{findFirst:async q=>{assert.deepEqual(q.where,{id:'u',companyId:'c',isActive:true});calls.push('employee');return {employee:{id:'emp',companyId:'c',isActive:true}}}},
  project:{findFirst:async q=>{
   calls.push('project');
   if(q.where.AND){assert.deepEqual(q.where.AND,[{companyId:'c',members:{some:{employeeId:'emp',isActive:true,OR:[{endDate:null},{endDate:{gte:storeCoverToday()}}]}}},{id:'p'}]);return state.member?{id:'p'}:null;}
   assert.deepEqual(q.where,{id:'p',companyId:'c'});return {id:'p'};
  }},
  supplierInvoice:{findFirst:async q=>{assert.deepEqual(q.where,{id:'inv',companyId:'c',projectId:'p'});calls.push(q.select.approvalInstanceId?'invoice-audit-anchor':'invoice');return {id:'inv',companyId:'c',projectId:'p',supplierId:'s',currencyCode:'THB',state:state.invoiceState,totalAmount:state.amount,updatedAt:new Date(stamp),approvalInstanceId:'approval',createdByUserId:'maker',approvedByUserId:state.invoiceState==='APPROVED'?'checker':null,approvedAt:state.invoiceState==='APPROVED'?new Date(stamp):null,decidedAt:state.invoiceState==='APPROVED'?new Date(stamp):null}}},
  approvalInstance:{findFirst:async q=>{assert.deepEqual(q.where,{id:'approval',companyId:'c',entityType:'SUPPLIER_INVOICE',entityId:'inv'});calls.push('approval');return {id:'approval',companyId:'c',entityType:'SUPPLIER_INVOICE',entityId:'inv',approvalState:state.invoiceState,completedAt:state.invoiceState==='APPROVED'?new Date(stamp):null,approvalWorkflowId:'w',currentStepNo:2,workflow:{id:'w',companyId:'c',entityType:'SUPPLIER_INVOICE'}}}},
  approvalAction:{findMany:async q=>{assert.deepEqual(q.where,{approvalInstanceId:'approval',approvalInstance:{companyId:'c',entityType:'SUPPLIER_INVOICE',entityId:'inv'}});assert.equal(q.take,101);assert.equal(q.select.comment,undefined);calls.push('approval-actions');return state.hasAction?[{id:state.actionId,approvalInstanceId:'approval',approvalStepId:'s2',action:'APPROVE',actionByUserId:'checker',actionAt:new Date(stamp),approvalStep:{id:'s2',approvalWorkflowId:'w',stepNo:2},actionByUser:{id:'checker',companyId:state.actionCompany}}]:[]}},
  auditLog:{findMany:async q=>{
   assert.equal(q.take,101);assert.deepEqual(q.orderBy,{id:'asc'});assert.deepEqual(q.select.actorUser,{select:{id:true,companyId:true}});
   if(q.where.entityType==='SUPPLIER_INVOICE'){
    assert.deepEqual(q.where,{companyId:'c',entityType:'SUPPLIER_INVOICE',entityId:'inv',action:'APPROVE'});assert.equal(q.select.newValues,undefined);calls.push('ap-audit');
    return state.approvalAudit?[{id:state.auditId,companyId:'c',entityType:'SUPPLIER_INVOICE',entityId:'inv',action:'APPROVE',actorUserId:'checker',actorUser:{id:'checker',companyId:state.auditActorCompany},occurredAt:new Date(stamp)}]:[];
   }
   assert.deepEqual(q.where,{companyId:'c',entityType:'EQUIPMENT_ASSET_REGISTER',entityId:'e',action:'RECORD_VERSION'});assert.equal(q.select.newValues,true);calls.push('asset-audit');
   return state.assetAudit?[{id:'log-asset',companyId:'c',entityType:'EQUIPMENT_ASSET_REGISTER',entityId:'e',action:'RECORD_VERSION',actorUserId:'u',actorUser:{id:'u',companyId:state.auditActorCompany},occurredAt:new Date(stamp),newValues:{versionId:'v1',version:1,previousVersionId:null,financeEffect:state.badAssetAudit,secret:'never expose'}}]:[];
  }},
  supplierInvoiceItem:{findMany:async q=>{assert.deepEqual(q.where,{companyId:'c',projectId:'p',supplierInvoiceId:'inv'});return [{id:'i',companyId:'c',projectId:'p',supplierInvoiceId:'inv',purchaseOrderLineId:null,goodsReceiptItemId:null,amount:state.amount,updatedAt:new Date(stamp)}]}},
  equipment:{findFirst:async q=>{assert.deepEqual(q.where,{id:'e',companyId:'c'});return {id:'e',companyId:'c',equipmentCode:'CG12345'}}},
  equipmentAssignment:{findMany:async q=>{assert.equal(q.where.companyId,'c');assert.equal(q.where.equipmentId,'e');return q.select.id?[{id:'a',companyId:'c',equipmentId:'e',projectId:'p',assignedFrom:new Date('2020-01-01T00:00:00Z'),assignedTo:null,updatedAt:new Date(stamp)}]:[{projectId:'p'}]}}
 };
 const prisma={$transaction:async(fn,opts)=>{assert.deepEqual(opts,{isolationLevel:'RepeatableRead'});calls.push('begin');try{const result=await fn(tx);calls.push('commit');return result}catch(e){calls.push('rollback');throw e}}};
 class IsolatedAccountingTestModule {}
 Module({providers:[{provide:PrismaService,useValue:prisma},AuthorizationService,ProjectScopeService,ProjectAccessService,ApAccountingReadService,AssetAccountingReadService]})(IsolatedAccountingTestModule);
 const app=await NestFactory.createApplicationContext(IsolatedAccountingTestModule,{logger:false,abortOnError:false});
 return {state,calls,app,ap:app.get(ApAccountingReadService),asset:app.get(AssetAccountingReadService)};
}
function use(name,fn){test(name,async()=>{const f=await fixture();try{await fn(f)}finally{await f.app.close()}})}
use('injectable AP action evidence uses existing scoped read-only transaction',async f=>{
 const before=JSON.stringify(f.state),r=await f.ap.readWithApprovalActions(auth,'p','inv');
 assert.equal(r.current.invoiceTotal,'90071992547409.93');
 assert.equal(r.sourceAudit.status,'SOURCE_RECORDED');
 assert.equal(r.approvalActionEvidence.status,'TERMINAL_STEP_ACTOR_CORROBORATED');
 assert.equal(r.approvalActionEvidence.terminalStepActorActionId,'terminal');
 assert.equal(r.approvalActionEvidence.finalActionUniquelyIdentified,false);
 assert.equal(r.approvalActionEvidence.recognitionAuthorized,false);
 assert.equal(r.matchApproved,false);
 assert.equal(f.calls.filter(x=>x==='begin').length,1);
 assert.equal(f.calls.filter(x=>x==='commit').length,1);
 assert.ok(f.calls.indexOf('project')<f.calls.indexOf('ap-audit'));
 assert.ok(f.calls.indexOf('ap-audit')<f.calls.indexOf('approval-actions'));
 assert.equal(JSON.stringify(f.state),before);
});
use('action identity drift rejects recheck and prior evidence mutation',async f=>{
 const previous=await f.ap.readWithApprovalActions(auth,'p','inv');
 f.state.actionId='changed';
 const fresh=await f.ap.readWithApprovalActions(auth,'p','inv');
 const pending=f.ap.recheckWithApprovalActions(auth,'p','inv',previous);
 Object.assign(previous,fresh);
 await assert.rejects(pending,/EVIDENCE_CHANGED/);
 assert.deepEqual(await f.ap.recheckWithApprovalActions(auth,'p','inv',fresh),fresh);
});
use('missing action is held, foreign actor invalid, unauthorized project denies before action read',async f=>{
 f.state.hasAction=false;
 const held=await f.ap.readWithApprovalActions(auth,'p','inv');
 assert.equal(held.approvalActionEvidence.terminalStepActorActionId,null);
 f.state.hasAction=true;f.state.actionCompany='foreign';
 await assert.rejects(f.ap.readWithApprovalActions(auth,'p','inv'),/ACC02_APPROVAL_ACTION_SOURCE_INVALID/);
 assert.equal(f.calls.at(-1),'rollback');
 f.state.member=false;f.calls.length=0;
 await assert.rejects(f.ap.readWithApprovalActions(auth,'p','inv'),e=>e.getResponse().code==='PROJECT_ACCESS_DENIED');
 assert.ok(!f.calls.includes('approval-actions'));
});
use('foreign audit actor denies before approval action query',async f=>{
 f.state.auditActorCompany='foreign';
 await assert.rejects(f.ap.readWithApprovalActions(auth,'p','inv'),/ACC_SOURCE_AUDIT_INVALID/);
 assert.ok(!f.calls.includes('approval-actions'));
 assert.equal(f.calls.at(-1),'rollback');
});
