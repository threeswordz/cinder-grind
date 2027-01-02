-- Owned migrated fixture only. Not a migration or retained ERP grant.
-- Invoke with psql -v fixture_identity -v executor_password -v ordinary_password -v rejector_password -v amender_password -v canceller_password -v po_rejector_password.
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
CREATE ROLE xp_budget_rejector LOGIN PASSWORD :'rejector_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
CREATE ROLE xp_budget_ordinary LOGIN PASSWORD :'ordinary_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
CREATE ROLE xp_budget_po_amender LOGIN PASSWORD :'amender_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
CREATE ROLE xp_budget_po_rejector LOGIN PASSWORD :'po_rejector_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
CREATE ROLE xp_budget_po_canceller LOGIN PASSWORD :'canceller_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CONNECT,TEMPORARY ON DATABASE :"fixture_database" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"fixture_database" TO xp_budget_executor,xp_budget_ordinary,xp_budget_rejector,xp_budget_po_amender,xp_budget_po_canceller,xp_budget_po_rejector;
GRANT USAGE ON SCHEMA public TO xp_budget_executor,xp_budget_ordinary,xp_budget_rejector,xp_budget_po_amender,xp_budget_po_canceller,xp_budget_po_rejector;
-- Neither role owns tables, is a member of the other role, or may provision roles.
-- Ordinary connections have no protected writer or CAS/scope EXECUTE grants.
GRANT SELECT ON public.client_invoices,public.supplier_invoices,public.purchase_orders,public.approval_instances TO xp_budget_ordinary;
-- Executor is dedicated to the three fixed internal submission commands, NOT
-- issued to the general API or to any ordinary database session.
GRANT EXECUTE ON FUNCTION public.xp_session_effective_expiry(uuid,uuid,uuid),public.xp_authority_epoch_shared(uuid),
 public.xp_project_budget_version_read(uuid,uuid),
 public.xp_project_budget_version_advance(uuid,uuid,bigint),
 public.xp_budget_writer_scope_open(uuid,uuid[]) TO xp_budget_executor,xp_budget_rejector,xp_budget_po_amender,xp_budget_po_canceller,xp_budget_po_rejector;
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
 TO xp_budget_executor,xp_budget_rejector,xp_budget_po_amender,xp_budget_po_canceller,xp_budget_po_rejector;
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
GRANT UPDATE (updated_at) ON public.companies,public.projects,public.supplier_quotations TO xp_budget_executor,xp_budget_rejector,xp_budget_po_amender,xp_budget_po_canceller,xp_budget_po_rejector;
GRANT UPDATE (selected_at) ON public.quotation_awards TO xp_budget_executor,xp_budget_rejector,xp_budget_po_amender,xp_budget_po_canceller,xp_budget_po_rejector;
CREATE FUNCTION public.xp_budget_lock_only_reject() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user IN ('xp_budget_executor','xp_budget_rejector','xp_budget_po_amender','xp_budget_po_canceller','xp_budget_po_rejector') THEN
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
-- Independent fixed supplier rejection lane, isolated from submission and
-- ordinary sessions. No write to source money, posting, cancellation or other
-- decision types; reciprocal action, source, audit and replay stay atomic.
GRANT UPDATE (state,rejected_by_user_id,rejected_at,decided_at,rejection_reason,updated_at)
 ON public.supplier_invoices TO xp_budget_rejector;
GRANT UPDATE (approval_state,completed_at) ON public.approval_instances TO xp_budget_rejector;
GRANT INSERT ON public.approval_actions,public.audit_logs,public.finance_action_replays TO xp_budget_rejector;
-- Existing invoker-rights SS16 guards run on every approval update, including
-- a supplier invoice. Permit only the four lookup/order columns they read;
-- never grant the disposable rejector movement request payloads or DML.
GRANT SELECT (id,approval_instance_id,source_approval_instance_id,source_posted_at)
 ON public.movement_correction_requests TO xp_budget_rejector,xp_budget_po_amender,xp_budget_po_rejector;
-- mpi_action_receipt runs at commit for every approval action. The existing
-- invoker-rights function SELECTs the entire authorization row to determine
-- whether the action is an MPI action. Pin the current nine read columns,
-- not a table-wide grant (future columns must not be admitted implicitly).
-- No authorization row is created for the supplier rejection.
GRANT SELECT (id,issue_id,sequence,mode,body_digest,approval_instance_id,
 workflow_digest,created_by_user_id,created_at)
 ON public.material_plan_issue_authorizations TO xp_budget_rejector,xp_budget_po_amender,xp_budget_po_rejector;
