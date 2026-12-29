// #590 F9: exact current-main synthetic database upgrade and independent backup restore.
// Only a newly created, label-bound GitHub-hosted CI container is used.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdtempSync,mkdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {businessMigrationPins,businessTables,verifyBusinessHistoricalIncrement} from './business-functions-release-contract.mjs';
import {projectAccessMigrationPins,verifyProjectAccessHistoricalIncrement} from './project-access-release-contract.mjs';
import {siteChangeMigrationPins,verifySiteChangeHistoricalIncrement} from './site-change-release-contract.mjs';

export const predecessor='b583e8afac898f1d80fb324a4871f98d68bfa154';
const migrationPins={...businessMigrationPins,...projectAccessMigrationPins,...siteChangeMigrationPins};
const migrationPath=name=>'apps/api/prisma/migrations/'+name+'/migration.sql';
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const safeName=name=>{assert.match(name,/^[a-z_][a-z_0-9]*$/);return '"'+name+'"';};
export const requiredOperations=[
 ['login_rate_limit_buckets','SELECT'],['login_rate_limit_buckets','INSERT'],
 ['login_rate_limit_buckets','UPDATE'],['login_rate_limit_buckets','DELETE'],
 ...['hr_departures','ledger_entries','payment_cheques','payment_plan_instalments','payment_plans','supplier_advance_events','supplier_advances'].map(name=>[name,'SELECT']),
];

export function assertMigrationDelta(lines,blob){
 assert.deepEqual([...lines].sort(),Object.keys(migrationPins).map(name=>'A\t'+migrationPath(name)).sort());
 for(const [name,expected] of Object.entries(migrationPins))assert.equal(blob(migrationPath(name)),expected,name);
}
export function assertPreserved(before,after,newTables=businessTables){
 const expected=Object.keys(before).concat(newTables.map(name=>'public.'+name)).sort();
 assert.deepEqual(Object.keys(after).sort(),expected,'Table inventory drift');
 for(const [name,row] of Object.entries(before))assert.deepEqual(after[name],row,'Historical rows changed: '+name);
 const empty={count:'0',digest:sha256('')};
 for(const name of newTables)assert.deepEqual(after['public.'+name],empty,'Unexpected new business data: '+name);
}
export function normalizeSchema(text){
 // pg_dump emits random psql restriction tokens. All other bytes are retained.
 return text.replace(/^\\(?:un)?restrict [A-Za-z0-9]+\r?\n/gm,'');
}
export function assertCiTarget(env){
 assert.equal(env.GITHUB_ACTIONS,'true');
 assert.equal(env.RUNNER_ENVIRONMENT,'github-hosted');
 assert.equal(env.GITHUB_REPOSITORY,'threeswordz/cinder-grind');
 assert.match(env.RELEASE_COMMIT??'',/^[a-f0-9]{40}$/);
 assert.equal(env.XP_MIGRATION_DATABASE_URL,undefined);
 assert.ok(!Object.keys(env).some(k=>/^(DOCKER_HOST|DOCKER_CONTEXT|DOCKER_TLS_VERIFY|DOCKER_CERT_PATH|CONTAINER_HOST|PGHOST|PGSERVICE|PGPASSWORD)$/.test(k)));
}

