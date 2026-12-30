-- Dedicated isolated D06 final revision approval proof only; never a migration.
BEGIN;
SELECT set_config('xp_budget_fixture.expected_identity', :'fixture_identity', true);
DO $guard$
DECLARE t text:=current_setting('xp_budget_fixture.expected_identity',true);
BEGIN
 IF t IS NULL OR t !~ '^[a-f0-9]{32}$' OR current_database()<>'erp_xp_budget_'||t
 OR current_setting('xp_budget_fixture.identity',true) IS DISTINCT FROM t
 OR current_setting('server_version_num')::int<>170011
 OR to_regclass('public.xp_budget_writer_scopes') IS NULL
 THEN RAISE EXCEPTION 'XP_BUDGET_REVISION_FIXTURE_IDENTITY_HOLD'; END IF;
END;
$guard$;
CREATE ROLE xp_budget_revision_approver LOGIN PASSWORD :'revision_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
GRANT CONNECT ON DATABASE :"fixture_database" TO xp_budget_revision_approver;
GRANT USAGE ON SCHEMA public TO xp_budget_revision_approver;
GRANT EXECUTE ON FUNCTION public.xp_session_effective_expiry(uuid,uuid,uuid),public.xp_authority_epoch_shared(uuid),
 public.xp_project_budget_version_read(uuid,uuid),public.xp_project_budget_version_advance(uuid,uuid,bigint),
 public.xp_budget_writer_scope_open(uuid,uuid[]) TO xp_budget_revision_approver;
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
 TO xp_budget_revision_approver;
GRANT SELECT (id,approval_instance_id,source_approval_instance_id,source_posted_at) ON public.movement_correction_requests TO xp_budget_revision_approver;
GRANT SELECT (id,issue_id,sequence,mode,body_digest,approval_instance_id,workflow_digest,created_by_user_id,created_at)
 ON public.material_plan_issue_authorizations TO xp_budget_revision_approver;
-- The DEC-033 source recursion reaches the owning Cost BOQ as well.
GRANT SELECT ON public.boqs TO xp_budget_revision_approver;
GRANT UPDATE (updated_at) ON public.companies,public.projects,public.supplier_quotations,public.boqs TO xp_budget_revision_approver;
GRANT UPDATE (selected_at) ON public.quotation_awards TO xp_budget_revision_approver;
-- DEC-033 approval ancestry locks its THB source FOR SHARE. No revision edit.
GRANT UPDATE (revision_note) ON public.budget_revisions TO xp_budget_revision_approver;
GRANT UPDATE (approval_state,completed_at) ON public.approval_instances TO xp_budget_revision_approver;
GRANT INSERT ON public.approval_actions,public.audit_logs TO xp_budget_revision_approver;
CREATE FUNCTION public.xp_budget_revision_lock_only() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user='xp_budget_revision_approver' THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REVISION_SOURCE_LOCK_ONLY'; END IF;
 RETURN NEW;
END;
$guard$;
DO $guard$
DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['companies','projects','supplier_quotations','quotation_awards','budget_revisions','boqs'] LOOP
 EXECUTE format('CREATE TRIGGER aaa_xp_budget_revision_lock_only BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_budget_revision_lock_only()',tbl);
 END LOOP;
END;
$guard$;