CREATE FUNCTION public.xp_budget_rejection_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user<>'xp_budget_rejector' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='approval_actions' THEN
   IF NEW.action IS DISTINCT FROM 'REJECT' OR NEW.client_invoice_decision_order IS NOT NULL
      OR NEW.payment_decision_order IS NOT NULL OR NEW.direct_cost_decision_order IS NOT NULL
      OR NEW.forecast_decision_order IS NOT NULL OR NEW.project_variation_decision_order IS NOT NULL OR NOT EXISTS(
     SELECT 1 FROM public.approval_instances a JOIN public.supplier_invoices i
       ON i.id=a.entity_id AND i.company_id=a.company_id AND i.approval_instance_id=a.id
     JOIN public.approval_steps st ON st.approval_workflow_id=a.approval_workflow_id AND st.step_no=a.current_step_no
     JOIN public.users u ON u.id=NEW.action_by_user_id AND u.company_id=a.company_id AND u.is_active
     JOIN public.user_roles ur ON ur.user_id=u.id AND ur.company_id=a.company_id
     JOIN public.roles r ON r.id=ur.role_id AND r.company_id=a.company_id AND r.is_active
     JOIN public.approval_step_roles sr ON sr.role_id=r.id AND sr.approval_step_id=st.id
     WHERE a.id=NEW.approval_instance_id AND a.entity_type='SUPPLIER_INVOICE'
       AND a.approval_state='SUBMITTED' AND i.state='SUBMITTED'
       AND st.id=NEW.approval_step_id AND i.created_by_user_id<>u.id)
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REJECTION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='approval_instances' THEN
   IF OLD.entity_type<>'SUPPLIER_INVOICE' OR OLD.approval_state<>'SUBMITTED'
      OR NEW.approval_state IS DISTINCT FROM 'REJECTED' OR OLD.completed_at IS NOT NULL OR NEW.completed_at IS NULL
      OR NOT EXISTS(SELECT 1 FROM public.supplier_invoices i WHERE i.id=OLD.entity_id AND i.company_id=OLD.company_id
        AND i.approval_instance_id=OLD.id AND i.state='SUBMITTED')
      OR NOT EXISTS(SELECT 1 FROM public.approval_actions x JOIN public.approval_steps s ON s.id=x.approval_step_id
        WHERE x.approval_instance_id=OLD.id AND x.action='REJECT' AND s.approval_workflow_id=OLD.approval_workflow_id AND s.step_no=OLD.current_step_no)
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REJECTION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='supplier_invoices' THEN
   IF OLD.state<>'SUBMITTED' OR NEW.state IS DISTINCT FROM 'REJECTED' OR NEW.rejected_at IS NULL
      OR NEW.decided_at IS DISTINCT FROM NEW.rejected_at OR NEW.rejected_by_user_id IS NULL
      OR NEW.approved_at IS NOT NULL OR NEW.approved_by_user_id IS NOT NULL
      OR NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.approval_actions x ON x.approval_instance_id=a.id
        JOIN public.approval_steps s ON s.id=x.approval_step_id
        WHERE a.id=NEW.approval_instance_id AND a.company_id=NEW.company_id AND a.entity_id=NEW.id
          AND a.entity_type='SUPPLIER_INVOICE' AND a.approval_state='REJECTED' AND a.completed_at IS NOT NULL
          AND s.approval_workflow_id=a.approval_workflow_id AND s.step_no=a.current_step_no
          AND x.action='REJECT' AND x.action_by_user_id=NEW.rejected_by_user_id
          AND date_trunc('milliseconds',x.action_at)=NEW.rejected_at AND x.comment IS NOT DISTINCT FROM NEW.rejection_reason)
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REJECTION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='audit_logs' THEN
   IF NEW.entity_type<>'SUPPLIER_INVOICE' OR NEW.action<>'REJECT' OR NOT EXISTS(
       SELECT 1 FROM public.supplier_invoices i WHERE i.company_id=NEW.company_id AND i.id=NEW.entity_id
         AND i.state='REJECTED' AND i.rejected_by_user_id=NEW.actor_user_id)
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REJECTION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='finance_action_replays' THEN
   IF NEW.entity_type<>'SUPPLIER_INVOICE' OR NEW.action_type<>'SUPPLIER_INVOICE_REJECT' OR NOT EXISTS(
       SELECT 1 FROM public.supplier_invoices i WHERE i.company_id=NEW.company_id AND i.id=NEW.entity_id AND i.state='SUBMITTED')
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REJECTION_SHAPE_HOLD'; END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REJECTION_SHAPE_HOLD'; END IF;
 RETURN NEW;
END;
$guard$;
CREATE TRIGGER xp_budget_rejection_shape BEFORE INSERT ON public.approval_actions FOR EACH ROW EXECUTE FUNCTION public.xp_budget_rejection_shape();
CREATE TRIGGER xp_budget_rejection_shape BEFORE UPDATE ON public.approval_instances FOR EACH ROW EXECUTE FUNCTION public.xp_budget_rejection_shape();
CREATE TRIGGER xp_budget_rejection_shape BEFORE UPDATE ON public.supplier_invoices FOR EACH ROW EXECUTE FUNCTION public.xp_budget_rejection_shape();
CREATE TRIGGER xp_budget_rejection_shape BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.xp_budget_rejection_shape();
CREATE TRIGGER xp_budget_rejection_shape BEFORE INSERT ON public.finance_action_replays FOR EACH ROW EXECUTE FUNCTION public.xp_budget_rejection_shape();
CREATE FUNCTION public.xp_budget_rejection_reciprocal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user='xp_budget_rejector' AND NOT EXISTS(
   SELECT 1 FROM public.approval_instances a JOIN public.supplier_invoices i
     ON i.id=a.entity_id AND i.company_id=a.company_id AND i.approval_instance_id=a.id
   WHERE a.id=NEW.approval_instance_id AND a.entity_type='SUPPLIER_INVOICE'
     AND a.approval_state='REJECTED' AND i.state='REJECTED' AND i.rejected_by_user_id=NEW.action_by_user_id
     AND (SELECT count(*) FROM public.approval_actions x WHERE x.approval_instance_id=a.id AND x.action='REJECT')=1
     AND EXISTS(SELECT 1 FROM public.audit_logs l WHERE l.company_id=i.company_id AND l.entity_id=i.id AND l.entity_type='SUPPLIER_INVOICE' AND l.action='REJECT' AND l.actor_user_id=NEW.action_by_user_id)
     AND EXISTS(SELECT 1 FROM public.finance_action_replays r WHERE r.company_id=i.company_id AND r.entity_id=i.id AND r.entity_type='SUPPLIER_INVOICE' AND r.action_type='SUPPLIER_INVOICE_REJECT' AND r.user_id=NEW.action_by_user_id)
 ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REJECTION_RECIPROCAL_HOLD'; END IF;
 RETURN NULL;
END;
$guard$;
CREATE CONSTRAINT TRIGGER xp_budget_rejection_reciprocal AFTER INSERT ON public.approval_actions
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_rejection_reciprocal();
-- A directly inserted replay or audit cannot commit without the reciprocal
-- rejected source in this same transaction. No orphan replay/audit evidence.
CREATE FUNCTION public.xp_budget_rejection_invoice_evidence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE actor uuid;
BEGIN
 IF session_user<>'xp_budget_rejector' THEN RETURN NULL; END IF;
 IF TG_TABLE_NAME='audit_logs' THEN actor:=NEW.actor_user_id;
 ELSIF TG_TABLE_NAME='finance_action_replays' THEN actor:=NEW.user_id;
 ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REJECTION_RECIPROCAL_HOLD'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.supplier_invoices i JOIN public.approval_instances a
      ON a.id=i.approval_instance_id AND a.company_id=i.company_id AND a.entity_id=i.id
      JOIN public.approval_actions x ON x.approval_instance_id=a.id AND x.action='REJECT'
      WHERE i.company_id=NEW.company_id AND i.id=NEW.entity_id AND i.state='REJECTED'
        AND i.rejected_by_user_id=actor AND a.entity_type='SUPPLIER_INVOICE' AND a.approval_state='REJECTED'
        AND x.action_by_user_id=actor AND x.xmin=pg_current_xact_id()::xid)
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_REJECTION_RECIPROCAL_HOLD'; END IF;
 RETURN NULL;
