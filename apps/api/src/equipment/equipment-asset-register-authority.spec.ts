import assert from 'node:assert/strict';
import test from 'node:test';
import {ConflictException,ForbiddenException,UnprocessableEntityException} from '@nestjs/common';
import type {AuthenticatedUserContext} from '../auth/auth.types';
import type {AuditService} from '../audit/audit.service';
import type {PrismaService} from '../prisma/prisma.service';
import type {ProjectAccessService} from '../projects/project-access.service';
import {EquipmentAssetRegisterService} from './equipment-asset-register.service';

const VIEW='equipment.equipment.view', MANAGE='equipment.equipment.manage';
const CUSTODY='equipment.custody.view', GLOBAL='projects.access_all';
const COMPANY='company', FOREIGN='foreign', ASSET='asset', PROJECT='project';
const PROCUREMENT='PROCUREMENT_OFFICER', FINANCE='FINANCE_MANAGER';
const validInput={expectedVersionId:null,purchaseDate:null,acquisitionValueTHB:null,
 evidenceReference:'Synthetic source',recordedBaseLocation:null,reason:'Synthetic reason'};
function actor():AuthenticatedUserContext {
 return {sessionId:'session',userId:'user',companyId:COMPANY,email:'synthetic@example.invalid',
  displayName:'Synthetic',csrfTokenHash:'synthetic',roleCodes:[PROCUREMENT],permissions:[VIEW,MANAGE,CUSTODY,GLOBAL]};
}
function assignment(companyId=COMPANY,roleCompany=COMPANY,roleCode=PROCUREMENT,
 permissions=[VIEW,MANAGE],isActive=true){
 return {companyId,role:{companyId:roleCompany,isActive,roleCode,
  rolePermissions:permissions.map(permissionCode=>({permission:{permissionCode}}))}};
}
type Query={where:{id:string;userId:string;user:{companyId:string;isActive:boolean;company:{isActive:boolean}}};
 select:{user:{select:{userRoles:{select:{companyId?:boolean}}}}}};
type Options={beforeTransaction?:()=>void;duringLookup?:(query:Query)=>void;noSession?:boolean;employeeCompany?:string;sql?:(query:unknown,call:number)=>unknown[]};
function fixture(rows:ReturnType<typeof assignment>[],options:Options={}){
 const scoped:AuthenticatedUserContext[]=[];
 const queries:Query[]=[];
 let equipmentReads=0,sqlCalls=0,audits=0;
 const tx={
  userSession:{findFirst:async(query:Query)=>{
   queries.push(query);options.duringLookup?.(query);
   return options.noSession?null:{user:{employee:{companyId:options.employeeCompany??COMPANY,isActive:true},userRoles:rows}};
  }},
  equipment:{findFirst:async()=>{equipmentReads++;return {id:ASSET,equipmentCode:'CG00001',equipmentName:'Synthetic',isActive:true};}},
  equipmentAssignment:{findMany:async()=>[{projectId:PROJECT,assignedFrom:new Date('2000-01-01'),assignedTo:null,
   project:{id:PROJECT,projectCode:'P',projectName:'Synthetic'}}]},
  $queryRaw:async(query:unknown)=>{sqlCalls++;return options.sql?.(query,sqlCalls)??[];},
 };
 const prisma={$transaction:async(callback:(transaction:typeof tx)=>unknown)=>{
  options.beforeTransaction?.();return callback(tx);
 }} as unknown as PrismaService;
 const access={assertAccess:async(auth:AuthenticatedUserContext,projectId:string)=>{
  assert.equal(projectId,PROJECT);scoped.push(auth);
 },canAccessAll:()=>false} as unknown as ProjectAccessService;
 const audit={record:async()=>{audits++;}} as unknown as AuditService;
 return {service:new EquipmentAssetRegisterService(prisma,access,audit),scoped,queries,
  counts:()=>({equipmentReads,sqlCalls,audits})};
}
const denied=(e:unknown)=>e instanceof ForbiddenException&&
 (e.getResponse() as {code?:string}).code==='ASSET_REGISTER_DENIED';

