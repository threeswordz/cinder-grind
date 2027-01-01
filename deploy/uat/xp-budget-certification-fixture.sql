-- Isolated migrated D04 certification-submission principal only. Never a migration.
BEGIN;
SELECT set_config('xp_budget_fixture.expected_identity', :'fixture_identity', true);
DO $guard$
DECLARE t text:=current_setting('xp_budget_fixture.expected_identity',true);
BEGIN
 IF t IS NULL OR t !~ '^[a-f0-9]{32}$' OR current_database()<>'erp_xp_budget_'||t
 OR current_setting('xp_budget_fixture.identity',true) IS DISTINCT FROM t
 OR current_setting('server_version_num')::int<>170011
 OR to_regclass('public.xp_budget_writer_scopes') IS NULL
 THEN RAISE EXCEPTION 'XP_BUDGET_CERTIFICATION_FIXTURE_IDENTITY_HOLD'; END IF;
END;
$guard$;
CREATE ROLE xp_budget_certification_submitter LOGIN PASSWORD :'certification_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
GRANT CONNECT ON DATABASE :"fixture_database" TO xp_budget_certification_submitter;
GRANT USAGE ON SCHEMA public TO xp_budget_certification_submitter;
GRANT EXECUTE ON FUNCTION public.xp_session_effective_expiry(uuid,uuid,uuid),public.xp_authority_epoch_shared(uuid),
 public.xp_project_budget_version_read(uuid,uuid),
 public.xp_project_budget_version_advance(uuid,uuid,bigint),
 public.xp_budget_writer_scope_open(uuid,uuid[]) TO xp_budget_certification_submitter;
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
 TO xp_budget_certification_submitter;
GRANT SELECT ON public.subcontract_action_replays,public.subcontract_physical_claims TO xp_budget_certification_submitter;
-- FOR UPDATE/SHARE privileges are lock-only. No mutation of the source claim,
-- reviewed commercial ceiling, approved work order or financial source.
GRANT UPDATE (updated_at) ON public.companies,public.projects,public.supplier_quotations,
 public.subcontract_agreements,public.subcontract_claims TO xp_budget_certification_submitter;
GRANT UPDATE (selected_at) ON public.quotation_awards TO xp_budget_certification_submitter;
GRANT UPDATE (state,approval_instance_id,submitted_by_user_id,submitted_at,updated_at)
 ON public.subcontract_certifications TO xp_budget_certification_submitter;
GRANT INSERT ON public.approval_instances,public.subcontract_action_replays,public.audit_logs TO xp_budget_certification_submitter;

CREATE FUNCTION public.xp_budget_certification_lock_only() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user='xp_budget_certification_submitter' THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_SOURCE_LOCK_ONLY';
 END IF;
 RETURN NEW;
END;
$guard$;
DO $guard$
DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['companies','projects','supplier_quotations','quotation_awards','subcontract_agreements','subcontract_claims'] LOOP
 EXECUTE format('CREATE TRIGGER aaa_xp_budget_certification_lock_only BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_budget_certification_lock_only()',tbl);
 END LOOP;
