-- Dedicated D04 synthetic terminal certification decision identities only.
BEGIN;
SELECT set_config('xp_budget_fixture.expected_identity', :'fixture_identity', true);
DO $guard$
DECLARE t text:=current_setting('xp_budget_fixture.expected_identity',true);
BEGIN
 IF t IS NULL OR t !~ '^[a-f0-9]{32}$' OR session_user<>'erp_ci' OR current_database()<>'erp_xp_budget_'||t
 OR current_setting('xp_budget_fixture.identity',true) IS DISTINCT FROM t OR current_setting('server_version_num')::int<>170011
 OR to_regclass('public.xp_budget_writer_scopes') IS NULL
 THEN RAISE EXCEPTION 'XP_BUDGET_CERTIFICATION_DECISION_IDENTITY_HOLD'; END IF;
END;
$guard$;
CREATE ROLE xp_budget_certification_approver LOGIN PASSWORD :'certification_approval_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
CREATE ROLE xp_budget_certification_rejector LOGIN PASSWORD :'certification_rejection_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
GRANT CONNECT ON DATABASE :"fixture_database" TO xp_budget_certification_approver,xp_budget_certification_rejector;
GRANT USAGE ON SCHEMA public TO xp_budget_certification_approver,xp_budget_certification_rejector;
GRANT EXECUTE ON FUNCTION public.xp_session_effective_expiry(uuid,uuid,uuid),public.xp_authority_epoch_shared(uuid),public.xp_project_budget_version_read(uuid,uuid),
 public.xp_project_budget_version_advance(uuid,uuid,bigint),public.xp_budget_writer_scope_open(uuid,uuid[])
 TO xp_budget_certification_approver,xp_budget_certification_rejector;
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
 TO xp_budget_certification_approver,xp_budget_certification_rejector;
GRANT SELECT ON public.subcontract_action_replays,public.subcontract_physical_claims TO xp_budget_certification_approver,xp_budget_certification_rejector;
GRANT SELECT (id,approval_instance_id,source_approval_instance_id,source_posted_at) ON public.movement_correction_requests TO xp_budget_certification_approver,xp_budget_certification_rejector;
GRANT SELECT (id,issue_id,sequence,mode,body_digest,approval_instance_id,workflow_digest,created_by_user_id,created_at)
 ON public.material_plan_issue_authorizations TO xp_budget_certification_approver,xp_budget_certification_rejector;
GRANT UPDATE (updated_at) ON public.companies,public.projects,public.supplier_quotations,public.subcontract_agreements,public.subcontract_claims
 TO xp_budget_certification_approver,xp_budget_certification_rejector;
GRANT UPDATE (selected_at) ON public.quotation_awards TO xp_budget_certification_approver,xp_budget_certification_rejector;
GRANT UPDATE (approval_state,completed_at) ON public.approval_instances TO xp_budget_certification_approver,xp_budget_certification_rejector;
GRANT INSERT ON public.approval_actions,public.audit_logs,public.subcontract_action_replays TO xp_budget_certification_approver,xp_budget_certification_rejector;
GRANT UPDATE (state,assessed_amount_snapshot,retention_rate_snapshot,retention_cap_snapshot,retained_before_snapshot,
 retained_amount,net_certified_amount,approved_by_user_id,approved_at,decided_at,updated_at) ON public.subcontract_certifications TO xp_budget_certification_approver;
GRANT UPDATE (state,rejected_by_user_id,rejected_at,rejection_reason,decided_at,updated_at)
 ON public.subcontract_certifications TO xp_budget_certification_rejector;
CREATE FUNCTION public.xp_budget_certification_decision_lock_only() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user IN ('xp_budget_certification_approver','xp_budget_certification_rejector') THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_DECISION_SOURCE_LOCK_ONLY';
 END IF;
 RETURN NEW;
END;
$guard$;
DO $guard$
DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['companies','projects','supplier_quotations','quotation_awards','subcontract_agreements','subcontract_claims'] LOOP
 EXECUTE format('CREATE TRIGGER aaa_xp_budget_certification_decision_lock_only BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_budget_certification_decision_lock_only()',tbl);
 END LOOP;
