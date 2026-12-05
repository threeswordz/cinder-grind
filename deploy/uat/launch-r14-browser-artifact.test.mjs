import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,unlink,symlink,chmod,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {hash,inspectBrowserArtifacts} from './launch-r14-browser-artifact.mjs';

// Fabricated fixture in the existing producer's shape; NEVER runtime evidence.
const source='6fe8c4c22b002f66f00593975d381a284581f058',candidate='b23ada1344b609e88a2a42c5a02c5e93112a7f87',operator='a'.repeat(40);
const encode=x=>Buffer.from(JSON.stringify(x,null,2)+'\n');
const roles=['BEN','NANCY','KHAIMOOK','JAI','STORE_SITE','FOREMAN','PORN','KOH','SYS_ADMIN'];
function fixture(){
 const observations=[];
 for(const actor of roles){
  const checks=['ANONYMOUS_CONTEXT','UI_LOGIN_EFFECTIVE_IDENTITY','ASSIGNED_PROJECT','SECOND_PROJECT','FOREIGN_PROJECT','COUNT_ACCESS','FOREIGN_HR','HR_EMPLOYMENT','HR_IDENTITY','HR_BANK'];
  if(['KHAIMOOK','STORE_SITE','FOREMAN'].includes(actor))checks.push('POPULATED_REQUEST_READ');
  if(['KHAIMOOK','STORE_SITE'].includes(actor))checks.push('POPULATED_COUNT_READ');
  if(['BEN','NANCY','PORN','KOH'].includes(actor))checks.push('HR_WORKSPACE_ACTUAL_ROWS');
  checks.push('SHELL_EN_TH_ZH_TW','NO_PRIVATE_VALUES_RENDERED','UI_LOGOUT_REVOKED');
  for(const check of checks)observations.push({actor,check,passed:true,requestId:'00000000-0000-4000-8000-'+String(observations.length).padStart(12,'0'),observedAt:new Date(Date.UTC(2026,10,1,0,0,0,observations.length)).toISOString()});
 }
 const evidence={observations,functionalActors:8,technicalAdminProbed:true,browserChecks:observations.length,sourceSha:source,operatorMainSha:operator,browserVersion:'Chromium 140.0.0.1',businessFingerprint:'b'.repeat(64)};
 const ready={purpose:'AUTHORIZED_POPULATED_SYNTHETIC_INITIAL_BROWSER_READBACK',sourceSha:source,status:'SYNTHETIC_BROWSER_INITIAL_READBACK_VERIFIED',productionAuthorized:false,retainedResourcesUsed:false,humanUatCompleted:false,prototypeFrozen:false,fullBusinessRoleMatrixVerified:false,fullAuthenticatedBrowserJourneysVerified:false,populatedRecoveryVerified:false,secretsPrinted:false,operatorMainSha:operator,functionalActors:8,technicalAdminProbed:true,browserChecks:observations.length,initialAuthenticatedBrowserVerified:true,businessStateUnchanged:true,browserSessionsRevoked:true,observedAt:'2026-11-01T00:00:01.000Z',next:'COMPLETE_MATERIAL_PLAN_SUBCONTRACT_DOCUMENT_JOURNEYS_AND_POPULATED_RECOVERY'};
 return {ready,evidence};
}
function pack(f=fixture(),overrides={}){const a=encode(f.ready),b=encode(f.evidence);return [a,b,{candidateSha:candidate,sourceSha:source,operatorMainSha:operator,readySha256:hash(a),evidenceSha256:hash(b),...overrides}];}
const assess=(f,overrides)=>inspectBrowserArtifacts(...pack(f,overrides));
function blocked(r,code){assert.equal(r.status,'BLOCKED');assert.deepEqual(r.coverage,[]);assert.ok(r.gaps.includes(code));assert.equal(r.productionAuthorized,false);}
test('existing producer fixture gives nine-role historical coverage only; exact source is still review-pending',()=>{
 const r=assess();assert.equal(r.status,'HISTORICAL_ARTIFACTS_ONLY');assert.equal(r.coverage.length,9);assert.equal(r.coverage.reduce((n,x)=>n+x.checks,0),126);
 assert.deepEqual(r.gaps,[]);for(const k of ['evidenceAuthenticityVerified','candidateTreeVerified','fullBusinessRoleMatrixVerified','humanUatCompleted','prototypeFrozen','productionAuthorized'])assert.equal(r[k],false);
 assert.equal(assess(undefined,{candidateSha:source}).status,'EXACT_SOURCE_ARTIFACTS_REVIEW_PENDING');
});
test('missing bytes, changed bytes, substituted pins, malformed pin and duplicate JSON fail closed',()=>{
 const [a,b,p]=pack();blocked(inspectBrowserArtifacts(undefined,b,p),'MISSING_OR_INVALID_ARTIFACT_BYTES');blocked(inspectBrowserArtifacts(a,Buffer.concat([b,Buffer.from(' ')]),p),'MISSING_OR_INVALID_ARTIFACT_BYTES');
 blocked(inspectBrowserArtifacts(a,b,{...p,sourceSha:'invalid'}),'EXTERNAL_PINS_INVALID');
 const dup=Buffer.from(a.toString().replace('"functionalActors": 8','"functionalActors": 8,\n  "functionalActors": 8'));blocked(inspectBrowserArtifacts(dup,b,{...p,readySha256:hash(dup)}),'MISSING_OR_INVALID_ARTIFACT_BYTES');
 blocked(assess(undefined,{sourceSha:candidate}),'SOURCE_OPERATOR_OR_RECEIPT_INVALID');blocked(assess(undefined,{operatorMainSha:source}),'SOURCE_OPERATOR_OR_RECEIPT_INVALID');
});
test('positive flags, negative flags and unknown fields cannot imply readiness',()=>{
 for(const [k,v] of [['productionAuthorized',true],['humanUatCompleted',true],['retainedResourcesUsed',true],['prototypeFrozen',true],['browserSessionsRevoked',false],['businessStateUnchanged',false],['credential','SYNTHETIC_SECRET']]){const f=fixture();f.ready[k]=v;blocked(assess(f),'PRODUCER_OR_BOUNDARY_INVALID');}
});
test('missing required role-specific or entire actor coverage is rejected even with fresh pins',()=>{
 for(const [actor,check] of [['KOH','HR_WORKSPACE_ACTUAL_ROWS'],['STORE_SITE','POPULATED_COUNT_READ'],['FOREMAN','POPULATED_REQUEST_READ'],['SYS_ADMIN',null]]){const f=fixture();f.evidence.observations=f.evidence.observations.filter(r=>r.actor!==actor||(check!==null&&r.check!==check));f.ready.browserChecks=f.evidence.browserChecks=f.evidence.observations.length;blocked(assess(f),'ROLE_PROBE_COVERAGE_'+actor);}
});
test('duplicated request IDs, failed probes, time reversal and future observations fail closed',()=>{
 for(const mutate of [r=>r[1].requestId=r[0].requestId,r=>r[1].passed=false,r=>r[1].observedAt='2026-10-01T00:00:00.000Z',r=>r.at(-1).observedAt='2026-12-01T00:00:00.000Z']){const f=fixture();mutate(f.evidence.observations);blocked(assess(f),'OBSERVATION_PROVENANCE_INVALID');}
});
test('admin may have runtime inventory view but no HR workspace or fabricated role probe',()=>{
 const f=fixture(),rows=f.evidence.observations,i=rows.findIndex(r=>r.actor==='SYS_ADMIN'&&r.check==='SHELL_EN_TH_ZH_TW');
 rows.splice(i,0,{...rows[i],check:'POPULATED_COUNT_READ',requestId:'00000000-0000-4000-8000-999999999999'});f.ready.browserChecks=f.evidence.browserChecks=rows.length;assert.equal(assess(f).status,'HISTORICAL_ARTIFACTS_ONLY');rows[i].check='HR_WORKSPACE_ACTUAL_ROWS';blocked(assess(f),'ROLE_PROBE_COVERAGE_SYS_ADMIN');
});
test('actual CLI reads private producer-format files, rejects missing, symlink, broad permissions and altered bytes without printing paths',async()=>{
 const root=await mkdtemp(join(tmpdir(),'launch-r14-'));const ready=join(root,'browser-ready.json'),evidence=join(root,'browser-evidence-private.json');const [a,b,p]=pack();
 const run=(expected=p.candidateSha)=>spawnSync(process.execPath,[fileURLToPath(new URL('./launch-r14-browser-artifact.mjs',import.meta.url)),root,expected,p.sourceSha,p.operatorMainSha,p.readySha256,p.evidenceSha256],{encoding:'utf8'});
 const reject=code=>{const r=run();assert.equal(r.status,code);assert.ok(!(r.stdout+r.stderr).includes(root));};
 try{await writeFile(ready,a,{mode:0o600});reject(2);await symlink(ready,evidence);reject(2);await unlink(evidence);await writeFile(evidence,b,{mode:0o600});const historical=run();assert.equal(historical.status,1,historical.stderr);assert.equal(JSON.parse(historical.stdout).status,'HISTORICAL_ARTIFACTS_ONLY');const ok=run(source);assert.equal(ok.status,0,ok.stderr);assert.equal(JSON.parse(ok.stdout).status,'EXACT_SOURCE_ARTIFACTS_REVIEW_PENDING');await chmod(evidence,0o644);reject(2);await chmod(evidence,0o600);await writeFile(evidence,Buffer.concat([b,Buffer.from(' ')]));reject(1);}finally{await rm(root,{recursive:true,force:true});}
});

