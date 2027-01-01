-- Owned synthetic D05 submit identity only. Existing retained stage holds untouched.
BEGIN;
SELECT set_config('xp_budget_fixture.expected_identity', :'fixture_identity', true);
DO $guard$
DECLARE t text:=current_setting('xp_budget_fixture.expected_identity',true);
BEGIN
 IF t IS NULL OR t !~ '^[a-f0-9]{32}$' OR session_user<>'erp_ci' OR current_database()<>'erp_xp_budget_'||t
 OR current_setting('xp_budget_fixture.identity',true) IS DISTINCT FROM t OR current_setting('server_version_num')::int<>170011
 OR to_regclass('public.xp_budget_writer_scopes') IS NULL
 OR to_regprocedure('public.xp_budget_consolidated_stage_fixture_guard()') IS NULL
 THEN RAISE EXCEPTION 'XP_BUDGET_CONSOLIDATED_FIXTURE_IDENTITY_HOLD'; END IF;
END;
$guard$;
CREATE ROLE xp_budget_consolidated_submitter LOGIN PASSWORD :'consolidated_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
GRANT CONNECT ON DATABASE :"fixture_database" TO xp_budget_consolidated_submitter;
GRANT USAGE ON SCHEMA public TO xp_budget_consolidated_submitter;
GRANT EXECUTE ON FUNCTION public.xp_session_effective_expiry(uuid,uuid,uuid),public.xp_authority_epoch_shared(uuid),
 public.xp_project_budget_version_read(uuid,uuid),public.xp_project_budget_version_advance(uuid,uuid,bigint),
 public.xp_budget_writer_scope_open(uuid,uuid[]) TO xp_budget_consolidated_submitter;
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
 public.subcontract_agreements,public.subcontract_agreement_versions,public.subcontract_variations,public.subcontract_certifications,public.subcontract_work_orders,
 public.subcontract_claims,public.subcontract_claim_lines,public.subcontract_claim_assessments,
 public.payments,public.supplier_payment_allocations,public.subcontract_payment_allocations,
 public.direct_cost_postings,public.project_variations,public.cost_forecasts,public.cost_forecast_lines
 TO xp_budget_consolidated_submitter;
GRANT SELECT ON public.xp_po_operations TO xp_budget_consolidated_submitter;
GRANT INSERT ON public.xp_po_operations,public.approval_instances,public.audit_logs TO xp_budget_consolidated_submitter;
GRANT UPDATE (approval_instance_id,submitted_by_user_id,submitted_at,updated_at) ON public.purchase_orders TO xp_budget_consolidated_submitter;
GRANT UPDATE (updated_at) ON public.companies,public.projects,public.supplier_quotations TO xp_budget_consolidated_submitter;
GRANT UPDATE (selected_at) ON public.quotation_awards TO xp_budget_consolidated_submitter;
CREATE FUNCTION public.xp_budget_consolidated_lock_only() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user='xp_budget_consolidated_submitter' THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CONSOLIDATED_SOURCE_LOCK_ONLY'; END IF;
 RETURN NEW;
END;
$guard$;
DO $guard$
DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['companies','projects','supplier_quotations','quotation_awards'] LOOP
 EXECUTE format('CREATE TRIGGER aaa_xp_budget_consolidated_lock_only BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_budget_consolidated_lock_only()',tbl);
 END LOOP;