END;
$guard$;
CREATE FUNCTION public.xp_budget_certification_submit_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE target uuid; c record;
BEGIN
 IF session_user<>'xp_budget_certification_submitter' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='subcontract_certifications' THEN target:=OLD.id;
 ELSE target:=NEW.entity_id; END IF;
 SELECT * INTO c FROM public.subcontract_certifications WHERE id=target;
 IF NOT FOUND OR c.currency_code<>'THB' OR c.reversed_at IS NOT NULL OR c.company_id<>NEW.company_id
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_SHAPE_HOLD'; END IF;
 PERFORM public.xp_budget_require_project(c.company_id,c.project_id);
 IF TG_TABLE_NAME='approval_instances' THEN
  IF NEW.entity_type<>'SUBCONTRACT_CERTIFICATION' OR c.state<>'DRAFT' OR c.approval_instance_id IS NOT NULL
    OR NEW.approval_state<>'SUBMITTED' OR NEW.completed_at IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM public.approval_workflows w JOIN public.approval_steps st ON st.approval_workflow_id=w.id
      WHERE w.id=NEW.approval_workflow_id AND w.company_id=c.company_id AND w.entity_type=NEW.entity_type AND w.is_active
       AND st.step_no=NEW.current_step_no AND st.step_no=(SELECT min(s.step_no) FROM public.approval_steps s WHERE s.approval_workflow_id=w.id))
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='subcontract_action_replays' THEN
  IF NEW.entity_type<>'SUBCONTRACT_CERTIFICATION' OR NEW.action_type<>'CERTIFICATION_SUBMIT'
   OR NEW.payload_hash !~ '^[a-f0-9]{64}$' OR c.state<>'DRAFT' OR c.approval_instance_id IS NOT NULL
   OR NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=NEW.user_id AND u.company_id=c.company_id AND u.is_active)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='subcontract_certifications' THEN
  IF OLD.state<>'DRAFT' OR OLD.approval_instance_id IS NOT NULL OR OLD.submitted_at IS NOT NULL
   OR NEW.state<>'SUBMITTED' OR NEW.submitted_at IS NULL OR NEW.submitted_by_user_id IS NULL
   OR NOT EXISTS(SELECT 1 FROM public.approval_instances a WHERE a.id=NEW.approval_instance_id
    AND a.company_id=OLD.company_id AND a.entity_id=OLD.id AND a.entity_type='SUBCONTRACT_CERTIFICATION'
    AND a.approval_state='SUBMITTED' AND a.completed_at IS NULL AND a.xmin=pg_current_xact_id()::xid)
   OR NOT EXISTS(SELECT 1 FROM public.subcontract_action_replays r WHERE r.company_id=OLD.company_id
    AND r.entity_id=OLD.id AND r.entity_type='SUBCONTRACT_CERTIFICATION' AND r.action_type='CERTIFICATION_SUBMIT'
    AND r.user_id=NEW.submitted_by_user_id AND r.xmin=pg_current_xact_id()::xid)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='audit_logs' THEN
  IF NEW.entity_type<>'SUBCONTRACT_CERTIFICATION' OR NEW.action<>'SUBMIT' OR c.state<>'SUBMITTED'
   OR NEW.actor_user_id IS DISTINCT FROM c.submitted_by_user_id
   OR NEW.new_values->>'approvalInstanceId' IS DISTINCT FROM c.approval_instance_id::text
   OR NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.approval_workflows w ON w.id=a.approval_workflow_id
     WHERE a.id=c.approval_instance_id AND a.entity_id=c.id AND a.company_id=c.company_id AND a.approval_state='SUBMITTED'
       AND a.xmin=pg_current_xact_id()::xid AND w.workflow_code=NEW.new_values->>'workflowCode')
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_SHAPE_HOLD'; END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_SHAPE_HOLD'; END IF;
 RETURN NEW;
