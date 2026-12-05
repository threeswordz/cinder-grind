import { execFileSync } from 'node:child_process';
import { readFileSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REF = 'refs/heads/work-native-validation-r16-affected-20261205';
export const REQUEST = 'deploy/uat/ci-disposable-request-r16-affected.json';
export const HARNESS = Object.freeze(['.github/workflows/erp-disposable-pg-r16-affected.yml', 'deploy/uat/ci-disposable-admission-r16-affected.mjs', 'deploy/uat/ci-disposable-postgres-r16-affected.sh', 'deploy/uat/ci-disposable-admission-r16-affected.test.mjs']);
const present = path => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
export const STAGES = Object.freeze({
  "components": Object.freeze({"owner":"PB1/PB2/PB5/PB6/PB7/PB10","kind":"component","files":["apps/web/src/finance/payment-recovery-read-r16.test.mjs","deploy/uat/data-owned-receipt-recovery-r16.test.mjs","deploy/uat/data-owned-receipt-readback-r8.test.mjs","apps/api/src/equipment/equipment-custody-authority.spec.ts","deploy/uat/acc-expansion-r13-source-audit.test.cjs","deploy/uat/acc-expansion-r13-audited-service.test.mjs","deploy/uat/acc-expansion-r14-approval-action-service.test.mjs","deploy/infra/r14-restore-clock.test.mjs","apps/api/src/finance/client-billing-receivable-contract.test.mjs"]}),
  "equipment": Object.freeze({"owner":"PB5","kind":"pg","files":["apps/api/src/equipment/equipment-asset-register.native.integration.spec.ts"]}),
  "data-cutover": Object.freeze({"owner":"PB2","kind":"pg","files":["deploy/uat/data-onboarding-complete-native-r14.test.mjs","deploy/uat/data-owned-receipt-journal.mjs"]}),
  "accounting": Object.freeze({"owner":"PB6","kind":"pg","files":["deploy/uat/acc-expansion-r15-native.mjs"]}),
  "role-pm09": Object.freeze({"owner":"PB8","kind":"pg","files":["deploy/uat/role-r16-urgent-documents-native.mjs"]}),
  "billing-consumer": Object.freeze({"owner":"PB10/Coordinator","kind":"pg","files":["deploy/uat/acc03-billing-r15-callsite-native.test.mjs"]}),
  "browser-payment": Object.freeze({"owner":"PB1","kind":"browser","files":["deploy/uat/payment-r15-create-browser.mjs","deploy/uat/payment-r15-create-browser-fixture.tsx","apps/web/src/finance/PaymentFinanceWorkspace.tsx"]}),
  "browser-hr06": Object.freeze({"owner":"PB11","kind":"browser","files":["deploy/uat/hr06-r16-office-source-browser.mjs","deploy/uat/hr06-r16-office-source-browser-fixture.tsx"]}),
});
const sha = /^[0-9a-f]{40}$/;
const hold = code => { throw new Error(`ERP_PG_CI_${code}_HOLD`); };

export function admit(root, env = process.env) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted' || env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF !== REF || env.GITHUB_RUN_ATTEMPT !== '1') hold('RUNNER');
  if (Object.keys(env).some(k => /^(PG|POSTGRES_|DATABASE_|DIRECT_URL$|XP_|DATA_INTAKE_|ACC03_|ACC_EXPANSION_|HR_PAYROLL_|LAUNCH_R15_|ROLE_UAT_|ERP_HEALTH_|M4_NON_PRODUCTION_CONFIRMED$|DOCKER_|CONTAINER_|CONTAINERS_|PODMAN_|REGISTRY_AUTH_FILE$|BASH_FUNC_|NODE_OPTIONS$|NODE_PATH$|PRISMA_|ERP_PG_EXPECTED_|STORAGE_ROOT$|DOCUMENT_UPLOAD_TEMP_ROOT$|BASH_ENV$|ENV$)/.test(k)) || env.NODE_ENV === 'production') hold('AMBIENT');
  for (const dir of ['', 'apps/api', 'apps/web']) {
    for (const name of ['.env', '.env.local', '.env.test', '.env.test.local', '.env.production', '.env.production.local', '.env.development', '.env.development.local']) {
      if (present(resolve(root, dir, name))) hold('ENV_FILE');
    }
  }
  if (!sha.test(env.GITHUB_SHA ?? '') || git('rev-parse', 'HEAD') !== env.GITHUB_SHA) hold('SHA');
  if (git('status', '--porcelain', '--untracked-files=normal') !== '') hold('DIRTY');
  const parents = git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ');
  if (parents.length !== 2) hold('PARENT');
  const parent = parents[1];
  if (![ `A\t${REQUEST}`, `M\t${REQUEST}` ].includes(git('diff', '--name-status', '--no-renames', parent, 'HEAD'))) hold('TRANSPORT');
  const entry = git('ls-tree', 'HEAD', '--', REQUEST);
  if (!/^100644 blob [0-9a-f]{40}\t/.test(entry)) hold('REQUEST_MODE');
  let request;
  try {
    const raw = readFileSync(resolve(root, REQUEST), 'utf8');
    if (raw.length > 1024) hold('REQUEST_SIZE');
    request = JSON.parse(raw);
    // Canonical serialization rejects duplicate keys, extra whitespace and ambiguous forms.
    if (raw !== JSON.stringify(request) + '\n') hold('REQUEST_FORMAT');
  } catch { hold('REQUEST_FORMAT'); }
  if (!request || Object.getPrototypeOf(request) !== Object.prototype || Object.keys(request).join(',') !== 'candidate,tree,stages' || !sha.test(request.candidate ?? '') || !sha.test(request.tree ?? '') || !Array.isArray(request.stages) || request.stages.length < 1 || request.stages.length > 8 || new Set(request.stages).size !== request.stages.length || request.stages.some(stage => typeof stage !== 'string' || !Object.hasOwn(STAGES, stage))) hold('REQUEST');
  return { ...request, owners: request.stages.map(stage => STAGES[stage].owner), transport: env.GITHUB_SHA };
}

