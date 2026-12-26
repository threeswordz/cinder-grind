import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID,randomBytes} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pinSyntheticOnboardingAuthority} from './data-onboarding-authority-reconcile.mjs';
import {pinOwnedOnboardingMapping,reconcileOwnedOnboardingReadback as run} from './data-onboarding-owned-readback.mjs';
const schemas={companies:'id,company_code,is_active',employees:'id,company_id,employee_code,is_active',projects:'id,company_id,project_code,is_active',roles:'id,company_id,role_code,is_active',users:'id,company_id,employee_id,is_active',permissions:'id,permission_code',role_permissions:'role_id,permission_id',user_roles:'company_id,user_id,role_id',project_members:'project_id,employee_id,project_role,start_date,end_date,is_active',approval_workflows:'id,company_id,workflow_code,entity_type,workflow_name,is_active',approval_steps:'id,approval_workflow_id,step_no,step_name,required_approvals',approval_step_roles:'approval_step_id,role_id'};
async function fixture(fn){const dir=mkdtempSync(join(tmpdir(),'erp-onboard-r6-')),db=new DatabaseSync(':memory:'),identity=randomBytes(16).toString('hex'),url='postgresql://fixture:synthetic@127.0.0.1:5432/data_intake_'+identity;
 const prior={NODE_ENV:process.env.NODE_ENV,DATA_INTAKE_FIXTURE_DATABASE_URL:process.env.DATA_INTAKE_FIXTURE_DATABASE_URL,DATA_INTAKE_PODMAN_SERVER_ADDR:process.env.DATA_INTAKE_PODMAN_SERVER_ADDR};process.env.NODE_ENV='test';process.env.DATA_INTAKE_FIXTURE_DATABASE_URL=url;delete process.env.DATA_INTAKE_PODMAN_SERVER_ADDR;
 try{db.prepare('ATTACH DATABASE ? AS public').run(join(dir,'fixture.sqlite'));for(const [table,columns] of Object.entries(schemas))db.exec('CREATE TABLE public.'+table+' ('+columns+')');
 const put=(table,...values)=>db.prepare('INSERT INTO public.'+table+' VALUES ('+values.map(()=>'?').join(',')+')').run(...values);
 const perm=randomUUID();put('permissions',perm,'project.view');const bindings=[],scopes=[],source=[],ids=[];
 for(const tag of ['A','B']){const companyId=randomUUID(),employeeId=randomUUID(),projectId=randomUUID(),roleId=randomUUID(),userId=randomUUID(),workflowId=randomUUID(),stepId=randomUUID();ids.push({companyId,employeeId,projectId,roleId,userId,workflowId,stepId});const companyCode='SYN_'+tag+'_TARGET',sourceCode='SYN_'+tag+'_SOURCE',userKey='SYN_USER_'+tag;
  put('companies',companyId,companyCode,1);put('employees',employeeId,companyId,'E1',1);put('projects',projectId,companyId,'P1',1);put('roles',roleId,companyId,'REVIEW',1);put('users',userId,companyId,employeeId,1);put('role_permissions',roleId,perm);put('user_roles',companyId,userId,roleId);put('project_members',projectId,employeeId,'Reviewer','2026-01-01',null,1);put('approval_workflows',workflowId,companyId,'WF1','PURCHASE_ORDER','Synthetic workflow',1);put('approval_steps',stepId,workflowId,1,'Review',1);put('approval_step_roles',stepId,roleId);
  bindings.push({companyKey:'SYN_'+tag,sourceCompanyCode:sourceCode,targetCompanyCode:companyCode});scopes.push({companyId,companyCode,observations:[{userId,userKey,effectiveRoleCodes:['REVIEW'],effectivePermissions:['project.view']}]});const r=x=>({companyCode:sourceCode,...x});source.push({companyCode:sourceCode,employees:[r({employeeCode:'E1',isActive:true})],projects:[r({projectCode:'P1',isActive:true})],roles:[r({roleCode:'REVIEW',isActive:true,permissions:['project.view']})],users:[r({userKey,employeeCode:'E1',isActive:true,roleCodes:['REVIEW'],effectiveRoleCodes:['REVIEW'],effectivePermissions:['project.view']})],members:[r({projectCode:'P1',employeeCode:'E1',projectRole:'Reviewer',startDate:'2026-01-01',endDate:null,isActive:true})],workflows:[r({workflowCode:'WF1',entityType:'PURCHASE_ORDER',workflowName:'Synthetic workflow',isActive:true,steps:[{stepNo:1,stepName:'Review',requiredApprovals:1,roleCodes:['REVIEW']}]})]});}
 const pin=pinSyntheticOnboardingAuthority({bindings,snapshots:source,side:'source'});assert.equal(pin.status,'SYNTHETIC_ONBOARDING_AUTHORITY_PINNED');const input={url,identity,bindings,source,scopes,expectedMappingFingerprint:pin.mappingFingerprint,expectedSourceFingerprint:pin.fingerprint};input.expectedPhysicalMappingFingerprint=pinOwnedOnboardingMapping(input);
 let queries=0,transactions=0,invalidProof=false;const read=(sql,id)=>{queries++;assert.match(sql,/^SELECT /);assert.doesNotMatch(sql,/password|salary|email/i);return db.prepare(sql.replaceAll('::uuid','')).all({'$1':id}).map(r=>({...r,...('isActive' in r?{isActive:Boolean(r.isActive)}:{})}));};
 const tx={$executeRaw:async(s)=>{assert.ok(['SET TRANSACTION READ ONLY',"SET LOCAL DateStyle TO 'ISO, YMD'"].includes(s.join('')));},$queryRaw:async(s,...params)=>{if(s.join('').includes('current_database'))return [{db:'data_intake_'+identity,address:'127.0.0.1',identity:invalidProof?'wrong':identity}];return read(s.join('$1'),params[0]);},$queryRawUnsafe:async(sql,id)=>read(sql,id)};
 const prisma={$transaction:async(cb,opts)=>{transactions++;assert.equal(opts.isolationLevel,'RepeatableRead');db.exec('BEGIN');try{const out=await cb(tx);db.exec('COMMIT');return out;}catch(e){db.exec('ROLLBACK');throw e;}}};
 await fn({db,put,ids,input,run:a=>run(a??input,{prisma}),queries:()=>queries,transactions:()=>transactions,invalid:()=>{invalidProof=true;}});
 }finally{for(const [k,v] of Object.entries(prior))v===undefined?delete process.env[k]:process.env[k]=v;db.close();rmSync(dir,{recursive:true,force:true});}}
