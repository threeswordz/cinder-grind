import {assertHistoricalCalendarProof} from './historical-runtime-calendar.mjs';
import {assertBusinessRehearsalEvidence,requiresBusinessLayer} from './business-functions-release-contract.mjs';
import {assertGlOperationalRehearsalEvidence,requiresGlOperationalLayer} from './gl-operational-release-contract.mjs';
import {assertProjectAccessRehearsalEvidence,requiresProjectAccessLayer} from './project-access-release-contract.mjs';
import {assertSiteChangeRehearsalEvidence,requiresSiteChangeLayer} from './site-change-release-contract.mjs';
import {allowanceMigration,assertAllowanceRehearsalEvidence} from './hr-allowance-release-contract.mjs';
import {assertXpBillingRehearsalEvidence,xpBillingMigrationBlobs} from './xp-billing-release-contract.mjs';
import {assertSuccessorReleaseEvidence,migrationBlobs} from './successor-release-preflight.mjs';
// CI-only historical rehearsals, one predecessor per runner (#382). Each
// `rehearse` matrix job runs the exact predecessor API and original acceptance
// requirements, with only the registered clock-bound assertion adapted in a
// disposable script, and uploads its evidence. The required `validate` job then
// collects all eight and fails closed unless every one is a PASS from this exact
// commit, workflow run and attempt. The consolidated verifier still runs after it.
import {spawn, execFileSync} from 'node:child_process';
import {readFileSync, readdirSync, lstatSync, writeFileSync, mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {performance} from 'node:perf_hooks';
import {basename, resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export const GROUPS = Object.freeze([
  Object.freeze([
    {name:'V1.0-E', previous:'65857a384005e1734028ffb6945b1077ed3449e5', file:'/tmp/v1-0-e-rehearsal.json'},
    {name:'Customer BOQ', previous:'fc52a867c96a8b3a369b480b9799bad1a5e9f399', file:'/tmp/v1-3-customer-boq-rehearsal.json'},
    {name:'HR1-A', previous:'e86ed846f30ac3feeb09f74ba9084571b9955520', file:'/tmp/hr1-a-employee-rehearsal.json'},
    {name:'Material request', previous:'3a5ae8a92083a2bd03f4159b1e84d0565e7e78ec', file:'/tmp/material-request-rehearsal.json'},
  ]),
  Object.freeze([
    {name:'Material plan entry', previous:'34e022d5807d3e16458437a02ebba669ba838c6a', file:'/tmp/material-plan-rehearsal.json'},
    {name:'Material plan B1', previous:'5209c30a1b7b282a603ba09d4a5bd82a700a183f', file:'/tmp/material-plan-issue-rehearsal.json'},
    {name:'Post-FM03 receiving', previous:'d2b790801119fb1b5b4176ad416086ee7363d091', file:'/tmp/receiving-rehearsal.json'},
    {name:'Material UOM approved entry', previous:'59d67d1f2e54e6bfde51e4c5be336ea97906bf52', file:'/tmp/material-uom-rehearsal.json'},
  ]),
]);

// Wait for BOTH groups so independent on-exit database/worktree cleanup finishes.
// An unsuccessful group can never yield a successful combined step.
export async function runGroups(groups, runOne) {
  const outcomes = await Promise.allSettled(groups.map(async group => {
    for (const entry of group) await runOne(entry);
  }));
  const failures = outcomes.filter(outcome => outcome.status === 'rejected');
  if (failures.length) throw new AggregateError(failures.map(f => f.reason), 'Historical rehearsal group failed; full release evidence is invalid');
}

export function verifyEvidence(groups, releaseCommit, read = readFileSync, expectedCi = null) {
  const seenPaths = new Set();
  const seenCommits = new Set();
  for (const entry of groups.flat()) {
    if (!/^[0-9a-f]{40}$/.test(entry.previous) || seenPaths.has(entry.file) || seenCommits.has(entry.previous)) {
      throw new Error('Duplicate or invalid historical predecessor: ' + entry.name);
    }
    seenPaths.add(entry.file);
    seenCommits.add(entry.previous);
    let evidence;
    try { evidence = JSON.parse(read(entry.file, 'utf8')); }
    catch { throw new Error('Missing or unreadable historical evidence: ' + entry.name); }
    if (evidence.releaseCommit !== releaseCommit ||
        evidence.previousReleaseCommit !== entry.previous ||
        evidence.exactCheckout !== 'PASS' ||
        evidence.cleanTree !== 'PASS' ||
        evidence.freshMigration !== 'PASS' ||
        evidence.verifiedRecoveryPoint !== 'PASS' ||
        evidence.productionPreparation !== 'PASS' ||
        evidence.rollbackReadiness !== 'PASS') {
      throw new Error('Missing exact predecessor PASS proof: ' + entry.name);
    }
    if (expectedCi && Object.entries(expectedCi).some(([key,value]) => evidence.ci?.[key] !== value)) {
      throw new Error('Historical evidence is not from this exact GitHub Actions run/attempt/job: ' + entry.name);
    }
    // The adapter proof must independently bind the original and derived source,
    // actual UTC request interval, observed number, child success and CI identity.
    // The enclosing receipt already has the exact release/run/attempt/job check.
    assertHistoricalCalendarProof(evidence.historicalRuntimeCalendar,entry.previous,releaseCommit,evidence.ci,repo);
  }
  if (seenPaths.size !== 8) throw new Error('Expected exactly eight historical predecessor evidences');
}

// Create each detached current worktree before concurrent use; wait for both
// lanes before removing any. Cleanup failure is itself a failed full gate.
export async function withIsolatedLanes(groups, prepare, runLane, cleanup) {
  const prepared = [];
  const failures = [];
  try {
    for (let index=0; index<groups.length; index++) prepared.push(await prepare(index));
    const outcomes = await Promise.allSettled(groups.map((group,index)=>runLane(group,prepared[index])));
    for (const outcome of outcomes) if (outcome.status==='rejected') failures.push(outcome.reason);
  } catch(error) { failures.push(error); }
  finally {
    for (const lane of prepared.reverse()) {
      try { await cleanup(lane); } catch(error) { failures.push(error); }
    }
  }
  if (failures.length) throw new AggregateError(failures,'Isolated rehearsal lanes failed; full evidence invalid');
}

function command(file,args,cwd,env) {
  return new Promise((accept,reject)=>{
    const child=spawn(file,args,{cwd,env,stdio:'inherit'});
    child.once('error',reject);
    child.once('close',(code,signal)=>code===0&&!signal?accept():reject(
      new Error(file+' '+args.join(' ')+' failed (code '+code+', signal '+signal+')')));
  });
}

export const REHEARSAL_JOB='rehearse';
export const entryId=entry=>basename(entry.file,'.json').replace(/-rehearsal$/,'');
export function selectEntry(id,groups=GROUPS){
  const found=groups.flat().filter(entry=>entryId(entry)===id);
  if(found.length!==1)throw new Error('Unknown historical predecessor: '+id);
  return found[0];
}

// Exactly eight regular evidence files: nothing missing, renamed or additional.
export function collectEvidence(directory,groups=GROUPS,write=writeFileSync){
  const entries=groups.flat(),expected=entries.map(entry=>basename(entry.file)).sort();
  const actual=readdirSync(directory).sort();
  if(JSON.stringify(actual)!==JSON.stringify(expected))
    throw new Error('Historical evidence inventory mismatch: '+(actual.join(', ')||'none'));
  for(const entry of entries){
    const source=join(directory,basename(entry.file));
    if(!lstatSync(source).isFile())throw new Error('Historical evidence is not a regular file: '+entry.name);
    write(entry.file,readFileSync(source),{mode:0o600,flag:'wx'});
  }
}

export function ciIdentity(env,jobs){
  const identity={provider:'github-actions',workflow:env.GITHUB_WORKFLOW,
    workflowRef:env.GITHUB_WORKFLOW_REF,runId:env.GITHUB_RUN_ID,
    runNumber:env.GITHUB_RUN_NUMBER,runAttempt:env.GITHUB_RUN_ATTEMPT,
    job:env.GITHUB_JOB,repository:env.GITHUB_REPOSITORY};
  if(env.GITHUB_ACTIONS!=='true'||Object.values(identity).some(value=>!value)||!jobs.includes(identity.job))
    throw new Error('Historical rehearsal requires an exact GitHub '+jobs.join('/')+' job identity');
  return identity;
}

const repo=resolve(fileURLToPath(import.meta.url),'..','..','..');
const git=(args,cwd=repo)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim();

function exactRelease(){
  const release=process.env.RELEASE_COMMIT||'';
  if(!/^[0-9a-f]{40}$/.test(release)||git(['rev-parse','HEAD'])!==release||git(['status','--porcelain']))
    throw new Error('Current release checkout must be exact and clean');
  const entries=GROUPS.flat();
  if(entries.length!==8||new Set(entries.map(x=>x.file)).size!==8||new Set(entries.map(entryId)).size!==8||
     new Set(entries.map(x=>x.previous)).size!==8)throw new Error('Historical inventory invalid');
  return release;
}

async function runEntry(id) {
  const entry=selectEntry(id),release=exactRelease();
  const database=process.env.RC_BASE_DATABASE_URL||process.env.DATABASE_URL||'';
  ciIdentity(process.env,[REHEARSAL_JOB]);
  if(!database||process.env.RC_NON_PRODUCTION_CONFIRMED!=='YES'||process.env.RC_ENVIRONMENT!=='ci'||
    process.env.RC_POSTGRES_TOOL_MODE!=='docker')
    throw new Error('Historical rehearsal requires an exact non-Production CI database');
  writeFileSync(entry.file,'{"version":1,"rehearsalStatus":"INCOMPLETE"}\n',{mode:0o600});
  const root=mkdtempSync(join(tmpdir(),'erp-ci-rehearsal-'));
  const started=performance.now();
  let completed=false;
  try {
    await withIsolatedLanes([[entry]],()=>{
      const releases=join(root,'releases');
      mkdirSync(releases,{recursive:true});
      const lane=join(releases,release);
      git(['worktree', 'add', '--detach',lane,release]);
      return lane;
    },async(group,lane)=>{
      const env={...process.env,GITHUB_WORKSPACE:lane,RELEASE_COMMIT:release,
        RC_NON_PRODUCTION_CONFIRMED:'YES',RC_ENVIRONMENT:'ci',
        RC_POSTGRES_TOOL_MODE:'docker',RC_BASE_DATABASE_URL:database};
      if(git(['rev-parse','HEAD'],lane)!==release)throw new Error('Lane checkout mismatch');
      await command('pnpm',['install','--frozen-lockfile'],lane,env);
      await command('pnpm',['prisma:generate'],lane,env);
      await runGroups([group],current=>command('bash',['deploy/release-candidate/rehearse.sh'],lane,{
        ...env,RC_PREVIOUS_RELEASE_COMMIT:current.previous,RC_EVIDENCE_FILE:current.file}));
    },lane=>{git(['worktree', 'remove', '--force',lane]);});
    completed=true;
  } finally {
    // Do not erase a still-registered worktree after a cleanup failure.
    if(completed)rmSync(root,{recursive:true,force:true});
  }
  process.stdout.write('PASS '+entry.name+' / '+entry.previous+' elapsedSeconds='+
    Math.round((performance.now()-started)/1000)+'\n');
}

function collect(directory) {
  if(!directory)throw new Error('Evidence directory required');
  const release=exactRelease();
  const expectedCi={...ciIdentity(process.env,['validate']),job:REHEARSAL_JOB};
  collectEvidence(directory);
  // Never substitute this identity/basic PASS check for the existing full
  // source-specific consolidated verifier after recovery.
  verifyEvidence(GROUPS,release,readFileSync,expectedCi);
  // Bind the new additive evidence to the exact source migration delta of
  // EACH historical predecessor, not a self-declared list in the receipt.
  const tree=git(['rev-parse','HEAD^{tree}']);
  for(const entry of GROUPS.flat()){
    const proof=JSON.parse(readFileSync(entry.file,'utf8'));
    const delta=git(['diff','--name-only',entry.previous,release,'--','apps/api/prisma/migrations']).split('\n');
    const expected=Object.keys(migrationBlobs).filter(n=>delta.includes('apps/api/prisma/migrations/'+n+'/migration.sql')).sort();
    const observed=(proof.migrationNames??[]).filter(n=>Object.hasOwn(migrationBlobs,n)).sort();
    if(JSON.stringify(expected)!==JSON.stringify(observed))throw Error('Missing exact successor historical delta: '+entry.name);
    assertSuccessorReleaseEvidence(proof);
    const requiresXpBilling=Object.keys(xpBillingMigrationBlobs)
      .some(n=>delta.includes('apps/api/prisma/migrations/'+n+'/migration.sql'));
    assertXpBillingRehearsalEvidence(proof,tree,requiresXpBilling);
    assertAllowanceRehearsalEvidence(proof,tree,delta.includes('apps/api/prisma/migrations/'+allowanceMigration+'/migration.sql'));
    assertGlOperationalRehearsalEvidence(proof,tree,requiresGlOperationalLayer(delta));
    assertBusinessRehearsalEvidence(proof,tree,requiresBusinessLayer(delta));
    assertProjectAccessRehearsalEvidence(proof,tree,requiresProjectAccessLayer(delta));
    assertSiteChangeRehearsalEvidence(proof,tree,requiresSiteChangeLayer(delta));
  }
  process.stdout.write('PASS: eight exact historical predecessors from run '+expectedCi.runId+' attempt '+expectedCi.runAttempt+'\n');
}

export async function main([mode,value,...extra]=process.argv.slice(2)) {
  if(extra.length)throw new Error('Unexpected argument');
  if(mode==='run')return runEntry(value);
  if(mode==='collect')return collect(value);
  throw new Error('Usage: ci-parallel-rehearsals.mjs run <predecessor> | collect <directory>');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error);
    process.exitCode=1;
  });
}