END;
$guard$;
CREATE FUNCTION public.xp_budget_certification_submit_reciprocal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE target uuid;
BEGIN
 IF session_user<>'xp_budget_certification_submitter' THEN RETURN NULL; END IF;
 IF TG_TABLE_NAME='subcontract_certifications' THEN target:=NEW.id;
 ELSE target:=NEW.entity_id; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.subcontract_certifications c
  JOIN public.approval_instances a ON a.id=c.approval_instance_id AND a.company_id=c.company_id AND a.entity_id=c.id
  JOIN public.approval_workflows w ON w.id=a.approval_workflow_id AND w.company_id=c.company_id
  WHERE c.id=target AND c.state='SUBMITTED' AND c.currency_code='THB' AND c.xmin=pg_current_xact_id()::xid
   AND a.entity_type='SUBCONTRACT_CERTIFICATION' AND a.approval_state='SUBMITTED' AND a.completed_at IS NULL
   AND a.xmin=pg_current_xact_id()::xid AND c.submitted_by_user_id IS NOT NULL AND c.submitted_at IS NOT NULL
   AND (SELECT count(*) FROM public.approval_instances i WHERE i.company_id=c.company_id AND i.entity_type='SUBCONTRACT_CERTIFICATION' AND i.entity_id=c.id)=1
   AND (SELECT count(*) FROM public.subcontract_action_replays r WHERE r.company_id=c.company_id AND r.entity_type='SUBCONTRACT_CERTIFICATION'
         AND r.entity_id=c.id AND r.action_type='CERTIFICATION_SUBMIT')=1
   AND EXISTS(SELECT 1 FROM public.subcontract_action_replays r WHERE r.company_id=c.company_id AND r.entity_type='SUBCONTRACT_CERTIFICATION'
     AND r.entity_id=c.id AND r.action_type='CERTIFICATION_SUBMIT' AND r.user_id=c.submitted_by_user_id AND r.xmin=pg_current_xact_id()::xid)
   AND (SELECT count(*) FROM public.audit_logs l WHERE l.company_id=c.company_id AND l.entity_type='SUBCONTRACT_CERTIFICATION' AND l.entity_id=c.id AND l.action='SUBMIT')=1
   AND EXISTS(SELECT 1 FROM public.audit_logs l WHERE l.company_id=c.company_id AND l.entity_type='SUBCONTRACT_CERTIFICATION' AND l.entity_id=c.id
     AND l.action='SUBMIT' AND l.actor_user_id=c.submitted_by_user_id AND l.xmin=pg_current_xact_id()::xid
     AND l.new_values->>'approvalInstanceId'=a.id::text AND l.new_values->>'workflowCode'=w.workflow_code)
 ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_RECIPROCAL_HOLD'; END IF;
 RETURN NULL;
END;
$guard$;
DO $guard$
DECLARE tbl text; operation text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['subcontract_certifications','approval_instances','subcontract_action_replays','audit_logs'] LOOP
 operation:=CASE WHEN tbl='subcontract_certifications' THEN 'UPDATE' ELSE 'INSERT' END;
 EXECUTE format('CREATE TRIGGER xp_budget_certification_submit_shape BEFORE %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_budget_certification_submit_shape()',operation,tbl);
 EXECUTE format('CREATE CONSTRAINT TRIGGER xp_budget_certification_submit_reciprocal AFTER %s ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_certification_submit_reciprocal()',operation,tbl);
 END LOOP;
END;
$guard$;
REVOKE ALL ON FUNCTION public.xp_budget_certification_lock_only(),public.xp_budget_certification_submit_shape(),
 public.xp_budget_certification_submit_reciprocal() FROM PUBLIC;
DO $guard$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='xp_budget_certification_submitter'))
 OR has_table_privilege('xp_budget_certification_submitter','public.subcontract_certifications','INSERT,UPDATE,DELETE,TRUNCATE')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
     WHERE a.attrelid='public.subcontract_certifications'::regclass AND a.attnum>0 AND NOT a.attisdropped
     AND has_column_privilege('xp_budget_certification_submitter',a.attrelid,a.attnum,'UPDATE'))
     IS DISTINCT FROM ARRAY['approval_instance_id','state','submitted_at','submitted_by_user_id','updated_at']::text[]
 OR EXISTS(SELECT 1 FROM unnest(ARRAY['subcontract_claim_lines','subcontract_claim_assessments','subcontract_work_orders','subcontract_variations',
    'purchase_orders','supplier_invoices','approval_actions','xp_budget_writer_scopes','xp_project_budget_versions']) AS r(tbl)
    WHERE has_any_column_privilege('xp_budget_certification_submitter','public.'||r.tbl,'INSERT,UPDATE')
       OR has_table_privilege('xp_budget_certification_submitter','public.'||r.tbl,'DELETE,TRUNCATE'))
 THEN RAISE EXCEPTION 'XP_BUDGET_CERTIFICATION_ACL_HOLD'; END IF;
END;
$guard$;
COMMIT;
