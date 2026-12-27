// Exact Project Team last-day guard layer (#561): one forward migration that adds
// a date condition to 21 existing functions. No table, column, row, permission or
// grant change. Source and historical proof only; it authorizes no Production use.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
export const projectAccessMigrationPins=Object.freeze({
 '20261226130000_project_access_last_day':'2dd61805cdd520d0fe57c4e2ebd106946b129dd4',
});
export const projectAccessRoutines=Object.freeze([
 'gl_operational_private.assert_actor(uuid,uuid,uuid,uuid,text,text,text[])',
 'public.client_billing_issuance_guard()',
 'public.enforce_material_issue_scope()',
 'public.erp_client_invoice_approval_action_guard()',
 'public.erp_cost_forecast_actor_authorized(uuid,uuid,uuid,uuid,uuid)',
 'public.erp_cost_forecast_manage_authorized(uuid,uuid,uuid)',
 'public.erp_direct_cost_actor_authorized(uuid,uuid,uuid,uuid,uuid)',
 'public.erp_material_request_scope()',
 'public.erp_mpi_scope(uuid,uuid,uuid,text)',
 'public.erp_payment_approval_action_guard()',
 'public.erp_payment_approval_link_guard()',
 'public.erp_payment_insert_guard()',
 'public.erp_project_variation_actor_authorized(uuid,uuid,uuid,uuid,uuid)',
 'public.erp_receiving_actor(uuid,uuid,uuid,text)',
 'public.erp_receiving_assert_ready(uuid)',
 'public.erp_ss16_mpi_cancel_proof(uuid,uuid,uuid)',
 'public.erp_transfer_assignment_guard()',
 'public.erp_transfer_project_actor(uuid,uuid,uuid,text)',
 'public.erp_transfer_receiver(uuid,uuid,uuid)',
 'public.protect_material_issue_history()',
 'public.xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[])',
]);
const names=Object.keys(projectAccessMigrationPins);
const pathOf=name=>'apps/api/prisma/migrations/'+name+'/migration.sql';
const blob=input=>{const bytes=Buffer.from(input);return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');};
const dated="end_date >= (clock_timestamp() AT TIME ZONE 'Asia/Bangkok')::date";

export function verifyProjectAccessMigrationSource(migrationNames,read=readFileSync){
 const present=migrationNames.filter(name=>Object.hasOwn(projectAccessMigrationPins,name));
 if(!present.length)return false;
 assert.deepEqual([...present].sort(),names,'Partial or duplicate Project access migration group');
 for(const name of names)assert.equal(blob(read(pathOf(name))),projectAccessMigrationPins[name],'Changed Project access migration '+name);
 return true;
}
// The exact new ledger rows a forward upgrade to this source must add; empty without the layer.
export function projectAccessUpgradeLayer(migrationNames=readdirSync('apps/api/prisma/migrations'),read=readFileSync){
 return verifyProjectAccessMigrationSource(migrationNames,read)?names.map(name=>({name,checksum:createHash('sha256').update(read(pathOf(name))).digest('hex')})):[];
}
// Accepts `git diff --name-status` rows; returns the exact rows this layer explains.
export function admittedProjectAccessChanges(changes){
 const migrationNames=changes.map(row=>row.split('\t')[1]?.split('/').at(-2)).filter(Boolean);
 return verifyProjectAccessMigrationSource(migrationNames)?names.map(name=>'A\t'+pathOf(name)):[];
}
export const requiresProjectAccessLayer=delta=>names.some(name=>delta.includes(pathOf(name)));

/** All 21 guards read the last day after an approved upgrade; none does before it or after a rollback. */
export async function verifyProjectAccessHistoricalIncrement(db,before,approved){
 const expected=approved&&before!==undefined;
 assert.ok(!before?.migrations?.some(row=>names.includes(row.migration_name)),'Already-installed Project access predecessor needs a dedicated upgrade contract');
 const rows=await db.$queryRawUnsafe('SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS "rolledBack" FROM public._prisma_migrations WHERE migration_name=ANY($1::text[]) ORDER BY migration_name',names);
 const guards=await db.$queryRawUnsafe("SELECT n.nspname||'.'||p.proname||'('||replace(oidvectortypes(p.proargtypes),', ',',')||')' AS routine FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prosrc ILIKE '%project_members%' AND strpos(p.prosrc,$1::text)>0",dated);
 const found=guards.map(row=>row.routine).sort();
 if(!expected){
  assert.deepEqual({rows,found},{rows:[],found:[]},'Project access layer present outside an approved upgrade');
  return {present:false};
 }
 assert.deepEqual(rows,projectAccessUpgradeLayer(names).map(({name,checksum})=>({migration_name:name,checksum,finished:true,rolledBack:false})),'Exact Project access migration history required');
 assert.deepEqual(found,[...projectAccessRoutines].sort(),'Project access guards drifted');
 return {present:true};
}

export function assertProjectAccessRehearsalEvidence(evidence,expectedTree,requiresLayer){
 const selected=(evidence.migrationNames??[]).filter(name=>Object.hasOwn(projectAccessMigrationPins,name));
 assert.deepEqual([...selected].sort(),requiresLayer?names:[],'Unexpected or incomplete Project access rehearsal migration');
 if(!requiresLayer){assert.equal(evidence.projectAccess,undefined,'Unexpected Project access receipt');return;}
 assert.match(expectedTree,/^[a-f0-9]{40}$/);
 assert.deepEqual(evidence.projectAccess,{releaseTree:expectedTree,historicalPreservation:'PASS',rollbackAbsence:'PASS'},'Exact Project access historical/rollback receipt required');
}