test('real SQLite relational readback reconciles two mapped Companies without identity or permission disclosure',()=>fixture(async f=>{const r=await f.run();assert.equal(r.status,'SYNTHETIC_ONBOARDING_AUTHORITY_RECONCILED');assert.equal(r.checkedDatasetPairs,12);assert.equal(r.liveSessionVerified,false);assert.equal(f.transactions(),1);assert.equal(f.queries(),22);assert.doesNotMatch(JSON.stringify(r),/project.view|SYN_USER|Reviewer/);}));
test('cross-Company role link incident on either side is rejected',()=>fixture(async f=>{const [a,b]=f.ids;f.put('user_roles',b.companyId,b.userId,a.roleId);assert.equal((await f.run()).status,'HOLD');}));
test('foreign project membership and approval role both fail closed',()=>fixture(async f=>{const [a,b]=f.ids;f.put('project_members',a.projectId,b.employeeId,'Reviewer',null,null,1);assert.equal((await f.run()).status,'HOLD');f.db.prepare('DELETE FROM public.project_members WHERE employee_id=? AND project_id=?').run(b.employeeId,a.projectId);f.put('approval_step_roles',a.stepId,b.roleId);assert.equal((await f.run()).status,'HOLD');}));
test('foreign employee attachment and duplicate assignment cannot be silently filtered',()=>fixture(async f=>{const [a,b]=f.ids;f.db.prepare('UPDATE public.users SET employee_id=? WHERE id=?').run(b.employeeId,a.userId);assert.equal((await f.run()).status,'HOLD');f.db.prepare('UPDATE public.users SET employee_id=? WHERE id=?').run(a.employeeId,a.userId);f.put('user_roles',a.companyId,a.userId,a.roleId);assert.equal((await f.run()).status,'HOLD');}));
test('actual permission drift and stale supplied effective observation hold',()=>fixture(async f=>{f.db.exec("UPDATE public.permissions SET permission_code='project.edit'");assert.equal((await f.run()).status,'HOLD');const a=structuredClone(f.input);for(const s of a.scopes)s.observations[0].effectivePermissions=['project.edit'];const r=await f.run(a);assert.equal(r.status,'HOLD');assert.equal(r.mismatched.length,4);}));
test('physical mapping or source changes reject before opening read transaction',()=>fixture(async f=>{const a=structuredClone(f.input);a.scopes[0].observations[0].userKey='SYN_CHANGED';assert.equal((await f.run(a)).status,'HOLD');assert.equal(f.transactions(),0);const b=structuredClone(f.input);b.source[0].members[0].projectRole='Changed';assert.equal((await f.run(b)).status,'HOLD');assert.equal(f.transactions(),0);}));
test('wrong fixture proof holds before any relational read',()=>fixture(async f=>{f.invalid();assert.equal((await f.run()).status,'HOLD');assert.equal(f.queries(),0);}));
test('unexpected user without explicit mapping cannot be ignored',()=>fixture(async f=>{f.put('users',randomUUID(),f.ids[0].companyId,null,1);assert.equal((await f.run()).status,'HOLD');}));
test('outside-Company user linked to a scoped employee is an incident edge and cannot be ignored',()=>fixture(async f=>{f.put('users',randomUUID(),randomUUID(),f.ids[0].employeeId,1);assert.equal((await f.run()).status,'HOLD');}));

test('owned relational census rejects impossible duplicate employee attachments as invalid target data',()=>fixture(async f=>{
 const a=f.ids[0],extraId=randomUUID(),input=structuredClone(f.input);
 // The SQLite adapter deliberately lacks production constraints so this
 // exercises the logical projection independently of PostgreSQL uniqueness.
 f.put('users',extraId,a.companyId,a.employeeId,0);
 input.scopes[0].observations.push({userId:extraId,userKey:'SYN_EXTRA_USER',effectiveRoleCodes:[],effectivePermissions:[]});
 input.expectedPhysicalMappingFingerprint=pinOwnedOnboardingMapping(input);
 const result=await f.run(input);
 assert.equal(f.transactions(),1);
 assert.equal(result.status,'HOLD');
 assert.equal(result.code,'SYNTHETIC_ONBOARDING_HOLD');
 assert.equal(result.targetFingerprint,undefined);
 assert.equal(result.actualGrants,false);
 assert.doesNotMatch(JSON.stringify(result),/SYN_EXTRA_USER|project.view/);
}));
test('owned relational census holds before a target fingerprint for overlong canonical codes',()=>fixture(async f=>{
 const a=f.ids[0];
 f.db.prepare('UPDATE public.employees SET employee_code=? WHERE id=?').run('E'.repeat(51),a.employeeId);
 const result=await f.run();
 assert.equal(result.status,'HOLD');
 assert.equal(result.code,'SYNTHETIC_ONBOARDING_HOLD');
 assert.equal(result.targetFingerprint,undefined);
 assert.equal(f.transactions(),1);
}));
