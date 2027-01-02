import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {deriveHistoricalCalendar} from './historical-runtime-calendar.mjs';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join} from 'node:path';
import {GROUPS, ciIdentity, collectEvidence, entryId, runGroups, selectEntry, verifyEvidence, withIsolatedLanes} from './ci-parallel-rehearsals.mjs';

const git = args => execFileSync('git',args,{encoding:'utf8'}).trimEnd();
const SHA = git(['rev-parse','HEAD']);
const tree = git(['rev-parse','HEAD^{tree}']);
const ci={provider:'github-actions',workflow:'Validate Construction ERP',workflowRef:'o/r/.github/workflows/validate.yml@refs/heads/main',
  runId:'1234',runNumber:'7',runAttempt:'2',job:'rehearse',repository:'o/r'};
const validCalendar = entry => {
  const time = new Date(Date.now()-1000), utc=time.toISOString(), year=time.getUTCFullYear();
  const {originalBlob,derivedSha256}=deriveHistoricalCalendar(entry.previous,
    execFileSync('git',['show',entry.previous+':deploy/uat/runtime-acceptance.mjs']));
  return {version:1,previousReleaseCommit:entry.previous,releaseCommit:SHA,releaseTree:tree,
    originalBlob,derivedSha256,startedUtc:utc,finishedUtc:utc,
    observation:{beforeUtc:utc,afterUtc:utc,utcYear:year,revisionNumber:'BR'+String(year).slice(-2)+'-001'},
    childStatus:0,cleanup:'PASS',ci};
};
const validRow = entry=>({
  version:17,releaseCommit:SHA,previousReleaseCommit:entry.previous,
  exactCheckout:'PASS',cleanTree:'PASS',freshMigration:'PASS',
  verifiedRecoveryPoint:'PASS',productionPreparation:'PASS',rollbackReadiness:'PASS',
  historicalRuntimeCalendar:validCalendar(entry),ci,
});

test('inventory retains eight distinct exact historical predecessors in two lanes', () => {
  assert.equal(GROUPS.length, 2);
  assert.equal(GROUPS.flat().length, 8);
  assert.equal(new Set(GROUPS.flat().map(x=>x.file)).size, 8);
  assert.equal(new Set(GROUPS.flat().map(x=>x.previous)).size, 8);
  assert.ok(GROUPS.flat().every(x=>/^[0-9a-f]{40}$/.test(x.previous) && x.file.startsWith('/tmp/')));
});

test('both groups actually overlap while preserving in-group predecessor sequence', async () => {
  const timeline = [];
  let active = 0, peak = 0;
  await runGroups(GROUPS, async entry => {
    active++;
    peak = Math.max(peak, active);
    timeline.push('start:' + entry.name);
    await new Promise(resolve => setTimeout(resolve, 3));
    timeline.push('done:' + entry.name);
    active--;
  });
  assert.equal(peak, 2);
  assert.equal(active, 0);
  for (const group of GROUPS) for (let i = 1; i < group.length; i++) {
    assert.ok(timeline.indexOf('done:' + group[i - 1].name) < timeline.indexOf('start:' + group[i].name));
  }
});

test('one failing predecessor poisons result even when other group finishes', async () => {
  const completed = [];
  await assert.rejects(runGroups(GROUPS, async entry => {
    if (entry.name === 'V1.0-E') throw new Error('Synthetic historical migration failure');
    completed.push(entry.name);
  }), /Historical rehearsal group failed/);
  assert.ok(completed.includes('Material UOM approved entry'), 'unaffected group must reach cleanup/completion');
  assert.ok(!completed.includes('Customer BOQ'), 'failed group must not skip ahead');
});

