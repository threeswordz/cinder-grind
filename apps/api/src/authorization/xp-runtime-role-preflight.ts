// XP-D01 dormant role-admission preflight. Read-only; no provisioning or grants.
import { Prisma } from '@prisma/client';

// Effective checks use the actual authenticated connection, including inherited
// and column-level grants. Never accept a role name supplied by an HTTP caller.
export const xpRuntimeRoleSql = Prisma.sql`
WITH
  actor AS (SELECT oid, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolreplication, rolbypassrls
            FROM pg_catalog.pg_roles WHERE rolname=session_user),
  dormant_root_tables(name) AS (VALUES ('xp_delivery_roots'),('xp_delivery_root_lines'),('xp_root_document_owners'),
    ('xp_delivery_root_evidence'),('xp_root_checks'),('xp_child_verified_bindings'),('xp_po_operations'),('xp_po_dispatch_events'),('xp_po_dispatch_attachments'),('xp_gr_original_unit_pins')),
  dormant_root_oids AS (SELECT pg_catalog.to_regclass('public.'||name) AS oid FROM dormant_root_tables),
  protected_tables(name) AS (SELECT name FROM dormant_root_tables UNION ALL
    SELECT name FROM (VALUES ('xp_company_authority_epoch'),('xp_receiving_check_origins'),('xp_receiving_check_invalidations'),('permissions')) p(name)),
  authority_tables(name) AS (VALUES ('companies'),('users'),('user_sessions'),('roles'),('user_roles'),('role_permissions'),('employees'),('projects'),('project_members'),('approval_workflows'),('approval_steps'),('approval_step_roles'),('permissions')),
  api_functions(signature, required_execute) AS (VALUES
    ('public.xp_authority_epoch_shared(uuid)',true),
    ('public.xp_authority_epoch_advance(uuid)',true),
    ('public.xp_session_effective_expiry(uuid,uuid,uuid)',true),
    ('public.xp_access_cutoff_bind(uuid,uuid,uuid)',true),
    ('public.hr_departure_relink_cap()',false),('public.hr_departure_confirm_hold()',false),
    ('public.xp_check_security_invalidate(uuid,uuid,uuid,uuid,public.xp_check_security_scope)',true),
    ('public.xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[])',false),
    ('public.xp_authority_epoch_provision()',false),
    ('public.xp_authority_epoch_guard()',false),
    ('public.xp_authority_clear_writer_marker()',false),
    ('public.xp_require_writer_fence(uuid)',false),
    ('public.xp_authority_row_company(text,jsonb)',false),
    ('public.xp_authority_runtime_guard()',false),
    ('public.xp_check_proof_immutable()',false),
    ('public.xp_security_audit_immutable()',false),
    ('public.xp_root_stage_hold()',false),('public.xp_root_legacy_child_hold()',false),('public.xp_root_document_link_hold()',false),
    ('public.xp_root_proof_immutable()',false),('public.xp_root_bound_document_guard()',false),('public.xp_root_document_final_proof()',false),('public.xp_root_check_final_proof()',false),('public.xp_root_capture_guard()',false),('public.xp_gr_ledger_assert(uuid)',false),('public.xp_gr_ledger_final_proof()',false),
    ('public.xp_po_allocation_pin_guard()',false),('public.xp_po_allocation_final_proof()',false),('public.xp_po_dispatch_scope_guard()',false),('public.xp_gr_original_unit_guard()',false),('public.xp_gr_unit_final_proof()',false),('public.xp_gr_terminal_hash_guard()',false),('public.xp_po_operation_guard()',false),('public.xp_po_attachment_guard()',false),('public.xp_po_attachment_final_proof()',false),('public.xp_po_attachment_link_hold()',false),
    ('public.xp_root_lifecycle_receipt_proof()',false),('public.xp_root_lifecycle_transition_proof()',false)
  ),
  -- Minimum shared-path DML contract, not the complete ERP ACL inventory.
  -- Table-level grants are required for Prisma's full-row reads/RETURNING.
  shared_operations(name, privilege) AS (VALUES
    ('purchase_orders','SELECT'),('purchase_orders','UPDATE'),
    ('goods_receipts','SELECT'),('goods_receipts','UPDATE'),
    ('approval_instances','SELECT'),('approval_instances','INSERT'),('approval_instances','UPDATE'),
    ('approval_actions','SELECT'),('approval_actions','INSERT'),
    ('user_sessions','INSERT'),('user_sessions','UPDATE'),
    ('audit_logs','SELECT'),('audit_logs','INSERT'),
    ('purchase_order_lines','SELECT'),
    ('goods_receipt_items','SELECT'),
    ('suppliers','SELECT'),
    ('rfqs','SELECT'),
    ('rfq_lines','SELECT'),
    ('supplier_quotations','SELECT'),
    ('supplier_quotation_lines','SELECT'),
    ('quotation_awards','SELECT'),
    ('purchase_requests','SELECT'),
    ('purchase_request_lines','SELECT'),
    ('materials','SELECT'),
    ('units_of_measure','SELECT'),
    ('wbs_elements','SELECT'),
    ('cost_codes','SELECT'),
    ('warehouses','SELECT'),
    ('receiving_deliveries','SELECT'),
    ('receiving_delivery_lines','SELECT'),
    ('receiving_delivery_evidence','SELECT'),
    ('receiving_project_policies','SELECT'),
    ('documents','SELECT'),
    ('document_links','SELECT'),
    ('material_uom_receipt_source_pins','SELECT'),
    ('material_uom_activations','SELECT'),
    ('material_uom_bases','SELECT'),
    ('material_uom_revisions','SELECT'),
    ('material_uom_effect_pins','SELECT'),
    ('stock_transactions','SELECT'),
    ('warehouses','UPDATE'),
    ('receiving_deliveries','UPDATE'),
    ('documents','UPDATE'),
    ('stock_transactions','INSERT'),
    ('material_uom_effect_pins','INSERT')
  ),
  -- Login rate limiting and invoker-rights session/payment guards added by #590.
  -- These are minimum effective privileges, not new business grants.
  login_payment_operations(name, privilege) AS (VALUES
    ('login_rate_limit_buckets','SELECT'),('login_rate_limit_buckets','INSERT'),
    ('login_rate_limit_buckets','UPDATE'),('login_rate_limit_buckets','DELETE'),
    ('hr_departures','SELECT'),('ledger_entries','SELECT'),('payment_cheques','SELECT'),
    ('payment_plan_instalments','SELECT'),('payment_plans','SELECT'),
    ('supplier_advance_events','SELECT'),('supplier_advances','SELECT')
  ),
  login_payment_oids AS (SELECT pg_catalog.to_regclass('public.'||name) AS oid, privilege FROM login_payment_operations),
  operation_oids AS (SELECT pg_catalog.to_regclass('public.'||name) AS oid, privilege FROM shared_operations),
  function_oids AS (SELECT signature, required_execute, pg_catalog.to_regprocedure(signature) AS oid FROM api_functions),
  table_oids AS (SELECT name, pg_catalog.to_regclass('public.'||name) AS oid FROM protected_tables),
  authority_oids AS (SELECT name, pg_catalog.to_regclass('public.'||name) AS oid FROM authority_tables),
  expected_guard_triggers AS (
    SELECT oid AS relation, 'xp_authority_runtime_guard' AS name, 'public.xp_authority_runtime_guard()' AS fn FROM authority_oids
    UNION ALL SELECT oid, 'xp_authority_runtime_no_truncate', 'public.xp_authority_runtime_guard()' FROM authority_oids
    UNION ALL SELECT pg_catalog.to_regclass('public.companies'), 'xp_authority_epoch_provision', 'public.xp_authority_epoch_provision()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_company_authority_epoch'), 'xp_authority_epoch_guard', 'public.xp_authority_epoch_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_company_authority_epoch'), 'xp_authority_epoch_no_truncate', 'public.xp_authority_epoch_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_company_authority_epoch'), 'xp_authority_clear_writer_marker', 'public.xp_authority_clear_writer_marker()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_receiving_check_origins'), 'xp_check_origin_immutable', 'public.xp_check_proof_immutable()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_receiving_check_origins'), 'xp_check_origin_no_truncate', 'public.xp_check_proof_immutable()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_receiving_check_invalidations'), 'xp_check_invalidation_immutable', 'public.xp_check_proof_immutable()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_receiving_check_invalidations'), 'xp_check_invalidation_no_truncate', 'public.xp_check_proof_immutable()'
    UNION ALL SELECT pg_catalog.to_regclass('public.audit_logs'), 'xp_security_audit_immutable', 'public.xp_security_audit_immutable()'
    UNION ALL SELECT pg_catalog.to_regclass('public.users'), 'hr_departure_relink_cap', 'public.hr_departure_relink_cap()'
    UNION ALL SELECT pg_catalog.to_regclass('public.hr_departures'), 'hr_departure_confirm_hold', 'public.hr_departure_confirm_hold()'
    UNION ALL SELECT oid, 'xp_root_stage_hold', 'public.xp_root_stage_hold()' FROM dormant_root_oids
    UNION ALL SELECT oid, 'xp_root_stage_no_truncate', 'public.xp_root_stage_hold()' FROM dormant_root_oids
    UNION ALL SELECT pg_catalog.to_regclass('public.receiving_deliveries'), 'xp_root_legacy_child_hold', 'public.xp_root_legacy_child_hold()'
    UNION ALL SELECT pg_catalog.to_regclass('public.receiving_delivery_lines'), 'xp_root_legacy_child_hold', 'public.xp_root_legacy_child_hold()'
    UNION ALL SELECT pg_catalog.to_regclass('public.document_links'), 'xp_root_document_link_hold', 'public.xp_root_document_link_hold()'
    UNION ALL SELECT oid, 'xp_root_proof_immutable', 'public.xp_root_proof_immutable()' FROM dormant_root_oids WHERE oid<>pg_catalog.to_regclass('public.xp_delivery_roots')
    UNION ALL SELECT oid, 'xp_root_proof_no_truncate', 'public.xp_root_proof_immutable()' FROM dormant_root_oids WHERE oid<>pg_catalog.to_regclass('public.xp_delivery_roots')
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_root_document_owners'), 'xp_root_z_owner_guard', 'public.xp_root_bound_document_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.documents'), 'xp_root_bound_document_guard', 'public.xp_root_bound_document_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.document_links'), 'xp_root_bound_link_guard', 'public.xp_root_bound_document_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_root_document_owners'), 'xp_root_document_final_proof', 'public.xp_root_document_final_proof()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_delivery_root_evidence'), 'xp_root_document_final_proof', 'public.xp_root_document_final_proof()'
    UNION ALL SELECT pg_catalog.to_regclass('public.document_links'), 'xp_root_document_final_proof', 'public.xp_root_document_final_proof()'
    UNION ALL SELECT pg_catalog.to_regclass('public.'||name), 'xp_root_z_capture_guard', 'public.xp_root_capture_guard()'
      FROM (VALUES ('xp_delivery_roots'),('xp_delivery_root_lines'),('xp_root_document_owners'),('xp_delivery_root_evidence'),('receiving_deliveries'),('receiving_delivery_lines')) x(name)
    UNION ALL SELECT pg_catalog.to_regclass('public.'||name), 'xp_gr_ledger_final_proof', 'public.xp_gr_ledger_final_proof()'
      FROM (VALUES ('goods_receipts'),('goods_receipt_items'),('approval_instances'),('approval_actions'),('stock_transactions'),('material_uom_receipt_source_pins'),('material_uom_effect_pins'),('receiving_deliveries'),('xp_child_verified_bindings')) x(name)
    UNION ALL SELECT pg_catalog.to_regclass('public.purchase_order_lines'), 'xp_po_allocation_pin_guard', 'public.xp_po_allocation_pin_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.'||name), 'xp_po_allocation_final_proof', 'public.xp_po_allocation_final_proof()' FROM (VALUES ('purchase_orders'),('purchase_order_lines')) x(name)
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_po_dispatch_events'), 'xp_root_z_po_dispatch_scope_guard', 'public.xp_po_dispatch_scope_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_gr_original_unit_pins'), 'xp_root_z_gr_unit_guard', 'public.xp_gr_original_unit_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_gr_original_unit_pins'), 'xp_gr_unit_final_proof', 'public.xp_gr_unit_final_proof()'
    UNION ALL SELECT pg_catalog.to_regclass('public.goods_receipts'), 'xp_gr_terminal_hash_guard', 'public.xp_gr_terminal_hash_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_po_operations'), 'xp_root_z_po_operation_guard', 'public.xp_po_operation_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_po_dispatch_attachments'), 'xp_root_z_po_attachment_guard', 'public.xp_po_attachment_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.documents'), 'xp_po_attachment_document_guard', 'public.xp_po_attachment_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.document_links'), 'xp_po_attachment_link_guard', 'public.xp_po_attachment_guard()'
    UNION ALL SELECT pg_catalog.to_regclass('public.document_links'), 'xp_po_attachment_link_hold', 'public.xp_po_attachment_link_hold()'
    UNION ALL SELECT pg_catalog.to_regclass('public.'||name), 'xp_po_attachment_final_proof', 'public.xp_po_attachment_final_proof()' FROM (VALUES ('xp_po_dispatch_attachments'),('document_links')) x(name)
    UNION ALL SELECT pg_catalog.to_regclass('public.audit_logs'), 'xp_root_lifecycle_receipt_proof', 'public.xp_root_lifecycle_receipt_proof()'
    UNION ALL SELECT pg_catalog.to_regclass('public.xp_delivery_roots'), 'xp_root_lifecycle_transition_proof', 'public.xp_root_lifecycle_transition_proof()'
    UNION ALL SELECT pg_catalog.to_regclass('public.'||name), 'xp_root_check_final_proof', 'public.xp_root_check_final_proof()'
      FROM (VALUES ('xp_delivery_roots'),('xp_delivery_root_lines'),('xp_root_checks'),('xp_child_verified_bindings'),('xp_receiving_check_origins'),('receiving_deliveries'),('receiving_delivery_lines')) x(name)
  )
SELECT
  session_user=current_user AND current_setting('session_replication_role')='origin'
    AND EXISTS (SELECT 1 FROM actor WHERE rolcanlogin AND NOT(rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)) AS "safeLogin",
  -- Origin now is insufficient: effective SET includes direct/PUBLIC grants.
  NOT pg_catalog.has_parameter_privilege(session_user,'session_replication_role','SET')
    AND NOT pg_catalog.has_parameter_privilege(session_user,'session_replication_role','ALTER SYSTEM') AS "noTriggerBypass",
  -- Standalone role, no SET ROLE route to an owner or privileged group.
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles r CROSS JOIN actor a WHERE r.oid<>a.oid AND pg_catalog.pg_has_role(a.oid,r.oid,'MEMBER')) AS "noMembership",
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_database d WHERE d.datname=current_database() AND pg_catalog.pg_has_role(session_user,d.datdba,'MEMBER'))
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname='public' AND pg_catalog.pg_has_role(session_user,n.nspowner,'MEMBER'))
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND pg_catalog.pg_has_role(session_user,c.relowner,'MEMBER'))
    AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND pg_catalog.pg_has_role(session_user,p.proowner,'MEMBER')) AS "notOwner",
  NOT pg_catalog.has_database_privilege(session_user,current_database(),'CREATE')
    AND NOT pg_catalog.has_schema_privilege(session_user,'public','CREATE') AS "noDdl",
  NOT EXISTS (SELECT 1 FROM table_oids WHERE oid IS NULL OR
    pg_catalog.has_table_privilege(session_user,oid,'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
    OR pg_catalog.has_any_column_privilege(session_user,oid,'INSERT,UPDATE,REFERENCES')) AS "protectedTables",
  NOT EXISTS (SELECT 1 FROM dormant_root_oids WHERE oid IS NULL
    OR pg_catalog.has_table_privilege(session_user,oid,'SELECT')
    OR pg_catalog.has_any_column_privilege(session_user,oid,'SELECT')) AS "dormantRootReadHold",
  -- Held foundation must not start if a schema owner has removed the
  -- allocation barrier without admitting the complete runtime adapter.
  EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid=pg_catalog.to_regclass('public.purchase_orders')
    AND a.attname='project_id' AND NOT a.attnotnull AND NOT a.attisdropped)
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
      WHERE c.conrelid=pg_catalog.to_regclass('public.purchase_orders')
        AND c.conname='xp_po_header_stage_hold' AND c.contype='c' AND c.convalidated
        AND pg_catalog.regexp_replace(pg_catalog.pg_get_expr(c.conbin,c.conrelid),'[()[:space:]]','','g')='project_idISNOTNULL')
    AND EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c
      WHERE c.conrelid=pg_catalog.to_regclass('public.purchase_order_lines')
        AND c.conname='xp_allocation_stage_hold' AND c.contype='c' AND c.convalidated
        AND pg_catalog.regexp_replace(pg_catalog.pg_get_expr(c.conbin,c.conrelid),'[()[:space:]]','','g')
          ='allocation_company_idISNULLANDallocation_project_idISNULL')
    AS "dormantAllocationHold",
  NOT EXISTS (SELECT 1 FROM authority_oids WHERE oid IS NULL OR pg_catalog.has_table_privilege(session_user,oid,'TRUNCATE,TRIGGER')) AS "authorityTableGuards",
  -- Admission must prove the actual restricted reader can resolve authority
  -- and durable proof, not merely that write privileges are absent.
  NOT EXISTS (SELECT 1 FROM authority_oids WHERE oid IS NULL OR NOT pg_catalog.has_table_privilege(session_user,oid,'SELECT'))
    AND pg_catalog.has_table_privilege(session_user,'public.xp_receiving_check_origins','SELECT')
    AND pg_catalog.has_table_privilege(session_user,'public.xp_receiving_check_invalidations','SELECT') AS "authorityReadAccess",
  NOT EXISTS (SELECT 1 FROM operation_oids WHERE oid IS NULL
    OR NOT pg_catalog.has_table_privilege(session_user,oid,privilege)
    OR pg_catalog.has_table_privilege(session_user,oid,privilege||' WITH GRANT OPTION')) AS "sharedOperationAccess",
  NOT EXISTS (SELECT 1 FROM login_payment_oids WHERE oid IS NULL
    OR NOT pg_catalog.has_table_privilege(session_user,oid,privilege)
    OR pg_catalog.has_table_privilege(session_user,oid,privilege||' WITH GRANT OPTION')) AS "loginPaymentAccess",
  NOT pg_catalog.has_table_privilege(session_user,'public.audit_logs','UPDATE,DELETE,TRUNCATE,TRIGGER')
    AND NOT pg_catalog.has_any_column_privilege(session_user,'public.audit_logs','UPDATE') AS "auditAppendOnly",
  NOT EXISTS (SELECT 1 FROM function_oids f WHERE f.oid IS NULL
    OR pg_catalog.has_function_privilege(session_user,f.oid,'EXECUTE') IS DISTINCT FROM f.required_execute
    OR pg_catalog.has_function_privilege(session_user,f.oid,'EXECUTE WITH GRANT OPTION')
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_proc p CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl WHERE p.oid=f.oid AND acl.grantee=0 AND acl.privilege_type='EXECUTE')) AS "functionPrivileges",
  -- Catalog OIDs avoid name lookups through a schema the runtime cannot use.
  EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname='xp_check_private'
    AND NOT pg_catalog.has_schema_privilege(session_user,n.oid,'USAGE,CREATE')
    AND NOT pg_catalog.pg_has_role(session_user,n.nspowner,'MEMBER'))
  AND EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='xp_check_private' AND c.relname='signing_keys' AND c.relkind='r'
      AND NOT pg_catalog.pg_has_role(session_user,c.relowner,'MEMBER')
      AND NOT pg_catalog.has_table_privilege(session_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
      AND NOT pg_catalog.has_any_column_privilege(session_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
  AND NOT EXISTS (SELECT 1 FROM (VALUES ('assert_mac','uuid, text, text'),
    ('record_signed','uuid, uuid, uuid, uuid, uuid, text[], text[], uuid[], uuid, bigint, bigint, text')) s(name,args)
    LEFT JOIN pg_catalog.pg_namespace n ON n.nspname='xp_check_private'
    LEFT JOIN pg_catalog.pg_proc p ON p.pronamespace=n.oid AND p.proname=s.name
      AND pg_catalog.oidvectortypes(p.proargtypes)=s.args
    WHERE p.oid IS NULL OR NOT p.prosecdef OR pg_catalog.pg_has_role(session_user,p.proowner,'MEMBER')
      OR pg_catalog.has_function_privilege(session_user,p.oid,'EXECUTE')
      OR EXISTS(SELECT 1 FROM pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
        WHERE acl.grantee=0 AND acl.privilege_type='EXECUTE')) AS "privateCheckHold",
  NOT EXISTS (SELECT 1 FROM expected_guard_triggers e WHERE NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t WHERE t.tgrelid=e.relation AND t.tgname=e.name
    AND t.tgfoid=pg_catalog.to_regprocedure(e.fn) AND t.tgenabled='O' AND NOT t.tgisinternal
    -- tgtype encodes row/timing (1/2) and event bits (INSERT 4, DELETE 8,
    -- UPDATE 16, TRUNCATE 32). The same function with fewer events is drift.
    AND CASE
      WHEN e.name='xp_root_stage_hold' THEN t.tgtype=31 AND t.tgqual IS NULL
      WHEN e.name IN ('hr_departure_relink_cap','hr_departure_confirm_hold') THEN t.tgtype=17 AND t.tgqual IS NOT NULL
      WHEN e.name='xp_root_stage_no_truncate' THEN t.tgtype=34 AND t.tgqual IS NULL
      WHEN e.name IN ('xp_root_check_final_proof','xp_gr_ledger_final_proof','xp_po_allocation_final_proof')
        THEN t.tgtype=29 AND t.tgqual IS NULL AND t.tgdeferrable AND t.tginitdeferred
      WHEN e.name='xp_gr_unit_final_proof'
        THEN t.tgtype=5 AND t.tgqual IS NULL AND t.tgdeferrable AND t.tginitdeferred
      WHEN e.name='xp_po_attachment_final_proof'
        THEN t.tgtype=(CASE WHEN e.relation=pg_catalog.to_regclass('public.document_links') THEN 21 ELSE 5 END)
          AND t.tgqual IS NULL AND t.tgdeferrable AND t.tginitdeferred
      WHEN e.name='xp_root_lifecycle_receipt_proof'
        THEN t.tgtype=5 AND t.tgqual IS NOT NULL AND t.tgdeferrable AND t.tginitdeferred
      WHEN e.name='xp_root_lifecycle_transition_proof'
        THEN t.tgtype=17 AND t.tgqual IS NULL AND t.tgdeferrable AND t.tginitdeferred
      ELSE true
    END
  )) AS "triggersEnabled"
`;

