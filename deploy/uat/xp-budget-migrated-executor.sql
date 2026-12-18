-- Owned migrated fixture only. Not a migration or retained ERP grant.
-- Invoke with psql -v fixture_identity -v executor_password -v ordinary_password.
BEGIN;
SELECT set_config('xp_budget_fixture.expected_identity', :'fixture_identity', true);
DO $guard$
DECLARE t text:=current_setting('xp_budget_fixture.expected_identity',true);
BEGIN
 IF t IS NULL OR t !~ '^[a-f0-9]{32}$' OR current_database()<>'erp_xp_budget_'||t
 OR current_setting('xp_budget_fixture.identity',true) IS DISTINCT FROM t
 OR current_setting('server_version_num')::int<>170011
 OR to_regclass('public._prisma_migrations') IS NULL
 OR to_regclass('public.xp_budget_writer_scopes') IS NULL
 THEN RAISE EXCEPTION 'XP_BUDGET_MIGRATED_IDENTITY_HOLD'; END IF;
END;
$guard$;
CREATE ROLE xp_budget_executor LOGIN PASSWORD :'executor_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
CREATE ROLE xp_budget_ordinary LOGIN PASSWORD :'ordinary_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CONNECT,TEMPORARY ON DATABASE :"fixture_database" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"fixture_database" TO xp_budget_executor,xp_budget_ordinary;
GRANT USAGE ON SCHEMA public TO xp_budget_executor,xp_budget_ordinary;
-- Neither role owns tables, is a member of the other role, or may provision roles.
-- Ordinary connections have no protected writer or CAS/scope EXECUTE grants.
GRANT SELECT ON public.client_invoices,public.supplier_invoices,public.purchase_orders,public.approval_instances TO xp_budget_ordinary;
-- Executor is dedicated to the three fixed internal submission commands, NOT
-- issued to the general API or to any ordinary database session.
GRANT EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid),
 public.xp_project_budget_version_read(uuid,uuid),
 public.xp_project_budget_version_advance(uuid,uuid,bigint),
 public.xp_budget_writer_scope_open(uuid,uuid[]) TO xp_budget_executor;
GRANT SELECT ON public.companies,public.users,public.user_sessions,public.roles,
 public.user_roles,public.role_permissions,public.permissions,public.employees,
 public.projects,public.project_members,public.customers,public.suppliers,
 public.budget_revisions,public.budget_revision_lines,public.purchase_orders,
 public.purchase_order_lines,public.purchase_requests,public.purchase_request_lines,
 public.rfqs,public.rfq_lines,public.supplier_quotations,public.supplier_quotation_lines,
 public.quotation_awards,public.units_of_measure,public.materials,public.wbs_elements,public.cost_codes,
 public.client_invoices,public.client_invoice_items,public.approval_workflows,
 public.approval_steps,public.approval_step_roles,public.approval_instances,public.approval_actions,
 public.finance_action_replays,public.audit_logs,
 public.supplier_invoices,public.supplier_invoice_items,public.goods_receipts,public.goods_receipt_items,
 public.subcontract_agreements,public.subcontract_variations,public.subcontract_certifications,public.subcontract_work_orders,
 public.payments,public.supplier_payment_allocations,public.subcontract_payment_allocations,
 public.direct_cost_postings,public.project_variations,public.cost_forecasts,public.cost_forecast_lines
 TO xp_budget_executor;
-- Only submission columns, not general status/amount/approval decision edits.
GRANT UPDATE (approval_instance_id,submitted_by_user_id,submitted_at,currency_code,updated_at)
 ON public.purchase_orders TO xp_budget_executor;
GRANT UPDATE (state,approval_instance_id,submitted_by_user_id,submitted_at,updated_at)
 ON public.client_invoices,public.supplier_invoices TO xp_budget_executor;
GRANT INSERT ON public.approval_instances,public.audit_logs,public.finance_action_replays TO xp_budget_executor;
-- The already migrated DEC-033 THB provenance functions use FOR SHARE
-- on these four source tables (including recursive PO award/quotation reads).
-- PostgreSQL requires UPDATE on at least one column for that lock. No actual
-- mutation is permitted: a row trigger below denies even no-op DML by this
-- login. Do not broaden source fields or skip the existing provenance check.
GRANT UPDATE (updated_at) ON public.companies,public.projects,public.supplier_quotations TO xp_budget_executor;
GRANT UPDATE (selected_at) ON public.quotation_awards TO xp_budget_executor;
CREATE FUNCTION public.xp_budget_lock_only_reject() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user='xp_budget_executor' THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_LOCK_ONLY_SOURCE_HOLD';
 END IF;
 RETURN NEW;