test('missing, wrong-source, stale-run or non-PASS evidence fails closed', () => {
  const rows = new Map(GROUPS.flat().map(entry => [entry.file, JSON.stringify(validRow(entry))]));
  const read = path => rows.get(path);
  verifyEvidence(GROUPS,SHA,read,ci);
  const first = GROUPS[0][0];
  rows.delete(first.file);
  assert.throws(()=>verifyEvidence(GROUPS,SHA,read,ci),/Missing or unreadable/);
  rows.set(first.file,JSON.stringify(validRow(first)));
  assert.throws(()=>verifyEvidence(GROUPS,'b'.repeat(40),read,ci),/Missing exact predecessor PASS/);
  assert.throws(()=>verifyEvidence(GROUPS,SHA,read,{...ci,runId:'5678'}),/not from this exact GitHub Actions run/);
  assert.throws(()=>verifyEvidence(GROUPS,SHA,read,{...ci,runAttempt:'3'}),/not from this exact GitHub Actions run/);
  assert.throws(()=>verifyEvidence(GROUPS,SHA,read,{...ci,job:'validate'}),/not from this exact GitHub Actions run/);
  rows.set(first.file,JSON.stringify({releaseCommit:SHA,previousReleaseCommit:first.previous,
    exactCheckout:'PASS',cleanTree:'PASS',freshMigration:'PASS',
    verifiedRecoveryPoint:'PASS',productionPreparation:'PASS',rollbackReadiness:'FAIL',
    ci}));
  assert.throws(()=>verifyEvidence(GROUPS,SHA,read,ci),/Missing exact predecessor PASS/);
});

test('candidate lanes own separate worktrees and cleanup waits for both runs',async()=>{
  const log=[];
  await withIsolatedLanes(GROUPS,index=>{log.push('prepare'+index);return 'lane'+index;},
    async(group,lane)=>{log.push('start'+lane);await new Promise(r=>setTimeout(r,2));log.push('done'+lane);},
    lane=>log.push('cleanup'+lane));
  assert.deepEqual(log.slice(0,2),['prepare0','prepare1']);
  assert.ok(log.indexOf('startlane1')<log.indexOf('donelane0'));
  assert.ok(log.indexOf('cleanuplane1')>log.indexOf('donelane0'));
  assert.ok(log.indexOf('cleanuplane1')>log.indexOf('donelane1'));
  assert.deepEqual(log.slice(-2),['cleanuplane1','cleanuplane0']);
});
test('lane setup, execution or cleanup failure poisons gate and cleans completed setup',async()=>{
  for(const failure of ['prepare','execute','cleanup']){
    const cleaned=[];
    await assert.rejects(withIsolatedLanes(GROUPS,index=>{
      if(failure==='prepare'&&index===1)throw Error('setup failure');
      return 'lane'+index;
    },async(group,lane)=>{if(failure==='execute'&&lane==='lane0')throw Error('child failure');},
    lane=>{cleaned.push(lane);if(failure==='cleanup'&&lane==='lane1')throw Error('cleanup failure');}),
    /Isolated rehearsal lanes failed/);
    assert.deepEqual(cleaned,failure==='prepare'?['lane0']:['lane1','lane0']);
  }
});

test('each rehearsal job selects exactly one known predecessor',()=>{
  assert.equal(new Set(GROUPS.flat().map(entryId)).size,8);
  for(const entry of GROUPS.flat())assert.equal(selectEntry(entryId(entry)),entry);
  for(const id of [undefined,'','all','v1-0-e-rehearsal','../v1-0-e'])assert.throws(()=>selectEntry(id),/Unknown historical predecessor/);
});

test('collection accepts exactly eight regular evidence files and never overwrites',()=>{
  const names=GROUPS.flat().map(entry=>basename(entry.file));
  const attempt=mutate=>{
    const directory=mkdtempSync(join(tmpdir(),'erp-ci-collect-'));
    try{
      for(const name of names)writeFileSync(join(directory,name),'{}');
      mutate(directory);
      const written=[];
      collectEvidence(directory,GROUPS,(file,data,options)=>{assert.equal(options.flag,'wx');written.push(file);});
      return written;
    }finally{rmSync(directory,{recursive:true,force:true});}
  };
  assert.deepEqual(attempt(()=>{}).sort(),GROUPS.flat().map(entry=>entry.file).sort());
  assert.throws(()=>attempt(d=>rmSync(join(d,names[0]))),/inventory mismatch/);
  assert.throws(()=>attempt(d=>writeFileSync(join(d,'extra.json'),'{}')),/inventory mismatch/);
  assert.throws(()=>attempt(d=>{rmSync(join(d,names[0]));mkdirSync(join(d,names[0]));}),/not a regular file/);
  assert.throws(()=>attempt(d=>{for(const name of names)rmSync(join(d,name));}),/inventory mismatch: none/);
});

