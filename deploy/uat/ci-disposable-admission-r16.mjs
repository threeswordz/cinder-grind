import { execFileSync } from 'node:child_process';
import { readFileSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REF = 'refs/heads/work-native-validation-r16-history-diagnostic-20261205';
export const REQUEST = 'deploy/uat/ci-disposable-request-r16.json';
export const HARNESS = Object.freeze(['.github/workflows/erp-disposable-pg-r16.yml', 'deploy/uat/ci-disposable-admission-r16.mjs', 'deploy/uat/ci-disposable-xp-r16.sh', 'deploy/uat/ci-disposable-admission-r16.test.mjs']);
export const FIXTURES = Object.freeze(['deploy/uat/xp-disposable-positive-native.sh', 'apps/api/src/inventory/xp-disposable-positive.integration.spec.ts']);
const sha = /^[0-9a-f]{40}$/;
const hold = code => { throw Error('ERP_R16_XP_'+code+'_HOLD'); };
const git = (root,...args) => execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
const present = path => lstatSync(path,{throwIfNoEntry:false}) !== undefined;
function clean(root) {
  if(git(root,'status','--porcelain','--untracked-files=normal')) hold('DIRTY');
  for(const dir of ['','apps/api','apps/web']) for(const name of ['.env','.env.local','.env.test','.env.test.local','.env.production','.env.production.local','.env.development','.env.development.local']) {
    if(present(resolve(root,dir,name))) hold('ENV_FILE');
  }
}
export function admit(root,env=process.env) {
  if(env.GITHUB_ACTIONS!=='true'||env.RUNNER_ENVIRONMENT!=='github-hosted'||env.GITHUB_EVENT_NAME!=='push'||env.GITHUB_REF!==REF||env.GITHUB_RUN_ATTEMPT!=='1') hold('RUNNER');
  if(Object.keys(env).some(k=>/^(PG|POSTGRES_|DATABASE_|DIRECT_URL$|XP_|DATA_INTAKE_|ACC03_|ACC_EXPANSION_|HR_PAYROLL_|LAUNCH_R15_|ROLE_UAT_|ERP_HEALTH_|M4_NON_PRODUCTION_CONFIRMED$|DOCKER_|CONTAINER_|CONTAINERS_|PODMAN_|REGISTRY_AUTH_FILE$|NODE_OPTIONS$|NODE_PATH$|PRISMA_|ERP_PG_EXPECTED_|STORAGE_ROOT$|DOCUMENT_UPLOAD_TEMP_ROOT$|BASH_FUNC_|BASH_ENV$|ENV$)/.test(k))||env.NODE_ENV==='production') hold('AMBIENT');
  clean(root);
  if(!sha.test(env.GITHUB_SHA??'')||git(root,'rev-parse','HEAD')!==env.GITHUB_SHA) hold('SHA');
  const parents=git(root,'rev-list','--parents','-n','1','HEAD').split(' ');
  if(parents.length!==2) hold('PARENT');
  if(!['A\t'+REQUEST,'M\t'+REQUEST].includes(git(root,'diff','--name-status','--no-renames',parents[1],'HEAD'))) hold('TRANSPORT');
  if(!/^100644 blob [0-9a-f]{40}\t/.test(git(root,'ls-tree','HEAD','--',REQUEST))) hold('REQUEST_MODE');
  let request;
  try { const raw=readFileSync(resolve(root,REQUEST),'utf8'); if(raw.length>512) hold('REQUEST_FORMAT'); request=JSON.parse(raw); if(raw!==JSON.stringify(request)+'\n') hold('REQUEST_FORMAT'); } catch { hold('REQUEST_FORMAT'); }
  if(!request||Object.getPrototypeOf(request)!==Object.prototype||Object.keys(request).join(',')!=='candidate,tree,stages'||!sha.test(request.candidate??'')||!sha.test(request.tree??'')||!Array.isArray(request.stages)||request.stages.length!==1||!['xp-signed-check','xp-billing-history'].includes(request.stages[0])) hold('REQUEST');
  return {...request,transport:env.GITHUB_SHA};
}
export function verifyCandidate(transport,candidate,request) {
  clean(candidate);
  if(git(candidate,'rev-parse','HEAD')!==request.candidate||git(candidate,'rev-parse','HEAD^{tree}')!==request.tree||present(resolve(candidate,REQUEST))) hold('CANDIDATE');
  for(const path of HARNESS) { const entry=git(transport,'ls-tree','HEAD','--',path); if(!/^100644 blob [0-9a-f]{40}\t/.test(entry)||entry!==git(candidate,'ls-tree','HEAD','--',path)) hold('HARNESS'); }
  const selectedFixtures=request.stages[0]==='xp-billing-history'?['deploy/release-candidate/xp-billing-historical-native.mjs','deploy/release-candidate/xp-billing-historical.mjs']:FIXTURES;
  for(const path of selectedFixtures) if(!/^100(?:644|755) blob [0-9a-f]{40}\t/.test(git(candidate,'ls-tree','HEAD','--',path))) hold('FIXTURE');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const r=admit(process.cwd());
    if(process.argv[2]==='candidate'&&process.argv.length===3) console.log(r.candidate);
    else if(process.argv[2]==='stage'&&process.argv.length===3) console.log(r.stages[0]);
    else if(process.argv[2]==='verify'&&process.argv.length===4) { verifyCandidate(process.cwd(),resolve(process.argv[3]),r); console.log(JSON.stringify({...r,fullSuiteExecuted:false,releaseAdmission:false})); }
    else hold('ARGUMENT');
  } catch(error) { console.error(/^ERP_R16_XP_[A-Z_]+_HOLD$/.test(error.message)?error.message:'ERP_R16_XP_ADMISSION_HOLD');process.exitCode=1; }
}
