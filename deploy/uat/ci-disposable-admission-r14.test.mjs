import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, symlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { admit, verifyCandidate, REF, REQUEST, HARNESS, STAGES } from './ci-disposable-admission-r14.mjs';

function fixture(t, stage = 'equipment') {
  const root = mkdtempSync(join(tmpdir(), 'erp-ci-admit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore','pipe','ignore'] }).trim();
  const transport = join(root, 'transport'), candidate = join(root, 'candidate');
  mkdirSync(transport);
  git(transport, 'init', '-q'); git(transport, 'config', 'user.email', 'fixture@example.invalid'); git(transport, 'config', 'user.name', 'Fixture');
  const write = (path, value) => { mkdirSync(dirname(join(transport,path)), { recursive: true }); writeFileSync(join(transport,path),value); };
  for (const path of HARNESS) write(path, `fixture ${path}\n`);
  const commit = () => { git(transport, 'add', '-A'); git(transport, 'commit', '-qm', 'fixture'); return git(transport, 'rev-parse', 'HEAD'); };
  const pin = { candidate: commit(), tree: git(transport,'rev-parse','HEAD^{tree}'), stage };
  git(root,'clone','-q',transport,candidate);
  const request = (value=pin) => write(REQUEST, JSON.stringify(value)+'\n');
  request();
  const env = { GITHUB_ACTIONS:'true', RUNNER_ENVIRONMENT:'github-hosted', GITHUB_EVENT_NAME:'push', GITHUB_REF:REF, GITHUB_RUN_ATTEMPT:'1', GITHUB_SHA:commit() };
  const advance = () => { env.GITHUB_SHA=commit(); };
  return { transport,candidate,env,pin,write,request,advance,git };
}
for (const stage of Object.keys(STAGES)) test(`valid exact ${stage} stage and candidate`, t => {
  const f=fixture(t,stage); const r=admit(f.transport,f.env);
  assert.equal(r.owner,STAGES[stage]); verifyCandidate(f.transport,f.candidate,r);
});
test('second request advances linearly without changing candidate or harness', t => {
  const f=fixture(t); f.request({...f.pin,stage:'receipt'}); f.advance();
  const r=admit(f.transport,f.env); assert.equal(r.stage,'receipt'); verifyCandidate(f.transport,f.candidate,r);
});
test('wrong ref/event/attempt/runner and SHA rejected', t => {
  const f=fixture(t); for(const [key,value] of Object.entries({GITHUB_REF:'refs/heads/main',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ATTEMPT:'2',RUNNER_ENVIRONMENT:'self-hosted',GITHUB_SHA:'0'.repeat(40)})) assert.throws(()=>admit(f.transport,{...f.env,[key]:value}),/HOLD/);
});
test('ambient DB, storage and production settings rejected without printing values', t => {
  const f=fixture(t); for(const key of ['DATABASE_URL','PGHOST','PGPASSFILE','POSTGRES_PASSWORD','DIRECT_URL','ACC03_FIXTURE_DATABASE_URL','STORAGE_ROOT','DOCUMENT_UPLOAD_TEMP_ROOT']) assert.throws(()=>admit(f.transport,{...f.env,[key]:''}),/AMBIENT_HOLD/);
  assert.throws(()=>admit(f.transport,{...f.env,NODE_ENV:'production'}),/AMBIENT_HOLD/);
});
test('unknown stage, duplicate keys and shell payload rejected', t => {
  const f=fixture(t); for(const stage of ['__proto__','equipment; echo injected','all']) {f.request({...f.pin,stage}); f.advance(); assert.throws(()=>admit(f.transport,f.env),/REQUEST_HOLD/);}
  f.write(REQUEST,JSON.stringify(f.pin).replace('"stage":','"stage":"role","stage":')+'\n'); f.advance(); assert.throws(()=>admit(f.transport,f.env),/REQUEST_FORMAT_HOLD/);
});
test('extra transport file denied', t => {
  const f=fixture(t); f.request({...f.pin,stage:'role'}); f.write('other.txt','bad'); f.advance(); assert.throws(()=>admit(f.transport,f.env),/TRANSPORT_HOLD/);
});
test('symlink request denied', t => {
  const f=fixture(t); rmSync(join(f.transport,REQUEST)); symlinkSync('target',join(f.transport,REQUEST)); f.advance(); assert.throws(()=>admit(f.transport,f.env),/TRANSPORT_HOLD|REQUEST_MODE_HOLD/);
});
test('wrong candidate commit/tree and dirty candidate denied', t => {
  const f=fixture(t); const r=admit(f.transport,f.env);
  assert.throws(()=>verifyCandidate(f.transport,f.candidate,{...r,candidate:'0'.repeat(40)}),/CANDIDATE_HOLD/);
  assert.throws(()=>verifyCandidate(f.transport,f.candidate,{...r,tree:'0'.repeat(40)}),/CANDIDATE_HOLD/);
  writeFileSync(join(f.candidate,'untracked'),'bad'); assert.throws(()=>verifyCandidate(f.transport,f.candidate,r),/CANDIDATE_HOLD/);
});
test('candidate with different harness denied even with exact new pin', t => {
  const f=fixture(t); f.git(f.candidate,'config','user.email','fixture@example.invalid'); f.git(f.candidate,'config','user.name','Fixture');
  writeFileSync(join(f.candidate,HARNESS[0]),'changed'); f.git(f.candidate,'add','-A'); f.git(f.candidate,'commit','-qm','changed');
  const r={...admit(f.transport,f.env),candidate:f.git(f.candidate,'rev-parse','HEAD'),tree:f.git(f.candidate,'rev-parse','HEAD^{tree}')}; assert.throws(()=>verifyCandidate(f.transport,f.candidate,r),/HARNESS_HOLD/);
});
test('workflow only exact push, read-only, no secret interpolation, one execution step', () => {
  const yaml=readFileSync(new URL('../../.github/workflows/erp-disposable-pg-r14.yml',import.meta.url),'utf8');
  assert.match(yaml,/on:\n  push:\n    branches: \[work-native-validation-r14-20261204\]/);
  assert.doesNotMatch(yaml,/workflow_dispatch|pull_request|schedule:|secrets\.|contents: write|validate\.yml/);
  assert.equal((yaml.match(/persist-credentials: false/g)||[]).length,2);
  assert.equal((yaml.match(/run: bash deploy\/uat\/ci-disposable-postgres-r14\.sh/g)||[]).length,1);
});
test('new independent candidate can advance the same transport ref', t => {
  const f=fixture(t); f.git(f.candidate,'config','user.email','fixture@example.invalid'); f.git(f.candidate,'config','user.name','Fixture');
  writeFileSync(join(f.candidate,'app.txt'),'new application source'); f.git(f.candidate,'add','-A'); f.git(f.candidate,'commit','-qm','new application candidate');
  f.request({candidate:f.git(f.candidate,'rev-parse','HEAD'),tree:f.git(f.candidate,'rev-parse','HEAD^{tree}'),stage:'role'}); f.advance();
  verifyCandidate(f.transport,f.candidate,admit(f.transport,f.env));
});
