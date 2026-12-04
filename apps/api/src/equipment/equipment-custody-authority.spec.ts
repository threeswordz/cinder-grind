import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedUserContext } from '../auth/auth.types';
import type { AuditService } from '../audit/audit.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ProjectAccessService } from '../projects/project-access.service';
import { EquipmentCustodyService } from './equipment-custody.service';

const C='company', F='foreign', P='project', E='equipment', L='loan';
const VIEW='equipment.custody.view', MANAGE='equipment.custody.manage', GLOBAL='projects.access_all';
const ROLE='STOREKEEPER', issued=new Date('2000-01-01'), due=new Date('2000-01-02');
const issue={equipmentId:E,projectId:P,borrowerEmployeeId:'employee',siteLabel:'Synthetic',issuedOn:issued,dueOn:due,conditionOut:'Good'};
const returned={returnedOn:issued,conditionIn:'Good'};
function actor(): AuthenticatedUserContext {
  return {sessionId:'session',userId:'user',companyId:C,email:'synthetic@example.invalid',displayName:'Synthetic',
    csrfTokenHash:'synthetic',roleCodes:[ROLE],permissions:[VIEW,MANAGE,GLOBAL]};
}
function assignment(companyId=C,roleCompany=C,roleCode=ROLE,permissions=[VIEW,MANAGE],isActive=true){
  return {companyId,role:{companyId:roleCompany,roleCode,isActive,rolePermissions:permissions.map(permissionCode=>({permission:{permissionCode}}))}};
}
type Query={where:{id:string;userId:string;user:{companyId:string}};select:{user:{select:{userRoles:{select:{companyId?:boolean}}}}}};
type Options={beforeTransaction?:()=>void;duringLookup?:(q:Query)=>void;noSession?:boolean;employeeCompany?:string;employeeActive?:boolean};
function fixture(rows:ReturnType<typeof assignment>[], options:Options={}) {
  const scoped:AuthenticatedUserContext[]=[], queries:Query[]=[], auditRows:unknown[]=[];
  const sql:{statement:string;values:unknown[]}[]=[];
  const tx={
    userSession:{findFirst:async(q:Query)=>{queries.push(q);options.duringLookup?.(q);
      return options.noSession?null:{user:{employee:{companyId:options.employeeCompany??C,isActive:options.employeeActive??true},userRoles:rows}};}},
    project:{findMany:async()=>[{id:P}]},projectMember:{findMany:async()=>[{employee:{id:'employee'}}]},
    equipmentAssignment:{findFirst:async()=>({id:'assignment'})},employee:{findFirst:async()=>({id:'employee'})},
    $queryRawUnsafe:async(statement:string,...values:unknown[])=>{
      sql.push({statement,values});
      if(statement.startsWith('SELECT id, equipment_code'))return [{id:E,equipment_code:'CG00001',is_active:true,operational_status:'AVAILABLE'}];
      if(statement.startsWith('SELECT id FROM equipment_custody_loans'))return [];
      if(statement.startsWith('INSERT INTO equipment_custody_loans'))return [{id:L}];
      if(statement.startsWith('SELECT id,equipment_id'))return [{id:L,equipment_id:E,project_id:P,issued_on:issued,returned_on:null}];
      if(statement.startsWith('SELECT id FROM equipment WHERE'))return [{id:E}];
      if(statement.startsWith('SELECT returned_on,issued_on'))return [{returned_on:null,issued_on:issued}];
      if(statement.startsWith('UPDATE equipment_custody_loans'))return [{id:L}];
      if(statement.startsWith('SELECT l.id'))return [{id:L}];
      throw Error('Unexpected SQL fixture call');
    },
  };
  const prisma={...tx,$transaction:async(cb:(transaction:typeof tx)=>unknown)=>{options.beforeTransaction?.();return cb(tx);}} as unknown as PrismaService;
  const access={scopeWhere:async(auth:AuthenticatedUserContext)=>{scoped.push(auth);return {companyId:auth.companyId};},
    assertAccess:async(auth:AuthenticatedUserContext,id:string)=>{assert.equal(id,P);scoped.push(auth);}} as unknown as ProjectAccessService;
  const audit={record:async(row:unknown)=>{auditRows.push(row);}} as unknown as AuditService;
  return {service:new EquipmentCustodyService(prisma,access,audit),scoped,queries,sql,auditRows};
}
const denied=(error:unknown)=>error instanceof ForbiddenException && (error.getResponse() as {code?:string}).code==='EQUIPMENT_CUSTODY_DENIED';
function noEffects(f:ReturnType<typeof fixture>){assert.equal(f.scoped.length,0);assert.equal(f.sql.length,0);assert.equal(f.auditRows.length,0);}