END;
$guard$;
CREATE FUNCTION public.xp_budget_consolidated_submit_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE target uuid; p record; pid uuid; projects jsonb;
BEGIN
 IF session_user<>'xp_budget_consolidated_submitter' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='purchase_orders' THEN target:=OLD.id;
 ELSIF TG_TABLE_NAME='xp_po_operations' THEN target:=NEW.purchase_order_id;
 ELSE target:=NEW.entity_id; END IF;
 SELECT * INTO p FROM public.purchase_orders WHERE id=target;
 IF NOT FOUND OR p.company_id<>NEW.company_id OR p.scope_kind<>'CONSOLIDATED' OR p.project_id IS NOT NULL OR p.currency_code<>'THB' OR p.cancelled_at IS NOT NULL
 OR EXISTS(SELECT 1 FROM public.purchase_orders later WHERE later.company_id=p.company_id AND later.po_number=p.po_number AND later.revision_no>p.revision_no)
 OR (SELECT count(DISTINCT l.allocation_project_id) FROM public.purchase_order_lines l WHERE l.purchase_order_id=p.id)<2
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CONSOLIDATED_SUBMIT_SHAPE_HOLD'; END IF;
 FOR pid IN SELECT DISTINCT l.allocation_project_id FROM public.purchase_order_lines l JOIN public.purchase_orders q ON q.id=l.purchase_order_id
   WHERE q.company_id=p.company_id AND q.po_number=p.po_number ORDER BY 1
 LOOP
  IF pid IS NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CONSOLIDATED_SUBMIT_SHAPE_HOLD'; END IF;
  PERFORM public.xp_budget_require_project(p.company_id,pid);
 END LOOP;
 IF TG_TABLE_NAME='approval_instances' THEN
  IF p.approval_instance_id IS NOT NULL OR p.submitted_at IS NOT NULL OR NEW.entity_type<>'PURCHASE_ORDER'
   OR NEW.approval_state<>'SUBMITTED' OR NEW.completed_at IS NOT NULL
   OR NOT EXISTS(SELECT 1 FROM public.approval_workflows w JOIN public.approval_steps st ON st.approval_workflow_id=w.id
     WHERE w.id=NEW.approval_workflow_id AND w.company_id=p.company_id AND w.entity_type=NEW.entity_type AND w.is_active
      AND st.step_no=NEW.current_step_no AND st.step_no=(SELECT min(s.step_no) FROM public.approval_steps s WHERE s.approval_workflow_id=w.id))
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CONSOLIDATED_SUBMIT_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='purchase_orders' THEN
  IF OLD.approval_instance_id IS NOT NULL OR OLD.submitted_at IS NOT NULL OR OLD.submitted_by_user_id IS NOT NULL
   OR NEW.submitted_at IS NULL OR NEW.submitted_by_user_id IS NULL
   OR NOT EXISTS(SELECT 1 FROM public.approval_instances a WHERE a.id=NEW.approval_instance_id AND a.company_id=p.company_id
     AND a.entity_id=p.id AND a.entity_type='PURCHASE_ORDER' AND a.approval_state='SUBMITTED' AND a.completed_at IS NULL
     AND a.xmin=pg_current_xact_id()::xid)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CONSOLIDATED_SUBMIT_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='xp_po_operations' THEN
  IF NEW.action<>'SUBMIT' OR NEW.actor_user_id IS DISTINCT FROM p.submitted_by_user_id OR p.submitted_at IS NULL
   OR NOT EXISTS(SELECT 1 FROM public.user_sessions s JOIN public.users u ON u.id=s.user_id WHERE s.id=NEW.origin_session_id
      AND s.user_id=NEW.actor_user_id AND s.revoked_at IS NULL AND s.expires_at>now() AND u.company_id=p.company_id AND u.is_active)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CONSOLIDATED_SUBMIT_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='audit_logs' THEN
  SELECT to_jsonb(ARRAY(SELECT DISTINCT l.allocation_project_id FROM public.purchase_order_lines l JOIN public.purchase_orders q ON q.id=l.purchase_order_id
    WHERE q.company_id=p.company_id AND q.po_number=p.po_number ORDER BY 1)) INTO projects;
  IF NEW.entity_type<>'PURCHASE_ORDER' OR NEW.action<>'SUBMIT' OR NEW.actor_user_id IS DISTINCT FROM p.submitted_by_user_id
   OR NEW.new_values->>'approvalInstanceId' IS DISTINCT FROM p.approval_instance_id::text
   OR NEW.new_values->'projectIds' IS DISTINCT FROM projects
   OR NOT EXISTS(SELECT 1 FROM public.xp_po_operations o WHERE o.company_id=p.company_id AND o.purchase_order_id=p.id
     AND o.action='SUBMIT' AND o.actor_user_id=NEW.actor_user_id AND o.xmin=pg_current_xact_id()::xid)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CONSOLIDATED_SUBMIT_SHAPE_HOLD'; END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CONSOLIDATED_SUBMIT_SHAPE_HOLD'; END IF;
 RETURN NEW;
