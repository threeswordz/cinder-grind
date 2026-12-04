// DATA03/04 read-only projection of an owned synthetic fixture. Never grants roles.
import {createHash} from 'node:crypto';
import {isDataIntakeFixture,requireFixtureUrl} from './data-intake-fixture-identity.mjs';
import {pinSyntheticOnboardingAuthority,reconcileSyntheticOnboardingAuthority} from './data-onboarding-authority-reconcile.mjs';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u,SYN=/^SYN_[A-Z0-9_]{1,46}$/u;
const need=v=>{if(!v)throw Error('SYNTHETIC_ONBOARDING_READBACK_HOLD');};
const hold=()=>({status:'HOLD',code:'SYNTHETIC_ONBOARDING_READBACK_HOLD',actualGrants:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false});
// Fixed SQL, no dynamic identifier or user-supplied filter. Incident edges are
// selected in either direction to expose malformed cross-Company links.
const queries={
 employees:'SELECT id,employee_code AS "employeeCode",is_active AS "isActive" FROM public.employees WHERE company_id=$1',
 projects:'SELECT id,project_code AS "projectCode",is_active AS "isActive" FROM public.projects WHERE company_id=$1',
 roles:'SELECT id,role_code AS "roleCode",is_active AS "isActive" FROM public.roles WHERE company_id=$1',
 users:'SELECT u.id,u.company_id AS "companyId",u.employee_id AS "employeeId",u.is_active AS "isActive" FROM public.users u LEFT JOIN public.employees e ON e.id=u.employee_id WHERE u.company_id=$1 OR e.company_id=$1',
 permissions:'SELECT rp.role_id AS "roleId",p.permission_code AS "permissionCode" FROM public.role_permissions rp JOIN public.roles r ON r.id=rp.role_id LEFT JOIN public.permissions p ON p.id=rp.permission_id WHERE r.company_id=$1',
 assignments:'SELECT a.company_id AS "companyId",a.user_id AS "userId",a.role_id AS "roleId" FROM public.user_roles a LEFT JOIN public.users u ON u.id=a.user_id LEFT JOIN public.roles r ON r.id=a.role_id WHERE a.company_id=$1 OR u.company_id=$1 OR r.company_id=$1',
 members:'SELECT m.project_id AS "projectId",m.employee_id AS "employeeId",m.project_role AS "projectRole",CAST(m.start_date AS text) AS "startDate",CAST(m.end_date AS text) AS "endDate",m.is_active AS "isActive" FROM public.project_members m LEFT JOIN public.projects p ON p.id=m.project_id LEFT JOIN public.employees e ON e.id=m.employee_id WHERE p.company_id=$1 OR e.company_id=$1',
 workflows:'SELECT id,workflow_code AS "workflowCode",entity_type AS "entityType",workflow_name AS "workflowName",is_active AS "isActive" FROM public.approval_workflows WHERE company_id=$1',
 steps:'SELECT s.id,s.approval_workflow_id AS "workflowId",s.step_no AS "stepNo",s.step_name AS "stepName",s.required_approvals AS "requiredApprovals" FROM public.approval_steps s JOIN public.approval_workflows w ON w.id=s.approval_workflow_id WHERE w.company_id=$1',
 stepRoles:'SELECT sr.approval_step_id AS "stepId",sr.role_id AS "roleId" FROM public.approval_step_roles sr LEFT JOIN public.approval_steps s ON s.id=sr.approval_step_id LEFT JOIN public.approval_workflows w ON w.id=s.approval_workflow_id LEFT JOIN public.roles r ON r.id=sr.role_id WHERE w.company_id=$1 OR r.company_id=$1'
};
function index(rows){const m=new Map();for(const r of rows){need(UUID.test(r.id)&&!m.has(r.id));m.set(r.id,r);}return m;}
function add(map,k,v){need(map.has(k));map.get(k).push(v);}
function buckets(map){return new Map([...map.keys()].map(k=>[k,[]]));}
const get=(map,key)=>{need(map.has(key));return map.get(key);};
async function readCompany(tx,scope){
 const {companyId,companyCode,observations}=scope;need(typeof companyId==='string'&&UUID.test(companyId)&&typeof companyCode==='string'&&SYN.test(companyCode));
 const companies=await tx.$queryRaw`SELECT id,company_code AS "companyCode",is_active AS "isActive" FROM public.companies WHERE id=${companyId}::uuid`;
 need(companies.length===1&&companies[0].id===companyId&&companies[0].companyCode===companyCode&&companies[0].isActive===true);
 const raw={};for(const [name,sql] of Object.entries(queries)){const rows=await tx.$queryRawUnsafe(sql.replaceAll('$1','$1::uuid')+' LIMIT 5001',companyId);need(Array.isArray(rows)&&rows.length<=5000);raw[name]=rows;}
 need(raw.users.every(u=>u.companyId===companyId));
 const employees=index(raw.employees),projects=index(raw.projects),roles=index(raw.roles),users=index(raw.users),workflows=index(raw.workflows),steps=index(raw.steps);
 const permissions=buckets(roles),assigned=buckets(users),workflowSteps=buckets(workflows),stepRoles=buckets(steps);
 for(const p of raw.permissions){need(typeof p.permissionCode==='string');add(permissions,p.roleId,p.permissionCode);}
 for(const a of raw.assignments){need(a.companyId===companyId&&roles.has(a.roleId));add(assigned,a.userId,get(roles,a.roleId).roleCode);}
 for(const r of raw.stepRoles){need(roles.has(r.roleId));add(stepRoles,r.stepId,get(roles,r.roleId).roleCode);}
 for(const s of raw.steps)add(workflowSteps,s.workflowId,{stepNo:s.stepNo,stepName:s.stepName,requiredApprovals:s.requiredApprovals,roleCodes:get(stepRoles,s.id)});
 need(Array.isArray(observations)&&observations.length===users.size);const observed=new Map(),keys=new Set();
 for(const o of observations){need(o&&Object.keys(o).length===4&&['userId','userKey','effectiveRoleCodes','effectivePermissions'].every(k=>Object.hasOwn(o,k))&&users.has(o.userId)&&!observed.has(o.userId)&&typeof o.userKey==='string'&&SYN.test(o.userKey)&&!keys.has(o.userKey));observed.set(o.userId,o);keys.add(o.userKey);}
 const row=v=>({companyCode,...v});
 return {companyCode,
 employees:raw.employees.map(e=>row({employeeCode:e.employeeCode,isActive:e.isActive})),
 projects:raw.projects.map(p=>row({projectCode:p.projectCode,isActive:p.isActive})),
 roles:raw.roles.map(r=>row({roleCode:r.roleCode,isActive:r.isActive,permissions:get(permissions,r.id)})),
 users:raw.users.map(u=>{const o=get(observed,u.id);return row({userKey:o.userKey,employeeCode:u.employeeId===null?null:get(employees,u.employeeId).employeeCode,isActive:u.isActive,roleCodes:get(assigned,u.id),effectiveRoleCodes:o.effectiveRoleCodes,effectivePermissions:o.effectivePermissions});}),
 members:raw.members.map(m=>row({projectCode:get(projects,m.projectId).projectCode,employeeCode:get(employees,m.employeeId).employeeCode,projectRole:m.projectRole,startDate:m.startDate,endDate:m.endDate,isActive:m.isActive})),
 workflows:raw.workflows.map(w=>row({workflowCode:w.workflowCode,entityType:w.entityType,workflowName:w.workflowName,isActive:w.isActive,steps:get(workflowSteps,w.id)}))};
}
export function pinOwnedOnboardingMapping({identity,scopes,expectedMappingFingerprint}={}){
 try{
  need(typeof identity==='string'&&/^[a-f0-9]{32}$/u.test(identity)&&typeof expectedMappingFingerprint==='string'&&/^[a-f0-9]{64}$/u.test(expectedMappingFingerprint)&&Array.isArray(scopes)&&scopes.length===2);
  const entries=scopes.map(s=>{need(typeof s.companyId==='string'&&UUID.test(s.companyId)&&typeof s.companyCode==='string'&&SYN.test(s.companyCode)&&Array.isArray(s.observations)&&s.observations.length<=5000);const users=s.observations.map(o=>{need(typeof o.userId==='string'&&UUID.test(o.userId)&&typeof o.userKey==='string'&&SYN.test(o.userKey));return [o.userId,o.userKey];}).sort((a,b)=>a[0].localeCompare(b[0]));need(new Set(users.map(u=>u[0])).size===users.length&&new Set(users.map(u=>u[1])).size===users.length);return [s.companyCode,s.companyId,users];}).sort((a,b)=>a[0].localeCompare(b[0]));
  need(entries[0][0]!==entries[1][0]&&entries[0][1]!==entries[1][1]);return createHash('sha256').update(JSON.stringify(['SYNTHETIC_ONBOARDING_PHYSICAL_MAPPING_V1',identity,expectedMappingFingerprint,entries])).digest('hex');
 }catch{return null;}
}
// Caller supplies observations explicitly; these are not live login attestations.
// Return only aggregate reconciliation, never raw mapped user/permission records.
export function prepareOwnedOnboardingReadback(input){
  const args=structuredClone(input);const {url,identity,bindings,source,scopes,expectedMappingFingerprint,expectedSourceFingerprint,expectedPhysicalMappingFingerprint}=args;
  need(process.env.NODE_ENV==='test'&&process.env.DATA_INTAKE_FIXTURE_DATABASE_URL===url);requireFixtureUrl(url,identity);
  const physical=pinOwnedOnboardingMapping(args);need(physical!==null&&physical===expectedPhysicalMappingFingerprint);
  need(typeof identity==='string'&&/^[a-f0-9]{32}$/u.test(identity)&&Array.isArray(scopes)&&scopes.length===2&&new Set(scopes.map(s=>s.companyId)).size===2&&new Set(scopes.map(s=>s.companyCode)).size===2);
  const p=pinSyntheticOnboardingAuthority({bindings,snapshots:source,side:'source'});need(p.status==='SYNTHETIC_ONBOARDING_AUTHORITY_PINNED'&&p.mappingFingerprint===expectedMappingFingerprint&&p.fingerprint===expectedSourceFingerprint);
  need(bindings.every(b=>scopes.some(s=>s.companyCode===b.targetCompanyCode)));
  // Prepared reader still checks the fixture marker in the enclosing transaction.
  return async tx=>{
   need(await isDataIntakeFixture(tx,identity));await tx.$executeRaw`SET LOCAL DateStyle TO 'ISO, YMD'`;
   const target=[];for(const scope of scopes)target.push(await readCompany(tx,scope));
   return {...reconcileSyntheticOnboardingAuthority({bindings,source,target,expectedMappingFingerprint,expectedSourceFingerprint}),physicalMappingFingerprint:physical,liveSessionVerified:false};
  };
}
export async function reconcileOwnedOnboardingReadback(input,{prisma}={}){
 try{
  const read=prepareOwnedOnboardingReadback(input);
  return await prisma.$transaction(async tx=>{
   await tx.$executeRaw`SET TRANSACTION READ ONLY`;
   return read(tx);
  },{isolationLevel:'RepeatableRead',timeout:120000});
 }catch{return hold();}
}