END;
$guard$;
CREATE CONSTRAINT TRIGGER xp_budget_rejection_invoice_evidence AFTER INSERT ON public.audit_logs
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_rejection_invoice_evidence();
CREATE CONSTRAINT TRIGGER xp_budget_rejection_invoice_evidence AFTER INSERT ON public.finance_action_replays
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_rejection_invoice_evidence();
REVOKE ALL ON FUNCTION public.xp_budget_rejection_shape(),public.xp_budget_rejection_reciprocal(),public.xp_budget_rejection_invoice_evidence() FROM PUBLIC;
-- Separate final amendment-approval principal. It can append one terminal
-- action and its two existing audit receipts, but cannot edit PO headers,
-- quantities, approval workflow definitions, or any Finance source.
GRANT UPDATE (approval_state,completed_at) ON public.approval_instances TO xp_budget_po_amender;
-- bindXpApprovalSource takes a real NOWAIT PO header row lock. PostgreSQL
-- requires UPDATE on one column even for a lock; every actual amender update
-- is denied by this separate trigger (submission executor unaffected).
GRANT UPDATE (updated_at) ON public.purchase_orders TO xp_budget_po_amender;
CREATE FUNCTION public.xp_budget_amender_header_lock_only() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $amend$
BEGIN
 IF session_user='xp_budget_po_amender' THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_AMENDMENT_HEADER_LOCK_ONLY';
 END IF;
 RETURN NEW;
END;
$amend$;
CREATE TRIGGER aaa_xp_budget_amender_header_lock_only BEFORE UPDATE ON public.purchase_orders
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_amender_header_lock_only();
REVOKE ALL ON FUNCTION public.xp_budget_amender_header_lock_only() FROM PUBLIC;
GRANT INSERT ON public.approval_actions,public.audit_logs TO xp_budget_po_amender;
-- Resolve the exact immediate predecessor and the latest submitted revision.
-- Only an approved predecessor may be replaced; scope is opened for the
-- complete persisted family by the existing domain-writer guard.
CREATE FUNCTION public.xp_budget_amendment_target(aid uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $amend$
 SELECT p.id FROM public.approval_instances a
 JOIN public.purchase_orders p ON p.id=a.entity_id AND p.company_id=a.company_id AND p.approval_instance_id=a.id
 JOIN public.purchase_orders prior ON prior.id=p.previous_revision_id AND prior.company_id=p.company_id
  AND prior.project_id IS NOT DISTINCT FROM p.project_id AND prior.po_number=p.po_number AND prior.revision_no=p.revision_no-1
 JOIN public.approval_instances olda ON olda.id=prior.approval_instance_id AND olda.company_id=p.company_id
  AND olda.entity_id=prior.id AND olda.entity_type='PURCHASE_ORDER' AND olda.approval_state='APPROVED'
 WHERE a.id=aid AND a.entity_type='PURCHASE_ORDER' AND (
   (p.scope_kind='SINGLE_PROJECT' AND prior.scope_kind='SINGLE_PROJECT' AND p.project_id IS NOT NULL)
   OR (p.scope_kind='CONSOLIDATED' AND prior.scope_kind='CONSOLIDATED' AND p.project_id IS NULL AND prior.project_id IS NULL
    AND (SELECT count(DISTINCT l.allocation_project_id) FROM public.purchase_order_lines l WHERE l.purchase_order_id=p.id)>=2
    AND (SELECT count(DISTINCT l.allocation_project_id) FROM public.purchase_order_lines l WHERE l.purchase_order_id=prior.id)>=2
    AND NOT EXISTS(SELECT 1 FROM public.purchase_order_lines l WHERE l.purchase_order_id IN (p.id,prior.id)
     AND (l.allocation_company_id IS DISTINCT FROM p.company_id OR l.allocation_project_id IS NULL)))
   )
   AND p.revision_no>0 AND p.currency_code='THB' AND prior.currency_code='THB'
   AND p.cancelled_at IS NULL AND prior.cancelled_at IS NULL AND p.submitted_at IS NOT NULL
   AND NOT EXISTS(SELECT 1 FROM public.purchase_orders later WHERE later.company_id=p.company_id
     AND later.po_number=p.po_number AND later.revision_no>p.revision_no)
$amend$;
CREATE FUNCTION public.xp_budget_amendment_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $amend$
BEGIN
 IF session_user<>'xp_budget_po_amender' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='approval_actions' THEN
   IF NEW.action<>'APPROVE' OR NEW.client_invoice_decision_order IS NOT NULL
      OR NEW.payment_decision_order IS NOT NULL OR NEW.direct_cost_decision_order IS NOT NULL
      OR NEW.forecast_decision_order IS NOT NULL OR NEW.project_variation_decision_order IS NOT NULL
      OR public.xp_budget_amendment_target(NEW.approval_instance_id) IS NULL
      OR NOT EXISTS(
       SELECT 1 FROM public.approval_instances a JOIN public.purchase_orders p ON p.approval_instance_id=a.id
       JOIN public.approval_steps st ON st.approval_workflow_id=a.approval_workflow_id AND st.step_no=a.current_step_no
       JOIN public.users u ON u.id=NEW.action_by_user_id AND u.company_id=a.company_id AND u.is_active
       JOIN public.user_roles ur ON ur.user_id=u.id AND ur.company_id=a.company_id
       JOIN public.roles r ON r.id=ur.role_id AND r.company_id=a.company_id AND r.is_active
       JOIN public.approval_step_roles sr ON sr.role_id=r.id AND sr.approval_step_id=st.id
       WHERE a.id=NEW.approval_instance_id AND a.approval_state='SUBMITTED' AND st.id=NEW.approval_step_id
        AND u.id<>p.submitted_by_user_id AND u.id<>p.created_by_user_id
        AND NOT EXISTS(SELECT 1 FROM public.approval_steps later WHERE later.approval_workflow_id=a.approval_workflow_id AND later.step_no>a.current_step_no))
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_AMENDMENT_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='approval_instances' THEN
   IF OLD.approval_state<>'SUBMITTED' OR OLD.completed_at IS NOT NULL
      OR NEW.approval_state<>'APPROVED' OR NEW.completed_at IS NULL OR public.xp_budget_amendment_target(OLD.id) IS NULL
      OR NOT EXISTS(SELECT 1 FROM public.approval_steps st WHERE st.approval_workflow_id=OLD.approval_workflow_id
        AND st.step_no=OLD.current_step_no AND NOT EXISTS(SELECT 1 FROM public.approval_steps later
        WHERE later.approval_workflow_id=OLD.approval_workflow_id AND later.step_no>OLD.current_step_no)
        AND st.required_approvals<=(SELECT count(DISTINCT x.action_by_user_id) FROM public.approval_actions x
          WHERE x.approval_instance_id=OLD.id AND x.approval_step_id=st.id AND x.action='APPROVE')
        AND EXISTS(SELECT 1 FROM public.approval_actions x WHERE x.approval_instance_id=OLD.id
          AND x.approval_step_id=st.id AND x.action='APPROVE' AND x.xmin=pg_current_xact_id()::xid))
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_AMENDMENT_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='audit_logs' THEN
   IF NEW.entity_type<>'PURCHASE_ORDER' OR NEW.action NOT IN ('PUR01_FINAL_QUOTE_POLICY','APPROVAL_APPROVE')
     OR NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.approval_actions x ON x.approval_instance_id=a.id
       WHERE a.id::text=NEW.new_values->>'approvalInstanceId' AND a.entity_id=NEW.entity_id AND a.company_id=NEW.company_id
        AND a.approval_state='APPROVED' AND a.xmin=pg_current_xact_id()::xid
        AND x.action='APPROVE' AND x.action_by_user_id=NEW.actor_user_id AND x.xmin=pg_current_xact_id()::xid
        AND public.xp_budget_amendment_target(a.id)=NEW.entity_id
        AND (NEW.action<>'APPROVAL_APPROVE' OR NEW.new_values->>'approvalState'='APPROVED'))
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_AMENDMENT_SHAPE_HOLD'; END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_AMENDMENT_SHAPE_HOLD'; END IF;
 RETURN NEW;
