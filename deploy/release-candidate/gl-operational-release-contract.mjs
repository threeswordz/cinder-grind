// Exact held operational GL layer (ACC-D01, #469): seven forward SQL migrations
// in a private schema, no Prisma schema change. Source and historical proof only;
// it grants no permission, activates no rule and authorizes no Production use.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,readdirSync} from 'node:fs';
export const glOperationalMigrationPins=Object.freeze({
 '20261222090000_gl_operational_rule_writer':'a91bde5fdd0551651ad26a1cee3f853a423a6dae',
 '20261222091000_gl_operational_trigger_search_path':'e97d7e417e9e700d629e5d5238f43f1fe82c0e55',
 '20261222092000_gl_operational_deferred_seal_authority':'4b60b2861c1607b5757a71c0f0bdf0ba63232589',
 '20261222093000_gl_operational_rule_review_queue':'a653db010ba1aeb28410b022c48d8132a0f28f2b',
 '20261222103000_acc_d01_invoice_rule_custody':'26b558918766d08acc6b4255857f9bfea168fe21',
 '20261222104000_acc_d01_invoice_validation_writer':'a636e743ec6b6c53d5f76ba6b432035551803716',
 '20261223001000_acc05_invoice_vat_allocation':'bbcf0fa6a77d4e74099b33fdb80a6b3c2931e707',
});
const names=Object.keys(glOperationalMigrationPins);
const pathOf=name=>'apps/api/prisma/migrations/'+name+'/migration.sql';
const blob=input=>{const bytes=Buffer.from(input);return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');};
const schema='gl_operational_private';
export const glOperationalTables=Object.freeze(['invoice_posting_admissions','invoice_rule_proposals','posting_admissions','rule_proposals']);
export const glOperationalTriggers=Object.freeze([
 'audit_logs.gl_invoice_audit_guard','audit_logs.gl_invoice_audit_no_truncate','audit_logs.gl_operational_audit_guard','audit_logs.gl_operational_audit_no_truncate',
 'gl_journal_lines.gl_invoice_line_guard','gl_journal_lines.gl_operational_line_guard',
 'gl_journals.gl_invoice_journal_hold','gl_journals.gl_invoice_journal_update_guard','gl_journals.gl_operational_journal_guard',
 'gl_rule_revisions.gl_invoice_revision_guard','gl_rule_revisions.gl_operational_revision_guard',
 'payments.gl_operational_posted_payment_guard',
]);

// All seven exact files or none; a partial, duplicate or edited layer is refused.
export function verifyGlOperationalMigrationSource(migrationNames,read=readFileSync){
 const present=migrationNames.filter(name=>Object.hasOwn(glOperationalMigrationPins,name));
 if(!present.length)return false;
 assert.deepEqual([...present].sort(),names,'Partial or duplicate operational GL migration group');
 for(const name of names)assert.equal(blob(read(pathOf(name))),glOperationalMigrationPins[name],'Changed operational GL migration '+name);
 return true;
}
// The exact new ledger rows a forward upgrade to this source must add; empty without the layer.
export function glOperationalUpgradeLayer(migrationNames=readdirSync('apps/api/prisma/migrations'),read=readFileSync){
 return verifyGlOperationalMigrationSource(migrationNames,read)?names.map(name=>({name,checksum:createHash('sha256').update(read(pathOf(name))).digest('hex')})):[];
}
// Accepts `git diff --name-status` rows; returns the exact rows this layer explains.
export function admittedGlOperationalChanges(changes){
 const migrationNames=changes.map(row=>row.split('\t')[1]?.split('/').at(-2)).filter(Boolean);
 return verifyGlOperationalMigrationSource(migrationNames)?names.map(name=>'A\t'+pathOf(name)):[];
}

export async function verifyGlOperationalHistoricalIncrement(db,before,approved){
 const expected=approved&&before!==undefined;
 assert.ok(!before?.migrations?.some(row=>names.includes(row.migration_name)),'Already-installed operational GL predecessor needs a dedicated upgrade contract');
 const rows=await db.$queryRawUnsafe('SELECT migration_name,checksum,finished_at IS NOT NULL AS finished,rolled_back_at IS NOT NULL AS "rolledBack" FROM public._prisma_migrations WHERE migration_name=ANY($1::text[]) ORDER BY migration_name',names);
 const tables=await db.$queryRawUnsafe('SELECT tablename FROM pg_tables WHERE schemaname=$1 ORDER BY tablename',schema);
 const schemas=await db.$queryRawUnsafe('SELECT nspname FROM pg_namespace WHERE nspname=$1',schema);
 const triggers=await db.$queryRawUnsafe("SELECT c.relname||'.'||t.tgname AS name,t.tgenabled::text AS enabled FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE NOT t.tgisinternal AND n.nspname='public' AND (t.tgname LIKE 'gl\\_operational\\_%' OR t.tgname LIKE 'gl\\_invoice\\_%') ORDER BY 1");
 if(!expected){
  assert.deepEqual({rows,tables,schemas,triggers},{rows:[],tables:[],schemas:[],triggers:[]},'Operational GL layer present outside an approved upgrade');
  return {present:false};
 }
 assert.equal(verifyGlOperationalMigrationSource(names),true);
 assert.deepEqual(rows,names.map(name=>({migration_name:name,checksum:createHash('sha256').update(readFileSync(pathOf(name))).digest('hex'),finished:true,rolledBack:false})),'Exact operational GL migration history required');
 assert.deepEqual(tables.map(row=>row.tablename),glOperationalTables,'Operational GL table set drifted');
 assert.deepEqual([...triggers].sort((a,b)=>a.name<b.name?-1:1),glOperationalTriggers.map(name=>({name,enabled:'O'})),'Operational GL guards drifted');
 for(const table of glOperationalTables)
  assert.deepEqual(await db.$queryRawUnsafe('SELECT count(*)::text AS count FROM '+schema+'.'+table),[{count:'0'}],'Historical upgrade fabricated operational GL evidence');
 // Includes PUBLIC defaults: nothing but the owner may reach the held layer.
 const grants=await db.$queryRawUnsafe(`SELECT count(*)::text AS count FROM (
  SELECT a.grantee,n.nspowner AS owner FROM pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a WHERE n.nspname=$1
  UNION ALL SELECT a.grantee,c.relowner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a WHERE n.nspname=$1 AND c.relkind='r'
  UNION ALL SELECT a.grantee,p.proowner FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE n.nspname=$1
 ) g WHERE g.grantee<>g.owner`,schema);
 assert.deepEqual(grants,[{count:'0'}],'Held operational GL layer granted to a nonowner');
 return {present:true};
}

export function assertGlOperationalRehearsalEvidence(evidence,expectedTree,requiresLayer){
 const selected=(evidence.migrationNames??[]).filter(name=>Object.hasOwn(glOperationalMigrationPins,name));
 assert.deepEqual([...selected].sort(),requiresLayer?names:[],'Unexpected or incomplete operational GL rehearsal migrations');
 if(!requiresLayer){assert.equal(evidence.glOperational,undefined,'Unexpected operational GL receipt');return;}
 assert.match(expectedTree,/^[a-f0-9]{40}$/);
 assert.deepEqual(evidence.glOperational,{releaseTree:expectedTree,historicalPreservation:'PASS',rollbackAbsence:'PASS'},'Exact operational GL historical/rollback receipt required');
}
export const requiresGlOperationalLayer=delta=>names.some(name=>delta.includes(pathOf(name)));