export function verifyCandidate(transportRoot, candidateRoot, request) {
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (git(candidateRoot, 'rev-parse', 'HEAD') !== request.candidate || git(candidateRoot, 'rev-parse', 'HEAD^{tree}') !== request.tree || git(candidateRoot, 'status', '--porcelain', '--untracked-files=normal') !== '' || present(resolve(candidateRoot, REQUEST))) hold('CANDIDATE');
  for (const path of HARNESS) {
    const entry = git(transportRoot, 'ls-tree', 'HEAD', '--', path);
    if (!entry.startsWith('100644 blob ') || entry !== git(candidateRoot, 'ls-tree', 'HEAD', '--', path)) hold('HARNESS');
  }
  for (const stage of request.stages) {
    for (const path of STAGES[stage].files) {
      const entry = git(candidateRoot, 'ls-tree', 'HEAD', '--', path);
      if (!/^100(?:644|755) blob [0-9a-f]{40}\t/.test(entry)) hold('FIXTURE');
    }
  }
  for (const dir of ['', 'apps/api', 'apps/web']) {
    for (const name of ['.env', '.env.local', '.env.test', '.env.test.local', '.env.production', '.env.production.local', '.env.development', '.env.development.local']) {
      if (present(resolve(candidateRoot, dir, name))) hold('ENV_FILE');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = admit(process.cwd());
    if (process.argv[2] === 'candidate' && process.argv.length === 3) console.log(result.candidate);
    else if (process.argv[2] === 'stages' && process.argv.length === 4) { verifyCandidate(process.cwd(), resolve(process.argv[3]), result); console.log(result.stages.join('\n')); }
    else if (process.argv[2] === 'kind' && process.argv.length === 5) { verifyCandidate(process.cwd(), resolve(process.argv[3]), result); if (!result.stages.includes(process.argv[4])) hold('STAGE'); console.log(STAGES[process.argv[4]].kind); }
    else if (process.argv[2] === 'verify' && process.argv.length === 4) { verifyCandidate(process.cwd(), resolve(process.argv[3]), result); console.log(JSON.stringify({ ...result, fullSuiteExecuted: false, releaseAdmission: false })); }
    else if (process.argv.length === 2) console.log(JSON.stringify({ ...result, fullSuiteExecuted: false, releaseAdmission: false }));
    else hold('ARGUMENT');
  } catch (error) {
    console.error(/^ERP_PG_CI_[A-Z_]+_HOLD$/.test(error.message) ? error.message : 'ERP_PG_CI_ADMISSION_HOLD');
    process.exitCode = 1;
  }
}