END;
$amend$;
CREATE TRIGGER xp_budget_amendment_shape BEFORE INSERT ON public.approval_actions
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_amendment_shape();
CREATE TRIGGER xp_budget_amendment_shape BEFORE UPDATE ON public.approval_instances
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_amendment_shape();
CREATE TRIGGER xp_budget_amendment_shape BEFORE INSERT ON public.audit_logs
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_amendment_shape();
CREATE FUNCTION public.xp_budget_amendment_reciprocal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $amend$
BEGIN
 IF session_user='xp_budget_po_amender' AND NOT EXISTS(
   SELECT 1 FROM public.approval_instances a
   WHERE a.id=NEW.approval_instance_id AND a.approval_state='APPROVED' AND a.xmin=pg_current_xact_id()::xid
    AND public.xp_budget_amendment_target(a.id)=a.entity_id
    AND (SELECT count(*) FROM public.audit_logs l WHERE l.entity_type='PURCHASE_ORDER' AND l.company_id=a.company_id
      AND l.entity_id=a.entity_id AND l.actor_user_id=NEW.action_by_user_id AND l.xmin=pg_current_xact_id()::xid
      AND l.action='PUR01_FINAL_QUOTE_POLICY')=1
    AND (SELECT count(*) FROM public.audit_logs l WHERE l.entity_type='PURCHASE_ORDER' AND l.company_id=a.company_id
      AND l.entity_id=a.entity_id AND l.actor_user_id=NEW.action_by_user_id AND l.xmin=pg_current_xact_id()::xid
      AND l.action='APPROVAL_APPROVE')=1
 ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_AMENDMENT_RECIPROCAL_HOLD'; END IF;
 RETURN NULL;
END;
$amend$;
CREATE CONSTRAINT TRIGGER xp_budget_amendment_reciprocal AFTER INSERT ON public.approval_actions
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_amendment_reciprocal();
REVOKE ALL ON FUNCTION public.xp_budget_amendment_target(uuid),public.xp_budget_amendment_shape(),public.xp_budget_amendment_reciprocal() FROM PUBLIC;
-- Fixed, non-routed direct PO rejection fixture. This role can lock the
-- header, but only the shared approval action, terminal state and exact audit
-- may change; no PO, finance, posting, approval-definition or cancellation DML.
GRANT UPDATE (updated_at) ON public.purchase_orders TO xp_budget_po_rejector;
GRANT UPDATE (approval_state,completed_at) ON public.approval_instances TO xp_budget_po_rejector;
GRANT INSERT ON public.approval_actions,public.audit_logs TO xp_budget_po_rejector;
CREATE FUNCTION public.xp_budget_po_rejection_target(aid uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $reject$
 SELECT p.id FROM public.approval_instances a
 JOIN public.purchase_orders p ON p.approval_instance_id=a.id AND p.id=a.entity_id AND p.company_id=a.company_id
 WHERE a.id=aid AND a.entity_type='PURCHASE_ORDER' AND p.scope_kind='SINGLE_PROJECT'
 AND p.currency_code='THB' AND p.project_id IS NOT NULL AND p.cancelled_at IS NULL
 AND p.submitted_at IS NOT NULL AND p.submitted_by_user_id IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM public.purchase_orders later WHERE later.company_id=p.company_id
    AND later.po_number=p.po_number AND later.revision_no>p.revision_no)
$reject$;
CREATE FUNCTION public.xp_budget_po_rejection_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $reject$
BEGIN
 IF session_user<>'xp_budget_po_rejector' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='purchase_orders' THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_PO_REJECTION_HEADER_LOCK_ONLY';
 ELSIF TG_TABLE_NAME='approval_actions' THEN
   IF NEW.action IS DISTINCT FROM 'REJECT' OR NEW.client_invoice_decision_order IS NOT NULL
      OR NEW.payment_decision_order IS NOT NULL OR NEW.direct_cost_decision_order IS NOT NULL
      OR NEW.forecast_decision_order IS NOT NULL OR NEW.project_variation_decision_order IS NOT NULL
      OR public.xp_budget_po_rejection_target(NEW.approval_instance_id) IS NULL
      OR NOT EXISTS(
       SELECT 1 FROM public.approval_instances a JOIN public.purchase_orders p ON p.approval_instance_id=a.id
       JOIN public.approval_steps st ON st.approval_workflow_id=a.approval_workflow_id AND st.step_no=a.current_step_no
       JOIN public.users u ON u.id=NEW.action_by_user_id AND u.company_id=a.company_id AND u.is_active
       JOIN public.user_roles ur ON ur.user_id=u.id AND ur.company_id=a.company_id
       JOIN public.roles r ON r.id=ur.role_id AND r.company_id=a.company_id AND r.is_active
       JOIN public.approval_step_roles sr ON sr.role_id=r.id AND sr.approval_step_id=st.id
       WHERE a.id=NEW.approval_instance_id AND a.approval_state='SUBMITTED' AND a.completed_at IS NULL
        AND st.id=NEW.approval_step_id AND u.id<>p.submitted_by_user_id AND u.id<>p.created_by_user_id)
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_PO_REJECTION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='approval_instances' THEN
   IF OLD.approval_state IS DISTINCT FROM 'SUBMITTED' OR OLD.completed_at IS NOT NULL
      OR NEW.approval_state IS DISTINCT FROM 'REJECTED' OR NEW.completed_at IS NULL
      OR public.xp_budget_po_rejection_target(OLD.id) IS NULL
      OR NOT EXISTS(SELECT 1 FROM public.approval_actions x JOIN public.approval_steps st
        ON st.id=x.approval_step_id AND st.approval_workflow_id=OLD.approval_workflow_id AND st.step_no=OLD.current_step_no
        WHERE x.approval_instance_id=OLD.id AND x.action='REJECT' AND x.xmin=pg_current_xact_id()::xid
        AND x.action_at<=NEW.completed_at)
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_PO_REJECTION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='audit_logs' THEN
   IF NEW.entity_type IS DISTINCT FROM 'PURCHASE_ORDER' OR NEW.action IS DISTINCT FROM 'APPROVAL_REJECT'
      OR NEW.new_values->>'approvalState' IS DISTINCT FROM 'REJECTED'
      OR NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.approval_actions x ON x.approval_instance_id=a.id
        WHERE a.id::text=NEW.new_values->>'approvalInstanceId' AND a.entity_id=NEW.entity_id AND a.company_id=NEW.company_id
        AND a.approval_state='REJECTED' AND a.xmin=pg_current_xact_id()::xid
        AND x.action='REJECT' AND x.action_by_user_id=NEW.actor_user_id AND x.xmin=pg_current_xact_id()::xid
        AND NEW.occurred_at>=x.action_at AND public.xp_budget_po_rejection_target(a.id)=NEW.entity_id)
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_PO_REJECTION_SHAPE_HOLD'; END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_PO_REJECTION_SHAPE_HOLD'; END IF;
 RETURN NEW;