test('foreign assignment Company with local active Procurement role denies reads and writes before scope or SQL',async()=>{
 const f=fixture([assignment(FOREIGN)]),auth=actor();
 await assert.rejects(f.service.read(auth,ASSET),denied);
 await assert.rejects(f.service.set({auth},ASSET,validInput),denied);
 assert.deepEqual(f.counts(),{equipmentReads:0,sqlCalls:0,audits:0});
});
test('foreign assignment cannot supplement legitimate local view with management, custody or global scope',async()=>{
 const f=fixture([assignment(COMPANY,COMPANY,PROCUREMENT,[VIEW]),assignment(FOREIGN,COMPANY,PROCUREMENT,[MANAGE,CUSTODY,GLOBAL])]);
 const auth=actor(),result=await f.service.read(auth,ASSET);
 assert.equal(result.canEdit,false);assert.equal(result.custodyVisible,false);
 assert.deepEqual(f.scoped[0]?.permissions,[VIEW]);
 const before=f.counts();
 await assert.rejects(f.service.set({auth},ASSET,validInput),denied);
 assert.deepEqual(f.counts(),before);
});
test('foreign role Company and inactive same-Company role remain denied',async()=>{
 for(const rows of [[assignment(COMPANY,FOREIGN)],[assignment(COMPANY,COMPANY,PROCUREMENT,[VIEW,MANAGE],false)]]){
  const f=fixture(rows);
  await assert.rejects(f.service.read(actor(),ASSET),denied);
  assert.equal(f.counts().equipmentReads,0);
 }
});
test('read snapshots identity and role/permission arrays before transaction and asynchronous recheck',async()=>{
 const auth=actor();auth.roleCodes=[FINANCE];auth.permissions=[VIEW];
 const f=fixture([assignment(COMPANY,COMPANY,FINANCE,[VIEW]),assignment(COMPANY,COMPANY,PROCUREMENT,[VIEW,MANAGE,CUSTODY,GLOBAL])],{
  beforeTransaction:()=>{auth.sessionId='new-session';auth.userId='new-user';auth.companyId=FOREIGN;auth.permissions.push(MANAGE);},
  duringLookup:()=>{auth.roleCodes.push(PROCUREMENT);auth.permissions.push(CUSTODY,GLOBAL);}
 });
 const result=await f.service.read(auth,ASSET);
 assert.equal(result.canEdit,false);assert.equal(result.custodyVisible,false);
 const scoped=f.scoped[0];assert.ok(scoped);
 assert.equal(scoped.companyId,COMPANY);assert.equal(scoped.userId,'user');assert.equal(scoped.sessionId,'session');
 assert.deepEqual(scoped.roleCodes,[FINANCE]);assert.deepEqual(scoped.permissions,[VIEW]);
 assert.equal(f.queries[0]?.where.id,'session');assert.equal(f.queries[0]?.where.userId,'user');
 assert.equal(f.queries[0]?.where.user.companyId,COMPANY);
});
test('write snapshots authority before transaction and rejects caller mutation without writes or audit',async()=>{
 const auth=actor();auth.permissions=[VIEW];
 const f=fixture([assignment()],{beforeTransaction:()=>auth.permissions.push(MANAGE)});
 await assert.rejects(f.service.set({auth},ASSET,validInput),denied);
 assert.deepEqual(f.counts(),{equipmentReads:0,sqlCalls:0,audits:0});
});
test('valid local role permissions and session/employee restrictions retain existing behavior',async()=>{
 const f=fixture([assignment()]);
 assert.equal((await f.service.read(actor(),ASSET)).canEdit,true);
 assert.equal(f.queries[0]?.select.user.select.userRoles.select.companyId,true);
 const finance=actor();finance.roleCodes=[FINANCE];finance.permissions=[VIEW];
 const g=fixture([assignment(COMPANY,COMPANY,FINANCE,[VIEW])]);
 assert.equal((await g.service.read(finance,ASSET)).canEdit,false);
 await assert.rejects(g.service.set({auth:finance},ASSET,validInput),denied);
 for(const options of [{noSession:true},{employeeCompany:FOREIGN}]){
  const h=fixture([assignment()],options);
  await assert.rejects(h.service.read(actor(),ASSET),denied);
  assert.equal(h.counts().equipmentReads,0);
 }
});

const versionId='00000000-0000-4000-8000-000000000001';
const exactInput={...validInput,purchaseDate:'2026-01-01',acquisitionValueTHB:'9007199254740993.1'};
function retainedHead(){
 return {id:versionId,version:1,previousVersionId:null,purchaseDate:new Date('2026-01-01T00:00:00Z'),
  acquisitionValueTHB:'9007199254740993.10',evidenceReference:exactInput.evidenceReference,
  recordedBaseLocation:null,reason:exactInput.reason,recordedByUserId:'user',createdAt:new Date()};
}
test('asset write snapshots inputs and matches exact persisted decimal and source before audit',async()=>{
 const body={...exactInput};
 const f=fixture([assignment()],{
  beforeTransaction:()=>{body.acquisitionValueTHB='0';body.reason='Changed after validation';},
  sql:(query,call)=>{
   if(call===3){
    const values=(query as {values:unknown[]}).values;
    assert.ok(values.includes(exactInput.acquisitionValueTHB));
    assert.ok(values.includes(exactInput.reason));
    assert.ok(!values.includes(body.reason));
    return [{id:versionId,version:1}];
   }
   return call===4?[retainedHead()]:[];
  }
 });
 assert.deepEqual(await f.service.set({auth:actor()},ASSET,body),
  {id:versionId,version:1,financeEffect:false,depreciationEffect:false});
 assert.equal(f.counts().audits,1);
});
test('asset write rejects missing, duplicate, wrong version or mismatched retained evidence before audit',async()=>{
 const receipt={id:versionId,version:1};
 const cases=[
  {insert:[],retained:[]},
  {insert:[receipt,receipt],retained:[retainedHead()]},
  {insert:[{...receipt,version:2}],retained:[retainedHead()]},
  {insert:[receipt],retained:[]},
  {insert:[receipt],retained:[{...retainedHead(),acquisitionValueTHB:'0.00'}]},
  {insert:[receipt],retained:[{...retainedHead(),reason:'Different retained reason'}]},
  {insert:[receipt],retained:[{...retainedHead(),recordedByUserId:'other'}]},
 ];
 for(const item of cases){
  const f=fixture([assignment()],{sql:(_query,call)=>call===3?item.insert:call===4?item.retained:[]});
  await assert.rejects(f.service.set({auth:actor()},ASSET,{...exactInput}),e=>
   e instanceof ConflictException&&(e.getResponse() as {code?:string}).code==='ASSET_REGISTER_READBACK_MISMATCH');
  assert.equal(f.counts().audits,0);
 }
});
test('asset write rejects accessor fields before transaction',async()=>{
 const f=fixture([assignment()]);
 const body={...validInput};
 Object.defineProperty(body,'reason',{enumerable:true,get:()=>{throw new Error('must not invoke accessor');}});
 await assert.rejects(f.service.set({auth:actor()},ASSET,body),e=>
  e instanceof UnprocessableEntityException&&(e.getResponse() as {code?:string}).code==='ASSET_REGISTER_INPUT_INVALID');
 assert.deepEqual(f.counts(),{equipmentReads:0,sqlCalls:0,audits:0});
});
