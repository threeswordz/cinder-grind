import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REF = 'refs/heads/work-native-validation-r14-20261204';
export const REQUEST = 'deploy/uat/ci-disposable-request-r14.json';
export const HARNESS = Object.freeze(['.github/workflows/erp-disposable-pg-r14.yml', 'deploy/uat/ci-disposable-admission-r14.mjs', 'deploy/uat/ci-disposable-postgres-r14.sh', 'deploy/uat/ci-disposable-admission-r14.test.mjs']);
export const STAGES = Object.freeze({ equipment: 'PB5', role: 'PB8', receipt: 'Coordinator' });
const sha = /^[0-9a-f]{40}$/;
const hold = code => { throw new Error(`ERP_PG_CI_${code}_HOLD`); };

export function admit(root, env = process.env) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (env.GITHUB_ACTIONS !== 'true' || env.RUNNER_ENVIRONMENT !== 'github-hosted' || env.GITHUB_EVENT_NAME !== 'push' || env.GITHUB_REF !== REF || env.GITHUB_RUN_ATTEMPT !== '1') hold('RUNNER');
  if (Object.keys(env).some(k => /^(PG|POSTGRES_|DATABASE_|DIRECT_URL$|XP_MIGRATION_DATABASE_URL$|ACC03_FIXTURE_|ROLE_UAT_FIXTURE_|ERP_PG_EXPECTED_|STORAGE_ROOT$|DOCUMENT_UPLOAD_TEMP_ROOT$|BASH_ENV$|ENV$)/.test(k)) || env.NODE_ENV === 'production') hold('AMBIENT');
  for (const dir of ['', 'apps/api', 'apps/web']) {
    for (const name of ['.env', '.env.local', '.env.test', '.env.test.local', '.env.production', '.env.production.local', '.env.development', '.env.development.local']) {
      if (existsSync(resolve(root, dir, name))) hold('ENV_FILE');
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
    if (raw.length > 512) hold('REQUEST_SIZE');
    request = JSON.parse(raw);
    // Canonical serialization rejects duplicate keys, extra whitespace and ambiguous forms.
    if (raw !== JSON.stringify(request) + '\n') hold('REQUEST_FORMAT');
  } catch { hold('REQUEST_FORMAT'); }
  if (!request || Object.getPrototypeOf(request) !== Object.prototype || Object.keys(request).join(',') !== 'candidate,tree,stage' || !sha.test(request.candidate ?? '') || !sha.test(request.tree ?? '') || typeof request.stage !== 'string' || !Object.hasOwn(STAGES, request.stage)) hold('REQUEST');
  return { ...request, owner: STAGES[request.stage], transport: env.GITHUB_SHA };
}

export function verifyCandidate(transportRoot, candidateRoot, request) {
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  if (git(candidateRoot, 'rev-parse', 'HEAD') !== request.candidate || git(candidateRoot, 'rev-parse', 'HEAD^{tree}') !== request.tree || git(candidateRoot, 'status', '--porcelain', '--untracked-files=normal') !== '' || existsSync(resolve(candidateRoot, REQUEST))) hold('CANDIDATE');
  for (const path of HARNESS) {
    const entry = git(transportRoot, 'ls-tree', 'HEAD', '--', path);
    if (!entry.startsWith('100644 blob ') || entry !== git(candidateRoot, 'ls-tree', 'HEAD', '--', path)) hold('HARNESS');
  }
  for (const dir of ['', 'apps/api', 'apps/web']) {
    for (const name of ['.env', '.env.local', '.env.test', '.env.test.local', '.env.production', '.env.production.local', '.env.development', '.env.development.local']) {
      if (existsSync(resolve(candidateRoot, dir, name))) hold('ENV_FILE');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = admit(process.cwd());
    if (process.argv[2] === 'candidate' && process.argv.length === 3) console.log(result.candidate);
    else if (process.argv[2] === 'stage' && process.argv.length === 4) { verifyCandidate(process.cwd(), resolve(process.argv[3]), result); console.log(result.stage); }
    else if (process.argv[2] === 'verify' && process.argv.length === 4) { verifyCandidate(process.cwd(), resolve(process.argv[3]), result); console.log(JSON.stringify({ ...result, fullSuiteExecuted: false, releaseAdmission: false })); }
    else if (process.argv.length === 2) console.log(JSON.stringify({ ...result, fullSuiteExecuted: false, releaseAdmission: false }));
    else hold('ARGUMENT');
  } catch (error) {
    console.error(/^ERP_PG_CI_[A-Z_]+_HOLD$/.test(error.message) ? error.message : 'ERP_PG_CI_ADMISSION_HOLD');
    process.exitCode = 1;
  }
}