END;
$reject$;
CREATE TRIGGER aaa_xp_budget_po_rejection_header BEFORE UPDATE ON public.purchase_orders
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_po_rejection_shape();
CREATE TRIGGER xp_budget_po_rejection_shape BEFORE INSERT ON public.approval_actions
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_po_rejection_shape();
CREATE TRIGGER xp_budget_po_rejection_shape BEFORE UPDATE ON public.approval_instances
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_po_rejection_shape();
CREATE TRIGGER xp_budget_po_rejection_shape BEFORE INSERT ON public.audit_logs
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_po_rejection_shape();
-- A valid action alone, terminal instance alone or duplicate/orphan audit
-- cannot commit. Check the same transaction and unique reciprocal history.
CREATE FUNCTION public.xp_budget_po_rejection_reciprocal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $reject$
DECLARE aid uuid;
BEGIN
 IF session_user<>'xp_budget_po_rejector' THEN RETURN NULL; END IF;
 IF TG_TABLE_NAME='approval_actions' THEN aid:=NEW.approval_instance_id;
 ELSIF TG_TABLE_NAME='approval_instances' THEN aid:=NEW.id;
 ELSIF TG_TABLE_NAME='audit_logs' THEN aid:=(NEW.new_values->>'approvalInstanceId')::uuid;
 ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_PO_REJECTION_RECIPROCAL_HOLD'; END IF;
 IF NOT EXISTS(
  SELECT 1 FROM public.approval_instances a JOIN public.approval_actions x ON x.approval_instance_id=a.id
  WHERE a.id=aid AND a.approval_state='REJECTED' AND a.xmin=pg_current_xact_id()::xid
    AND public.xp_budget_po_rejection_target(a.id)=a.entity_id
    AND x.action='REJECT' AND x.xmin=pg_current_xact_id()::xid
    AND (SELECT count(*) FROM public.approval_actions y WHERE y.approval_instance_id=a.id AND y.action='REJECT')=1
    AND (SELECT count(*) FROM public.audit_logs l WHERE l.company_id=a.company_id AND l.entity_id=a.entity_id
      AND l.entity_type='PURCHASE_ORDER' AND l.action='APPROVAL_REJECT')=1
    AND EXISTS(SELECT 1 FROM public.audit_logs l WHERE l.company_id=a.company_id AND l.entity_id=a.entity_id
      AND l.entity_type='PURCHASE_ORDER' AND l.action='APPROVAL_REJECT' AND l.actor_user_id=x.action_by_user_id
      AND l.xmin=pg_current_xact_id()::xid AND l.new_values->>'approvalInstanceId'=a.id::text
      AND l.new_values->>'approvalState'='REJECTED' AND l.occurred_at>=x.action_at)
 ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_PO_REJECTION_RECIPROCAL_HOLD'; END IF;
 RETURN NULL;
END;
$reject$;
CREATE CONSTRAINT TRIGGER xp_budget_po_rejection_reciprocal AFTER INSERT ON public.approval_actions
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_po_rejection_reciprocal();
CREATE CONSTRAINT TRIGGER xp_budget_po_rejection_reciprocal AFTER UPDATE ON public.approval_instances
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_po_rejection_reciprocal();
CREATE CONSTRAINT TRIGGER xp_budget_po_rejection_reciprocal AFTER INSERT ON public.audit_logs
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_po_rejection_reciprocal();
REVOKE ALL ON FUNCTION public.xp_budget_po_rejection_target(uuid),public.xp_budget_po_rejection_shape(),public.xp_budget_po_rejection_reciprocal() FROM PUBLIC;
-- Fixed isolated PUR10 finalization principal. No approval-state, amount,
-- Finance, receipt, workflow, settings or ordinary user mutation privileges.
GRANT SELECT (id,company_id,setting_key,setting_value) ON public.system_settings TO xp_budget_po_canceller;
GRANT SELECT (id,company_id,purchase_order_id) ON public.receiving_deliveries TO xp_budget_po_canceller;
GRANT SELECT (id,company_id,purchase_order_id) ON public.xp_delivery_roots TO xp_budget_po_canceller;
GRANT UPDATE (cancelled_by_user_id,cancelled_at,cancellation_reason,updated_at) ON public.purchase_orders TO xp_budget_po_canceller;
GRANT INSERT ON public.audit_logs TO xp_budget_po_canceller;
CREATE FUNCTION public.xp_budget_cancellation_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $cancel$
BEGIN
 IF session_user<>'xp_budget_po_canceller' THEN RETURN NEW; END IF;
 IF TG_TABLE_NAME='purchase_orders' THEN
   IF OLD.cancelled_at IS NOT NULL OR OLD.cancelled_by_user_id IS NOT NULL OR OLD.cancellation_reason IS NOT NULL
     OR NEW.cancelled_at IS NULL OR NEW.cancelled_by_user_id IS NULL OR NEW.cancellation_reason IS NULL
     OR OLD.currency_code<>'THB'
     OR NOT ((OLD.scope_kind='SINGLE_PROJECT' AND OLD.project_id IS NOT NULL)
       OR (OLD.scope_kind='CONSOLIDATED' AND OLD.project_id IS NULL
        AND (SELECT count(DISTINCT l.allocation_project_id) FROM public.purchase_order_lines l WHERE l.purchase_order_id=OLD.id)>=2
        AND NOT EXISTS(SELECT 1 FROM public.purchase_order_lines l WHERE l.purchase_order_id=OLD.id
          AND (l.allocation_company_id IS DISTINCT FROM OLD.company_id OR l.allocation_project_id IS NULL))))
     OR NOT EXISTS(SELECT 1 FROM public.approval_instances a WHERE a.id=OLD.approval_instance_id AND a.entity_id=OLD.id AND a.company_id=OLD.company_id AND a.entity_type='PURCHASE_ORDER' AND a.approval_state='APPROVED')
     OR EXISTS(SELECT 1 FROM public.purchase_orders p WHERE p.company_id=OLD.company_id AND p.po_number=OLD.po_number AND p.revision_no>OLD.revision_no)
     OR EXISTS(SELECT 1 FROM public.purchase_orders p JOIN public.goods_receipts gr ON gr.purchase_order_id=p.id WHERE p.company_id=OLD.company_id AND p.po_number=OLD.po_number)
     OR EXISTS(SELECT 1 FROM public.purchase_orders p JOIN public.receiving_deliveries d ON d.purchase_order_id=p.id WHERE p.company_id=OLD.company_id AND p.po_number=OLD.po_number)
     OR EXISTS(SELECT 1 FROM public.purchase_orders p JOIN public.xp_delivery_roots d ON d.purchase_order_id=p.id WHERE p.company_id=OLD.company_id AND p.po_number=OLD.po_number)
     OR EXISTS(SELECT 1 FROM public.purchase_orders p JOIN public.purchase_order_lines l ON l.purchase_order_id=p.id JOIN public.supplier_invoice_items i ON i.purchase_order_line_id=l.id WHERE p.company_id=OLD.company_id AND p.po_number=OLD.po_number)
     OR NOT EXISTS(SELECT 1 FROM public.audit_logs ben JOIN public.system_settings s ON s.company_id=ben.company_id AND s.setting_key='PUR10_NAMED_ACTORS_V1'
       WHERE ben.company_id=OLD.company_id AND ben.entity_type='PURCHASE_ORDER_CANCELLATION' AND ben.entity_id=OLD.id AND ben.action='BEN_APPROVE'
        AND ben.actor_user_id=NEW.cancelled_by_user_id AND s.setting_value->>'ben'=ben.actor_user_id::text
        AND ben.new_values->>'status'='BEN_APPROVED' AND ben.new_values->>'orderId'=OLD.id::text
        AND (ben.new_values->>'orderUpdatedAt')::timestamptz=date_trunc('milliseconds',OLD.updated_at))
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CANCELLATION_SHAPE_HOLD'; END IF;
 ELSIF TG_TABLE_NAME='audit_logs' THEN
   IF NOT ((NEW.entity_type='PURCHASE_ORDER' AND NEW.action='CANCEL') OR (NEW.entity_type='PURCHASE_ORDER_CANCELLATION' AND NEW.action='FINALIZE'))
    OR NOT EXISTS(SELECT 1 FROM public.purchase_orders p WHERE p.id=NEW.entity_id AND p.company_id=NEW.company_id
      AND p.cancelled_at IS NOT NULL AND p.cancelled_by_user_id=NEW.actor_user_id AND p.xmin=pg_current_xact_id()::xid)
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CANCELLATION_SHAPE_HOLD'; END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CANCELLATION_SHAPE_HOLD'; END IF;
 RETURN NEW;
END;
$cancel$;
CREATE TRIGGER xp_budget_cancellation_shape BEFORE UPDATE ON public.purchase_orders
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_cancellation_shape();
CREATE TRIGGER xp_budget_cancellation_shape BEFORE INSERT ON public.audit_logs
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_cancellation_shape();
CREATE FUNCTION public.xp_budget_cancellation_reciprocal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $cancel$
BEGIN
 IF session_user<>'xp_budget_po_canceller' THEN RETURN NULL; END IF;
 IF (SELECT count(*) FROM public.audit_logs a WHERE a.company_id=NEW.company_id AND a.entity_id=NEW.id AND a.entity_type='PURCHASE_ORDER' AND a.action='CANCEL')<>1
 OR (SELECT count(*) FROM public.audit_logs a WHERE a.company_id=NEW.company_id AND a.entity_id=NEW.id AND a.entity_type='PURCHASE_ORDER_CANCELLATION' AND a.action='FINALIZE')<>1
 OR (SELECT count(*) FROM public.audit_logs a WHERE a.company_id=NEW.company_id AND a.entity_id=NEW.id AND a.actor_user_id=NEW.cancelled_by_user_id AND a.entity_type='PURCHASE_ORDER' AND a.action='CANCEL' AND a.xmin=pg_current_xact_id()::xid AND a.old_values->>'lifecycleState'='APPROVED' AND a.new_values->>'lifecycleState'='CANCELLED' AND (a.new_values->>'cancelledAt')::timestamptz=NEW.cancelled_at AND a.new_values->>'cancellationReason'=NEW.cancellation_reason)<>1
 OR (SELECT count(*) FROM public.audit_logs f JOIN public.audit_logs b ON b.id::text=f.new_values->>'previousEventId' AND b.company_id=f.company_id AND b.entity_id=f.entity_id AND b.entity_type='PURCHASE_ORDER_CANCELLATION' AND b.action='BEN_APPROVE'
  WHERE f.company_id=NEW.company_id AND f.entity_id=NEW.id AND f.entity_type='PURCHASE_ORDER_CANCELLATION' AND f.action='FINALIZE' AND f.actor_user_id=NEW.cancelled_by_user_id AND b.actor_user_id=f.actor_user_id AND f.xmin=pg_current_xact_id()::xid
   AND f.new_values->>'status'='FINALIZED' AND f.new_values->>'caseId'=b.new_values->>'caseId'
   AND f.new_values->>'orderId'=NEW.id::text AND f.new_values->>'companyId'=NEW.company_id::text
   AND ((NEW.scope_kind='SINGLE_PROJECT' AND f.new_values->>'projectId'=NEW.project_id::text)
     OR (NEW.scope_kind='CONSOLIDATED' AND NEW.project_id IS NULL AND f.new_values->>'schemaVersion'='2'
      AND b.new_values->>'schemaVersion'='2' AND f.new_values->>'scopeKind'='CONSOLIDATED'
      AND b.new_values->>'scopeKind'='CONSOLIDATED' AND NOT (f.new_values ? 'projectId') AND NOT (b.new_values ? 'projectId')
      AND f.new_values->'sourceProjects'=to_jsonb(ARRAY(SELECT DISTINCT l.allocation_project_id FROM public.purchase_order_lines l WHERE l.purchase_order_id=NEW.id ORDER BY 1))
      AND b.new_values->'sourceProjects'=f.new_values->'sourceProjects'
      AND EXISTS(SELECT 1 FROM public.audit_logs m JOIN public.audit_logs p ON p.id::text=m.new_values->>'previousEventId'
        AND p.company_id=m.company_id AND p.entity_id=m.entity_id
        WHERE m.id::text=b.new_values->>'previousEventId' AND m.company_id=b.company_id AND m.entity_id=b.entity_id
          AND m.entity_type='PURCHASE_ORDER_CANCELLATION' AND p.entity_type=m.entity_type
          AND m.action='PM_FORWARD' AND p.action='PROPOSE' AND m.new_values->>'version'='2' AND p.new_values->>'version'='1'
          AND m.new_values->>'caseId'=b.new_values->>'caseId' AND p.new_values->>'caseId'=b.new_values->>'caseId'
          AND m.new_values->'sourceProjects'=f.new_values->'sourceProjects' AND p.new_values->'sourceProjects'=f.new_values->'sourceProjects'
          AND m.actor_user_id::text=f.new_values->>'pmUserId' AND p.actor_user_id::text=f.new_values->>'makerUserId'
          AND m.actor_user_id<>p.actor_user_id AND m.actor_user_id<>b.actor_user_id AND p.actor_user_id<>b.actor_user_id)
     ))
   AND f.new_values->>'poNumber'=NEW.po_number AND (f.new_values->>'revisionNo')::int=NEW.revision_no
   AND f.new_values->>'version'='4' AND b.new_values->>'version'='3'
   AND f.new_values->>'makerUserId'=b.new_values->>'makerUserId' AND f.new_values->>'pmUserId'=b.new_values->>'pmUserId' AND f.new_values->>'benUserId'=b.new_values->>'benUserId'
   AND f.new_values->>'orderUpdatedAt'=b.new_values->>'orderUpdatedAt' AND f.new_values->>'effect'='PO_CANCELLED'
   AND f.new_values->'poCancelled'='true'::jsonb AND f.new_values->'financePosted'='false'::jsonb AND f.new_values->'supplierAgreed'='true'::jsonb
   AND f.new_values->'noDepositOrPenalty'='true'::jsonb AND f.new_values->'noDeliveryOrInvoice'='true'::jsonb
   AND NEW.cancellation_reason='PUR10 verified Ben cancellation; supplier evidence: '||(f.new_values->>'supplierAgreementEvidence'))<>1
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CANCELLATION_RECIPROCAL_HOLD'; END IF;
 RETURN NULL;
END;
$cancel$;
CREATE CONSTRAINT TRIGGER xp_budget_cancellation_reciprocal AFTER UPDATE ON public.purchase_orders
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_cancellation_reciprocal();
REVOKE ALL ON FUNCTION public.xp_budget_cancellation_shape(),public.xp_budget_cancellation_reciprocal() FROM PUBLIC;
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
 OR pg_has_role('xp_budget_ordinary','xp_budget_rejector','MEMBER')
 OR pg_has_role('xp_budget_executor','xp_budget_rejector','MEMBER')
 OR pg_has_role('xp_budget_rejector','xp_budget_executor','MEMBER')
 OR has_table_privilege('xp_budget_rejector','public.approval_instances','INSERT,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_rejector','public.approval_actions','UPDATE,DELETE,TRUNCATE')
 OR has_column_privilege('xp_budget_rejector','public.supplier_invoices','total_amount','UPDATE')
 OR has_table_privilege('xp_budget_rejector','public.xp_budget_writer_scopes','INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_rejector','public.xp_project_budget_versions','INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_rejector','public.movement_correction_requests','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_any_column_privilege('xp_budget_rejector','public.movement_correction_requests','INSERT,UPDATE')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text)
       FROM pg_attribute a WHERE a.attrelid='public.movement_correction_requests'::regclass
        AND a.attnum>0 AND NOT a.attisdropped
        AND has_column_privilege('xp_budget_rejector',a.attrelid,a.attnum,'SELECT'))
    IS DISTINCT FROM ARRAY['approval_instance_id','id','source_approval_instance_id','source_posted_at']::text[]
 OR has_any_column_privilege('xp_budget_ordinary','public.movement_correction_requests','SELECT,INSERT,UPDATE')
 OR has_any_column_privilege('xp_budget_executor','public.movement_correction_requests','SELECT,INSERT,UPDATE')
 OR has_table_privilege('xp_budget_rejector','public.material_plan_issue_authorizations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_any_column_privilege('xp_budget_rejector','public.material_plan_issue_authorizations','INSERT,UPDATE')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text)
       FROM pg_attribute a WHERE a.attrelid='public.material_plan_issue_authorizations'::regclass
        AND a.attnum>0 AND NOT a.attisdropped
        AND has_column_privilege('xp_budget_rejector',a.attrelid,a.attnum,'SELECT'))
    IS DISTINCT FROM ARRAY['approval_instance_id','body_digest','created_at','created_by_user_id','id','issue_id','mode','sequence','workflow_digest']::text[]
 OR has_any_column_privilege('xp_budget_ordinary','public.material_plan_issue_authorizations','SELECT,INSERT,UPDATE')
 OR has_any_column_privilege('xp_budget_executor','public.material_plan_issue_authorizations','SELECT,INSERT,UPDATE')
 OR pg_has_role('xp_budget_executor','xp_budget_po_amender','MEMBER')
 OR pg_has_role('xp_budget_rejector','xp_budget_po_amender','MEMBER')
 OR pg_has_role('xp_budget_ordinary','xp_budget_po_amender','MEMBER')
 OR pg_has_role('xp_budget_po_amender','xp_budget_executor','MEMBER')
 OR pg_has_role('xp_budget_po_amender','xp_budget_rejector','MEMBER')
 OR has_table_privilege('xp_budget_po_amender','public.purchase_orders','INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_any_column_privilege('xp_budget_po_amender','public.purchase_orders','INSERT')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
       WHERE a.attrelid='public.purchase_orders'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('xp_budget_po_amender',a.attrelid,a.attnum,'UPDATE'))
    IS DISTINCT FROM ARRAY['updated_at']::text[]
 OR has_any_column_privilege('xp_budget_po_amender','public.purchase_order_lines','INSERT,UPDATE')
 OR has_any_column_privilege('xp_budget_po_amender','public.supplier_invoices','INSERT,UPDATE')
 OR has_table_privilege('xp_budget_po_amender','public.approval_instances','INSERT,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_po_amender','public.approval_actions','UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_po_amender','public.audit_logs','UPDATE,DELETE,TRUNCATE')
 OR has_any_column_privilege('xp_budget_po_amender','public.movement_correction_requests','INSERT,UPDATE')
 OR has_any_column_privilege('xp_budget_po_amender','public.material_plan_issue_authorizations','INSERT,UPDATE')
 OR has_table_privilege('xp_budget_po_amender','public.movement_correction_requests','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_po_amender','public.material_plan_issue_authorizations','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
       WHERE a.attrelid='public.movement_correction_requests'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('xp_budget_po_amender',a.attrelid,a.attnum,'SELECT'))
    IS DISTINCT FROM ARRAY['approval_instance_id','id','source_approval_instance_id','source_posted_at']::text[]
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
       WHERE a.attrelid='public.material_plan_issue_authorizations'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('xp_budget_po_amender',a.attrelid,a.attnum,'SELECT'))
    IS DISTINCT FROM ARRAY['approval_instance_id','body_digest','created_at','created_by_user_id','id','issue_id','mode','sequence','workflow_digest']::text[]
 OR has_table_privilege('xp_budget_po_amender','public.xp_project_budget_versions','INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_po_amender','public.xp_budget_writer_scopes','INSERT,UPDATE,DELETE,TRUNCATE')
 OR EXISTS(SELECT 1 FROM unnest(ARRAY['xp_budget_ordinary','xp_budget_executor','xp_budget_rejector','xp_budget_po_amender']) AS r(role) WHERE pg_has_role(r.role,'xp_budget_po_canceller','MEMBER') OR pg_has_role('xp_budget_po_canceller',r.role,'MEMBER'))
 OR has_table_privilege('xp_budget_po_canceller','public.purchase_orders','INSERT,UPDATE,DELETE,TRUNCATE')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a WHERE a.attrelid='public.purchase_orders'::regclass AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege('xp_budget_po_canceller',a.attrelid,a.attnum,'UPDATE')) IS DISTINCT FROM ARRAY['cancellation_reason','cancelled_at','cancelled_by_user_id','updated_at']::text[]
 OR has_any_column_privilege('xp_budget_po_canceller','public.purchase_order_lines','INSERT,UPDATE')
 OR has_any_column_privilege('xp_budget_po_canceller','public.approval_instances','INSERT,UPDATE')
 OR has_any_column_privilege('xp_budget_po_canceller','public.approval_actions','INSERT,UPDATE')
 OR has_any_column_privilege('xp_budget_po_canceller','public.supplier_invoices','INSERT,UPDATE')
 OR has_any_column_privilege('xp_budget_po_canceller','public.goods_receipts','INSERT,UPDATE')
 OR has_any_column_privilege('xp_budget_po_canceller','public.system_settings','INSERT,UPDATE')
 OR has_any_column_privilege('xp_budget_po_canceller','public.receiving_deliveries','INSERT,UPDATE')
 OR has_any_column_privilege('xp_budget_po_canceller','public.xp_delivery_roots','INSERT,UPDATE')
 OR has_table_privilege('xp_budget_po_canceller','public.xp_delivery_roots','SELECT,DELETE,TRUNCATE')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a WHERE a.attrelid='public.xp_delivery_roots'::regclass AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege('xp_budget_po_canceller',a.attrelid,a.attnum,'SELECT')) IS DISTINCT FROM ARRAY['company_id','id','purchase_order_id']::text[]
 OR has_table_privilege('xp_budget_po_canceller','public.receiving_deliveries','SELECT,DELETE,TRUNCATE')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a WHERE a.attrelid='public.receiving_deliveries'::regclass AND a.attnum>0 AND NOT a.attisdropped AND has_column_privilege('xp_budget_po_canceller',a.attrelid,a.attnum,'SELECT')) IS DISTINCT FROM ARRAY['company_id','id','purchase_order_id']::text[]
 OR has_table_privilege('xp_budget_po_canceller','public.audit_logs','UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_po_canceller','public.xp_budget_writer_scopes','INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_po_canceller','public.xp_project_budget_versions','INSERT,UPDATE,DELETE,TRUNCATE')
 OR EXISTS(SELECT 1 FROM unnest(ARRAY['xp_budget_ordinary','xp_budget_executor','xp_budget_rejector','xp_budget_po_amender','xp_budget_po_canceller']) AS r(role)
     WHERE pg_has_role(r.role,'xp_budget_po_rejector','MEMBER') OR pg_has_role('xp_budget_po_rejector',r.role,'MEMBER'))
 OR has_table_privilege('xp_budget_po_rejector','public.purchase_orders','INSERT,UPDATE,DELETE,TRUNCATE')
 OR has_any_column_privilege('xp_budget_po_rejector','public.purchase_orders','INSERT')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
       WHERE a.attrelid='public.purchase_orders'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('xp_budget_po_rejector',a.attrelid,a.attnum,'UPDATE')) IS DISTINCT FROM ARRAY['updated_at']::text[]
 OR has_table_privilege('xp_budget_po_rejector','public.approval_instances','INSERT,UPDATE,DELETE,TRUNCATE')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
       WHERE a.attrelid='public.approval_instances'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('xp_budget_po_rejector',a.attrelid,a.attnum,'UPDATE')) IS DISTINCT FROM ARRAY['approval_state','completed_at']::text[]
 OR has_table_privilege('xp_budget_po_rejector','public.approval_actions','UPDATE,DELETE,TRUNCATE')
 OR has_table_privilege('xp_budget_po_rejector','public.audit_logs','UPDATE,DELETE,TRUNCATE')
 OR EXISTS(SELECT 1 FROM unnest(ARRAY['purchase_order_lines','supplier_invoices','client_invoices','goods_receipts','finance_action_replays','xp_budget_writer_scopes','xp_project_budget_versions','movement_correction_requests','material_plan_issue_authorizations']) AS r(tbl)
      WHERE has_any_column_privilege('xp_budget_po_rejector','public.'||r.tbl,'INSERT,UPDATE')
         OR has_table_privilege('xp_budget_po_rejector','public.'||r.tbl,'DELETE,TRUNCATE'))
 OR has_table_privilege('xp_budget_po_rejector','public.movement_correction_requests','SELECT')
 OR has_table_privilege('xp_budget_po_rejector','public.material_plan_issue_authorizations','SELECT')
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
       WHERE a.attrelid='public.movement_correction_requests'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('xp_budget_po_rejector',a.attrelid,a.attnum,'SELECT')) IS DISTINCT FROM ARRAY['approval_instance_id','id','source_approval_instance_id','source_posted_at']::text[]
 OR (SELECT array_agg(a.attname::text ORDER BY a.attname::text) FROM pg_attribute a
       WHERE a.attrelid='public.material_plan_issue_authorizations'::regclass AND a.attnum>0 AND NOT a.attisdropped
       AND has_column_privilege('xp_budget_po_rejector',a.attrelid,a.attnum,'SELECT')) IS DISTINCT FROM ARRAY['approval_instance_id','body_digest','created_at','created_by_user_id','id','issue_id','mode','sequence','workflow_digest']::text[]
 THEN RAISE EXCEPTION 'XP_BUDGET_EXECUTOR_ACL_HOLD'; END IF;
END;
$acl$;
COMMIT;