END;
$guard$;
CREATE FUNCTION public.xp_budget_certification_decision_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE act text; terminal text; target uuid; c record; aid uuid;
BEGIN
 IF session_user NOT IN ('xp_budget_certification_approver','xp_budget_certification_rejector') THEN RETURN NEW; END IF;
 act:=CASE WHEN session_user='xp_budget_certification_approver' THEN 'APPROVE' ELSE 'REJECT' END;
 terminal:=CASE WHEN act='APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END;
 IF TG_TABLE_NAME='approval_actions' THEN
  SELECT entity_id INTO target FROM public.approval_instances WHERE id=NEW.approval_instance_id AND entity_type='SUBCONTRACT_CERTIFICATION';
 ELSIF TG_TABLE_NAME='subcontract_certifications' THEN target:=OLD.id;
 ELSE target:=NEW.entity_id; END IF;
 SELECT * INTO c FROM public.subcontract_certifications WHERE id=target;
 IF NOT FOUND OR c.currency_code<>'THB' OR c.approval_instance_id IS NULL OR c.submitted_at IS NULL OR c.submitted_by_user_id IS NULL OR c.reversed_at IS NOT NULL
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_DECISION_SHAPE_HOLD'; END IF;
 aid:=c.approval_instance_id;
 PERFORM public.xp_budget_require_project(c.company_id,c.project_id);
 IF TG_TABLE_NAME='subcontract_action_replays' THEN
  IF NEW.company_id<>c.company_id OR NEW.entity_type<>'SUBCONTRACT_CERTIFICATION' OR NEW.action_type<>'CERTIFICATION_'||act
   OR NEW.payload_hash !~ '^[a-f0-9]{64}$' OR c.state<>'SUBMITTED' OR NEW.user_id IN (c.created_by_user_id,c.submitted_by_user_id)
   OR NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=NEW.user_id AND u.company_id=c.company_id AND u.is_active)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_DECISION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='approval_actions' THEN
  IF c.state<>'SUBMITTED' OR NEW.approval_instance_id<>aid OR NEW.action<>act
   OR NEW.client_invoice_decision_order IS NOT NULL OR NEW.payment_decision_order IS NOT NULL OR NEW.direct_cost_decision_order IS NOT NULL
   OR NEW.forecast_decision_order IS NOT NULL OR NEW.project_variation_decision_order IS NOT NULL
   OR NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.approval_steps st ON st.approval_workflow_id=a.approval_workflow_id AND st.step_no=a.current_step_no
      JOIN public.users u ON u.id=NEW.action_by_user_id AND u.company_id=a.company_id AND u.is_active
      JOIN public.user_roles ur ON ur.user_id=u.id AND ur.company_id=a.company_id JOIN public.roles r ON r.id=ur.role_id AND r.company_id=a.company_id AND r.is_active
      JOIN public.approval_step_roles sr ON sr.role_id=r.id AND sr.approval_step_id=st.id
      WHERE a.id=aid AND a.company_id=c.company_id AND a.entity_id=c.id AND a.entity_type='SUBCONTRACT_CERTIFICATION'
       AND a.approval_state='SUBMITTED' AND a.completed_at IS NULL AND st.id=NEW.approval_step_id
       AND u.id<>c.created_by_user_id AND u.id<>c.submitted_by_user_id
       AND (act='REJECT' OR NOT EXISTS(SELECT 1 FROM public.approval_steps n WHERE n.approval_workflow_id=a.approval_workflow_id AND n.step_no>st.step_no)))
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_DECISION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='approval_instances' THEN
  IF c.state<>'SUBMITTED' OR OLD.id<>aid OR OLD.approval_state<>'SUBMITTED' OR OLD.completed_at IS NOT NULL
   OR NEW.approval_state<>terminal OR NEW.completed_at IS NULL
   OR NOT EXISTS(SELECT 1 FROM public.approval_actions x JOIN public.approval_steps st ON st.id=x.approval_step_id
     AND st.approval_workflow_id=OLD.approval_workflow_id AND st.step_no=OLD.current_step_no
     WHERE x.approval_instance_id=aid AND x.action=act AND x.xmin=pg_current_xact_id()::xid AND x.action_at<=NEW.completed_at)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_DECISION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='subcontract_certifications' THEN
  IF OLD.state<>'SUBMITTED' OR NEW.state<>terminal OR NEW.decided_at IS NULL
   OR NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.approval_actions x ON x.approval_instance_id=a.id
      WHERE a.id=aid AND a.company_id=c.company_id AND a.entity_id=c.id AND a.entity_type='SUBCONTRACT_CERTIFICATION'
       AND a.approval_state=terminal AND a.xmin=pg_current_xact_id()::xid AND x.action=act AND x.xmin=pg_current_xact_id()::xid
       AND x.action_by_user_id=CASE WHEN act='APPROVE' THEN NEW.approved_by_user_id ELSE NEW.rejected_by_user_id END)
   OR (act='APPROVE' AND (NEW.approved_at IS NULL OR NEW.assessed_amount_snapshot IS NULL OR NEW.retained_amount IS NULL
       OR NEW.net_certified_amount IS NULL OR NEW.retained_amount<0 OR NEW.net_certified_amount<0 OR NEW.retained_amount+NEW.net_certified_amount<>c.certified_gross))
   OR (act='REJECT' AND (NEW.rejected_at IS NULL OR NEW.rejection_reason IS NULL))
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_DECISION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='audit_logs' THEN
  IF NEW.company_id<>c.company_id OR NEW.entity_type<>'SUBCONTRACT_CERTIFICATION' OR NEW.action<>'APPROVAL_'||act OR c.state<>terminal
   OR NEW.new_values->>'approvalInstanceId' IS DISTINCT FROM aid::text OR NEW.new_values->>'approvalState' IS DISTINCT FROM terminal
   OR NOT EXISTS(SELECT 1 FROM public.approval_actions x WHERE x.approval_instance_id=aid AND x.action=act
      AND x.xmin=pg_current_xact_id()::xid AND x.action_by_user_id=NEW.actor_user_id)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_DECISION_SHAPE_HOLD'; END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_DECISION_SHAPE_HOLD'; END IF;
 RETURN NEW;
