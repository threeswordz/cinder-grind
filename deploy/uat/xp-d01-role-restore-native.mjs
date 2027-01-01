// XP-D01 isolated role and restore preflight regression. No retained database,
// host mount, Production credential, or live grant. Run only after API build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

const pairOnly=process.argv.length===3&&process.argv[2]==='--pair-only';
assert(process.argv.length===2||pairOnly,'unsupported operator arguments');
const root=fileURLToPath(new URL('../../',import.meta.url));
const runner=fileURLToPath(new URL('../../apps/api/scripts/verify-xp-runtime-role.mjs',import.meta.url));
assert(existsSync(fileURLToPath(new URL('../../apps/api/dist/authorization/xp-runtime-role-preflight.js',import.meta.url))));
const pairRunner=fileURLToPath(new URL('../../apps/api/scripts/verify-xp-database-pair.mjs',import.meta.url));
const password=randomBytes(24).toString('hex');
const runtimePassword=randomBytes(24).toString('hex');
const primary='xp_role_primary', restored='xp_role_restored', runtime='xp_role_runtime';
const restricted=[
 'xp_authority_epoch_shared(uuid)','xp_authority_epoch_advance(uuid)',
 'xp_check_security_invalidate(uuid,uuid,uuid,uuid,public.xp_check_security_scope)',
 'xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[])',
 'xp_authority_epoch_provision()','xp_authority_epoch_guard()','xp_authority_clear_writer_marker()',
 'xp_require_writer_fence(uuid)','xp_authority_row_company(text,jsonb)',
 'xp_authority_runtime_guard()','xp_check_proof_immutable()','xp_security_audit_immutable()',
 'xp_root_stage_hold()','xp_root_legacy_child_hold()','xp_root_document_link_hold()',
 'xp_root_proof_immutable()','xp_root_bound_document_guard()','xp_root_document_final_proof()','xp_root_check_final_proof()','xp_root_capture_guard()','xp_gr_ledger_assert(uuid)','xp_gr_ledger_final_proof()',
 'xp_po_allocation_pin_guard()','xp_po_allocation_final_proof()','xp_po_dispatch_scope_guard()','xp_gr_original_unit_guard()','xp_gr_unit_final_proof()','xp_gr_terminal_hash_guard()','xp_po_operation_guard()','xp_po_attachment_guard()','xp_po_attachment_final_proof()','xp_po_attachment_link_hold()',
 'xp_root_lifecycle_receipt_proof()','xp_root_lifecycle_transition_proof()',
 'xp_session_effective_expiry(uuid,uuid,uuid)',
 'xp_access_cutoff_bind(uuid,uuid,uuid)','hr_departure_relink_cap()','hr_departure_confirm_hold()',
];
const pod=(args,input)=>execFileSync('podman',args,{encoding:'utf8',timeout:120000,stdio:['pipe','pipe','pipe'],input});
let id,port,removed=false,stage='container',rootProbe='';
const sql=(database,statement)=>pod(['exec','-i',id,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d',database],statement).trim();
const url=(database,login,secret)=>'postgresql://'+login+':'+secret+'@127.0.0.1:'+port+'/'+database+'?schema=public';
const check=(database,pass,login=runtime,secret=runtimePassword)=>{
 let output='',failure;
 try {
  output=execFileSync(process.execPath,[runner],{cwd:root,encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe'],
   env:{...process.env,DATABASE_URL:url(database,login,secret),XP_ROLE_PREFLIGHT_DISPOSABLE:'YES'}});
 }catch(error){failure=error}
 if(pass){
  assert(!failure,'expected runtime preflight pass');
  assert.match(output,/XP_RUNTIME_ROLE_PREFLIGHT_PASS/);
 }else{
  assert(failure&&failure.status===1&&String(failure.stderr).includes('XP_RUNTIME_ROLE_PREFLIGHT_HOLD'),'expected runtime preflight hold');
 }
};
const pairCheck=(ownerDb,appDb,pass,mode='after-migrate',appLogin=runtime,appPassword=runtimePassword,fingerprintDb=ownerDb)=>{
 let output='',failure;
 const fingerprint=mode==='restore-drill'?execFileSync(process.execPath,[pairRunner,'fingerprint'],{cwd:root,encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe'],env:{...process.env,DATABASE_URL:url(fingerprintDb,'postgres',password)}}).trim():'';
 try {
  output=execFileSync(process.execPath,[pairRunner,mode],{cwd:root,encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe'],
   env:{...process.env,XP_MIGRATION_DATABASE_URL:url(ownerDb,'postgres',password),DATABASE_URL:url(appDb,appLogin,appPassword),
    XP_SOURCE_DATABASE_URL:url(primary,runtime,runtimePassword),RESTORE_ENVIRONMENT:'drill',XP_EXPECTED_RESTORE_IDENTITY_SHA256:fingerprint}});
 }catch(error){failure=error}
 if(pass){assert(!failure,'expected database-pair pass');assert.match(output,/XP_DATABASE_PAIR_PASS/);}
 else assert(failure&&failure.status===1&&String(failure.stderr).includes('XP_DATABASE_PAIR_HOLD'),'expected database-pair hold');
};
const startupCheck=(database,login,secret,pass,leaked=false)=>{
 const lifecycle=fileURLToPath(new URL('../../apps/api/dist/prisma/prisma.service.js',import.meta.url));
 const env={...process.env,DATABASE_URL:url(database,login,secret),NODE_ENV:'production'};
 delete env.XP_MIGRATION_DATABASE_URL;
 if(leaked)env.XP_MIGRATION_DATABASE_URL=url(database,'postgres',password);
 const program="const {PrismaService}=require(process.argv[1]); const p=new PrismaService(); (async()=>{try{await p.onModuleInit();console.log('XP_STARTUP_PASS')}catch{console.error('XP_STARTUP_HOLD');process.exitCode=1}finally{await p.onModuleDestroy()}})()";
 let output='',failure;
 try{output=execFileSync(process.execPath,['-e',program,lifecycle],{cwd:root,env,encoding:'utf8',timeout:30000,stdio:['ignore','pipe','pipe']});}catch(error){failure=error}
 if(pass){assert(!failure,'expected startup role pass');assert.match(output,/XP_STARTUP_PASS/);}
 else assert(failure&&failure.status===1&&String(failure.stderr).includes('XP_STARTUP_HOLD'),'expected startup role hold');
};
// All grants below exist only inside the random disposable Podman container.
// Keep this list explicit so the negative tests can revoke each requirement.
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
// The restricted login also needs exactly the preflight's login and payment guard privileges.
const loginPaymentOperations=[
 ['login_rate_limit_buckets','SELECT'],['login_rate_limit_buckets','INSERT'],
 ['login_rate_limit_buckets','UPDATE'],['login_rate_limit_buckets','DELETE'],
 ['hr_departures','SELECT'],['ledger_entries','SELECT'],['payment_cheques','SELECT'],
 ['payment_plan_instalments','SELECT'],['payment_plans','SELECT'],
 ['supplier_advance_events','SELECT'],['supplier_advances','SELECT'],
];
const rebuild=(database)=>{
 // Synthetic fixture privilege reconstruction ONLY. Production grant design
 // and restricted write-interface admission remain separate mandatory gates.
 for(const fn of restricted)sql(database,'REVOKE ALL ON FUNCTION public.'+fn+' FROM PUBLIC;');
 // A restore without privileges returns PUBLIC EXECUTE on the private CHECK helpers.
 for(const fn of ['assert_mac(uuid,text,text)','record_signed(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[],uuid,bigint,bigint,text)'])sql(database,'REVOKE ALL ON FUNCTION xp_check_private.'+fn+' FROM PUBLIC;');
 for(const fn of [...restricted.slice(0,3),'xp_session_effective_expiry(uuid,uuid,uuid)','xp_access_cutoff_bind(uuid,uuid,uuid)'])sql(database,'GRANT EXECUTE ON FUNCTION public.'+fn+' TO '+runtime+';');
 sql(database,'GRANT SELECT ON public.companies,public.users,public.user_sessions,public.roles,public.user_roles,public.role_permissions,public.employees,public.projects,public.project_members,public.approval_workflows,public.approval_steps,public.approval_step_roles,public.permissions,public.xp_receiving_check_origins,public.xp_receiving_check_invalidations TO '+runtime+';');
 for(const [table,privilege] of [...sharedOperations,...loginPaymentOperations])sql(database,'GRANT '+privilege+' ON public.'+table+' TO '+runtime+';');
};
// Actual restricted-login write smoke on fresh synthetic identities only.
// The session and audit writes must roll back together; no financial effects.
const sharedRuntimeSmoke=(database)=>{
 const company=randomUUID(),user=randomUUID(),session=randomUUID(),audit=randomUUID();
 sql(database,`INSERT INTO public.companies(id,company_code,company_name,updated_at)
  VALUES ('${company}','XP-${company}','Disposable XP',clock_timestamp());
  INSERT INTO public.users(id,company_id,email,password_hash,display_name,updated_at)
  VALUES ('${user}','${company}','${user}@example.invalid','synthetic-not-a-password','Disposable XP',clock_timestamp());`);
 const out=pod(['exec','-i','-e','PGPASSWORD='+runtimePassword,id,'psql','-h','127.0.0.1','-X','-qAt',
  '-v','ON_ERROR_STOP=1','-U',runtime,'-d',database],`
  BEGIN ISOLATION LEVEL SERIALIZABLE;
  SELECT public.xp_authority_epoch_advance('${company}'::uuid);
  INSERT INTO public.user_sessions(id,user_id,token_hash,csrf_token_hash,expires_at)
    VALUES ('${session}','${user}','${session}','${session}',clock_timestamp()+interval '1 hour');
  UPDATE public.user_sessions SET revoked_at=clock_timestamp() WHERE id='${session}';
  INSERT INTO public.audit_logs(id,company_id,entity_type,entity_id,action,actor_user_id)
    VALUES ('${audit}','${company}','USER','${user}','XP_DISPOSABLE_RUNTIME_SMOKE','${user}');
  SELECT CASE WHEN session_user='${runtime}' AND current_user='${runtime}'
   AND EXISTS(SELECT 1 FROM public.user_sessions WHERE id='${session}' AND revoked_at IS NOT NULL)
   AND EXISTS(SELECT 1 FROM public.audit_logs WHERE id='${audit}' AND actor_user_id='${user}')
   THEN 'XP_SHARED_RUNTIME_SMOKE_PASS' ELSE 'HOLD' END;
  ROLLBACK;`);
 assert.match(out,/XP_SHARED_RUNTIME_SMOKE_PASS/);
 assert.equal(sql(database,`SELECT count(*) FROM public.user_sessions WHERE id='${session}';`),'0');
 assert.equal(sql(database,`SELECT count(*) FROM public.audit_logs WHERE id='${audit}';`),'0');
};
const rootStageChecks=(database)=>{
 // Only constant catalog probes from this function are logged; never credentials.
 const rootSql=(db,statement)=>{rootProbe=statement;return sql(db,statement);};
 const rootTables=['xp_delivery_roots','xp_delivery_root_lines','xp_root_document_owners','xp_delivery_root_evidence','xp_root_checks','xp_child_verified_bindings','xp_po_operations','xp_po_dispatch_events','xp_po_dispatch_attachments','xp_gr_original_unit_pins'];
 // Assert owner writes fail closed, not just missing runtime grants.
 for(const table of rootTables){
  let failure;
  try{rootSql(database,'INSERT INTO public.'+table+' DEFAULT VALUES;')}catch(error){failure=error;}
  if(!failure||!String(failure.stderr).includes('XP_ROOT_STAGE_NOT_ADMITTED')){
   const code=String(failure?.stderr??'').match(/XP_[A-Z][A-Z_0-9]+/)?.[0]??'NO_STAGE_MARKER';
   throw new Error('DORMANT_WRITE_PROBE_'+table+':'+code);
  }
 }
 rootSql(database,'GRANT SELECT ON public.xp_po_operations TO '+runtime+';');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'REVOKE SELECT ON public.xp_po_operations FROM '+runtime+';');startupCheck(database,runtime,runtimePassword,true);
 rootSql(database,'ALTER TABLE public.xp_po_operations DISABLE TRIGGER xp_root_proof_immutable;');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'ALTER TABLE public.xp_po_operations ENABLE TRIGGER xp_root_proof_immutable;');startupCheck(database,runtime,runtimePassword,true);
 let failure;
 try{rootSql(database,"INSERT INTO public.document_links(entity_type) VALUES ('XP_DELIVERY_ROOT');")}catch(error){failure=error;}
 assert(failure,'generic root link must hold (legacy link guard may deny first)');
 // Missing hold trigger and excessive root read/write both prevent startup.
 rootSql(database,'GRANT SELECT ON public.xp_delivery_roots TO '+runtime+';');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'REVOKE SELECT ON public.xp_delivery_roots FROM '+runtime+';');
 rootSql(database,'GRANT INSERT ON public.xp_root_checks TO '+runtime+';');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'REVOKE INSERT ON public.xp_root_checks FROM '+runtime+';');
 rootSql(database,'ALTER TABLE public.xp_root_checks DISABLE TRIGGER xp_root_stage_hold;');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'ALTER TABLE public.xp_root_checks ENABLE TRIGGER xp_root_stage_hold;');startupCheck(database,runtime,runtimePassword,true);
 rootSql(database,'ALTER TABLE public.xp_root_checks DISABLE TRIGGER xp_root_proof_immutable;');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'ALTER TABLE public.xp_root_checks ENABLE TRIGGER xp_root_proof_immutable;');startupCheck(database,runtime,runtimePassword,true);
 rootSql(database,'ALTER TABLE public.document_links DISABLE TRIGGER xp_root_document_final_proof;');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'ALTER TABLE public.document_links ENABLE TRIGGER xp_root_document_final_proof;');startupCheck(database,runtime,runtimePassword,true);
 rootSql(database,'ALTER TABLE public.xp_root_checks DISABLE TRIGGER xp_root_check_final_proof;');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'ALTER TABLE public.xp_root_checks ENABLE TRIGGER xp_root_check_final_proof;');startupCheck(database,runtime,runtimePassword,true);
 assert.equal(rootSql(database,"SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgname='xp_root_check_final_proof' AND tgdeferrable AND tginitdeferred AND tgenabled='O';"),'7');
 assert.equal(rootSql(database,"SELECT count(*) FROM pg_catalog.pg_constraint WHERE conname='xp_check_origin_root_fk' AND convalidated AND contype='f';"),'1');
 assert.equal(rootSql(database,"SELECT count(*) FROM pg_catalog.pg_constraint WHERE conname='xp_root_check_operation_key' AND convalidated AND contype='u';"),'1');
 rootSql(database,'ALTER TABLE public.receiving_deliveries DISABLE TRIGGER xp_root_z_capture_guard;');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'ALTER TABLE public.receiving_deliveries ENABLE TRIGGER xp_root_z_capture_guard;');startupCheck(database,runtime,runtimePassword,true);
 assert.equal(rootSql(database,"SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgname='xp_root_z_capture_guard' AND tgenabled='O';"),'6');
 rootSql(database,'ALTER TABLE public.stock_transactions DISABLE TRIGGER xp_gr_ledger_final_proof;');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'ALTER TABLE public.stock_transactions ENABLE TRIGGER xp_gr_ledger_final_proof;');startupCheck(database,runtime,runtimePassword,true);
 assert.equal(rootSql(database,"SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgname='xp_gr_ledger_final_proof' AND tgdeferrable AND tginitdeferred AND tgenabled='O';"),'9');
 for(const [table,trigger] of [['purchase_order_lines','xp_po_allocation_pin_guard'],['purchase_orders','xp_po_allocation_final_proof'],['purchase_order_lines','xp_po_allocation_final_proof'],['xp_po_dispatch_events','xp_root_z_po_dispatch_scope_guard'],['xp_gr_original_unit_pins','xp_root_z_gr_unit_guard'],['xp_gr_original_unit_pins','xp_gr_unit_final_proof'],['goods_receipts','xp_gr_terminal_hash_guard'],['xp_po_operations','xp_root_z_po_operation_guard'],['xp_po_dispatch_attachments','xp_root_z_po_attachment_guard'],['document_links','xp_po_attachment_final_proof'],['audit_logs','xp_root_lifecycle_receipt_proof'],['xp_delivery_roots','xp_root_lifecycle_transition_proof']]){
  rootSql(database,'ALTER TABLE public.'+table+' DISABLE TRIGGER '+trigger+';');startupCheck(database,runtime,runtimePassword,false);
  rootSql(database,'ALTER TABLE public.'+table+' ENABLE TRIGGER '+trigger+';');startupCheck(database,runtime,runtimePassword,true);
 }
 assert.equal(rootSql(database,"SELECT count(*) FROM pg_catalog.pg_trigger WHERE tgname='xp_po_allocation_final_proof' AND tgdeferrable AND tginitdeferred AND tgenabled='O';"),'2');
 // A correctly named trigger can still lose an event or silently skip rows.
 for(const variant of ['AFTER INSERT OR UPDATE','AFTER INSERT OR UPDATE OR DELETE']){
  const condition=variant.endsWith('DELETE')?' WHEN (false)':'';
  const restore='AFTER INSERT OR UPDATE OR DELETE';
  const base='CREATE CONSTRAINT TRIGGER xp_po_allocation_final_proof ';
  const drop='DROP TRIGGER xp_po_allocation_final_proof ON public.purchase_order_lines; ';
  const target=' ON public.purchase_order_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW';
  const fn=' EXECUTE FUNCTION public.xp_po_allocation_final_proof();';
  rootSql(database,drop+base+variant+target+condition+fn);
  startupCheck(database,runtime,runtimePassword,false);
  rootSql(database,drop+base+restore+target+fn);
  startupCheck(database,runtime,runtimePassword,true);
 }

 for(const fn of ['xp_root_lifecycle_receipt_proof()','xp_root_lifecycle_transition_proof()']){
  rootSql(database,'GRANT EXECUTE ON FUNCTION public.'+fn+' TO '+runtime+';');startupCheck(database,runtime,runtimePassword,false);
  rootSql(database,'REVOKE EXECUTE ON FUNCTION public.'+fn+' FROM '+runtime+';');startupCheck(database,runtime,runtimePassword,true);
 }
 // Disposable-only deliberate catalog drift; no row data, no real grants.
 rootSql(database,'ALTER TABLE public.purchase_order_lines DROP CONSTRAINT xp_allocation_stage_hold;');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'ALTER TABLE public.purchase_order_lines ADD CONSTRAINT xp_allocation_stage_hold CHECK (true);');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'ALTER TABLE public.purchase_order_lines DROP CONSTRAINT xp_allocation_stage_hold; ALTER TABLE public.purchase_order_lines ADD CONSTRAINT xp_allocation_stage_hold CHECK (allocation_company_id IS NULL AND allocation_project_id IS NULL);');startupCheck(database,runtime,runtimePassword,true);
 rootSql(database,'ALTER TABLE public.purchase_orders DROP CONSTRAINT xp_po_header_stage_hold;');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'ALTER TABLE public.purchase_orders ADD CONSTRAINT xp_po_header_stage_hold CHECK (true);');startupCheck(database,runtime,runtimePassword,false);
 rootSql(database,'ALTER TABLE public.purchase_orders DROP CONSTRAINT xp_po_header_stage_hold; ALTER TABLE public.purchase_orders ADD CONSTRAINT xp_po_header_stage_hold CHECK (project_id IS NOT NULL);');startupCheck(database,runtime,runtimePassword,true);
 rootProbe='';
};
const sharedOperationChecks=(database)=>{
 // Test the real login through PrismaService startup, including absent required
 // DML and an excessive grant option; never touch application rows.
 for(const [table,privilege] of sharedOperations){
  sql(database,'REVOKE '+privilege+' ON public.'+table+' FROM '+runtime+';');
  startupCheck(database,runtime,runtimePassword,false);
  sql(database,'GRANT '+privilege+' ON public.'+table+' TO '+runtime+';');
 }
 sql(database,'GRANT INSERT ON public.approval_actions TO '+runtime+' WITH GRANT OPTION;');
 startupCheck(database,runtime,runtimePassword,false);
 sql(database,'REVOKE GRANT OPTION FOR INSERT ON public.approval_actions FROM '+runtime+';');
 startupCheck(database,runtime,runtimePassword,true);
};
try{
 id=pod(['run','-d','--pull=never','--name','xp-role-'+randomUUID(),'-p','127.0.0.1::5432',
  '-e','POSTGRES_PASSWORD='+password,'-e','POSTGRES_DB='+primary,'docker.io/library/postgres:17.11-alpine']).trim();
 assert.match(id,/^[a-f0-9]{12,64}$/);
 let ready=false;
 for(let i=0;i<120;i++){try{pod(['exec',id,'pg_isready','-h','127.0.0.1','-U','postgres','-d',primary]);ready=true;break}catch{await sleep(250)}}
 assert(ready);assert.match(sql(primary,'SHOW server_version;'),/^17\.11(?:\s|$)/);
 const binding=pod(['port',id,'5432/tcp']).trim();
 assert.match(binding,/^127\.0\.0\.1:[0-9]+$/);
 port=Number(binding.split(':').at(-1));assert(port>0&&port<=65535);
 stage='fresh schema fixture';
 execFileSync('pnpm',['prisma:migrate:deploy'],{cwd:root,encoding:'utf8',timeout:180000,stdio:['ignore','pipe','pipe'],
  env:{...process.env,DATABASE_URL:url(primary,'postgres',password)}});
 sql(primary,'CREATE ROLE '+runtime+' LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '+ "'" +runtimePassword+"'; CREATE ROLE xp_role_group NOLOGIN;");
 rebuild(primary);
 stage='database pair';
 pairCheck(primary,primary,true,'before-migrate');
 pairCheck(primary,primary,true);
 pairCheck(primary,primary,false,'after-migrate','postgres',password);
 startupCheck(primary,runtime,runtimePassword,true);
 startupCheck(primary,'postgres',password,false);
 startupCheck(primary,runtime,runtimePassword,false,true);
 sql(primary,'REVOKE SELECT ON public.xp_receiving_check_origins FROM '+runtime+';');startupCheck(primary,runtime,runtimePassword,false);
 sql(primary,'GRANT SELECT ON public.xp_receiving_check_origins TO '+runtime+';');startupCheck(primary,runtime,runtimePassword,true);
 sql(primary,'GRANT UPDATE(action) ON public.audit_logs TO '+runtime+';');startupCheck(primary,runtime,runtimePassword,false);
 sql(primary,'REVOKE UPDATE(action) ON public.audit_logs FROM '+runtime+';');startupCheck(primary,runtime,runtimePassword,true);
 stage='shared operation privilege checks';
 sharedOperationChecks(primary);
 sharedRuntimeSmoke(primary);
 stage='dormant root schema and protection';
 rootStageChecks(primary);
 if(!pairOnly){
 stage='positive and negative privilege checks';
 check(primary,true);
 check(primary,false,'postgres',password);
 stage='effective parameter privilege checks';
 // PostgreSQL parameter ACLs are cluster-wide, not restored by pg_dump.
 // Check with origin still selected; direct and PUBLIC grants must both deny.
 sql(primary,'GRANT SET ON PARAMETER session_replication_role TO '+runtime+';');
 check(primary,false);
 sql(primary,'REVOKE SET ON PARAMETER session_replication_role FROM '+runtime+';');check(primary,true);
 sql(primary,'GRANT SET ON PARAMETER session_replication_role TO PUBLIC;');
 check(primary,false);
 sql(primary,'REVOKE SET ON PARAMETER session_replication_role FROM PUBLIC;');check(primary,true);
 sql(primary,'GRANT ALTER SYSTEM ON PARAMETER session_replication_role TO '+runtime+';');
 check(primary,false);
 sql(primary,'REVOKE ALTER SYSTEM ON PARAMETER session_replication_role FROM '+runtime+';');check(primary,true);
 stage='positive and negative privilege checks';
 sql(primary,'GRANT xp_role_group TO '+runtime+';');check(primary,false);sql(primary,'REVOKE xp_role_group FROM '+runtime+';');
 sql(primary,'GRANT INSERT(company_id) ON public.xp_company_authority_epoch TO '+runtime+';');check(primary,false);
 sql(primary,'REVOKE INSERT(company_id) ON public.xp_company_authority_epoch FROM '+runtime+';');
 sql(primary,'GRANT EXECUTE ON FUNCTION public.xp_require_writer_fence(uuid) TO '+runtime+';');check(primary,false);
 sql(primary,'REVOKE EXECUTE ON FUNCTION public.xp_require_writer_fence(uuid) FROM '+runtime+';');
 sql(primary,'GRANT EXECUTE ON FUNCTION public.xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[]) TO '+runtime+';');check(primary,false);
 sql(primary,'REVOKE EXECUTE ON FUNCTION public.xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[]) FROM '+runtime+';');
 // The departure cutoff helper: missing, grant option and PUBLIC execute must each hold startup.
 const helper='public.xp_session_effective_expiry(uuid,uuid,uuid)';
 sql(primary,'REVOKE EXECUTE ON FUNCTION '+helper+' FROM '+runtime+';');check(primary,false);
 sql(primary,'GRANT EXECUTE ON FUNCTION '+helper+' TO '+runtime+' WITH GRANT OPTION;');check(primary,false);
 sql(primary,'REVOKE GRANT OPTION FOR EXECUTE ON FUNCTION '+helper+' FROM '+runtime+';');check(primary,true);
 sql(primary,'GRANT EXECUTE ON FUNCTION '+helper+' TO PUBLIC;');check(primary,false);
 sql(primary,'REVOKE EXECUTE ON FUNCTION '+helper+' FROM PUBLIC;');check(primary,true);
 // The departure commit binding: the same three, then each trigger that makes a relink or confirmation wait.
 const binding='public.xp_access_cutoff_bind(uuid,uuid,uuid)';
 sql(primary,'REVOKE EXECUTE ON FUNCTION '+binding+' FROM '+runtime+';');check(primary,false);
 sql(primary,'GRANT EXECUTE ON FUNCTION '+binding+' TO '+runtime+' WITH GRANT OPTION;');check(primary,false);
 sql(primary,'REVOKE GRANT OPTION FOR EXECUTE ON FUNCTION '+binding+' FROM '+runtime+';');check(primary,true);
 sql(primary,'GRANT EXECUTE ON FUNCTION '+binding+' TO PUBLIC;');check(primary,false);
 sql(primary,'REVOKE EXECUTE ON FUNCTION '+binding+' FROM PUBLIC;');check(primary,true);
 for(const [table,trigger] of [['users','hr_departure_relink_cap'],['hr_departures','hr_departure_confirm_hold']]){
  sql(primary,'ALTER TABLE public.'+table+' DISABLE TRIGGER '+trigger+';');check(primary,false);
  sql(primary,'ALTER TABLE public.'+table+' ENABLE TRIGGER '+trigger+';');check(primary,true);
 }
 sql(primary,'GRANT EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid) TO PUBLIC;');check(primary,false);
 sql(primary,'REVOKE EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid) FROM PUBLIC;');
 sql(primary,'ALTER TABLE public.users DISABLE TRIGGER xp_authority_runtime_guard;');check(primary,false);
 sql(primary,'ALTER TABLE public.users ENABLE TRIGGER xp_authority_runtime_guard;');check(primary,true);
 }
 stage='separate restore';
 pod(['exec',id,'pg_dump','-U','postgres','-d',primary,'-Fc','-f','/tmp/xp-role.dump']);
 sql('postgres','CREATE DATABASE '+restored+';');
 pod(['exec',id,'pg_restore','-U','postgres','-d',restored,'--exit-on-error','--no-owner','--no-privileges','/tmp/xp-role.dump']);
 if(!pairOnly)check(restored,false);
 startupCheck(restored,runtime,runtimePassword,false);
 pairCheck(restored,restored,false,'restore-drill');
 assert.equal(sql(restored,'SELECT count(*) FROM public.xp_company_authority_epoch WHERE last_writer_tx IS NOT NULL;'),'0');
 rebuild(restored);if(!pairOnly)check(restored,true);
 startupCheck(restored,runtime,runtimePassword,true);
 sharedRuntimeSmoke(restored);
 rootStageChecks(restored);
 pairCheck(restored,restored,true,'restore-drill');
 pairCheck(restored,restored,false,'restore-drill',runtime,runtimePassword,primary);
 pairCheck(primary,restored,false);
 pairCheck(primary,primary,false,'restore-drill');
 if(!pairOnly){
 // Restored database ACL reconstruction cannot clear cluster parameter grants.
 sql(restored,'GRANT SET ON PARAMETER session_replication_role TO PUBLIC;');check(restored,false);
 sql(restored,'REVOKE SET ON PARAMETER session_replication_role FROM PUBLIC;');check(restored,true);
 // Never claim the synthetic grant set is the entire application's runtime ACL.
 console.log(JSON.stringify({status:'XP_D01_ROLE_RESTORE_PREFLIGHT_PASS',postgres:'17.11',sourceAndRestoreDistinct:true,
  ownerDenied:true,directReplicationRoleSetDenied:true,publicReplicationRoleSetDenied:true,
  replicationRoleAlterSystemDenied:true,restoredClusterParameterGrantDenied:true,roleMembershipDenied:true,columnGrantDenied:true,internalHelperDenied:true,
  dormantOriginDenied:true,publicExecuteDenied:true,disabledGuardDenied:true,restoreBeforeAclRebuildDenied:true,
  syntheticAclRebuildVerified:true,distinctMigrationRuntimeLogins:true,wrongTargetDenied:true,restorePairBeforeAclDenied:true,restorePairAfterAclPass:true,sourceAliasDenied:true,actualRuntimeGrantsChanged:false,fullSecurityAdmission:false}));
 }else console.log(JSON.stringify({status:'XP_D01_DATABASE_PAIR_STARTUP_PASS',postgres:'17.11',distinctLogins:true,wrongTargetDenied:true,sourceAliasDenied:true,restoreBeforeAclDenied:true,restoreAfterAclPass:true,runtimeStartupPass:true,ownerStartupDenied:true,leakedCredentialDenied:true,missingAuthorityReadDenied:true,auditMutationDenied:true,restoredStartupPass:true,sharedOperationMissingPrivilegeDenied:true,sharedOperationGrantOptionDenied:true,restrictedSessionAuditRollbackPass:true,restoredSessionAuditRollbackPass:true,dormantRootStageDenied:true,rootOriginForeignKeyVerified:true,restoredRootHoldVerified:true,wrongPhysicalReceiptDenied:true,priorPrivilegeCasesNotRepeated:true,fullSecurityAdmission:false}));
}catch(error){
 console.error('XP_D01_ROLE_RESTORE_PREFLIGHT_HOLD stage='+stage);
 if(rootProbe){
  console.error('XP_ROOT_PROBE='+rootProbe);
  const detail=error instanceof Error?error.message:'';
  if(/^DORMANT_WRITE_PROBE_[a-z_]+:[A-Z_0-9]+$/.test(detail))console.error(detail);
  else if(error?.code==='ERR_ASSERTION')console.error('XP_ROOT_PROBE_ASSERTION_FAILED');
  else console.error('XP_ROOT_PROBE_EXECUTION_FAILED');
 }
 process.exitCode=1;
}finally{
 if(id){try{pod(['rm','-f',id]);removed=true}catch{process.exitCode=1;console.error('Disposable XP role container cleanup failed')}}
}
if(!removed)process.exitCode=1;
