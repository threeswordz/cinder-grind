// Exact installed XP/billing migration witness, called by the real populated
// historical snapshots BEFORE post-upgrade business writes. Not a runtime ACL
// grant, production admission or signer activation.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {xpBillingMigrationBlobs,verifyXpBillingMigrationSource} from './xp-billing-release-contract.mjs';
export const xpBillingTables=Object.freeze([
 'xp_company_authority_epoch','xp_receiving_check_origins','xp_receiving_check_invalidations',
 'xp_delivery_roots','xp_delivery_root_lines','xp_root_document_owners','xp_delivery_root_evidence',
 'xp_root_checks','xp_child_verified_bindings','xp_po_operations','xp_po_dispatch_events',
 'xp_gr_original_unit_pins','xp_po_dispatch_attachments','client_billing_confirmations','client_billing_issuances'
]);
const epochTable=xpBillingTables[0];
export const xpBillingCatalog=Object.freeze([
 {permission_code:'finance.client_billing.confirm',module_code:'FINANCE',description:'Record scoped ACC03 billing confirmation evidence (held; not issuance)'},
 {permission_code:'finance.client_billing.issue',module_code:'FINANCE',description:'Issue confirmed Client Invoice (held; no live grant)'}
]);
const column=(name,type,length=null,nullable='YES',defaultValue=null)=>({column_name:name,data_type:type,character_maximum_length:length,is_nullable:nullable,column_default:defaultValue});
export const xpBillingHistoricalColumns=Object.freeze({
 purchase_orders:[column('scope_kind','character varying',20,'NO',"'SINGLE_PROJECT'::character varying")],
 purchase_order_lines:[column('allocation_company_id','uuid'),column('allocation_project_id','uuid')],
 goods_receipts:[column('post_payload_hash','character varying',64),column('reversal_payload_hash','character varying',64)],
 receiving_deliveries:[column('xp_root_id','uuid')],
 receiving_delivery_lines:[column('xp_root_id','uuid'),column('xp_root_line_id','uuid')]
});
const names=Object.keys(xpBillingMigrationBlobs);
const checksum=n=>createHash('sha256').update(readFileSync('apps/api/prisma/migrations/'+n+'/migration.sql')).digest('hex');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const empty={count:'0',digest:createHash('sha256').update('').digest('hex')};
const count=async(db,sql,...args)=>{
 const rows=await db.$queryRawUnsafe(sql,...args);
 assert.equal(rows.length,1,'Ambiguous historical witness count');
 assert.match(rows[0].n,/^[0-9]+$/);
 return rows[0].n;
};
export function assertXpBillingNewTableHashes(before,after,proof){
 if(!proof?.present)return;
 assert.ok(xpBillingTables.every(name=>!Object.hasOwn(before,name)&&Object.hasOwn(after,name)),'Complete exact new XP/billing table group required');
 assert.ok(proof.epoch&&proof.epoch.count!=='0','Populated historical company epoch proof required');
 for(const name of xpBillingTables)assert.deepEqual(after[name],name===epochTable?proof.epoch:empty,'New table historical integrity: '+name);
}
export async function verifyXpBillingHistoricalIncrement(db,before,approved){
 const current=await db.$queryRawUnsafe('SELECT migration_name,checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name');
 const prior=(before?.migrations??[]).filter(m=>names.includes(m.migration_name));
 const selected=current.filter(m=>names.includes(m.migration_name));
 // This exact contract admits only the new group from pre-XP predecessors.
 // Future rehearsals with already-installed XP need their own explicit proof.
 assert.equal(prior.length,0,'Already-installed XP/billing predecessor needs a new contract');
 const present=selected.length>0;
 assert.equal(present,approved&&before!==undefined,'Unexpected XP/billing installed state');
 const tables=await db.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename=ANY($1::text[]) ORDER BY tablename",xpBillingTables);
 assert.deepEqual(tables.map(x=>x.tablename),present?[...xpBillingTables].sort():[],'Partial or unexpected XP/billing table group');
 const schema=await db.$queryRawUnsafe("SELECT nspname FROM pg_namespace WHERE nspname='xp_check_private'");
 assert.equal(schema.length,present?1:0,'Unexpected private CHECK schema');
 const permissionCodes=xpBillingCatalog.map(p=>p.permission_code);
 const permissions=await db.$queryRawUnsafe('SELECT id::text,permission_code,module_code,description FROM public.permissions WHERE permission_code=ANY($1::text[]) ORDER BY permission_code',permissionCodes);
 assert.deepEqual(permissions.map(({id,...p})=>p),present?xpBillingCatalog:[],'Exact held billing definitions required');
 const ids=permissions.map(p=>p.id);
 assert.ok(ids.every(id=>uuid.test(id))&&new Set(ids).size===ids.length,'Invalid new permission identities');
 assert.equal(await count(db,'SELECT count(*)::text AS n FROM public.role_permissions WHERE permission_id=ANY($1::uuid[])',ids),'0','Billing migration must not grant business authority');
 const columns={};
 for(const [table,expected] of Object.entries(xpBillingHistoricalColumns)){
  const rows=await db.$queryRawUnsafe("SELECT column_name,data_type,character_maximum_length,is_nullable,column_default FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=ANY($2::text[]) ORDER BY column_name",table,expected.map(c=>c.column_name));
  assert.deepEqual(rows,present?expected:[],'Exact XP historical column shape: '+table);
  if(present){
   columns[table]=expected.map(c=>c.column_name);
   const invalid=table==='purchase_orders'?"scope_kind IS DISTINCT FROM 'SINGLE_PROJECT' OR project_id IS NULL":columns[table].map(c=>'"'+c+'" IS NOT NULL').join(' OR ');
   assert.equal(await count(db,'SELECT count(*)::text AS n FROM public."'+table+'" WHERE '+invalid),'0','Migration fabricated XP provenance: '+table);
  }
 }
 if(!present){assert.equal(selected.length,0);return {present:false,ids:[],columns:{}};}
 assert.equal(selected.length,names.length,'Partial XP/billing migration group');
 assert.equal(new Set(selected.map(m=>m.migration_name)).size,names.length,'Duplicate applied XP/billing migration');
 verifyXpBillingMigrationSource(selected.map(m=>m.migration_name),true);
 for(const m of selected)assert.equal(m.checksum,checksum(m.migration_name),'Applied XP/billing checksum differs: '+m.migration_name);
 const project=await db.$queryRawUnsafe("SELECT is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name='purchase_orders' AND column_name='project_id'");
 assert.deepEqual(project,[{is_nullable:'YES'}],'Exact nullable schema with installed hold required');
 const holds=await db.$queryRawUnsafe("SELECT conname,convalidated,regexp_replace(pg_get_expr(conbin,conrelid),'[()[:space:]]','','g') AS expression FROM pg_constraint WHERE (conrelid='public.purchase_orders'::regclass AND conname='xp_po_header_stage_hold') OR (conrelid='public.purchase_order_lines'::regclass AND conname='xp_allocation_stage_hold') ORDER BY conname");
 assert.deepEqual(holds,[{conname:'xp_allocation_stage_hold',convalidated:true,expression:'allocation_company_idISNULLANDallocation_project_idISNULL'},{conname:'xp_po_header_stage_hold',convalidated:true,expression:'project_idISNOTNULL'}]);
 assert.equal(await count(db,'SELECT count(*)::text AS n FROM public.companies c FULL JOIN public.xp_company_authority_epoch e ON e.company_id=c.id WHERE c.id IS NULL OR e.company_id IS NULL OR e.epoch<>0 OR e.last_writer_tx IS NOT NULL'),'0','Authority epoch must be exactly zero for every historical Company');
 const [epoch]=await db.$queryRawUnsafe(`SELECT count(*)::text AS count,encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY to_jsonb(t)::text),''),'UTF8')),'hex') AS digest FROM public.xp_company_authority_epoch t`);
 assert.match(epoch?.count,/^[1-9][0-9]*$/,'Historical Company fixture must be populated');
 for(const table of xpBillingTables.slice(1))assert.equal(await count(db,'SELECT count(*)::text AS n FROM public."'+table+'"'),'0','New XP/billing evidence must be empty: '+table);
 const privateTables=await db.$queryRawUnsafe("SELECT tablename FROM pg_tables WHERE schemaname='xp_check_private' ORDER BY tablename");
 assert.deepEqual(privateTables,[{tablename:'signing_keys'}]);
 assert.equal(await count(db,'SELECT count(*)::text AS n FROM xp_check_private.signing_keys'),'0','No key provisioning in historical rehearsal');
 // Owner-only schema, key table and the two private CHECK functions. Extension
 // functions are not a permission grant to the private schema or its key table.
 assert.equal(await count(db,`SELECT count(*)::text AS n FROM (
 SELECT n.nspowner AS owner,acl.grantee FROM pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) acl WHERE n.nspname='xp_check_private'
 UNION ALL SELECT c.relowner,acl.grantee FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) acl WHERE n.nspname='xp_check_private' AND c.relname='signing_keys'
 UNION ALL SELECT c.relowner,acl.grantee FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid CROSS JOIN LATERAL aclexplode(a.attacl) acl WHERE n.nspname='xp_check_private' AND c.relname='signing_keys' AND a.attnum>0 AND NOT a.attisdropped
 UNION ALL SELECT p.proowner,acl.grantee FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) acl WHERE n.nspname='xp_check_private' AND p.proname IN ('assert_mac','record_signed')
 ) grants WHERE grants.owner<>grants.grantee`),'0','Private signing material or functions granted to nonowner');
 const privateFunctions=await db.$queryRawUnsafe("SELECT p.proname,p.prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='xp_check_private' AND p.proname IN ('assert_mac','record_signed') ORDER BY p.proname");
 assert.deepEqual(privateFunctions,[{proname:'assert_mac',prosecdef:true},{proname:'record_signed',prosecdef:true}]);
 return {present:true,ids,columns,epoch};
}