END;
$guard$;
CREATE FUNCTION public.xp_budget_certification_decision_reciprocal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE act text; terminal text; target uuid;
BEGIN
 IF session_user NOT IN ('xp_budget_certification_approver','xp_budget_certification_rejector') THEN RETURN NULL; END IF;
 act:=CASE WHEN session_user='xp_budget_certification_approver' THEN 'APPROVE' ELSE 'REJECT' END;
 terminal:=CASE WHEN act='APPROVE' THEN 'APPROVED' ELSE 'REJECTED' END;
 IF TG_TABLE_NAME='approval_actions' THEN SELECT entity_id INTO target FROM public.approval_instances WHERE id=NEW.approval_instance_id;
 ELSIF TG_TABLE_NAME='subcontract_certifications' THEN target:=NEW.id;
 ELSE target:=NEW.entity_id; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.subcontract_certifications c JOIN public.approval_instances a ON a.id=c.approval_instance_id
  JOIN public.approval_actions x ON x.approval_instance_id=a.id
  WHERE c.id=target AND c.state=terminal AND a.approval_state=terminal AND a.entity_id=c.id AND a.company_id=c.company_id
   AND a.entity_type='SUBCONTRACT_CERTIFICATION' AND c.xmin=pg_current_xact_id()::xid AND a.xmin=pg_current_xact_id()::xid
   AND x.action=act AND x.xmin=pg_current_xact_id()::xid
   AND (SELECT count(*) FROM public.approval_actions y WHERE y.approval_instance_id=a.id AND y.xmin=pg_current_xact_id()::xid)=1
   AND (SELECT count(*) FROM public.subcontract_action_replays r WHERE r.company_id=c.company_id AND r.entity_id=c.id
     AND r.entity_type='SUBCONTRACT_CERTIFICATION' AND r.action_type='CERTIFICATION_'||act AND r.xmin=pg_current_xact_id()::xid)=1
   AND EXISTS(SELECT 1 FROM public.subcontract_action_replays r WHERE r.company_id=c.company_id AND r.entity_id=c.id
      AND r.entity_type='SUBCONTRACT_CERTIFICATION' AND r.action_type='CERTIFICATION_'||act AND r.user_id=x.action_by_user_id AND r.xmin=pg_current_xact_id()::xid)
   AND (SELECT count(*) FROM public.audit_logs l WHERE l.company_id=c.company_id AND l.entity_id=c.id AND l.entity_type='SUBCONTRACT_CERTIFICATION'
      AND l.action='APPROVAL_'||act AND l.new_values->>'approvalState'=terminal)=1
   AND EXISTS(SELECT 1 FROM public.audit_logs l WHERE l.company_id=c.company_id AND l.entity_id=c.id AND l.entity_type='SUBCONTRACT_CERTIFICATION'
      AND l.action='APPROVAL_'||act AND l.actor_user_id=x.action_by_user_id AND l.new_values->>'approvalInstanceId'=a.id::text
      AND l.new_values->>'approvalState'=terminal AND l.xmin=pg_current_xact_id()::xid)
 ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CERTIFICATION_DECISION_RECIPROCAL_HOLD'; END IF;
 RETURN NULL;
