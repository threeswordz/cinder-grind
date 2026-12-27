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
 const state={amount:'90071992547409.93',asset:'100.01',assignmentCompany:'c',member:true,session:true,readOnly:true,invoiceState:'APPROVED',approvalAudit:true,assetAudit:true,auditId:'log-ap',badAssetAudit:false,auditActorCompany:'c'};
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
  approvalInstance:{findFirst:async q=>{assert.deepEqual(q.where,{id:'approval',companyId:'c',entityType:'SUPPLIER_INVOICE',entityId:'inv'});calls.push('approval');return {id:'approval',companyId:'c',entityType:'SUPPLIER_INVOICE',entityId:'inv',approvalState:state.invoiceState,completedAt:state.invoiceState==='APPROVED'?new Date(stamp):null}}},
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
use('actual injectable audited reads use a single guarded transaction and preserve exact evidence',async f=>{
 const before=JSON.stringify(f.state);
 const a=await f.ap.readWithSourceAudit(auth,'p','inv'),b=await f.asset.readWithSourceAudit(auth,'e');
 assert.equal(a.current.invoiceTotal,'90071992547409.93');assert.equal(a.matchApproved,false);assert.equal(a.sourceAudit.status,'SOURCE_RECORDED');assert.equal(a.sourceAudit.recognitionAuthorized,false);
 assert.equal(b.current.acquisitionValueTHB,'100.01');assert.equal(b.sourceAudit.status,'SOURCE_RECORDED');assert.equal(b.sourceAudit.versionAuditPins[0].audit.id,'log-asset');assert.equal(b.sourceAudit.depreciationAuthorized,false);
 assert.ok(!JSON.stringify(b).includes('never expose'));assert.equal(f.calls.filter(x=>x==='begin').length,2);assert.equal(f.calls.filter(x=>x==='commit').length,2);
 assert.ok(f.calls.indexOf('project')<f.calls.indexOf('ap-audit'));assert.ok(f.calls.lastIndexOf('project')<f.calls.indexOf('asset-audit'));assert.ok(f.calls.indexOf('versions')<f.calls.indexOf('asset-audit'));
 assert.equal(JSON.stringify(f.state),before);
});
use('missing audit is held, malformed asset audit denies, no financial state inferred',async f=>{
 f.state.approvalAudit=false;f.state.assetAudit=false;
 const a=await f.ap.readWithSourceAudit(auth,'p','inv'),b=await f.asset.readWithSourceAudit(auth,'e');
 assert.equal(a.sourceAudit.status,'HOLD_MISSING_OR_UNCONFIRMED_SOURCE');assert.equal(b.sourceAudit.status,'HOLD_MISSING_SOURCE');
 f.state.assetAudit=true;f.state.badAssetAudit=true;
 await assert.rejects(f.asset.readWithSourceAudit(auth,'e'),/ACC_SOURCE_AUDIT_INVALID/);
 assert.equal(f.calls.at(-1),'rollback');
});
use('recheck includes audit drift; caller snapshot pin cannot be replaced after invocation',async f=>{
 const a=await f.ap.readWithSourceAudit(auth,'p','inv'),b=await f.asset.readWithSourceAudit(auth,'e');
 f.state.auditId='log-ap-new';f.state.assetAudit=false;
 const nextA=await f.ap.readWithSourceAudit(auth,'p','inv'),nextB=await f.asset.readWithSourceAudit(auth,'e');
 const p=f.ap.recheckWithSourceAudit(auth,'p','inv',a),q=f.asset.recheckWithSourceAudit(auth,'e',b);
 Object.assign(a,nextA);Object.assign(b,nextB);
 await Promise.all([assert.rejects(p,/EVIDENCE_CHANGED/),assert.rejects(q,/EVIDENCE_CHANGED/)]);
 assert.deepEqual(await f.ap.recheckWithSourceAudit(auth,'p','inv',nextA),nextA);
 assert.deepEqual(await f.asset.recheckWithSourceAudit(auth,'e',nextB),nextB);
});
use('guard and actual scoped Project authorization deny before new audit queries',async f=>{
 f.state.member=false;
 await assert.rejects(f.ap.readWithSourceAudit(auth,'p','inv'),e=>e.getResponse().code==='PROJECT_ACCESS_DENIED');
 await assert.rejects(f.asset.readWithSourceAudit(auth,'e'),e=>e.getResponse().code==='PROJECT_ACCESS_DENIED');
 f.state.member=true;f.state.readOnly=false;
 await assert.rejects(f.ap.readWithSourceAudit(auth,'p','inv'),/ACC_EXPANSION_READ_TRANSACTION_INVALID/);
 await assert.rejects(f.asset.readWithSourceAudit(auth,'e'),/ACC_EXPANSION_READ_TRANSACTION_INVALID/);
 assert.ok(!f.calls.includes('ap-audit')&&!f.calls.includes('asset-audit')&&!f.calls.includes('invoice-audit-anchor'));
});
use('scoped receipt with foreign linked actor denies both audited service reads',async f=>{
 f.state.auditActorCompany='foreign';
 await assert.rejects(f.ap.readWithSourceAudit(auth,'p','inv'),/ACC_SOURCE_AUDIT_INVALID/);
 await assert.rejects(f.asset.readWithSourceAudit(auth,'e'),/ACC_SOURCE_AUDIT_INVALID/);
 assert.equal(f.calls.filter(x=>x==='rollback').length,2);
});
