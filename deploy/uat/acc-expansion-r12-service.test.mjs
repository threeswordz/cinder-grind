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
 const state={amount:'90071992547409.93',asset:'100.01',assignmentCompany:'c',member:true,session:true,readOnly:true};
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
  supplierInvoice:{findFirst:async q=>{assert.deepEqual(q.where,{id:'inv',companyId:'c',projectId:'p'});calls.push('invoice');return {id:'inv',companyId:'c',projectId:'p',supplierId:'s',currencyCode:'THB',state:'DRAFT',totalAmount:state.amount,updatedAt:new Date(stamp)}}},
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
use('Nest DI resolves both candidate services and actual canonical project scope; no write delegate',async f=>{
 const before=JSON.stringify(f.state);
 const a=await f.ap.read(auth,'p','inv'),b=await f.asset.read(auth,'e');
 assert.equal(a.current.invoiceTotal,'90071992547409.93');assert.equal(a.matchApproved,false);
 assert.equal(b.current.acquisitionValueTHB,'100.01');assert.equal(b.depreciationCalculated,false);assert.equal(b.journalPosted,false);
 assert.equal(a.databaseCompletenessProven,false);assert.equal(b.databaseCompletenessProven,false);
 assert.ok(f.calls.indexOf('project')<f.calls.indexOf('invoice'));assert.ok(f.calls.lastIndexOf('project')<f.calls.indexOf('versions'));
 assert.equal(JSON.stringify(f.state),before);
});
use('same live Company assignment and session authorization required through both services',async f=>{
 f.state.assignmentCompany='foreign';
 await assert.rejects(f.ap.read(auth,'p','inv'),/ACC_EXPANSION_READ_DENIED/);
 await assert.rejects(f.asset.read(auth,'e'),/ACC_EXPANSION_READ_DENIED/);
 f.state.assignmentCompany='c';f.state.session=false;
 await assert.rejects(f.ap.read(auth,'p','inv'),/ACC_EXPANSION_READ_DENIED/);
 await assert.rejects(f.asset.read(auth,'e'),/ACC_EXPANSION_READ_DENIED/);
 assert.ok(!f.calls.includes('invoice')&&!f.calls.includes('versions'));assert.equal(f.calls.filter(c=>c==='rollback').length,4);
});
use('actual ProjectAccessService denies inactive or missing project membership before evidence disclosure',async f=>{
 f.state.member=false;
 await assert.rejects(f.ap.read(auth,'p','inv'),e=>e.getResponse().code==='PROJECT_ACCESS_DENIED');
 await assert.rejects(f.asset.read(auth,'e'),e=>e.getResponse().code==='PROJECT_ACCESS_DENIED');
 assert.ok(!f.calls.includes('invoice')&&!f.calls.includes('versions'));
});
use('recheck pins prior evidence at entry, cannot be rescued by asynchronous caller mutation',async f=>{
 const a=await f.ap.read(auth,'p','inv'),b=await f.asset.read(auth,'e');
 f.state.amount='90071992547409.94';f.state.asset='100.02';
 const freshA=await f.ap.read(auth,'p','inv'),freshB=await f.asset.read(auth,'e');
 const ap=f.ap.recheck(auth,'p','inv',a),asset=f.asset.recheck(auth,'e',b);
 Object.assign(a,freshA);Object.assign(b,freshB);
 await Promise.all([assert.rejects(ap,/EVIDENCE_CHANGED/),assert.rejects(asset,/EVIDENCE_CHANGED/)]);
 assert.deepEqual(await f.ap.recheck(auth,'p','inv',freshA),freshA);
 assert.deepEqual(await f.asset.recheck(auth,'e',freshB),freshB);
});
use('read-only guard fails closed before authorization or source reads',async f=>{
 f.state.readOnly=false;
 await assert.rejects(f.ap.read(auth,'p','inv'),/ACC_EXPANSION_READ_TRANSACTION_INVALID/);
 await assert.rejects(f.asset.read(auth,'e'),/ACC_EXPANSION_READ_TRANSACTION_INVALID/);
 assert.deepEqual(f.calls,['begin','guard','rollback','begin','guard','rollback']);
});
