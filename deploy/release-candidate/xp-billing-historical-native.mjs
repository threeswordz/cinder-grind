// Focused native populated exact-main-to-R16 upgrade and rollback witness.
// No production URL, existing container, live grants, signer keys or full CI claim.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {verifyXpBillingHistoricalIncrement} from './xp-billing-historical.mjs';
import {safeHistoricalDiagnostic} from './xp-billing-historical-diagnostic.mjs';
import {assertHistoricalTables} from './historical-snapshot.mjs';
import {xpBillingPredecessor,verifyXpBillingCandidateSource} from './xp-billing-release-contract.mjs';
const expectedRef='refs/heads/work-native-validation-r16-history-seed-20261205';
assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');assert.equal(process.env.GITHUB_EVENT_NAME,'push');assert.equal(process.env.GITHUB_REF,expectedRef);assert.equal(process.env.GITHUB_RUN_ATTEMPT,'1');
assert.ok(!Object.keys(process.env).some(k=>/^(PG|POSTGRES_|DATABASE_|DIRECT_URL$|XP_|DOCKER_|CONTAINER_|CONTAINERS_|PODMAN_|REGISTRY_AUTH_FILE$|NODE_OPTIONS$|NODE_PATH$|PRISMA_|STORAGE_ROOT$|BASH_FUNC_|BASH_ENV$|ENV$)/.test(k)));
const git=(...args)=>execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
assert.equal(git('status','--porcelain'),'');
verifyXpBillingCandidateSource();
const require=createRequire(resolve('apps/api/package.json'));
const {PrismaClient}=require('@prisma/client');
const {assertXpDatabasePair}=require('./dist/authorization/xp-database-pair.js');
const pod=(args,input)=>execFileSync('podman',args,{encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:180000,input}).trim();
const identity=randomBytes(16).toString('hex'),primary='xp_role_history_'+identity,rollback='xp_role_rollback_'+identity,runtime='xp_hist_runtime';
const password=randomBytes(24).toString('hex'),runtimePassword=randomBytes(24).toString('hex');
const tmp=mkdtempSync(join(tmpdir(),'erp-xp-history-'));
const previous=join(tmp,'previous');let id,port,stage='admission',worktree=false,clean=false;
const clients=[];
const sql=(database,statement)=>pod(['exec','-i',id,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-U','postgres','-d',database],statement);
const url=(database,login='postgres',secret=password)=>'postgresql://'+login+':'+secret+'@127.0.0.1:'+port+'/'+database+'?schema=public';
const client=(database,login,secret)=>{const c=new PrismaClient({datasourceUrl:url(database,login,secret)});clients.push(c);return c;};
// Use the same pinned Prisma executable as the accepted XP launcher. Do not
// depend on pnpm's argument forwarding or install dependencies in the old tree.
const migrate=(schema,database)=>execFileSync(resolve('apps/api/node_modules/.bin/prisma'),['migrate','deploy','--schema',schema],{cwd:resolve('apps/api'),env:{...process.env,DATABASE_URL:url(database),TMPDIR:tmp},stdio:['ignore','pipe','pipe'],timeout:240000});
const sharedOperations=[
 ['purchase_orders','SELECT'],['purchase_orders','UPDATE'],
 ['goods_receipts','SELECT'],['goods_receipts','UPDATE'],
 ['approval_instances','SELECT'],['approval_instances','INSERT'],['approval_instances','UPDATE'],
 ['approval_actions','SELECT'],['approval_actions','INSERT'],
 ['user_sessions','INSERT'],['user_sessions','UPDATE'],
 ['audit_logs','SELECT'],['audit_logs','INSERT'],
 ['purchase_order_lines','SELECT'],
 ['goods_receipt_items','SELECT'],
 ['suppliers','SELECT'],
 ['rfqs','SELECT'],
 ['rfq_lines','SELECT'],
 ['supplier_quotations','SELECT'],
 ['supplier_quotation_lines','SELECT'],
 ['quotation_awards','SELECT'],
 ['purchase_requests','SELECT'],
 ['purchase_request_lines','SELECT'],
 ['materials','SELECT'],
 ['units_of_measure','SELECT'],
 ['wbs_elements','SELECT'],
 ['cost_codes','SELECT'],
 ['warehouses','SELECT'],
 ['receiving_deliveries','SELECT'],
 ['receiving_delivery_lines','SELECT'],
 ['receiving_delivery_evidence','SELECT'],
 ['receiving_project_policies','SELECT'],
 ['documents','SELECT'],
 ['document_links','SELECT'],
 ['material_uom_receipt_source_pins','SELECT'],
 ['material_uom_activations','SELECT'],
 ['material_uom_bases','SELECT'],
 ['material_uom_revisions','SELECT'],
 ['material_uom_effect_pins','SELECT'],
 ['stock_transactions','SELECT'],
 ['warehouses','UPDATE'],
 ['receiving_deliveries','UPDATE'],
 ['documents','UPDATE'],
 ['stock_transactions','INSERT'],
 ['material_uom_effect_pins','INSERT'],
];
function grantMinimumHeldRole(){
 // Reuse the exact existing held-runtime preflight grant inventory; no root
 // read/write, permission mutation, audit mutation, private signer or DDL.
 sql(primary,'GRANT USAGE ON SCHEMA public TO '+runtime);
 for(const fn of ['xp_authority_epoch_shared(uuid)','xp_authority_epoch_advance(uuid)','xp_check_security_invalidate(uuid,uuid,uuid,uuid,public.xp_check_security_scope)'])sql(primary,'GRANT EXECUTE ON FUNCTION public.'+fn+' TO '+runtime);
 sql(primary,'GRANT SELECT ON public.companies,public.users,public.user_sessions,public.roles,public.user_roles,public.role_permissions,public.employees,public.projects,public.project_members,public.approval_workflows,public.approval_steps,public.approval_step_roles,public.permissions,public.xp_receiving_check_origins,public.xp_receiving_check_invalidations TO '+runtime);
 for(const [table,privilege] of sharedOperations)sql(primary,'GRANT '+privilege+' ON public.'+table+' TO '+runtime);
}
async function snapshot(db,before,approved){
 const proof=await verifyXpBillingHistoricalIncrement(db,before,approved);
 const tables={},names=await db.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'_prisma_migrations' ORDER BY tablename");
 for(const {tablename:name} of names){
  assert.match(name,/^[a-z_]+$/);
  const excluded=proof.columns[name]??[];
  const [row]=await db.$queryRawUnsafe(`SELECT count(*)::text AS count,encode(sha256(convert_to(coalesce(string_agg((to_jsonb(t)-$1::text[])::text,E'\\n' ORDER BY (to_jsonb(t)-$1::text[])::text),''),'UTF8')),'hex') AS digest FROM public."${name}" t ${name==='permissions'?'WHERE id<>ALL($2::uuid[])':''}`,...(name==='permissions'?[excluded,proof.ids]:[excluded]));
  tables[name]=row;
 }
 const migrations=await db.$queryRawUnsafe('SELECT migration_name,checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name');
 return {tables,migrations,proof};
}
function seed(){
 // Actual pre-XP installed schema; synthetic historical rows, no trigger disable.
 const values=Array.from({length:2},()=>({c:randomUUID(),u:randomUUID(),customer:randomUUID(),supplier:randomUUID(),p:randomUUID(),po:randomUUID(),invoice:randomUUID(),role:randomUUID(),grant:randomUUID(),audit:randomUUID()}));
 for(const [i,x] of values.entries()){
  sql(primary,`BEGIN;
  INSERT INTO companies(id,company_code,company_name,base_currency_code,updated_at) VALUES ('${x.c}','HIST-${i}','Historical Company ${i}','THB',now());
  INSERT INTO users(id,company_id,email,password_hash,display_name,updated_at) VALUES ('${x.u}','${x.c}','${x.u}@example.invalid','synthetic-not-a-password','Historical User',now());
  INSERT INTO customers(id,company_id,customer_code,customer_name,updated_at) VALUES ('${x.customer}','${x.c}','C1','Historical customer',now());
  INSERT INTO suppliers(id,company_id,supplier_code,supplier_name,updated_at) VALUES ('${x.supplier}','${x.c}','S1','Historical supplier',now());
  INSERT INTO projects(id,company_id,project_code,project_name,customer_id,contract_value,contract_currency_code,planned_start_date,planned_completion_date,updated_at) VALUES ('${x.p}','${x.c}','P1','Historical project','${x.customer}',123456.78,'THB','2026-01-01','2026-12-31',now());
  INSERT INTO purchase_orders(id,company_id,project_id,supplier_id,po_number,currency_code,created_by_user_id,updated_at) VALUES ('${x.po}','${x.c}','${x.p}','${x.supplier}','HIST-PO','THB','${x.u}',now());
  INSERT INTO client_invoices(id,company_id,project_id,customer_id,client_invoice_number,invoice_date,currency_code,total_amount,state,create_key,create_payload_hash,created_by_user_id,updated_at) VALUES ('${x.invoice}','${x.c}','${x.p}','${x.customer}','CI2611-001','2026-11-20','THB',0,'DRAFT','history-key',repeat('a',64),'${x.u}',now());
  INSERT INTO roles(id,company_id,role_code,role_name,updated_at) VALUES ('${x.role}','${x.c}','HISTORICAL','Historical role',now());
  INSERT INTO role_permissions(id,role_id,permission_id) SELECT '${x.grant}','${x.role}',id FROM permissions ORDER BY permission_code LIMIT 1;
  INSERT INTO audit_logs(id,company_id,entity_type,entity_id,action,actor_user_id,new_values) VALUES ('${x.audit}','${x.c}','PROJECT','${x.p}','HISTORICAL_WITNESS','${x.u}','{"retained":true}'::jsonb);
  COMMIT;`);
 }
}
try{
 stage='isolated engine and census';
 const engine=pod(['--remote=false','info','--format','{{.Host.Hostname}}|{{.Store.GraphRoot}}']);
 assert.equal(engine,pod(['info','--format','{{.Host.Hostname}}|{{.Store.GraphRoot}}']));
 assert.ok(engine.startsWith(execFileSync('hostname',{encoding:'utf8'}).trim()+'|/'));
 assert.equal(pod(['--remote=false','ps','-aq','--filter','label=erp.xp.fixture']),'');
 assert.equal(pod(['--remote=false','image','exists','docker.io/library/postgres:17.11-alpine']),'');
 stage='exact predecessor checkout';
 git('worktree','add','--detach',previous,xpBillingPredecessor);worktree=true;
 assert.equal(execFileSync('git',['-C',previous,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),xpBillingPredecessor);
 stage='create owned cluster';
 id=pod(['run','-d','--pull=never','--name','erp-xp-history-'+identity,'--label','erp.xp.fixture='+identity,'-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD='+password,'-e','POSTGRES_DB='+primary,'docker.io/library/postgres:17.11-alpine']);
 assert.match(id,/^[0-9a-f]{64}$/);
 assert.equal(pod(['inspect','--format','{{index .Config.Labels "erp.xp.fixture"}}',id]),identity);
 let ready=false;for(let i=0;i<120;i++){try{pod(['exec',id,'pg_isready','-q','-h','127.0.0.1','-U','postgres','-d',primary]);ready=true;break}catch{await sleep(250)}}assert.ok(ready);
 assert.equal(sql(primary,'SHOW server_version_num;'),'170011');
 const binding=pod(['port',id,'5432/tcp']);assert.match(binding,/^127\.0\.0\.1:[0-9]+$/);port=Number(binding.split(':')[1]);
 stage='install real predecessor migrations';
 migrate(join(previous,'apps/api/prisma/schema.prisma'),primary);
 assert.equal(sql(primary,'SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL'),'191');
 console.log('XP_BILLING_PREDECESSOR_191_MIGRATIONS_PASS');
 stage='seed populated predecessor';
 seed();
 console.log('XP_BILLING_PREDECESSOR_SEED_PASS');
 stage='capture predecessor snapshot';
 const owner=client(primary),before=await snapshot(owner,undefined,false);
 assert.equal(before.migrations.length,191);assert.ok(['companies','users','projects','purchase_orders','client_invoices','role_permissions','audit_logs'].every(n=>Number(before.tables[n].count)>=2),'Populated historical rows required');
 console.log('XP_BILLING_PREDECESSOR_POPULATED_SNAPSHOT_PASS');
 stage='pre-upgrade paired identities and dump';
 sql(primary,"CREATE ROLE "+runtime+" LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '"+runtimePassword+"'");
 const app=client(primary,runtime,runtimePassword);await assertXpDatabasePair(owner,app,false);
 pod(['exec',id,'pg_dump','-U','postgres','-d',primary,'-Fc','-f','/tmp/erp-xp-history.dump']);
 stage='actual forward upgrade';
 migrate(resolve('apps/api/prisma/schema.prisma'),primary);
 assert.equal(sql(primary,'SELECT count(*) FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL'),'231');
 console.log('XP_BILLING_UPGRADE_231_MIGRATIONS_PASS');
 stage='verify installed historical snapshot';
 const after=await snapshot(owner,before,true);
 assertHistoricalTables(before.tables,after.tables,...Array(18).fill(false),after.proof);
 assert.equal(after.migrations.length,231);for(const m of before.migrations)assert.deepEqual(after.migrations.find(n=>n.migration_name===m.migration_name),m);
 console.log('XP_BILLING_POPULATED_HISTORY_PRESERVED_PASS');
 stage='restricted distinct login proof';
 grantMinimumHeldRole();await assertXpDatabasePair(owner,app,true);await assert.rejects(assertXpDatabasePair(owner,owner,true),/XP_DATABASE_PAIR_HOLD/);
 console.log('XP_BILLING_DISTINCT_MINIMUM_RUNTIME_PAIR_PASS');
 stage='restore genuine predecessor';
 sql('postgres','CREATE DATABASE '+rollback);
 pod(['exec',id,'pg_restore','-U','postgres','-d',rollback,'--exit-on-error','--no-owner','--no-privileges','/tmp/erp-xp-history.dump']);
 const restored=client(rollback),back=await snapshot(restored,before,false);
 assert.deepEqual(back.tables,before.tables);assert.deepEqual(back.migrations,before.migrations);
 await assert.rejects(assertXpDatabasePair(owner,client(rollback,runtime,runtimePassword),false),/XP_DATABASE_PAIR_HOLD/);
 stage='cleanup';
 clean=true;
}catch(error){
 // Only stage and a safe fixed error category, not raw SQL/URLs/fixture data.
 console.error('XP_BILLING_HISTORICAL_NATIVE_HOLD stage='+stage);
 if(error?.code==='ERR_ASSERTION')console.error('XP_BILLING_HISTORICAL_ASSERTION_HOLD');
 else if(/^XP (runtime role preflight HOLD: [A-Za-z,]+|runtime role preflight: missing or ambiguous catalog result)$/.test(error?.message??''))console.error(error.message);
 else console.error('XP_BILLING_HISTORICAL_EXECUTION_HOLD');
 for(const line of safeHistoricalDiagnostic(error))console.error(line);
 process.exitCode=1;
}finally{
 await Promise.allSettled(clients.map(c=>c.$disconnect()));
 if(id)try{assert.equal(pod(['inspect','--format','{{index .Config.Labels "erp.xp.fixture"}}',id]),identity);pod(['rm','-fv',id]);}catch{clean=false;process.exitCode=1;}
 let worktreeRemoved=!worktree;
 if(worktree)try{git('worktree','remove',previous);worktreeRemoved=true;}catch{clean=false;process.exitCode=1;}
 try{if(worktreeRemoved)rmSync(tmp,{recursive:true,force:true});assert.equal(pod(['--remote=false','ps','-aq','--filter','label=erp.xp.fixture']),'');if(!worktreeRemoved)throw Error('owned worktree cleanup hold');console.log('XP_BILLING_HISTORICAL_OWNED_CLEANUP_PASS');}catch{clean=false;process.exitCode=1;}
}
if(clean&&process.exitCode!==1)console.log(JSON.stringify({status:'XP_BILLING_HISTORICAL_NATIVE_PASS',historicalMigrations:191,newMigrations:40,retainedRows:'PASS',privateKeysAbsent:true,zeroNewBusinessGrants:true,rollback:'PASS',distinctRestrictedLogin:true,syntheticMinimumAclOnly:true,fullHistoricalRehearsal:false,systemdSignerVerified:false,releaseAdmission:false,cleanup:'PASS'}));
