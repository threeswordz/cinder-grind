import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,mkdirSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {assertCalendarObservation,deriveHistoricalCalendar,historicalCalendarBlobs,transformCalendarSource} from './historical-runtime-calendar.mjs';

const root=resolve(fileURLToPath(import.meta.url),'..','..','..');
const tool=join(root,'deploy/release-candidate/historical-runtime-calendar.mjs');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trimEnd();
const source=commit=>execFileSync('git',['show',commit+':deploy/uat/runtime-acceptance.mjs'],{cwd:root});
const entries=Object.entries(historicalCalendarBlobs);
const digest=b=>createHash('sha256').update(b).digest('hex');

test('actual pinned source blobs: eight predecessors, three byte variants, only two exact replacement spans',()=>{
  assert.equal(entries.length,8);
  assert.equal(new Set(entries.map(([,blob])=>blob)).size,3);
  const derivedHashes=new Map();
  for(const [commit,blob] of entries){
    assert.equal(git('rev-parse',commit+':deploy/uat/runtime-acceptance.mjs'),blob);
    const original=source(commit), {originalBlob,derived,derivedSha256}=deriveHistoricalCalendar(commit,original);
    assert.equal(originalBlob,blob);
    assert.equal(digest(derived),derivedSha256);
    if(derivedHashes.has(blob))assert.equal(derivedHashes.get(blob),derivedSha256);
    derivedHashes.set(blob,derivedSha256);
    // Reconstruct the original entire file independently by removing only the
    // bracket lines and replacing the single exact assertion/proof span.
    const text=derived.toString('utf8');
    const restored=text
      .replace('const budgetRevisionRequestBefore = new Date();\n','')
      .replace(`const budgetRevisionRequestAfter = new Date();
check(
  budgetRevisionRequestBefore <= budgetRevisionRequestAfter &&
    budgetRevisionRequestBefore.getUTCFullYear() === budgetRevisionRequestAfter.getUTCFullYear(),
  'Budget Revision UTC request timing was ambiguous.',
);
`,'')
      .replace(String.raw`  typeof budgetDraft1.data.data.revisionNumber === 'string' &&
    budgetDraft1.data.data.revisionNumber.length === 8 &&
    new RegExp('^BR' + String(budgetRevisionRequestBefore.getUTCFullYear()).slice(-2) + '-\\d{3}$').test(budgetDraft1.data.data.revisionNumber),`,String.raw`  /^BR26-\d{3}$/.test(budgetDraft1.data.data.revisionNumber),`)
      .replace(`\nconsole.log('HISTORICAL_RUNTIME_CALENDAR_OBSERVED ' + JSON.stringify({
  beforeUtc: budgetRevisionRequestBefore.toISOString(),
  afterUtc: budgetRevisionRequestAfter.toISOString(),
  utcYear: budgetRevisionRequestBefore.getUTCFullYear(),
  revisionNumber: budgetDraft1.data.data.revisionNumber,
}));`,'');
    assert.deepEqual(Buffer.from(restored),original);
    assert.equal(text.split('HISTORICAL_RUNTIME_CALENDAR_OBSERVED ').length,2);
    assert.doesNotMatch(text,/\/\^BR26-/);
  }
  assert.equal(new Set(derivedHashes.values()).size,3);
});
test('unknown predecessor, wrong blob, nonunique or missing request/assertion and unexpected mutation are rejected',()=>{
  const [commit]=entries[0], bytes=source(commit), text=bytes.toString('utf8');
  assert.throws(()=>deriveHistoricalCalendar('a'.repeat(40),bytes),/Unregistered/);
  assert.throws(()=>deriveHistoricalCalendar(commit,source(entries[1][0])),/wrong source blob/);
  assert.throws(()=>deriveHistoricalCalendar(commit,Buffer.concat([bytes,Buffer.from('\n')])),/wrong source blob/);
  const request=text.match(/const budgetDraft1 = await request\([\s\S]*?\n\);/)[0];
  const expr=String.raw`/^BR26-\d{3}$/.test(budgetDraft1.data.data.revisionNumber)`;
  for(const bad of [text.replace(request,''),text+'\n'+request,text.replace(expr,'true'),text+'\n'+expr,
    text.replace('Budget Revision business number was not generated','Budget Revision number was not generated'),
    text+'\nconst budgetRevisionRequestBefore = true;'])
    assert.throws(()=>transformCalendarSource(bad),/anchors/);
});
test('independent UTC calendar 2026/27/28 accepts only BR plus exact year and three digits',()=>{
  for(const year of [2026,2027,2028]){
    const beforeUtc=year+'-01-01T00:00:00.000Z',afterUtc=year+'-01-01T00:00:00.010Z';
    const prefix='BR'+String(year).slice(-2);
    const valid={beforeUtc,afterUtc,utcYear:year,revisionNumber:prefix+'-001'};
    assertCalendarObservation(valid);
    for(const revisionNumber of ['BR25-001','XX'+String(year).slice(-2)+'-001',prefix+'-01',prefix+'-0001',prefix+'-ABC',prefix+'-001\n',null])
      assert.throws(()=>assertCalendarObservation({...valid,revisionNumber}),/business number/);
  }
});
test('UTC vs local-year boundaries and ambiguous crossings fail closed',()=>{
  // Local date is still December 31 in Los Angeles; UTC is already January 1.
  const input={beforeUtc:new Date('2026-12-31T16:00:00-08:00').toISOString(),
    afterUtc:new Date('2026-12-31T16:00:00.010-08:00').toISOString(),utcYear:2027,revisionNumber:'BR27-001'};
  const env={...process.env,TZ:'America/Los_Angeles'};
  const result=spawnSync(process.execPath,['--input-type=module','-e',
    'import {assertCalendarObservation} from '+JSON.stringify(new URL('./historical-runtime-calendar.mjs',import.meta.url).href)+'; const p='+JSON.stringify(input)+'; if(new Date(p.beforeUtc).getFullYear()!==2026)throw Error("local year"); assertCalendarObservation(p);'],{env,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.throws(()=>assertCalendarObservation({...input,beforeUtc:'2026-12-31T23:59:59.999Z'}),/ambiguous/);
  assert.throws(()=>assertCalendarObservation({...input,afterUtc:'2026-12-31T23:59:59.999Z'}),/ambiguous/);
  assert.throws(()=>assertCalendarObservation({...input,utcYear:2026}),/ambiguous/);
  assert.throws(()=>assertCalendarObservation({...input,beforeUtc:'2027-02-30T00:00:00.000Z'}),/timestamp/);
});
test('actual adapter rejects wrong HEAD and child failure, leaves no evidence or derived file and preserves checkout',()=>{
  const dir=mkdtempSync(join(tmpdir(),'erp-calendar-test-'));
  const worktree=join(dir,'previous'), evidence=join(dir,'receipt.json'), scratch=join(dir,'scratch');
  const [commit,blob]=entries[0];
  mkdirSync(scratch);
  try{
    git('worktree','add','--detach',worktree,commit);
    const baseline=git('rev-parse','HEAD');
    const env={...process.env,TMPDIR:scratch,GITHUB_ACTIONS:'false'};
    delete env.BOOTSTRAP_ADMIN_EMAIL;
    delete env.BOOTSTRAP_ADMIN_PASSWORD;
    const invoke=(previous)=>spawnSync(process.execPath,[tool,'run',worktree,previous,baseline,evidence],
      {cwd:root,env,encoding:'utf8'});
    const wrong=invoke(entries[1][0]);
    assert.notEqual(wrong.status,0);
    assert.match(wrong.stderr,/exact clean tracked checkout/);
    const child=invoke(commit);
    assert.notEqual(child.status,0);
    assert.match(child.stderr,/BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD are required/);
    assert.match(child.stderr,/Historical runtime acceptance child failed/);
    assert.equal(existsSync(evidence),false);
    assert.deepEqual(readdirSync(scratch),[]);
    assert.equal(git('-C',worktree,'status','--porcelain'), '');
    assert.equal(git('-C',worktree,'rev-parse','HEAD'),commit);
    assert.equal(git('-C',worktree,'hash-object','deploy/uat/runtime-acceptance.mjs'),blob);
  }finally{
    if(existsSync(worktree))git('worktree','remove','--force',worktree);
    rmSync(dir,{recursive:true,force:true});
  }
});
