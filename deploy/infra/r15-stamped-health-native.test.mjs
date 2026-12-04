import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {admitHealthFixture,assertHealthCandidate} from './r15-stamped-health-native.mjs';
const id='a'.repeat(32),db='erp_health_r15_'+id,commit='b'.repeat(40),tree='c'.repeat(40),password='d'.repeat(48);
const env={NODE_ENV:'test',ERP_HEALTH_NATIVE_CONFIRMED:'YES',GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',GITHUB_EVENT_NAME:'push',GITHUB_REF:'refs/heads/work-native-validation-r15-20261205',GITHUB_RUN_ATTEMPT:'1',ERP_PG_EXPECTED_ID:id,ERP_PG_EXPECTED_DB:db,ERP_HEALTH_CANDIDATE_COMMIT:commit,ERP_HEALTH_CANDIDATE_TREE:tree,DATABASE_URL:'postgresql://erp_ci:'+password+'@127.0.0.1:55432/'+db+'?schema=public'};
// Pure admission tests only. Never invoke the native path using fixture claims.
test('exact runner and pins yield only non-secret fixture identity',()=>{assert.deepEqual(admitHealthFixture(env),{identity:id,db,commit,tree});});
test('wrong runner, branch, attempt, or production mode fails closed',()=>{for(const [key,value] of [['NODE_ENV','production'],['ERP_HEALTH_NATIVE_CONFIRMED','NO'],['GITHUB_ACTIONS','false'],['RUNNER_ENVIRONMENT','self-hosted'],['GITHUB_EVENT_NAME','workflow_dispatch'],['GITHUB_REF','refs/heads/main'],['GITHUB_RUN_ATTEMPT','2']])assert.throws(()=>admitHealthFixture({...env,[key]:value}),/ERP_R15_HEALTH_RUNNER_HOLD/);});
test('ambient DB and shell configuration rejected even when empty',()=>{for(const key of ['PGHOST','PGPASSWORD','PGSERVICE','POSTGRES_DB','DIRECT_URL','XP_MIGRATION_DATABASE_URL','DATABASE_HOST','BASH_ENV','ENV'])assert.throws(()=>admitHealthFixture({...env,[key]:''}),/ERP_R15_HEALTH_AMBIENT_HOLD/);});
test('malformed or wrong database/source pin cannot admit native connection',()=>{for(const patch of [{ERP_PG_EXPECTED_ID:'x'.repeat(32)},{ERP_PG_EXPECTED_DB:'retained'},{ERP_HEALTH_CANDIDATE_COMMIT:'0'.repeat(39)},{ERP_HEALTH_CANDIDATE_TREE:'C'.repeat(40)},{ERP_HEALTH_CANDIDATE_TREE:tree+'\n'}])assert.throws(()=>admitHealthFixture({...env,...patch}),/ERP_R15_HEALTH_PIN_HOLD/);});
test('reject foreign, aliased, wrong-role, wrong-port, mismatched marker and noncanonical URL',()=>{for(const url of [env.DATABASE_URL.replace('127.0.0.1','localhost'),env.DATABASE_URL.replace('127.0.0.1','192.0.2.1'),env.DATABASE_URL.replace('erp_ci:','postgres:'),env.DATABASE_URL.replace('55432','5432'),env.DATABASE_URL.replace(db,'erp_health_r15_'+'e'.repeat(32)),env.DATABASE_URL+'&sslmode=disable',env.DATABASE_URL+'#x',env.DATABASE_URL.replace('?schema=public',''),env.DATABASE_URL+'\n',env.DATABASE_URL.replace(password,'short')])assert.throws(()=>admitHealthFixture({...env,DATABASE_URL:url}),/ERP_R15_HEALTH_URL_HOLD/);});
test('real Git exact checkout admission denies dirty, wrong pin, ignored dotenv and dangling dotenv symlink',()=>{
 const root=mkdtempSync(join(realpathSync(tmpdir()),'erp-r15-guard-'));
 try{
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{PATH:process.env.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}}).trim();
  mkdirSync(join(root,'apps/api'),{recursive:true});writeFileSync(join(root,'.gitignore'),'.env*\n');writeFileSync(join(root,'apps/api/source.ts'),'source');git('init','-q','--object-format=sha1');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false','commit','-qm','fixture');
  const pin={commit:git('rev-parse','HEAD'),tree:git('rev-parse','HEAD^{tree}')};assert.doesNotThrow(()=>assertHealthCandidate(root,pin));
  assert.throws(()=>assertHealthCandidate(root,{...pin,tree}),/ERP_R15_HEALTH_CANDIDATE_HOLD/);
  writeFileSync(join(root,'apps/api/source.ts'),'dirty');assert.throws(()=>assertHealthCandidate(root,pin),/ERP_R15_HEALTH_CANDIDATE_HOLD/);git('checkout','--','apps/api/source.ts');
  writeFileSync(join(root,'apps/api/.env'),'not a real secret');assert.throws(()=>assertHealthCandidate(root,pin),/ERP_R15_HEALTH_ENV_FILE_HOLD/);rmSync(join(root,'apps/api/.env'));
  symlinkSync(join(root,'missing'),join(root,'.env.local'));assert.throws(()=>assertHealthCandidate(root,pin),/ERP_R15_HEALTH_ENV_FILE_HOLD/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('actual CLI without authorized environment stops before dependencies or connection, no success marker',()=>{
 const child=spawnSync(process.execPath,[fileURLToPath(new URL('./r15-stamped-health-native.mjs',import.meta.url))],{env:{PATH:process.env.PATH,NODE_ENV:'test',DATABASE_URL:'PRIVATE_MARKER'},encoding:'utf8',timeout:5000});assert.equal(child.status,1);assert.match(child.stderr,/^ERP_R15_HEALTH_RUNNER_HOLD\s*$/);assert.doesNotMatch(child.stdout+child.stderr,/PRIVATE_MARKER|ERP_R15_STAMPED_HEALTH_NATIVE_PASS/);
});