END;
$guard$;
DO $guard$
DECLARE tbl text; operation text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['approval_instances','approval_actions','subcontract_certifications','subcontract_action_replays','audit_logs'] LOOP
 operation:=CASE WHEN tbl IN ('approval_instances','subcontract_certifications') THEN 'UPDATE' ELSE 'INSERT' END;
 EXECUTE format('CREATE TRIGGER xp_budget_certification_decision_shape BEFORE %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_budget_certification_decision_shape()',operation,tbl);
 EXECUTE format('CREATE CONSTRAINT TRIGGER xp_budget_certification_decision_reciprocal AFTER %s ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_certification_decision_reciprocal()',operation,tbl);
 END LOOP;
END;
$guard$;
REVOKE ALL ON FUNCTION public.xp_budget_certification_decision_lock_only(),public.xp_budget_certification_decision_shape(),
 public.xp_budget_certification_decision_reciprocal() FROM PUBLIC;
DO $guard$
DECLARE role text;
BEGIN
 FOREACH role IN ARRAY ARRAY['xp_budget_certification_approver','xp_budget_certification_rejector'] LOOP
  IF EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=role))
   OR has_table_privilege(role,'public.subcontract_certifications','INSERT,UPDATE,DELETE,TRUNCATE')
   OR has_any_column_privilege(role,'public.subcontract_certifications','INSERT')
   OR has_column_privilege(role,'public.subcontract_certifications','certified_gross','UPDATE')
   OR has_column_privilege(role,'public.subcontract_certifications','approval_instance_id','UPDATE')
   OR has_table_privilege(role,'public.approval_instances','INSERT,UPDATE,DELETE,TRUNCATE')
   OR EXISTS(SELECT 1 FROM unnest(ARRAY['purchase_orders','supplier_invoices','subcontract_claim_lines','subcontract_claim_assessments','subcontract_work_orders',
    'budget_revisions','budget_revision_lines','xp_budget_writer_scopes','xp_project_budget_versions']) AS r(tbl)
    WHERE has_any_column_privilege(role,'public.'||r.tbl,'INSERT,UPDATE') OR has_table_privilege(role,'public.'||r.tbl,'DELETE,TRUNCATE'))
  THEN RAISE EXCEPTION 'XP_BUDGET_CERTIFICATION_DECISION_ACL_HOLD'; END IF;
 END LOOP;
 IF has_column_privilege('xp_budget_certification_approver','public.subcontract_certifications','rejected_at','UPDATE')
 OR has_column_privilege('xp_budget_certification_rejector','public.subcontract_certifications','retained_amount','UPDATE')
 THEN RAISE EXCEPTION 'XP_BUDGET_CERTIFICATION_DECISION_ACL_HOLD'; END IF;
END;
$guard$;
COMMIT;
