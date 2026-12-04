import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, symlinkSync, copyFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { admit, verifyCandidate, REF, REQUEST, HARNESS, STAGES } from './ci-disposable-admission-r16-affected.mjs';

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
test('eight explicit affected stages with distinct ownership and stable order',t=>{
 const stages=['components','equipment','data-cutover','accounting','role-pm09','billing-consumer','browser-payment','browser-hr06'];
 const f=fixture(t,stages);const r=admit(f.transport,f.env);verifyCandidate(f.transport,f.candidate,r);assert.deepEqual(r.stages,stages);
 assert.deepEqual(Object.keys(STAGES),stages);assert.ok(!Object.hasOwn(STAGES,'xp-signed-check'));
});
test('unknown, duplicate, previous XP, history, full suite or empty stages deny before install',t=>{
 const f=fixture(t,['components']);
 for(const stages of [[],['components','components'],['all'],['xp-signed-check'],['xp-billing-history'],['billing-consumer;echo bad'],Array(9).fill('components')]){f.request({...f.pin,stages});f.advance();assert.throws(()=>admit(f.transport,f.env),/REQUEST_HOLD/);}
});
test('missing new PB8 fixture and ambient database inputs denied',t=>{
 const f=fixture(t,['role-pm09'],['deploy/uat/role-r16-urgent-documents-native.mjs']);
 assert.throws(()=>verifyCandidate(f.transport,f.candidate,admit(f.transport,f.env)),/FIXTURE_HOLD/);
 for(const key of ['DATABASE_URL','XP_CHECK_KEY_FILE','ROLE_UAT_FIXTURE_IDENTITY','ACC03_R16_CONSUMER_TEST','DOCKER_HOST','BASH_FUNC_podman%%'])assert.throws(()=>admit(f.transport,{...f.env,[key]:''}),/AMBIENT_HOLD/);
});
test('unselected stage cannot run through actual shell',t=>{
 const f=fixture(t,['components']);
 const r=spawnSync('bash',['deploy/uat/ci-disposable-postgres-r16-affected.sh','../candidate','billing-consumer'],{cwd:f.transport,env:f.env,encoding:'utf8'});
 assert.equal(r.status,1);assert.match(r.stderr,/STAGE_HOLD/);
});
test('browser without actual marker fails closed, later selected stage attempted, no batch PASS',t=>{
 const f=fixture(t,['browser-payment','browser-hr06']);
 const r=spawnSync('bash',['deploy/uat/ci-disposable-postgres-r16-affected.sh','../candidate'],{cwd:f.transport,env:f.env,encoding:'utf8'});
 assert.equal(r.status,1);assert.match(r.stdout,/ERP_R16_AFFECTED_STAGE_RESULT=browser-payment:HOLD[\s\S]*ERP_R16_AFFECTED_STAGE_RESULT=browser-hr06:HOLD/);assert.doesNotMatch(r.stdout,/BROWSER_PASS|BATCH_PASS/);
});
test('one request-only workflow, no secrets or broad CI',()=>{
 const yaml=readFileSync(new URL('../../.github/workflows/erp-disposable-pg-r16-affected.yml',import.meta.url),'utf8');
 assert.match(yaml,/on:\n  push:\n    branches: \[work-native-validation-r16-affected-20261205\]/);
 assert.doesNotMatch(yaml,/workflow_dispatch|pull_request|schedule:|secrets\.|contents: write|validate\.yml/);
 assert.equal((yaml.match(/pnpm install --frozen-lockfile/g)||[]).length,1);
});
