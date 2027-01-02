import test from 'node:test';
import assert from 'node:assert/strict';
import {pinSyntheticOnboardingAuthority as pin,reconcileSyntheticOnboardingAuthority as reconcile} from './data-onboarding-authority-reconcile.mjs';
const bindings=[{companyKey:'SYN_A',sourceCompanyCode:'SYN_A_SOURCE',targetCompanyCode:'SYN_A_TARGET'},{companyKey:'SYN_B',sourceCompanyCode:'SYN_B_SOURCE',targetCompanyCode:'SYN_B_TARGET'}];
function snapshot(companyCode){const row=x=>({companyCode,...x});return {companyCode,employees:[row({employeeCode:'E1',isActive:true}),row({employeeCode:'E2',isActive:false})],projects:[row({projectCode:'P1',isActive:true})],roles:[row({roleCode:'MAKER',isActive:true,permissions:['master.supplier.manage','project.view']}),row({roleCode:'REVIEW',isActive:true,permissions:['project.view','approval.review']}),row({roleCode:'RETIRED',isActive:false,permissions:['secret.view']})],users:[row({userKey:'SYN_ACTOR_A',employeeCode:'E1',isActive:true,roleCodes:['MAKER','REVIEW','RETIRED'],effectiveRoleCodes:['REVIEW','MAKER'],effectivePermissions:['project.view','master.supplier.manage','approval.review']}),row({userKey:'SYN_ACTOR_B',employeeCode:'E2',isActive:false,roleCodes:['REVIEW'],effectiveRoleCodes:[],effectivePermissions:[]})],members:[row({projectCode:'P1',employeeCode:'E1',projectRole:'Synthetic reviewer',startDate:'2026-01-01',endDate:null,isActive:true})],workflows:[row({workflowCode:'WF1',entityType:'PURCHASE_ORDER',workflowName:'Synthetic workflow',isActive:true,steps:[{stepNo:1,stepName:'Review',requiredApprovals:1,roleCodes:['REVIEW','MAKER']},{stepNo:2,stepName:'Final',requiredApprovals:1,roleCodes:['REVIEW']}]})]};}
function fixture(){const source=bindings.map(b=>snapshot(b.sourceCompanyCode)),target=bindings.map(b=>snapshot(b.targetCompanyCode));const p=pin({bindings,snapshots:source,side:'source'});assert.equal(p.status,'SYNTHETIC_ONBOARDING_AUTHORITY_PINNED');return {bindings:structuredClone(bindings),source,target,expectedMappingFingerprint:p.mappingFingerprint,expectedSourceFingerprint:p.fingerprint};}
test('explicit two-Company mapping compares all twelve dataset pairs independent of row/role order',()=>{const x=fixture();x.target.reverse();for(const s of x.target){s.roles.reverse();s.users.reverse();s.users.find(u=>u.isActive).roleCodes.reverse();s.workflows[0].steps.reverse();}const r=reconcile(x);assert.equal(r.status,'SYNTHETIC_ONBOARDING_AUTHORITY_RECONCILED');assert.equal(r.checkedDatasetPairs,12);assert.equal(r.gl09GateClosed,false);assert.doesNotMatch(JSON.stringify(r),/SYN_ACTOR|secret.view|Synthetic reviewer/);});
test('same-count role permission substitution with consistent effective readback still mismatches',()=>{const x=fixture(),t=x.target[0];t.roles[0].permissions[0]='master.customer.manage';t.users[0].effectivePermissions[1]='master.customer.manage';const r=reconcile(x);assert.equal(r.status,'HOLD');assert.deepEqual(r.mismatched,[{companyKey:'SYN_A',dataset:'roles'},{companyKey:'SYN_A',dataset:'users'}]);});
test('stale active-role union and inactive-role permission leak are denied',()=>{for(const mutate of [t=>t.users[0].effectivePermissions.push('secret.view'),t=>t.users[0].effectivePermissions.pop(),t=>t.users[1].effectiveRoleCodes=['REVIEW'],t=>t.roles[0].isActive=false]){const x=fixture();mutate(x.target[0]);assert.equal(reconcile(x).status,'HOLD');}});
test('cross-Company row, foreign employee/project/role and duplicate assignment fail closed',()=>{for(const mutate of [t=>t.users[0].companyCode='SYN_OTHER',t=>t.users[0].employeeCode='FOREIGN',t=>t.members[0].projectCode='FOREIGN',t=>t.users[0].roleCodes.push('FOREIGN'),t=>t.members.push(t.members[0]),t=>t.roles[0].permissions.push('project.view')]){const x=fixture();mutate(x.target[0]);assert.equal(reconcile(x).status,'HOLD');}});
test('workflow sequence, quorum, inactive role and malformed date hold',()=>{for(const mutate of [t=>t.workflows[0].steps[1].stepNo=3,t=>t.workflows[0].steps[0].requiredApprovals=3,t=>t.workflows[0].steps[0].roleCodes=['RETIRED'],t=>t.members[0].startDate='2026-02-30',t=>t.members[0].endDate='2025-01-01']){const x=fixture();mutate(x.target[0]);assert.equal(reconcile(x).status,'HOLD');}});
test('valid workflow and project membership field drift is detected without returning role details',()=>{const x=fixture();x.target[1].workflows[0].steps[0].requiredApprovals=2;x.target[1].members[0].endDate='2026-12-31';const r=reconcile(x);assert.deepEqual(r.mismatched,[{companyKey:'SYN_B',dataset:'members'},{companyKey:'SYN_B',dataset:'workflows'}]);assert.equal(r.status,'HOLD');});
test('independent source and Company mapping pins reject both-side coordinated changes',()=>{const x=fixture();for(const s of [...x.source,...x.target])s.members[0].projectRole='Changed';assert.equal(reconcile(x).status,'HOLD');const y=fixture();y.bindings[0]={...y.bindings[0],targetCompanyCode:y.bindings[1].targetCompanyCode};assert.equal(reconcile(y).status,'HOLD');});
test('extra credential-like fields and actual Company labels cannot enter synthetic evidence',()=>{const x=fixture();x.target[0].users[0].passwordHash='synthetic-secret';assert.equal(reconcile(x).status,'HOLD');const y=fixture();y.bindings[0]={...y.bindings[0],companyKey:'MKE'};assert.equal(reconcile(y).status,'HOLD');});

