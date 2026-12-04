import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, symlinkSync, copyFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { admit, verifyCandidate, REF, REQUEST, HARNESS, STAGES } from './ci-disposable-admission-r15.mjs';

function fixture(t, stages, omit = []) {
  const root = mkdtempSync(join(tmpdir(), 'erp-ci-r15-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore','pipe','ignore'] }).trim();
  const transport = join(root, 'transport'), candidate = join(root, 'candidate');
  mkdirSync(transport);
  git(transport, 'init', '-q'); git(transport, 'config', 'user.email', 'fixture@example.invalid'); git(transport, 'config', 'user.name', 'Fixture');
  const write = (path, value) => { mkdirSync(dirname(join(transport,path)), { recursive: true }); writeFileSync(join(transport,path),value); };
  for (const path of HARNESS) { mkdirSync(dirname(join(transport,path)), { recursive: true }); copyFileSync(new URL('../../'+path,import.meta.url),join(transport,path)); }
  for (const path of new Set(Object.values(STAGES).flatMap(stage=>stage.files))) if (!omit.includes(path)) write(path, "import {test} from 'node:test'; test('fixture',()=>{});\n");
  const commit = () => { git(transport, 'add', '-A'); git(transport, 'commit', '-qm', 'fixture'); return git(transport, 'rev-parse', 'HEAD'); };
  const pin = { candidate: commit(), tree: git(transport,'rev-parse','HEAD^{tree}'), stages };
  git(root,'clone','-q',transport,candidate);
  const request = (value=pin) => write(REQUEST, JSON.stringify(value)+'\n');
  request();
  const env = { PATH:process.env.PATH, GITHUB_ACTIONS:'true', RUNNER_ENVIRONMENT:'github-hosted', GITHUB_EVENT_NAME:'push', GITHUB_REF:REF, GITHUB_RUN_ATTEMPT:'1', GITHUB_SHA:commit() };
  const advance = () => { env.GITHUB_SHA=commit(); };
  return { transport,candidate,env,pin,write,request,advance,git };
}
test('mixed explicit batch retains stage order and distinct ownership', t => {
  const f=fixture(t,['role-ss14','component-receiving','data-onboarding','health']);
  const r=admit(f.transport,f.env); assert.deepEqual(r.owners,['PB8','PB3','PB2','PB7']); verifyCandidate(f.transport,f.candidate,r);
  const stages=execFileSync('node',['deploy/uat/ci-disposable-admission-r15.mjs','stages','../candidate'],{cwd:f.transport,env:f.env,encoding:'utf8'});
  assert.equal(stages,'role-ss14\ncomponent-receiving\ndata-onboarding\nhealth\n');
});
test('empty, duplicate, arbitrary, legacy and oversized batch denied', t => {
  const f=fixture(t,['health']);
  for(const stages of [[],['health','health'],['all'],['health;echo injected'],[{}],Array(9).fill('health'),'health']) {f.request({...f.pin,stages}); f.advance(); assert.throws(()=>admit(f.transport,f.env),/REQUEST_HOLD/);}
  f.request({candidate:f.pin.candidate,tree:f.pin.tree,stage:'health'}); f.advance(); assert.throws(()=>admit(f.transport,f.env),/REQUEST_HOLD/);
});
test('missing newly registered fixture denied before install', t=>{
  const f=fixture(t,['health'],['deploy/infra/r15-stamped-health-native.mjs']);
  assert.throws(()=>verifyCandidate(f.transport,f.candidate,admit(f.transport,f.env)),/FIXTURE_HOLD/);
});
test('expanded ambient fixtures and remote container configuration denied', t=>{
  const f=fixture(t,['data-onboarding']);
  for(const key of ['DATA_INTAKE_FIXTURE_DATABASE_URL','XP_CHECK_KEY_FILE','ERP_HEALTH_NATIVE_CONFIRMED','DOCKER_HOST','CONTAINER_HOST','DOCKER_CONTEXT','M4_NON_PRODUCTION_CONFIRMED']) assert.throws(()=>admit(f.transport,{...f.env,[key]:''}),/AMBIENT_HOLD/);
});
test('dangling dotenv symlink denied', t=>{
  const f=fixture(t,['health']); symlinkSync('missing-secret',join(f.transport,'.env')); assert.throws(()=>admit(f.transport,f.env),/ENV_FILE_HOLD/);
});
test('individual stage outside admitted batch denied by actual shell entry', t=>{
  const f=fixture(t,['component-monitor']);
  const r=spawnSync('bash',['deploy/uat/ci-disposable-postgres-r15.sh','../candidate','health'],{cwd:f.transport,env:f.env,encoding:'utf8'});
  assert.equal(r.status,1); assert.match(r.stderr,/STAGE_HOLD/); assert.doesNotMatch(r.stdout,/BATCH_PASS|STAGE_PASS/);
});
test('actual shell executes selected component stages once in order without Docker', t=>{
  const f=fixture(t,['component-monitor','component-data']);
  const r=spawnSync('bash',['deploy/uat/ci-disposable-postgres-r15.sh','../candidate'],{cwd:f.transport,env:f.env,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr); assert.equal((r.stdout.match(/ERP_PG_CI_COMPONENT_PASS=/g)||[]).length,2);
  assert.match(r.stdout,/COMPONENT_PASS=component-monitor[\s\S]*COMPONENT_PASS=component-data[\s\S]*BATCH_PASS=component-monitor,component-data/);
});
test('actual batch suppresses receipt and later stages on fixture failure', t=>{
  const f=fixture(t,['component-monitor','component-data']);
  f.git(f.candidate,'config','user.email','fixture@example.invalid'); f.git(f.candidate,'config','user.name','Fixture');
  writeFileSync(join(f.candidate,'deploy/monitoring/local-health-probe.test.mjs'),"throw new Error('fixture failure');\n"); f.git(f.candidate,'add','-A'); f.git(f.candidate,'commit','-qm','failing fixture');
  f.request({...f.pin,candidate:f.git(f.candidate,'rev-parse','HEAD'),tree:f.git(f.candidate,'rev-parse','HEAD^{tree}')}); f.advance();
  const r=spawnSync('bash',['deploy/uat/ci-disposable-postgres-r15.sh','../candidate'],{cwd:f.transport,env:f.env,encoding:'utf8'});
  assert.notEqual(r.status,0); assert.doesNotMatch(r.stdout,/COMPONENT_PASS|BATCH_PASS/);
});
test('workflow uses one frozen install and one batch invocation, no broad CI or secrets',()=>{
  const yaml=readFileSync(new URL('../../.github/workflows/erp-disposable-pg-r15.yml',import.meta.url),'utf8');
  assert.match(yaml,/on:\n  push:\n    branches: \[work-native-validation-r15-20261205\]/);
  assert.doesNotMatch(yaml,/workflow_dispatch|pull_request|schedule:|secrets\.|contents: write|validate\.yml/);
  assert.equal((yaml.match(/pnpm install --frozen-lockfile/g)||[]).length,1);
  assert.equal((yaml.match(/run: bash deploy\/uat\/ci-disposable-postgres-r15\.sh/g)||[]).length,1);
});
test('all-skipped component cannot emit success', t=>{
  const f=fixture(t,['component-monitor']);
  f.git(f.candidate,'config','user.email','fixture@example.invalid'); f.git(f.candidate,'config','user.name','Fixture');
  writeFileSync(join(f.candidate,'deploy/monitoring/local-health-probe.test.mjs'),"import {test} from 'node:test'; test.skip('skipped',()=>{});\n"); f.git(f.candidate,'add','-A'); f.git(f.candidate,'commit','-qm','skipped fixture');
  f.request({...f.pin,candidate:f.git(f.candidate,'rev-parse','HEAD'),tree:f.git(f.candidate,'rev-parse','HEAD^{tree}')}); f.advance();
  const r=spawnSync('bash',['deploy/uat/ci-disposable-postgres-r15.sh','../candidate'],{cwd:f.transport,env:f.env,encoding:'utf8'});
  assert.equal(r.status,1); assert.match(r.stderr,/COMPONENT_RECEIPT_HOLD/); assert.doesNotMatch(r.stdout,/COMPONENT_PASS|BATCH_PASS/);
});
test('browser exit zero without actual journey marker is not browser success', t=>{
  const f=fixture(t,['browser-payment']);
  const r=spawnSync('bash',['deploy/uat/ci-disposable-postgres-r15.sh','../candidate'],{cwd:f.transport,env:f.env,encoding:'utf8'});
  assert.equal(r.status,1); assert.match(r.stderr,/FIXTURE_MARKER_HOLD/); assert.doesNotMatch(r.stdout,/BROWSER_PASS|BATCH_PASS/);
});
test('XP stage holds without genuine Podman, before launch or success receipt',t=>{
  const f=fixture(t,['xp-signed-check']);
  const bin=join(dirname(f.transport),'restricted-bin'); mkdirSync(bin);
  symlinkSync(process.execPath,join(bin,'node'));
  for(const name of ['git','bash']) symlinkSync(execFileSync('which',[name],{encoding:'utf8'}).trim(),join(bin,name));
  const r=spawnSync('bash',['deploy/uat/ci-disposable-postgres-r15.sh','../candidate'],{cwd:f.transport,env:{...f.env,PATH:bin},encoding:'utf8'});
  assert.equal(r.status,1); assert.match(r.stderr,/XP_PREREQUISITE_HOLD/); assert.doesNotMatch(r.stdout,/STAGE_PASS|BATCH_PASS/);
});
test('HR period registry requires the exact PB4 fixture and denies ambient admission',t=>{
  const path='apps/api/src/hr/hr-payroll-period-native-r15.test.mjs';
  const f=fixture(t,['hr-period'],[path]);
  assert.deepEqual(admit(f.transport,f.env).owners,['PB4']);
  assert.throws(()=>verifyCandidate(f.transport,f.candidate,admit(f.transport,f.env)),/FIXTURE_HOLD/);
  assert.throws(()=>admit(f.transport,{...f.env,HR_PAYROLL_FIXTURE_DATABASE_URL:''}),/AMBIENT_HOLD/);
});