test('only the expected GitHub job may rehearse or collect',()=>{
  const env={GITHUB_ACTIONS:'true',GITHUB_WORKFLOW:'w',GITHUB_WORKFLOW_REF:'r',GITHUB_RUN_ID:'1',GITHUB_RUN_NUMBER:'2',
    GITHUB_RUN_ATTEMPT:'3',GITHUB_JOB:'rehearse',GITHUB_REPOSITORY:'o/r'};
  assert.equal(ciIdentity(env,['rehearse']).runAttempt,'3');
  assert.throws(()=>ciIdentity(env,['validate']),/exact GitHub validate job/);
  assert.throws(()=>ciIdentity({...env,GITHUB_ACTIONS:'false'},['rehearse']));
  assert.throws(()=>ciIdentity({...env,GITHUB_RUN_ATTEMPT:''},['rehearse']));
});

test('each exact rehearsal requires independently recomputed, fresh calendar provenance',()=>{
  const rows=new Map(GROUPS.flat().map(entry=>[entry.file,JSON.stringify(validRow(entry))]));
  const read=path=>rows.get(path), first=GROUPS[0][0], baseline=validRow(first);
  const proof=baseline.historicalRuntimeCalendar;
  const stale = new Date(Date.now()-48*60*60*1000), staleUtc=stale.toISOString(), staleYear=stale.getUTCFullYear();
  const malformed=[
    undefined,
    {...proof,previousReleaseCommit:GROUPS[0][1].previous},
    {...proof,releaseCommit:'f'.repeat(40)},
    {...proof,releaseTree:'f'.repeat(40)},
    {...proof,originalBlob:'0'.repeat(40)},
    {...proof,derivedSha256:'0'.repeat(64)},
    {...proof,childStatus:1},
    {...proof,cleanup:'FAIL'},
    {...proof,ci:{...ci,runId:'9999'}},
    {...proof,ci:{...ci,runAttempt:'3'}},
    {...proof,ci:{...ci,job:'validate'}},
    {...proof,observation:{...proof.observation,utcYear:proof.observation.utcYear-1}},
    {...proof,observation:{...proof.observation,revisionNumber:'BR'+String(proof.observation.utcYear-1).slice(-2)+'-001'}},
    {...proof,observation:{...proof.observation,revisionNumber:'BR'+String(proof.observation.utcYear).slice(-2)+'-0001'}},
    {...proof,observation:{...proof.observation,beforeUtc:'not-a-date'}},
    {...proof,observation:{...proof.observation,afterUtc:new Date(Date.now()+60_000).toISOString()}},
    {...proof,startedUtc:staleUtc,finishedUtc:staleUtc,
      observation:{beforeUtc:staleUtc,afterUtc:staleUtc,utcYear:staleYear,revisionNumber:'BR'+String(staleYear).slice(-2)+'-001'}},
  ];
  for(const historicalRuntimeCalendar of malformed){
    rows.set(first.file,JSON.stringify({...baseline,historicalRuntimeCalendar}));
    assert.throws(()=>verifyEvidence(GROUPS,SHA,read,ci),/historical calendar/i);
  }
  rows.set(first.file,JSON.stringify(baseline));
  verifyEvidence(GROUPS,SHA,read,ci);
  for(const entry of GROUPS.flat()){
    const row=validRow(entry);
    delete row.historicalRuntimeCalendar;
    rows.set(entry.file,JSON.stringify(row));
    assert.throws(()=>verifyEvidence(GROUPS,SHA,read,ci),/historical calendar/i);
    rows.set(entry.file,JSON.stringify(validRow(entry)));
  }
});
