import { execFileSync } from 'node:child_process';
import { readFileSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REF = 'refs/heads/work-native-validation-r15-20261205';
export const REQUEST = 'deploy/uat/ci-disposable-request-r15.json';
export const HARNESS = Object.freeze(['.github/workflows/erp-disposable-pg-r15.yml', 'deploy/uat/ci-disposable-admission-r15.mjs', 'deploy/uat/ci-disposable-postgres-r15.sh', 'deploy/uat/ci-disposable-admission-r15.test.mjs']);
const present = path => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
export const STAGES = Object.freeze({
  equipment: Object.freeze({ owner: 'PB5', kind: 'pg', files: ['apps/api/src/equipment/equipment-asset-register.native.integration.spec.ts'] }),
  'role-ss13': Object.freeze({ owner: 'PB8', kind: 'pg', files: ['deploy/uat/role-r13-loss-native.mjs'] }),
  'role-ss02': Object.freeze({ owner: 'PB8', kind: 'pg', files: ['deploy/uat/role-r15-material-code-native.mjs'] }),
  'browser-payment': Object.freeze({ owner: 'PB1', kind: 'browser', files: ['deploy/uat/payment-r15-create-browser.mjs', 'deploy/uat/payment-r15-create-browser-fixture.tsx'] }),
  'browser-close': Object.freeze({ owner: 'PB1', kind: 'browser', files: ['deploy/uat/acc08-close-browser-r12.mjs'] }),
  'browser-hr06': Object.freeze({ owner: 'PB11', kind: 'browser', files: ['deploy/uat/hr06-r15-site-source-browser.mjs', 'deploy/uat/hr06-r15-site-source-browser-fixture.tsx'] }),
  'role-ss14': Object.freeze({ owner: 'PB8', kind: 'pg', files: ['deploy/uat/role-r14-minimum-native.mjs'] }),
  'data-cutover': Object.freeze({ owner: 'PB2', kind: 'pg', files: ['deploy/uat/data-onboarding-complete-native-r14.test.mjs', 'deploy/uat/data-onboarding-cutover-command-r15.mjs'] }),
  'hr-period': Object.freeze({ owner: 'PB4', kind: 'pg', files: ['apps/api/src/hr/hr-payroll-period-native-r15.test.mjs'] }),
  accounting: Object.freeze({ owner: 'PB6', kind: 'pg', files: ['deploy/uat/acc-expansion-r15-native.mjs'] }),
  'launch-browser': Object.freeze({ owner: 'PB12', kind: 'pg', files: ['deploy/uat/launch-r15-browser-native.mjs'] }),
  'xp-signed-check': Object.freeze({ owner: 'PB3', kind: 'xp', files: ['deploy/uat/xp-disposable-positive-native.sh', 'apps/api/src/inventory/xp-disposable-positive.integration.spec.ts'] }),
  'data-onboarding': Object.freeze({ owner: 'PB2', kind: 'pg', files: ['deploy/uat/data-onboarding-complete-native-r14.test.mjs'] }),
  'billing-callsite': Object.freeze({ owner: 'PB10/Coordinator', kind: 'pg', files: ['deploy/uat/acc03-billing-r15-callsite-native.test.mjs'] }),
  receipt: Object.freeze({ owner: 'Coordinator', kind: 'pg', files: ['deploy/uat/acc03-billing-issuance-native.test.mjs'] }),
  health: Object.freeze({ owner: 'PB7', kind: 'pg', files: ['deploy/infra/r15-stamped-health-native.mjs'] }),
  'component-receiving': Object.freeze({ owner: 'PB3', kind: 'component', files: ['apps/api/src/inventory/xp-root-capture-readback.test.mjs', 'apps/api/src/inventory/xp-root-capture.spec.ts'] }),
  'component-equipment': Object.freeze({ owner: 'PB5', kind: 'component', files: ['apps/api/src/equipment/equipment-custody-authority.spec.ts'] }),
  'component-hr-source': Object.freeze({ owner: 'PB11', kind: 'component', files: ['apps/web/src/hr/hr06-site-source-policy.test.mjs'] }),
  'component-health': Object.freeze({ owner: 'PB7', kind: 'component', files: ['deploy/infra/r15-stamped-health-native.test.mjs'] }),
  'component-cutover': Object.freeze({ owner: 'PB2', kind: 'component', files: ['deploy/uat/data-onboarding-cutover-command-r15.test.mjs'] }),
  'component-launch': Object.freeze({ owner: 'PB12', kind: 'component', files: ['deploy/uat/launch-r15-browser-native.test.mjs'] }),
  'component-monitor': Object.freeze({ owner: 'PB7', kind: 'component', files: ['deploy/monitoring/local-health-probe.test.mjs'] }),
  'component-data': Object.freeze({ owner: 'PB2', kind: 'component', files: ['deploy/uat/data-onboarding-complete-readback-r14.test.mjs'] }),
});
const sha = /^[0-9a-f]{40}$/;
const hold = code => { throw new Error(`ERP_PG_CI_${code}_HOLD`); };

export function admit(root, env = process.env) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted' || env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF !== REF || env.GITHUB_RUN_ATTEMPT !== '1') hold('RUNNER');
  if (Object.keys(env).some(k => /^(PG|POSTGRES_|DATABASE_|DIRECT_URL$|XP_|DATA_INTAKE_|ACC03_|ACC_EXPANSION_|HR_PAYROLL_|LAUNCH_R15_|ROLE_UAT_|ERP_HEALTH_|M4_NON_PRODUCTION_CONFIRMED$|DOCKER_HOST$|DOCKER_CONTEXT$|CONTAINER_HOST$|CONTAINER_CONNECTION$|PODMAN_CONNECTIONS_CONF$|CONTAINERS_CONF$|CONTAINERS_CONF_OVERRIDE$|NODE_OPTIONS$|NODE_PATH$|PRISMA_|ERP_PG_EXPECTED_|STORAGE_ROOT$|DOCUMENT_UPLOAD_TEMP_ROOT$|BASH_ENV$|ENV$)/.test(k)) || env.NODE_ENV === 'production') hold('AMBIENT');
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