CREATE FUNCTION public.xp_budget_revision_approval_target(aid uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $guard$
 SELECT r.id FROM public.budget_revisions r JOIN public.approval_instances a ON a.id=r.approval_instance_id
 WHERE a.id=aid AND a.company_id=r.company_id AND a.entity_id=r.id AND a.entity_type='BUDGET_REVISION'
  AND r.currency_code='THB' AND r.submitted_at IS NOT NULL AND r.submitted_by_user_id IS NOT NULL
  AND NOT EXISTS(SELECT 1 FROM public.budget_revisions n WHERE n.company_id=r.company_id AND n.project_id=r.project_id AND n.revision_no>r.revision_no)
  AND EXISTS(SELECT 1 FROM public.budget_revisions b JOIN public.approval_instances x ON x.id=b.approval_instance_id
    WHERE b.company_id=r.company_id AND b.project_id=r.project_id AND b.revision_no<r.revision_no
     AND x.company_id=r.company_id AND x.entity_type='BUDGET_REVISION' AND x.entity_id=b.id AND x.approval_state='APPROVED')
$guard$;
CREATE FUNCTION public.xp_budget_revision_approval_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user<>'xp_budget_revision_approver' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='approval_actions' THEN
  IF NEW.action<>'APPROVE' OR NEW.client_invoice_decision_order IS NOT NULL OR NEW.payment_decision_order IS NOT NULL
   OR NEW.direct_cost_decision_order IS NOT NULL OR NEW.forecast_decision_order IS NOT NULL OR NEW.project_variation_decision_order IS NOT NULL
   OR public.xp_budget_revision_approval_target(NEW.approval_instance_id) IS NULL
   OR NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.budget_revisions r ON r.approval_instance_id=a.id
      JOIN public.approval_steps st ON st.approval_workflow_id=a.approval_workflow_id AND st.step_no=a.current_step_no
      JOIN public.users u ON u.id=NEW.action_by_user_id AND u.company_id=a.company_id AND u.is_active
      JOIN public.user_roles ur ON ur.user_id=u.id AND ur.company_id=a.company_id
      JOIN public.roles role ON role.id=ur.role_id AND role.company_id=a.company_id AND role.is_active
      JOIN public.approval_step_roles sr ON sr.role_id=role.id AND sr.approval_step_id=st.id
      WHERE a.id=NEW.approval_instance_id AND a.approval_state='SUBMITTED' AND a.completed_at IS NULL AND st.id=NEW.approval_step_id
       AND u.id<>r.created_by_user_id AND u.id<>r.submitted_by_user_id
       AND NOT EXISTS(SELECT 1 FROM public.approval_steps nxt WHERE nxt.approval_workflow_id=a.approval_workflow_id AND nxt.step_no>st.step_no))
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REVISION_APPROVAL_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='approval_instances' THEN
  IF OLD.approval_state<>'SUBMITTED' OR OLD.completed_at IS NOT NULL OR NEW.approval_state<>'APPROVED' OR NEW.completed_at IS NULL
   OR public.xp_budget_revision_approval_target(OLD.id) IS NULL
   OR NOT EXISTS(SELECT 1 FROM public.approval_actions x JOIN public.approval_steps st
      ON st.id=x.approval_step_id AND st.approval_workflow_id=OLD.approval_workflow_id AND st.step_no=OLD.current_step_no
      WHERE x.approval_instance_id=OLD.id AND x.action='APPROVE' AND x.xmin=pg_current_xact_id()::xid AND x.action_at<=NEW.completed_at)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REVISION_APPROVAL_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='audit_logs' THEN
  IF NEW.entity_type<>'BUDGET_REVISION' OR NEW.action<>'APPROVAL_APPROVE' OR NEW.new_values->>'approvalState' IS DISTINCT FROM 'APPROVED'
   OR NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.approval_actions x ON x.approval_instance_id=a.id
      WHERE a.id::text=NEW.new_values->>'approvalInstanceId' AND a.company_id=NEW.company_id AND a.entity_id=NEW.entity_id
       AND public.xp_budget_revision_approval_target(a.id)=NEW.entity_id AND a.approval_state='APPROVED'
       AND a.xmin=pg_current_xact_id()::xid AND x.xmin=pg_current_xact_id()::xid
       AND x.action='APPROVE' AND x.action_by_user_id=NEW.actor_user_id AND NEW.occurred_at>=x.action_at)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REVISION_APPROVAL_SHAPE_HOLD'; END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REVISION_APPROVAL_SHAPE_HOLD'; END IF;
 RETURN NEW;