async function run(){
 assertCiTarget(process.env);
 const git=(...args)=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
 const root=git('rev-parse','--show-toplevel'),head=git('rev-parse','HEAD'),tree=git('rev-parse','HEAD^{tree}');
 assert.equal(head,process.env.RELEASE_COMMIT);
 assert.equal(git('diff','--name-only'),'');assert.equal(git('diff','--cached','--name-only'),'');
 assertMigrationDelta(git('diff','--no-renames','--name-status',predecessor,head,'--','apps/api/prisma/migrations').split('\n'),path=>git('rev-parse','HEAD:'+path));
 const tmp=mkdtempSync(join(tmpdir(),'erp-main-upgrade-')),previous=join(tmp,'previous'),storage=join(tmp,'storage');
 mkdirSync(storage,{mode:0o700});
 const token=randomBytes(16).toString('hex'),password=randomBytes(24).toString('hex'),runtimePassword=randomBytes(24).toString('hex');
 const source='erp_main_upgrade_'+token,restore='erp_main_restore_'+token,runtime='erp_ci_startup_runtime';
 // Explicit allowlist; never carry the job's other DB/owner/storage credentials.
 const safeEnv=Object.fromEntries(Object.entries(process.env).filter(([k])=>['PATH','HOME','CI','LANG','LC_ALL','TMPDIR','PNPM_HOME','XDG_CACHE_HOME','XDG_DATA_HOME'].includes(k)));
 const docker=(args,input,encoding='utf8')=>execFileSync('docker',args,{env:safeEnv,encoding,input,stdio:['pipe','pipe','pipe'],maxBuffer:64*1024*1024,timeout:240000});
 let id,port,worktree=false,stage='checkout',receipt;const clients=[];
 const sql=(database,statement)=>docker(['exec','-i',id,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',database],statement).trim();
 const owned=()=>{const [info]=JSON.parse(docker(['inspect',id]));assert.equal(info.Id,id);assert.equal(info.Config.Labels['erp.f9.fixture'],token);assert.equal(info.Name,'/erp-f9-'+token);return info;};
 const url=(database,login='postgres',secret=password)=>'postgresql://'+login+':'+secret+'@127.0.0.1:'+port+'/'+database+'?schema=public';
 const command=(cwd,exe,args,db)=>execFileSync(exe,args,{cwd,env:{...safeEnv,NODE_ENV:'test',DATABASE_URL:url(db),STORAGE_ROOT:storage,TMPDIR:tmp},stdio:['ignore','pipe','pipe'],maxBuffer:64*1024*1024,timeout:900000});
 const require=createRequire(join(root,'apps/api/package.json'));
 const {PrismaClient}=require('@prisma/client');
 const {assertXpRuntimeRole}=require('./dist/authorization/xp-runtime-role-preflight.js');
 const client=(database,login,secret)=>{const db=new PrismaClient({datasourceUrl:url(database,login,secret)});clients.push(db);return db;};
 const migrate=(cwd,database)=>command(cwd,'pnpm',['prisma:migrate:deploy'],database);
 async function snapshot(db,excluded=[]){
  const rows=await db.$queryRawUnsafe("SELECT schemaname,tablename FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') AND schemaname NOT LIKE 'pg_%' AND tablename<>'_prisma_migrations' ORDER BY schemaname,tablename");
  const tables={};
  for(const {schemaname,tablename} of rows){
   const name=schemaname+'.'+tablename,table=safeName(schemaname)+'.'+safeName(tablename);
   const permission=tablename==='permissions'&&schemaname==='public';
   const [entry]=await db.$queryRawUnsafe(`SELECT count(*)::text AS count,encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY to_jsonb(t)::text),''),'UTF8')),'hex') AS digest FROM ${table} t ${permission?'WHERE id<>ALL($1::uuid[])':''}`,...(permission?[excluded]:[]));
   tables[name]=entry;
  }
  const [history]=await db.$queryRawUnsafe("SELECT count(*)::text AS count,encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY migration_name),''),'UTF8')),'hex') AS digest FROM public._prisma_migrations t");
  const migrations=await db.$queryRawUnsafe('SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS "rolledBack",to_jsonb(t)::text AS row FROM public._prisma_migrations t ORDER BY migration_name');
  return {tables,history,migrations};
 }
 const dumpSchema=database=>normalizeSchema(docker(['exec',id,'pg_dump','-U','postgres','--schema-only','-d',database]));
 try{
  git('worktree','add','--detach',previous,predecessor);worktree=true;
  assert.equal(execFileSync('git',['-C',previous,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),predecessor);
  stage='owned database';
  id=docker(['run','-d','--name','erp-f9-'+token,'--label','erp.f9.fixture='+token,'-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD='+password,'-e','POSTGRES_DB='+source,'postgres:17.11-alpine']).trim();
  assert.match(id,/^[a-f0-9]{64}$/);owned();
  let ready=false;for(let i=0;i<120;i++){try{docker(['exec',id,'pg_isready','-q','-h','127.0.0.1','-U','postgres','-d',source]);ready=true;break;}catch{await sleep(500);}}
  assert.ok(ready);assert.equal(sql(source,'SHOW server_version_num;'),'170011');
  const binding=docker(['port',id,'5432/tcp']).trim();assert.match(binding,/^127\.0\.0\.1:[0-9]+$/);port=Number(binding.split(':')[1]);
  assert.notEqual(port,5432);assert.equal(sql(source,'SELECT current_database();'),source);
  stage='predecessor build and population';
  command(previous,'pnpm',['install','--frozen-lockfile'],source);
  command(previous,'pnpm',['prisma:generate'],source);
  migrate(previous,source);
  command(previous,'pnpm',['--filter','@construction-erp/api','build'],source);
  // Actual main API test fixtures, not the candidate client writing old schema.
  command(previous,'node',['--test','--test-concurrency=1',...['auth/auth','projects/projects','procurement/procurement','inventory/inventory','finance/finance','hr/hr'].map(name=>'apps/api/dist/'+name+'.integration.spec.js')],source);
  const owner=client(source);
  const before=await snapshot(owner);
  assert.ok(Object.values(before.tables).filter(row=>Number(row.count)>0).length>=20,'Insufficient populated predecessor');
  for(const name of ['companies','users','projects','payments','supplier_invoices'])assert.ok(Number(before.tables['public.'+name]?.count)>0,'Missing populated '+name);
  assert.ok(before.migrations.every(row=>row.finished&&!row.rolledBack));
  await verifyBusinessHistoricalIncrement(owner,undefined,false);
  await verifyProjectAccessHistoricalIncrement(owner,undefined,false);
  await verifySiteChangeHistoricalIncrement(owner,undefined,false);
  stage='pre-upgrade archive';
  const schema=dumpSchema(source);
  const archive=docker(['exec',id,'pg_dump','-U','postgres','-Fc','-d',source],undefined,null);
  assert.ok(Buffer.isBuffer(archive)&&archive.length>0);
  stage='forward upgrade';
  migrate(root,source);
  const business=await verifyBusinessHistoricalIncrement(owner,before,true);
  assert.equal((await verifyProjectAccessHistoricalIncrement(owner,before,true)).present,true);
  const site=await verifySiteChangeHistoricalIncrement(owner,before,true);
  assert.equal(business.present,true);assert.equal(site.present,true);
  const after=await snapshot(owner,[...business.ids,...site.ids]);
  assertPreserved(before.tables,after.tables);
  const original=new Map(before.migrations.map(row=>[row.migration_name,row]));
  for(const row of after.migrations)if(original.has(row.migration_name))assert.deepEqual(row,original.get(row.migration_name),'Old migration row changed');
  assert.deepEqual(after.migrations.map(row=>row.migration_name).sort(),[...original.keys(),...Object.keys(migrationPins)].sort());
  assert.ok(after.migrations.every(row=>row.finished&&!row.rolledBack));
  stage='restore predecessor archive to separate database';
  docker(['exec',id,'createdb','-U','postgres','--template=template0',restore]);
  docker(['exec','-i',id,'pg_restore','-U','postgres','--exit-on-error','--single-transaction','-d',restore],archive);
  const restored=client(restore);
  assert.deepEqual(await snapshot(restored),before,'Restored predecessor rows/history differ');
  assert.equal(dumpSchema(restore),schema,'Restored predecessor schema differs');
  await verifyBusinessHistoricalIncrement(restored,undefined,false);
  await verifyProjectAccessHistoricalIncrement(restored,undefined,false);
  await verifySiteChangeHistoricalIncrement(restored,undefined,false);
  stage='restricted startup positive and each missing privilege denial';
  sql(source,"CREATE ROLE "+runtime+" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '"+runtimePassword+"';\n"+readFileSync(join(root,'deploy/release-candidate/ci-held-runtime-grants.sql'),'utf8'));
  const restricted=client(source,runtime,runtimePassword);
  await assertXpRuntimeRole(restricted);
  for(const [table,privilege] of requiredOperations){
   sql(source,'REVOKE '+privilege+' ON public.'+safeName(table)+' FROM '+runtime+';');
   try{await assert.rejects(assertXpRuntimeRole(restricted),/loginPaymentAccess/);}
   finally{sql(source,'GRANT '+privilege+' ON public.'+safeName(table)+' TO '+runtime+';');}
   await assertXpRuntimeRole(restricted);
  }
  receipt={status:'MAIN_BUSINESS_UPGRADE_REHEARSAL_PASS',predecessor,head,tree,predecessorMigrations:before.migrations.length,newMigrations:Object.keys(migrationPins).length,populatedTables:Object.values(before.tables).filter(row=>Number(row.count)>0).length,retainedRows:'PASS',restore:'PASS',restrictedDenials:requiredOperations.length,zeroNewBusinessGrantsBeforeFixture:true};
 }catch{
  throw Error('MAIN_BUSINESS_UPGRADE_REHEARSAL_HOLD: '+stage);
 }finally{
  await Promise.all(clients.map(db=>db.$disconnect()));
  if(id){owned();docker(['rm','-f',id]);}
  if(worktree)git('worktree','remove','--force',previous);
  rmSync(tmp,{recursive:true,force:true});
 }
 console.log(JSON.stringify({...receipt,cleanup:'PASS'}));
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)await run();