END;
$guard$;
CREATE TRIGGER aaa_xp_budget_lock_only BEFORE UPDATE ON public.companies
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_lock_only_reject();
CREATE TRIGGER aaa_xp_budget_lock_only BEFORE UPDATE ON public.projects
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_lock_only_reject();
CREATE TRIGGER aaa_xp_budget_lock_only BEFORE UPDATE ON public.supplier_quotations
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_lock_only_reject();
CREATE TRIGGER aaa_xp_budget_lock_only BEFORE UPDATE ON public.quotation_awards
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_lock_only_reject();
REVOKE ALL ON FUNCTION public.xp_budget_lock_only_reject() FROM PUBLIC;
-- No grants on scopes or version rows; no approval action creation, posting,
-- deletes, truncate, supplier payments or arbitrary monetary update privileges.
-- Constrain even the dedicated executor to submission lifecycle shapes. The
-- trusted service still resolves live actor authorization and evidence; this
-- is not a general-purpose DML or an approval/dispatch grant.
CREATE FUNCTION public.xp_budget_submission_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user<>'xp_budget_executor' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='approval_instances' THEN
   IF NEW.entity_type NOT IN ('CLIENT_INVOICE','SUPPLIER_INVOICE','PURCHASE_ORDER')
      OR NEW.approval_state<>'SUBMITTED' OR NEW.completed_at IS NOT NULL
      OR NOT EXISTS(SELECT 1 FROM public.approval_workflows w JOIN public.approval_steps st ON st.approval_workflow_id=w.id
        WHERE w.id=NEW.approval_workflow_id AND w.company_id=NEW.company_id AND w.entity_type=NEW.entity_type AND w.is_active
          AND st.step_no=NEW.current_step_no AND st.step_no=(SELECT min(s.step_no) FROM public.approval_steps s WHERE s.approval_workflow_id=w.id))
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_SUBMISSION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='client_invoices' THEN
   IF OLD.state<>'DRAFT' OR NEW.state<>'SUBMITTED' OR OLD.approval_instance_id IS NOT NULL OR NEW.submitted_at IS NULL
      OR NEW.submitted_by_user_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.approval_instances a WHERE a.id=NEW.approval_instance_id
        AND a.company_id=NEW.company_id AND a.entity_type='CLIENT_INVOICE' AND a.entity_id=NEW.id AND a.approval_state='SUBMITTED')
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_SUBMISSION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='supplier_invoices' THEN
   IF OLD.state<>'DRAFT' OR NEW.state<>'SUBMITTED' OR OLD.approval_instance_id IS NOT NULL OR NEW.submitted_at IS NULL
      OR NEW.submitted_by_user_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.approval_instances a WHERE a.id=NEW.approval_instance_id
        AND a.company_id=NEW.company_id AND a.entity_type='SUPPLIER_INVOICE' AND a.entity_id=NEW.id AND a.approval_state='SUBMITTED')
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_SUBMISSION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='purchase_orders' THEN
   IF OLD.approval_instance_id IS NOT NULL OR OLD.submitted_at IS NOT NULL OR NEW.submitted_at IS NULL
      OR NEW.submitted_by_user_id IS NULL OR NEW.currency_code IS DISTINCT FROM 'THB'
      OR NEW.scope_kind<>'SINGLE_PROJECT' OR NEW.cancelled_at IS NOT NULL
      OR NOT EXISTS(SELECT 1 FROM public.approval_instances a WHERE a.id=NEW.approval_instance_id
        AND a.company_id=NEW.company_id AND a.entity_type='PURCHASE_ORDER' AND a.entity_id=NEW.id AND a.approval_state='SUBMITTED')
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_SUBMISSION_SHAPE_HOLD'; END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_SUBMISSION_SHAPE_HOLD';
 END IF;
 RETURN NEW;
END;
$guard$;
CREATE TRIGGER xp_budget_submission_shape BEFORE INSERT ON public.approval_instances
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_submission_shape();
CREATE TRIGGER xp_budget_submission_shape BEFORE UPDATE ON public.client_invoices
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_submission_shape();
CREATE TRIGGER xp_budget_submission_shape BEFORE UPDATE ON public.supplier_invoices
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_submission_shape();
CREATE TRIGGER xp_budget_submission_shape BEFORE UPDATE ON public.purchase_orders
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_submission_shape();
CREATE FUNCTION public.xp_budget_submission_reciprocal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user='xp_budget_executor' AND NOT (
   (NEW.entity_type='CLIENT_INVOICE' AND EXISTS(SELECT 1 FROM public.client_invoices i
    WHERE i.id=NEW.entity_id AND i.company_id=NEW.company_id AND i.approval_instance_id=NEW.id AND i.state='SUBMITTED'))
   OR (NEW.entity_type='SUPPLIER_INVOICE' AND EXISTS(SELECT 1 FROM public.supplier_invoices i
    WHERE i.id=NEW.entity_id AND i.company_id=NEW.company_id AND i.approval_instance_id=NEW.id AND i.state='SUBMITTED'))
   OR (NEW.entity_type='PURCHASE_ORDER' AND EXISTS(SELECT 1 FROM public.purchase_orders p
    WHERE p.id=NEW.entity_id AND p.company_id=NEW.company_id AND p.approval_instance_id=NEW.id AND p.submitted_at IS NOT NULL))
 ) THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_SUBMISSION_RECIPROCAL_HOLD'; END IF;
 RETURN NULL;
END;
$guard$;
CREATE CONSTRAINT TRIGGER xp_budget_submission_reciprocal
AFTER INSERT ON public.approval_instances DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_submission_reciprocal();
REVOKE ALL ON FUNCTION public.xp_budget_submission_shape(),public.xp_budget_submission_reciprocal() FROM PUBLIC;
DO $acl$
BEGIN
 IF has_function_privilege('xp_budget_ordinary','public.xp_project_budget_version_advance(uuid,uuid,bigint)','EXECUTE')
 OR has_function_privilege('xp_budget_ordinary','public.xp_budget_writer_scope_open(uuid,uuid[])','EXECUTE')
 OR pg_has_role('xp_budget_ordinary','xp_budget_executor','MEMBER')
 OR NOT has_function_privilege('xp_budget_executor','public.xp_project_budget_version_advance(uuid,uuid,bigint)','EXECUTE')
 OR NOT has_function_privilege('xp_budget_executor','public.xp_budget_writer_scope_open(uuid,uuid[])','EXECUTE')
 OR has_table_privilege('xp_budget_executor','public.xp_budget_writer_scopes','INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_executor','public.xp_project_budget_versions','INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_executor','public.approval_actions','INSERT,UPDATE,DELETE,TRUNCATE')
 THEN RAISE EXCEPTION 'XP_BUDGET_EXECUTOR_ACL_HOLD'; END IF;
END;
$acl$;
COMMIT;
