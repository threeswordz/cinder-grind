import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { GROUPS, entryId } from './ci-parallel-rehearsals.mjs';

const full = readFileSync(new URL('../../.github/workflows/validate.yml', import.meta.url), 'utf8');
const focused = readFileSync(new URL('../../.github/workflows/validate-branch.yml', import.meta.url), 'utf8');

const routing = text => text.slice(text.indexOf('\non:\n'), text.indexOf('\nconcurrency:\n'));
const effectiveRouting = text => routing(text).split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n').trim();

test('full validation identity and PR/main events remain; explicit full branch lane is retained', () => {
  assert.equal(effectiveRouting(full), "on:\n  workflow_dispatch:\n  pull_request:\n    branches: [main, 'v1.2-c-uat-coverage']\n  push:\n    branches: [main, 'vfull-*']");
  assert.match(full, /^name: Validate Construction ERP$/m);
  assert.match(full, /^  validate:\n    needs: \[integration-plan, integration-check, rehearse\]/m);
  assert.match(full,/github.event_name != 'push' \|\| github.ref != 'refs\/heads\/main'/);
  assert.match(full, /ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
});

test('draft admission fails before install; final live identity follows all full evidence, without success skips', () => {
  const execution=full.slice(full.indexOf('\n  validate:\n'));
  const admission = execution.indexOf('run: node deploy/release-candidate/ci-candidate-gate.mjs start');
  assert.ok(admission > execution.indexOf('name: Checkout exact workflow commit'));
  assert.ok(admission < execution.indexOf('name: Set up pnpm'));
  assert.ok(admission < execution.indexOf('run: pnpm install --frozen-lockfile'));
  assert.match(full.trimEnd(), /run: node deploy\/release-candidate\/ci-candidate-gate.mjs finish$/);
  const fullSteps=full.slice(full.indexOf('\n  validate:\n'));
  assert.doesNotMatch(fullSteps.slice(fullSteps.indexOf('    steps:')), /^\s+(if:|continue-on-error:)/m);
  assert.doesNotMatch(full, /ready_for_review|pull_request_target/);
  assert.match(full,/needs.integration-check.result != 'success' \|\| needs.integration-check.outputs.verified != 'true'/);
  for(const id of ['checkout','pnpm','node','checks','proof','artifact'])
    assert.ok(full.includes(`steps.${id}.outcome == 'success'`),id);
  assert.match(full,/steps.admit.outputs.verified/);
  assert.match(full,/if-no-files-found: error/);
  assert.match(full, /permissions:\n  actions: read\n  contents: read\n  pull-requests: read\n/);
  assert.match(focused, /node --test deploy\/release-candidate\/ci-routing-contract.test.mjs deploy\/release-candidate\/ci-candidate-gate.test.mjs/);
  for (const command of ['pnpm install --frozen-lockfile', 'node --test deploy/release-candidate/*.test.mjs',
    'deploy/release-candidate/ci-parallel-rehearsals.mjs', 'deploy/release-candidate/verify-evidence.mjs']) assert.ok(full.includes(command), command);
});

test('focused branch excludes explicit full lane; no PR/main event or full check identity', () => {
  assert.equal(effectiveRouting(focused), "on:\n  push:\n    branches: ['v*', '!vfull-*']");
  assert.match(focused, /^name: Focused Construction ERP Branch$/m);
  assert.match(focused, /^jobs:\n  validate-branch:\n    name: focused-branch$/m);
  assert.match(focused, /test "\$\(git rev-parse HEAD\)" = "\$EXACT_BRANCH_COMMIT"/);
  // Vite SSR fixtures resolve /src relative to the web package cwd.
  assert.match(focused, /name: Run role UI focused tests\n        working-directory: apps\/web\n        run: node --test src\/role-ui\/\*\.test\.mjs/);
  assert.match(focused, /FOCUSED_BRANCH_ONLY/);
  // A colon-space in a plain YAML scalar is invalid even inside shell quotes.
  assert.match(focused, /name: Record focused-only boundary\n        run: \|\n          printf/);
  assert.doesNotMatch(focused, /^\s+name: validate$/m);
});

test('focused workflow keeps frozen dependencies and meaningful compile/schema checks', () => {
  for (const command of ['pnpm install --frozen-lockfile','pnpm prisma:generate','pnpm prisma:validate','pnpm typecheck','node --test src/role-ui/*.test.mjs']) assert.ok(focused.includes(command), command);
});

const parallel = readFileSync(new URL('./ci-parallel-rehearsals.mjs', import.meta.url), 'utf8');
test('parallel rehearsal retains all eight original source and evidence pairs, full verifier and final gate', () => {
  assert.match(full,/run: node deploy\/release-candidate\/ci-parallel-rehearsals.mjs run \$\{\{ matrix.predecessor \}\}/);
  assert.match(full,/run: node deploy\/release-candidate\/ci-parallel-rehearsals.mjs collect /);
  assert.match(parallel,/deploy\/release-candidate\/rehearse.sh/);
  assert.match(parallel,/worktree', 'add', '--detach'/);
  assert.match(parallel,/worktree', 'remove', '--force'/);
  for(const [sha,file] of [["65857a384005e1734028ffb6945b1077ed3449e5","/tmp/v1-0-e-rehearsal.json"],["fc52a867c96a8b3a369b480b9799bad1a5e9f399","/tmp/v1-3-customer-boq-rehearsal.json"],["e86ed846f30ac3feeb09f74ba9084571b9955520","/tmp/hr1-a-employee-rehearsal.json"],["3a5ae8a92083a2bd03f4159b1e84d0565e7e78ec","/tmp/material-request-rehearsal.json"],["34e022d5807d3e16458437a02ebba669ba838c6a","/tmp/material-plan-rehearsal.json"],["5209c30a1b7b282a603ba09d4a5bd82a700a183f","/tmp/material-plan-issue-rehearsal.json"],["d2b790801119fb1b5b4176ad416086ee7363d091","/tmp/receiving-rehearsal.json"],["59d67d1f2e54e6bfde51e4c5be336ea97906bf52","/tmp/material-uom-rehearsal.json"]]) {
    assert.ok(parallel.includes(sha)); assert.ok(parallel.includes(file)); assert.ok(full.includes(file));
  }
  assert.match(full,/cache: pnpm\n          cache-dependency-path: pnpm-lock.yaml/);
  assert.match(full,/run: pnpm install --frozen-lockfile/);
  assert.match(full,/pnpm audit --prod/);
});

test('eight isolated rehearsal jobs feed one fail-closed validate gate', () => {
  const job=name=>{const start=full.indexOf(`\n  ${name}:\n`);assert.ok(start>0,name);
    const rest=full.slice(start+1),end=rest.slice(1).search(/\n  [a-z-]+:\n/);return end<0?rest:rest.slice(0,end+1);};
  const admit=job('admit'),rehearse=job('rehearse'),validate=job('validate');
  const condition=text=>text.match(/^    if: (.+)$/m)?.[1];
  // Same admission as validate: a changing draft must fail (not skip) here, so
  // GitHub's "Re-run failed jobs" reruns every rehearsal in the new attempt.
  assert.equal(condition(admit),condition(validate));
  assert.match(admit,/run: node deploy\/release-candidate\/ci-candidate-gate.mjs start/);
  assert.match(rehearse,/^    needs: admit$/m);
  assert.equal(condition(rehearse),"${{ !cancelled() && needs.admit.result == 'success' }}");
  assert.match(rehearse,/^      fail-fast: false$/m);
  const matrix=rehearse.match(/^        predecessor: \[(.+)\]$/m)[1].split(', ');
  assert.deepEqual([...matrix].sort(),GROUPS.flat().map(entryId).sort());
  assert.match(rehearse,/ref: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
  assert.match(rehearse,/name: rehearsal-evidence-\$\{\{ github\.run_attempt \}\}-\$\{\{ matrix\.predecessor \}\}/);
  assert.match(rehearse,/if-no-files-found: error/);
  assert.doesNotMatch(rehearse,/continue-on-error|exclude:|include:/);
  assert.doesNotMatch(rehearse.slice(rehearse.indexOf('    steps:')),/^\s+if:/m);
  // A skipped or failed dependency must fail validate, never skip it.
  assert.match(condition(validate),/^\$\{\{ always\(\) && /);
  const order=['ci-candidate-gate.mjs start','REHEARSAL_RESULT: ${{ needs.rehearse.result }}','run: test "$REHEARSAL_RESULT" = success',
    'pattern: rehearsal-evidence-${{ github.run_attempt }}-*','ci-parallel-rehearsals.mjs collect','run: pnpm install --frozen-lockfile',
    'deploy/release-candidate/verify-evidence.mjs','ci-candidate-gate.mjs finish'].map(text=>validate.indexOf(text));
  assert.ok(order.every((at,index)=>at>0&&(index===0||at>order[index-1])),order.join());
});

test('every active pnpm pin matches package.json and is patched for GHSA-jg5c-8mvg-5wph', () => {
  const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const { packageManager, engines } = JSON.parse(read('package.json'));
  const pinned = packageManager.replace(/^pnpm@/, '');
  assert.equal(engines.pnpm, pinned);
  const [major, minor] = pinned.split('.').map(Number);
  assert.ok(major > 12 || (major === 12 && minor >= 10), 'pnpm must be at least 12.10.0');
  assert.ok(read('pnpm-lock.yaml').includes(`      pnpm:\n        specifier: ${pinned}\n        version: ${pinned}\n`));
  for (const name of readdirSync(new URL('../../.github/workflows/', import.meta.url))) {
    const setups = read('.github/workflows/' + name).split('uses: pnpm/action-setup@').slice(1);
    for (const setup of setups) {
      assert.equal(setup.match(/\n\s+version: (\S+)/)?.[1], pinned, name);
      // v6.1.1 bootstraps with patched pnpm 12.17.0; v6.1.0 used vulnerable 12.3.4.
      assert.ok(setup.startsWith('73e46992e05b19abd31f2f3c20e0e7370d762115'), name + ' must use the patched pnpm bootstrap');
    }
  }
  // Completed prototype operators stay bound to their historical toolchain.
  for (const path of ['deploy/release-candidate/ci-main-checks.mjs','deploy/release-candidate/ci-main-integration.mjs',
    'deploy/uat/prototype-freeze-preflight.mjs','deploy/uat/acc02-exact-synthetic-native-ci.sh',
    'deploy/uat/acc06-asset-period-native-ci.sh','deploy/uat/hr-period-exact-synthetic-native-ci.sh',
    'deploy/uat/xp-budget-migrated-native-ci.sh'])
    assert.ok(read(path).includes(pinned), path);
  // Any other executable mention of the vulnerable pin is a stale active pin.
  const historical = ['prototype-fm03-upgrade.mjs','prototype-material-artifacts-native.mjs','prototype-receiving-upgrade.mjs',
    'prototype-runtime-operator.mjs','prototype-subcontract-upgrade.mjs','prototype-transfer-continuation.mjs',
    'prototype-transfer-upgrade.mjs','prototype-uom-upgrade.mjs'].map(name => 'deploy/uat/' + name);
  const repository = fileURLToPath(new URL('../../', import.meta.url));
  const stale = ['deploy','.github','tools'].flatMap(root =>
    readdirSync(join(repository, root), { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && /\.(mjs|js|ts|sh|ya?ml|json)$/.test(entry.name) && !/\.test\.mjs$/.test(entry.name))
      .map(entry => relative(repository, join(entry.parentPath, entry.name))))
    .filter(path => read(path).includes('12.6.0'));
  assert.deepEqual(stale.sort(), historical);
});