// These are canonical storage constraints on the mapped authority census,
// rather than new access, employment or approval policy.
function renameEmployee(s,code){s.employees[0].employeeCode=code;s.users[0].employeeCode=code;s.members[0].employeeCode=code;}
function renameProject(s,code){s.projects[0].projectCode=code;s.members[0].projectCode=code;}
function renameRole(s,code){
 const old=s.roles[0].roleCode;s.roles[0].roleCode=code;
 for(const u of s.users)for(const field of ['roleCodes','effectiveRoleCodes'])u[field]=u[field].map(v=>v===old?code:v);
 for(const w of s.workflows)for(const step of w.steps)step.roleCodes=step.roleCodes.map(v=>v===old?code:v);
}
function invalidPin(side,mutate){
 const x=fixture(),snapshots=x[side];mutate(snapshots[0]);
 const result=pin({bindings:x.bindings,snapshots,side});
 assert.equal(result.status,'HOLD');
 assert.equal(result.actualGrants,false);
 assert.equal(result.gl09GateClosed,false);
 assert.equal(result.fingerprint,undefined);
 return result;
}
test('two logical user identities may not attach to the same employee even if one account is inactive',()=>{
 for(const side of ['source','target'])for(const isActive of [true,false]){
  invalidPin(side,s=>{
   const user=structuredClone(s.users[0]);user.userKey='SYN_DUPLICATE_EMPLOYEE_USER';user.isActive=isActive;
   if(!isActive){user.effectiveRoleCodes=[];user.effectivePermissions=[];}
   s.users.push(user);
  });
 }
});
test('matched snapshots containing an impossible employee ownership census cannot be pinned as consistent',()=>{
 const x=fixture();
 for(const s of [...x.source,...x.target])s.users.push({...structuredClone(s.users[0]),userKey:'SYN_DUPLICATE_EMPLOYEE_USER'});
 const result=pin({bindings:x.bindings,snapshots:x.source,side:'source'});
 assert.equal(result.status,'HOLD');
 const report=reconcile({...x,expectedMappingFingerprint:result.mappingFingerprint,expectedSourceFingerprint:result.fingerprint});
 assert.equal(report.status,'HOLD');
 assert.doesNotMatch(JSON.stringify(report),/SYN_DUPLICATE_EMPLOYEE_USER|E1/);
});
test('non-null employee ownership is Company scoped and unattached account identities remain valid',()=>{
 const x=fixture();
 for(const s of [...x.source,...x.target]){
  s.users.push({...structuredClone(s.users[0]),userKey:'SYN_UNATTACHED_A',employeeCode:null});
  s.users.push({...structuredClone(s.users[1]),userKey:'SYN_UNATTACHED_B',employeeCode:null});
 }
 const p=pin({bindings:x.bindings,snapshots:x.source,side:'source'});
 assert.equal(p.status,'SYNTHETIC_ONBOARDING_AUTHORITY_PINNED');
 assert.equal(reconcile({...x,expectedMappingFingerprint:p.mappingFingerprint,expectedSourceFingerprint:p.fingerprint}).status,'SYNTHETIC_ONBOARDING_AUTHORITY_RECONCILED');
});
test('authority census rejects canonical storage capacity overflow on source and target',()=>{
 const fields=[
  [50,renameEmployee], [50,renameProject], [80,renameRole],
  [80,(s,v)=>s.workflows[0].workflowCode=v],
  [100,(s,v)=>s.workflows[0].entityType=v]
 ];
 for(const side of ['source','target'])for(const [max,mutate] of fields){
  invalidPin(side,s=>mutate(s,'A'.repeat(max+1)));
 }
});
test('all canonical identifier length boundaries reconcile without changing permitted code grammar',()=>{
 const x=fixture();
 for(const s of [...x.source,...x.target]){
  renameEmployee(s,'E'.repeat(50));renameProject(s,'P'.repeat(50));renameRole(s,'R'.repeat(80));
  s.workflows[0].workflowCode='W'.repeat(80);s.workflows[0].entityType='X'.repeat(100);
  const permission='A'.repeat(150);
  s.roles[0].permissions.push(permission);s.users[0].effectivePermissions.push(permission);
 }
 const p=pin({bindings:x.bindings,snapshots:x.source,side:'source'});
 assert.equal(p.status,'SYNTHETIC_ONBOARDING_AUTHORITY_PINNED');
 assert.equal(reconcile({...x,expectedMappingFingerprint:p.mappingFingerprint,expectedSourceFingerprint:p.fingerprint}).status,'SYNTHETIC_ONBOARDING_AUTHORITY_RECONCILED');
});
test('existing valid fixture retains its exact V1 mapping and source fingerprints',()=>{
 const x=fixture();
 assert.equal(x.expectedMappingFingerprint,'d7c166ee24c7179b2807631b9deeb87147b83cc6cff40083e1ebf66c798287a8');
 assert.equal(x.expectedSourceFingerprint,'5afaa3abfac552a21dac1e3a7666a0bbfce696d908c2f050603288bbb99780ce');
});
