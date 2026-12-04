import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {admitTarget,assertDbIdentity} from './launch-r15-browser-native.mjs';
const pins=['a'.repeat(40),'b'.repeat(40)],id='c'.repeat(32),db='launch_r15_'+id;
const env={GITHUB_ACTIONS:'true',RUNNER_ENVIRONMENT:'github-hosted',NODE_ENV:'test',LAUNCH_R15_NATIVE_CONFIRMED:'YES',ERP_PG_EXPECTED_ID:id,ERP_PG_EXPECTED_DB:db,DATABASE_URL:'postgresql://erp_ci:'+'d'.repeat(48)+'@127.0.0.1:55432/'+db+'?schema=public'};
const admit=(e=env,args=pins,platform='linux',node='24.21.0')=>admitTarget(args,e,platform,node);
test('exact disposable target parameters are admitted for further actual DB/source checks',()=>{
 assert.deepEqual(admit(),{candidateSha:pins[0],treeSha:pins[1],id,db});
});
test('missing pins, local/self-hosted runner, wrong Node and production environment fail closed',()=>{
 for(const patch of [{GITHUB_ACTIONS:'false'},{RUNNER_ENVIRONMENT:'self-hosted'},{NODE_ENV:'production'},{LAUNCH_R15_NATIVE_CONFIRMED:undefined}])assert.throws(()=>admit({...env,...patch}),/HOSTED_DISPOSABLE_ONLY/);
 assert.throws(()=>admit(env,['a']),/EXACT_PINS_REQUIRED/);assert.throws(()=>admit(env,pins,'darwin'),/HOSTED_DISPOSABLE_ONLY/);assert.throws(()=>admit(env,pins,'linux','22.16.0'),/HOSTED_DISPOSABLE_ONLY/);
});
test('foreign/retained DB, host, port, credential shape, query or ambient signer overrides fail closed',()=>{
 assert.throws(()=>admit({...env,ERP_PG_EXPECTED_DB:'retained'}),/OWNED_DB_NAME/);
 for(const url of [env.DATABASE_URL.replace(db,'retained'),env.DATABASE_URL.replace('127.0.0.1','localhost'),env.DATABASE_URL.replace('55432','5432'),env.DATABASE_URL.replace('erp_ci','postgres'),env.DATABASE_URL+'&sslmode=disable'])assert.throws(()=>admit({...env,DATABASE_URL:url}),/OWNED_DB_URL/);
 for(const k of ['XP_CHECK_SIGNER','XP_MIGRATION_DATABASE_URL','DIRECT_URL','NODE_OPTIONS','PGHOST','PRISMA_CLIENT_ENGINE_TYPE'])assert.throws(()=>admit({...env,[k]:'ignored'}),/AMBIENT_OVERRIDE/);
});
test('the native DB identity gate requires one exact PG17.11 marker, role and loopback endpoint',()=>{
 const t=admit(),row={db,role:'erp_ci',identity:id,version:'170011',address:'127.0.0.1',port:55432};assert.doesNotThrow(()=>assertDbIdentity([row],t));
 for(const patch of [{db:'retained'},{role:'postgres'},{identity:'other'},{version:'170010'},{address:'::1'},{port:5432}])assert.throws(()=>assertDbIdentity([{...row,...patch}],t),/PG_IDENTITY/);
 for(const rows of [[],[row,row],null])assert.throws(()=>assertDbIdentity(rows,t),/PG_IDENTITY/);
});
test('actual CLI on unapproved environment denies before app/PG loading and prints no credentials',()=>{
 const secret='DO_NOT_PRINT_THIS';const run=spawnSync(process.execPath,[fileURLToPath(new URL('./launch-r15-browser-native.mjs',import.meta.url)),...pins],{env:{PATH:process.env.PATH,DATABASE_URL:secret},encoding:'utf8'});
 assert.equal(run.status,1);assert.equal(run.stdout,'');const output=JSON.parse(run.stderr);assert.equal(output.code,'LAUNCH_R15_HOSTED_DISPOSABLE_ONLY');assert.equal(output.releaseAdmission,false);assert.ok(!run.stderr.includes(secret));
});