END;
$guard$;
CREATE FUNCTION public.xp_budget_consolidated_submit_reciprocal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE target uuid;
BEGIN
 IF session_user<>'xp_budget_consolidated_submitter' THEN RETURN NULL; END IF;
 IF TG_TABLE_NAME='purchase_orders' THEN target:=NEW.id;
 ELSIF TG_TABLE_NAME='xp_po_operations' THEN target:=NEW.purchase_order_id;
 ELSE target:=NEW.entity_id; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.purchase_orders p
  JOIN public.approval_instances a ON a.id=p.approval_instance_id AND a.company_id=p.company_id AND a.entity_id=p.id
  JOIN public.xp_po_operations o ON o.company_id=p.company_id AND o.purchase_order_id=p.id AND o.action='SUBMIT'
  WHERE p.id=target AND p.scope_kind='CONSOLIDATED' AND p.submitted_by_user_id=o.actor_user_id AND p.submitted_at IS NOT NULL
   AND p.xmin=pg_current_xact_id()::xid AND a.xmin=pg_current_xact_id()::xid AND o.xmin=pg_current_xact_id()::xid
   AND a.entity_type='PURCHASE_ORDER' AND a.approval_state='SUBMITTED' AND a.completed_at IS NULL
   AND (SELECT count(*) FROM public.approval_instances i WHERE i.company_id=p.company_id AND i.entity_type='PURCHASE_ORDER' AND i.entity_id=p.id)=1
   AND (SELECT count(*) FROM public.audit_logs l WHERE l.company_id=p.company_id AND l.entity_type='PURCHASE_ORDER' AND l.entity_id=p.id AND l.action='SUBMIT')=1
   AND EXISTS(SELECT 1 FROM public.audit_logs l WHERE l.company_id=p.company_id AND l.entity_type='PURCHASE_ORDER' AND l.entity_id=p.id
    AND l.action='SUBMIT' AND l.actor_user_id=o.actor_user_id AND l.xmin=pg_current_xact_id()::xid AND l.new_values->>'approvalInstanceId'=a.id::text)
 ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CONSOLIDATED_SUBMIT_RECIPROCAL_HOLD'; END IF;
 RETURN NULL;
END;
$guard$;
DO $guard$
DECLARE tbl text; operation text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['purchase_orders','approval_instances','xp_po_operations','audit_logs'] LOOP
 operation:=CASE WHEN tbl='purchase_orders' THEN 'UPDATE' ELSE 'INSERT' END;
 EXECUTE format('CREATE TRIGGER xp_budget_consolidated_submit_shape BEFORE %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_budget_consolidated_submit_shape()',operation,tbl);
 EXECUTE format('CREATE CONSTRAINT TRIGGER xp_budget_consolidated_submit_reciprocal AFTER %s ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_consolidated_submit_reciprocal()',operation,tbl);
 END LOOP;
END;
$guard$;
REVOKE ALL ON FUNCTION public.xp_budget_consolidated_lock_only(),public.xp_budget_consolidated_submit_shape(),
 public.xp_budget_consolidated_submit_reciprocal() FROM PUBLIC;
DO $guard$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='xp_budget_consolidated_submitter'))
 OR has_table_privilege('xp_budget_consolidated_submitter','public.purchase_orders','INSERT,UPDATE,DELETE,TRUNCATE')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
     WHERE a.attrelid='public.purchase_orders'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('xp_budget_consolidated_submitter',a.attrelid,a.attnum,'UPDATE')) IS DISTINCT FROM ARRAY['approval_instance_id','submitted_at','submitted_by_user_id','updated_at']::text[]
 OR has_table_privilege('xp_budget_consolidated_submitter','public.xp_po_operations','UPDATE,DELETE,TRUNCATE')
 OR EXISTS(SELECT 1 FROM unnest(ARRAY['purchase_order_lines','approval_actions','supplier_invoices','budget_revisions','budget_revision_lines',
    'xp_budget_writer_scopes','xp_project_budget_versions']) AS r(tbl)
    WHERE has_any_column_privilege('xp_budget_consolidated_submitter','public.'||r.tbl,'INSERT,UPDATE')
       OR has_table_privilege('xp_budget_consolidated_submitter','public.'||r.tbl,'DELETE,TRUNCATE'))
 THEN RAISE EXCEPTION 'XP_BUDGET_CONSOLIDATED_SUBMIT_ACL_HOLD'; END IF;
END;
$guard$;
COMMIT;