test('malformed assignment Company denies every custody read before Project scope',async()=>{
  const f=fixture([assignment(F)]), a=actor();
  await assert.rejects(f.service.projects(a),denied);
  await assert.rejects(f.service.borrowers(a,P,issued),denied);
  await assert.rejects(f.service.list(a,P,E),denied);
  noEffects(f);
});
test('malformed assignment Company denies checkout and return before SQL or audit',async()=>{
  const f=fixture([assignment(F)]), a=actor();
  await assert.rejects(f.service.checkout({auth:a},issue),denied);
  await assert.rejects(f.service.returnLoan({auth:a},L,returned),denied);
  noEffects(f);
});
test('foreign assignment cannot supplement legitimate local view with manage or global authority',async()=>{
  const f=fixture([assignment(C,C,ROLE,[VIEW]),assignment(F,C,'OTHER',[MANAGE,GLOBAL])]);
  const a=actor();a.roleCodes.push('OTHER');
  assert.deepEqual(await f.service.projects(a),[{id:P}]);
  assert.deepEqual(f.scoped[0]?.permissions,[VIEW]);assert.deepEqual(f.scoped[0]?.roleCodes,[ROLE]);
  await assert.rejects(f.service.checkout({auth:a},issue),denied);
  assert.equal(f.scoped.length,1);assert.equal(f.sql.length,0);assert.equal(f.auditRows.length,0);
});
test('read snapshots authority before lookup, including identity and both mutable arrays',async()=>{
  const a=actor();a.permissions=[VIEW];
  const f=fixture([assignment(C,C,ROLE,[VIEW]),assignment(C,C,'OTHER',[GLOBAL,MANAGE])],{duringLookup:q=>{
    assert.equal(q.where.id,'session');assert.equal(q.where.userId,'user');assert.equal(q.where.user.companyId,C);
    a.sessionId='changed';a.userId='changed';a.companyId=F;a.permissions.push(GLOBAL,MANAGE);a.roleCodes.push('OTHER');
  }});
  assert.deepEqual(await f.service.list(a,P,E),[{id:L}]);
  const auth=f.scoped[0];assert.ok(auth);
  assert.equal(auth.sessionId,'session');assert.equal(auth.userId,'user');assert.equal(auth.companyId,C);
  assert.deepEqual(auth.permissions,[VIEW]);assert.deepEqual(auth.roleCodes,[ROLE]);
  assert.deepEqual(f.sql[0]?.values,[C,P,E]);
});
test('write snapshots before transaction callback, preventing newly added caller permissions',async()=>{
  for(const operation of ['checkout','return'] as const){
    const a=actor();a.permissions=[VIEW];
    const f=fixture([assignment()],{beforeTransaction:()=>a.permissions.push(MANAGE)});
    await assert.rejects(operation==='checkout'?f.service.checkout({auth:a},issue):f.service.returnLoan({auth:a},L,returned),denied);
    noEffects(f);assert.equal(f.queries.length,0);
  }
});
test('inactive/foreign role, missing session and inactive/foreign employee remain denied',async()=>{
  for(const rows of [[assignment(C,F)],[assignment(C,C,ROLE,[VIEW,MANAGE],false)]]){
    const f=fixture(rows);await assert.rejects(f.service.projects(actor()),denied);noEffects(f);
  }
  for(const options of [{noSession:true},{employeeCompany:F},{employeeActive:false}]){
    const f=fixture([assignment()],options);await assert.rejects(f.service.projects(actor()),denied);noEffects(f);
  }
});
test('legitimate local permission-only custody policy and pinned write audit identity are preserved',async()=>{
  const a=actor();a.roleCodes=['CUSTOM_CUSTODY'];a.permissions=[MANAGE];
  const context={auth:a,correlationId:'original'};
  const f=fixture([assignment(C,C,'CUSTOM_CUSTODY',[MANAGE])],{beforeTransaction:()=>{
    a.userId='mutated';a.sessionId='mutated';a.companyId=F;context.correlationId='mutated';
  }});
  assert.deepEqual(await f.service.checkout(context,issue),{id:L});
  assert.equal(f.queries[0]?.select.user.select.userRoles.select.companyId,true);
  assert.deepEqual(f.sql[0]?.values,[E,C]);
  assert.deepEqual(f.sql[2]?.values,[C,E,P,'employee','Synthetic',issued,due,'Good','user']);
  assert.deepEqual(f.auditRows[0],{auth:{...actor(),roleCodes:['CUSTOM_CUSTODY'],permissions:[MANAGE]},correlationId:'original',entityType:'EQUIPMENT_CUSTODY',entityId:L,action:'CHECKOUT',newValues:{...issue,issuedByUserId:'user'}});
  const fresh=actor();fresh.roleCodes=['CUSTOM_CUSTODY'];fresh.permissions=[MANAGE];
  const g=fixture([assignment(C,C,'CUSTOM_CUSTODY',[MANAGE])]);
  assert.deepEqual(await g.service.returnLoan({auth:fresh},L,returned),{id:L,...returned});
  assert.equal(g.auditRows.length,1);assert.deepEqual(g.sql[0]?.values,[L,C]);
});