END;
$guard$;
CREATE FUNCTION public.xp_budget_revision_approval_reciprocal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE aid uuid;
BEGIN
 IF session_user<>'xp_budget_revision_approver' THEN RETURN NULL; END IF;
 IF TG_TABLE_NAME='approval_instances' THEN aid:=NEW.id;
 ELSIF TG_TABLE_NAME='approval_actions' THEN aid:=NEW.approval_instance_id;
 ELSE aid:=(NEW.new_values->>'approvalInstanceId')::uuid;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.approval_actions x ON x.approval_instance_id=a.id
  WHERE a.id=aid AND a.approval_state='APPROVED' AND a.xmin=pg_current_xact_id()::xid
   AND public.xp_budget_revision_approval_target(a.id)=a.entity_id AND x.action='APPROVE' AND x.xmin=pg_current_xact_id()::xid
   AND (SELECT count(*) FROM public.approval_actions y WHERE y.approval_instance_id=a.id AND y.xmin=pg_current_xact_id()::xid)=1
   AND (SELECT count(*) FROM public.audit_logs l WHERE l.company_id=a.company_id AND l.entity_id=a.entity_id
        AND l.entity_type='BUDGET_REVISION' AND l.action='APPROVAL_APPROVE' AND l.new_values->>'approvalState'='APPROVED')=1
   AND EXISTS(SELECT 1 FROM public.audit_logs l WHERE l.company_id=a.company_id AND l.entity_id=a.entity_id AND l.entity_type='BUDGET_REVISION'
        AND l.action='APPROVAL_APPROVE' AND l.actor_user_id=x.action_by_user_id AND l.xmin=pg_current_xact_id()::xid
        AND l.new_values->>'approvalInstanceId'=a.id::text AND l.new_values->>'approvalState'='APPROVED' AND l.occurred_at>=x.action_at)
 ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REVISION_APPROVAL_RECIPROCAL_HOLD'; END IF;
 RETURN NULL;
END;
$guard$;
DO $guard$
DECLARE tbl text; operation text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['approval_instances','approval_actions','audit_logs'] LOOP
 operation:=CASE WHEN tbl='approval_instances' THEN 'UPDATE' ELSE 'INSERT' END;
 EXECUTE format('CREATE TRIGGER xp_budget_revision_approval_shape BEFORE %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_budget_revision_approval_shape()',operation,tbl);
 EXECUTE format('CREATE CONSTRAINT TRIGGER xp_budget_revision_approval_reciprocal AFTER %s ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_revision_approval_reciprocal()',operation,tbl);
 END LOOP;
END;
$guard$;
REVOKE ALL ON FUNCTION public.xp_budget_revision_lock_only(),public.xp_budget_revision_approval_target(uuid),
 public.xp_budget_revision_approval_shape(),public.xp_budget_revision_approval_reciprocal() FROM PUBLIC;
DO $guard$
BEGIN
 IF EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname='xp_budget_revision_approver'))
 OR has_table_privilege('xp_budget_revision_approver','public.approval_instances','INSERT,UPDATE,DELETE,TRUNCATE')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
     WHERE a.attrelid='public.approval_instances'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('xp_budget_revision_approver',a.attrelid,a.attnum,'UPDATE')) IS DISTINCT FROM ARRAY['approval_state','completed_at']::text[]
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
     WHERE a.attrelid='public.budget_revisions'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('xp_budget_revision_approver',a.attrelid,a.attnum,'UPDATE')) IS DISTINCT FROM ARRAY['revision_note']::text[]
 OR has_table_privilege('xp_budget_revision_approver','public.budget_revisions','INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_revision_approver','public.boqs','INSERT,UPDATE,DELETE,TRUNCATE')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
     WHERE a.attrelid='public.boqs'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('xp_budget_revision_approver',a.attrelid,a.attnum,'UPDATE')) IS DISTINCT FROM ARRAY['updated_at']::text[]
 OR EXISTS(SELECT 1 FROM unnest(ARRAY['budget_revision_lines','purchase_orders','supplier_invoices','subcontract_certifications',
    'xp_budget_writer_scopes','xp_project_budget_versions']) AS r(tbl)
    WHERE has_any_column_privilege('xp_budget_revision_approver','public.'||r.tbl,'INSERT,UPDATE')
       OR has_table_privilege('xp_budget_revision_approver','public.'||r.tbl,'DELETE,TRUNCATE'))
 THEN RAISE EXCEPTION 'XP_BUDGET_REVISION_APPROVAL_ACL_HOLD'; END IF;
END;
$guard$;
COMMIT;
