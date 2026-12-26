// DATA03/04 synthetic mapped readback. No DB access, role grants or acceptance.
import {createHash} from 'node:crypto';
const need=v=>{if(!v)throw Error('SYNTHETIC_ONBOARDING_HOLD');};
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const SHA=/^[a-f0-9]{64}$/u,SYN=/^SYN_[A-Z0-9_]{1,46}$/u,CODE=/^[A-Za-z0-9][A-Za-z0-9._-]{0,149}$/u;
const code=(v,n=150)=>typeof v==='string'&&v.length<=n&&CODE.test(v);
const text=(v,n=150)=>typeof v==='string'&&v.length>0&&v.length<=n&&v===v.trim()&&v.isWellFormed()&&v.normalize('NFC')===v&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(v);
const shape=(v,keys)=>v&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const sort=(a,b)=>a<b?-1:a>b?1:0;
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const hold=()=>({status:'HOLD',code:'SYNTHETIC_ONBOARDING_HOLD',actualGrants:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false});
const tables=['employees','projects','roles','users','members','workflows'];
function list(values,pattern=CODE){need(Array.isArray(values)&&values.length<=5000&&values.every(x=>typeof x==='string'&&pattern.test(x)));const unique=[...new Set(values)].sort(sort);need(unique.length===values.length);return unique;}
function day(v){return v===null||typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/u.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;}
function rows(values,scope,fields,key,project){
 need(Array.isArray(values)&&values.length<=5000);const seen=new Set();return values.map(r=>{need(shape(r,['companyCode',...fields])&&r.companyCode===scope);const out=project(r),k=JSON.stringify(key(out));need(!seen.has(k));seen.add(k);return [k,out];}).sort((a,b)=>sort(a[0],b[0])).map(x=>x[1]);
}
function mapping(bindings){
 need(Array.isArray(bindings)&&bindings.length===2);const a=bindings.map(b=>{need(shape(b,['companyKey','sourceCompanyCode','targetCompanyCode'])&&[b.companyKey,b.sourceCompanyCode,b.targetCompanyCode].every(v=>typeof v==='string'&&SYN.test(v)));return [b.companyKey,b.sourceCompanyCode,b.targetCompanyCode];}).sort((a,b)=>sort(a[0],b[0]));
 for(const i of [0,1,2])need(a[0][i]!==a[1][i]);return a;
}
function company(snapshot,scope){
 need(shape(snapshot,['companyCode',...tables])&&snapshot.companyCode===scope);
 // Match canonical storage widths while retaining the mapped code grammar.
 const basic=(r,k,max)=>{need(code(r[k],max)&&typeof r.isActive==='boolean');return [r[k],r.isActive];};
 const employees=rows(snapshot.employees,scope,['employeeCode','isActive'],r=>[r[0]],r=>basic(r,'employeeCode',50));
 const projects=rows(snapshot.projects,scope,['projectCode','isActive'],r=>[r[0]],r=>basic(r,'projectCode',50));
 const employee=new Map(employees),project=new Map(projects);
 const roles=rows(snapshot.roles,scope,['roleCode','isActive','permissions'],r=>[r[0]],r=>[...basic(r,'roleCode',80),list(r.permissions)]);
 const role=new Map(roles.map(r=>[r[0],r]));
 // User.employeeId is unique in the canonical model. Within this Company
 // census a non-null employee code identifies that same employee; neither
 // an inactive user nor a different logical user key permits a second link.
 const attachedEmployees=new Set();
 const users=rows(snapshot.users,scope,['userKey','employeeCode','isActive','roleCodes','effectiveRoleCodes','effectivePermissions'],r=>[r[0]],r=>{
  need(typeof r.userKey==='string'&&SYN.test(r.userKey)&&typeof r.isActive==='boolean'&&(r.employeeCode===null||employee.has(r.employeeCode)));
  if(r.employeeCode!==null){need(!attachedEmployees.has(r.employeeCode));attachedEmployees.add(r.employeeCode);}
  const assigned=list(r.roleCodes),effective=list(r.effectiveRoleCodes),permissions=list(r.effectivePermissions);need(assigned.every(k=>role.has(k)));
  const active=r.isActive?assigned.filter(k=>role.get(k)[1]):[],union=[...new Set(active.flatMap(k=>role.get(k)[2]))].sort(sort);
  // Match the existing session-authority active-role union; supplied observed
  // fields must agree. This is mapped fixture evidence, not live login proof.
  need(equal(active,effective)&&equal(union,permissions));return [r.userKey,r.employeeCode,r.isActive,assigned,effective,permissions];
 });
 const members=rows(snapshot.members,scope,['projectCode','employeeCode','projectRole','startDate','endDate','isActive'],r=>r.slice(0,3),r=>{
  need(project.has(r.projectCode)&&employee.has(r.employeeCode)&&text(r.projectRole)&&day(r.startDate)&&day(r.endDate)&&(!r.startDate||!r.endDate||r.startDate<=r.endDate)&&typeof r.isActive==='boolean');
  return [r.projectCode,r.employeeCode,r.projectRole,r.startDate,r.endDate,r.isActive];
 });
 const workflows=rows(snapshot.workflows,scope,['workflowCode','entityType','workflowName','isActive','steps'],r=>[r[0]],r=>{
  need(code(r.workflowCode,80)&&code(r.entityType,100)&&text(r.workflowName)&&typeof r.isActive==='boolean'&&Array.isArray(r.steps)&&r.steps.length>0&&r.steps.length<=100);
  const steps=r.steps.map(s=>{need(shape(s,['stepNo','stepName','requiredApprovals','roleCodes'])&&Number.isSafeInteger(s.stepNo)&&text(s.stepName));const allowed=list(s.roleCodes);need(allowed.length>0&&allowed.every(k=>role.has(k)&&(!r.isActive||role.get(k)[1]))&&Number.isSafeInteger(s.requiredApprovals)&&s.requiredApprovals>=1&&s.requiredApprovals<=allowed.length);return [s.stepNo,s.stepName,s.requiredApprovals,allowed];}).sort((a,b)=>a[0]-b[0]);
  need(steps.every((s,i)=>s[0]===i+1));return [r.workflowCode,r.entityType,r.workflowName,r.isActive,steps];
 });
 return {employees,projects,roles,users,members,workflows};
}
export function pinSyntheticOnboardingAuthority({bindings,snapshots,side}={}){
 try{
  need(side==='source'||side==='target');const map=mapping(bindings),i=side==='source'?1:2;
  need(Array.isArray(snapshots)&&snapshots.length===2&&new Set(snapshots.map(s=>s.companyCode)).size===2);
  const entries=map.flatMap(b=>{const data=company(snapshots.find(s=>s.companyCode===b[i]),b[i]);return tables.map(k=>({companyKey:b[0],dataset:k,count:data[k].length,sha256:hash(['SYNTHETIC_ONBOARDING_DATA_V1',b[0],k,data[k]])}));});
  const mappingFingerprint=hash(['SYNTHETIC_ONBOARDING_MAPPING_V1',map]);
  return {status:'SYNTHETIC_ONBOARDING_AUTHORITY_PINNED',mappingFingerprint,fingerprint:hash(['SYNTHETIC_ONBOARDING_AUTHORITY_V1',mappingFingerprint,entries]),entries,actualGrants:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false};
 }catch{return hold();}
}
export function reconcileSyntheticOnboardingAuthority({bindings,source,target,expectedMappingFingerprint,expectedSourceFingerprint}={}){
 try{
  need(typeof expectedMappingFingerprint==='string'&&SHA.test(expectedMappingFingerprint)&&typeof expectedSourceFingerprint==='string'&&SHA.test(expectedSourceFingerprint));
  const a=pinSyntheticOnboardingAuthority({bindings,snapshots:source,side:'source'}),b=pinSyntheticOnboardingAuthority({bindings,snapshots:target,side:'target'});
  need(a.status==='SYNTHETIC_ONBOARDING_AUTHORITY_PINNED'&&b.status===a.status&&a.mappingFingerprint===expectedMappingFingerprint&&b.mappingFingerprint===expectedMappingFingerprint&&a.fingerprint===expectedSourceFingerprint);
  const mismatched=a.entries.flatMap((r,i)=>r.count===b.entries[i].count&&r.sha256===b.entries[i].sha256?[]:[{companyKey:r.companyKey,dataset:r.dataset}]);
  return {status:mismatched.length?'HOLD':'SYNTHETIC_ONBOARDING_AUTHORITY_RECONCILED',checkedDatasetPairs:12,mismatched,sourceFingerprint:a.fingerprint,targetFingerprint:b.fingerprint,actualGrants:false,businessAcceptance:false,productionAuthorized:false,gl09GateClosed:false};
 }catch{return hold();}
}