test('actual CLI rejects receipt pair custody changes during second open',async t=>{
 for(const mode of ['remove','replace','chmod','directory'])await t.test(mode,async()=>{
  const parent=await mkdtemp(join(tmpdir(),'launch-r14-custody-')),root=join(parent,'receipts'),hook=join(parent,'hook.mjs');
  const [a,b,p]=pack();
  try{
   const {mkdir}=await import('node:fs/promises');await mkdir(root,{mode:0o700});
   await writeFile(join(root,'browser-ready.json'),a,{mode:0o600});await writeFile(join(root,'browser-evidence-private.json'),b,{mode:0o600});
   // Only schedule a real filesystem change; use the actual CLI and real file descriptors.
   await writeFile(hook,`import fs from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import {join,dirname} from 'node:path';
const original=fs.open;
fs.open=async function(path,...args){
 if(String(path).endsWith('/browser-evidence-private.json')){
  const root=dirname(path),ready=join(root,'browser-ready.json'),mode=${JSON.stringify(mode)};
  if(mode==='remove')await fs.unlink(ready);
  if(mode==='replace'){const bytes=await fs.readFile(ready);await fs.rename(ready,ready+'.old');await fs.writeFile(ready,bytes,{mode:0o600});}
  if(mode==='chmod')await fs.chmod(ready,0o644);
  if(mode==='directory'){await fs.rename(root,root+'.old');await fs.mkdir(root,{mode:0o700});for(const name of ['browser-ready.json','browser-evidence-private.json'])await fs.copyFile(join(root+'.old',name),join(root,name));}
 }
 return original.call(this,path,...args);
};syncBuiltinESMExports();\n`,{mode:0o600});
   const r=spawnSync(process.execPath,['--import',hook,fileURLToPath(new URL('./launch-r14-browser-artifact.mjs',import.meta.url)),root,source,p.sourceSha,p.operatorMainSha,p.readySha256,p.evidenceSha256],{encoding:'utf8'});
   assert.equal(r.status,2,r.stdout+r.stderr);assert.equal(r.stdout,'');assert.equal(r.stderr.trim(),'LAUNCH_R14_ARTIFACT_INTAKE_BLOCKED');
  }finally{await rm(parent,{recursive:true,force:true});}
 });
});
