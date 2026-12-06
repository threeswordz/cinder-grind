// CI-only short-main runtime role. No production or retained database access.
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';

const ownerUrl='postgresql://construction_erp:construction_erp_dev_only@localhost:5432/construction_erp?schema=public';
const role='erp_ci_startup_runtime';

export function assertShortMainTarget(env){
  if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_REPOSITORY!=='threeswordz/cinder-grind'||
     env.GITHUB_EVENT_NAME!=='push'||env.GITHUB_REF!=='refs/heads/main'||
     env.DATABASE_URL!==ownerUrl||! /^[a-f0-9]{64}$/.test(env.POSTGRES_SERVICE_ID??'')||
     env.XP_MIGRATION_DATABASE_URL!==undefined)
    throw Error('SHORT_MAIN_DISPOSABLE_RUNTIME_TARGET_REQUIRED');
}

export function prepareShortMainRuntime(env=process.env){
  assertShortMainTarget(env);
  const password=randomBytes(32).toString('hex');
  console.log('::add-mask::'+password);
  const runtimeUrl=ownerUrl.replace('construction_erp:construction_erp_dev_only',role+':'+password);
  console.log('::add-mask::'+runtimeUrl);
  const grants=readFileSync(new URL('./ci-held-runtime-grants.sql',import.meta.url),'utf8');
  const sql="CREATE ROLE "+role+" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '"+password+"';\n"+grants;
  // One fresh, job-owned disposable service; no broad grants and no fallback to owner.
  try{
    execFileSync('docker',['exec','-i',env.POSTGRES_SERVICE_ID,'psql','-Xq','-v','ON_ERROR_STOP=1','-U','construction_erp','-d','construction_erp'],{input:sql,stdio:['pipe','ignore','ignore']});
  }catch{throw Error('SHORT_MAIN_RESTRICTED_RUNTIME_PROVISION_FAILED');}
  return runtimeUrl;
}