export const xpRuntimeRoleChecks = [
  'safeLogin','noTriggerBypass','noMembership','notOwner','noDdl','protectedTables',
  'authorityTableGuards','dormantRootReadHold','dormantAllocationHold','authorityReadAccess','sharedOperationAccess','loginPaymentAccess','auditAppendOnly','functionPrivileges','privateCheckHold','triggersEnabled',
] as const;
type Check = typeof xpRuntimeRoleChecks[number];
type RoleCheckRow = Record<Check, boolean>;

// This is a technical preflight, not a role grant, business authorization,
// audit authenticity proof or permission to expose XP routes.
export function assertXpRuntimeRoleResult(rows: readonly Partial<RoleCheckRow>[]): void {
  if (rows.length !== 1) throw new Error('XP runtime role preflight: missing or ambiguous catalog result');
  const failed = xpRuntimeRoleChecks.filter(key => rows[0]?.[key] !== true);
  if (failed.length) throw new Error('XP runtime role preflight HOLD: ' + failed.join(','));
}

export async function assertXpRuntimeRole(prisma: { $queryRaw<T>(query: Prisma.Sql): Promise<T> }): Promise<void> {
  const rows = await prisma.$queryRaw<RoleCheckRow[]>(xpRuntimeRoleSql);
  assertXpRuntimeRoleResult(rows);
}
