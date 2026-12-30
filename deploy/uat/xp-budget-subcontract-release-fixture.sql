-- Dedicated D04 synthetic subcontract release identities only: one login per
-- reversal/cancellation, each limited to its own header's release columns.
BEGIN;
SELECT set_config('xp_budget_fixture.expected_identity', :'fixture_identity', true);
DO $guard$
DECLARE t text:=current_setting('xp_budget_fixture.expected_identity',true);
BEGIN
 IF t IS NULL OR t !~ '^[a-f0-9]{32}$' OR session_user<>'erp_ci' OR current_database()<>'erp_xp_budget_'||t
 OR current_setting('xp_budget_fixture.identity',true) IS DISTINCT FROM t OR current_setting('server_version_num')::int<>170011
 OR to_regclass('public.xp_budget_writer_scopes') IS NULL
 THEN RAISE EXCEPTION 'XP_BUDGET_SUBCONTRACT_RELEASE_IDENTITY_HOLD'; END IF;
END;
$guard$;
CREATE ROLE xp_budget_certification_reverser LOGIN PASSWORD :'release_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
CREATE ROLE xp_budget_variation_reverser LOGIN PASSWORD :'release_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
CREATE ROLE xp_budget_agreement_canceller LOGIN PASSWORD :'release_password' NOSUPERUSER NOCREATEROLE NOCREATEDB NOINHERIT NOBYPASSRLS NOREPLICATION;
GRANT CONNECT ON DATABASE :"fixture_database" TO xp_budget_certification_reverser,xp_budget_variation_reverser,xp_budget_agreement_canceller;
GRANT USAGE ON SCHEMA public TO xp_budget_certification_reverser,xp_budget_variation_reverser,xp_budget_agreement_canceller;
GRANT EXECUTE ON FUNCTION public.xp_session_effective_expiry(uuid,uuid,uuid),public.xp_authority_epoch_shared(uuid),public.xp_project_budget_version_read(uuid,uuid),
 public.xp_project_budget_version_advance(uuid,uuid,bigint),public.xp_budget_writer_scope_open(uuid,uuid[])
 TO xp_budget_certification_reverser,xp_budget_variation_reverser,xp_budget_agreement_canceller;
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
 TO xp_budget_certification_reverser,xp_budget_variation_reverser,xp_budget_agreement_canceller;
GRANT SELECT ON public.subcontract_action_replays,public.subcontract_physical_claims TO xp_budget_certification_reverser,xp_budget_variation_reverser,xp_budget_agreement_canceller;
GRANT SELECT (id,approval_instance_id,source_approval_instance_id,source_posted_at) ON public.movement_correction_requests TO xp_budget_certification_reverser,xp_budget_variation_reverser,xp_budget_agreement_canceller;
GRANT SELECT (id,issue_id,sequence,mode,body_digest,approval_instance_id,workflow_digest,created_by_user_id,created_at)
 ON public.material_plan_issue_authorizations TO xp_budget_certification_reverser,xp_budget_variation_reverser,xp_budget_agreement_canceller;
-- The agreement read joins its lookup labels.
GRANT SELECT ON public.subcontractors,public.status_definitions TO xp_budget_agreement_canceller;
GRANT UPDATE (updated_at) ON public.companies,public.projects,public.supplier_quotations,public.subcontract_agreements,public.subcontract_claims
 TO xp_budget_certification_reverser,xp_budget_variation_reverser,xp_budget_agreement_canceller;
GRANT UPDATE (selected_at) ON public.quotation_awards TO xp_budget_certification_reverser,xp_budget_variation_reverser,xp_budget_agreement_canceller;
GRANT INSERT ON public.audit_logs,public.subcontract_action_replays TO xp_budget_certification_reverser,xp_budget_variation_reverser,xp_budget_agreement_canceller;
GRANT UPDATE (state,reversed_by_user_id,reversed_at,reversal_reason,updated_at) ON public.subcontract_certifications TO xp_budget_certification_reverser;
GRANT UPDATE (state,reversed_by_user_id,reversed_at,reversal_reason,updated_at) ON public.subcontract_variations TO xp_budget_variation_reverser;
GRANT UPDATE (approval_state,cancelled_by_user_id,cancelled_at,cancellation_reason) ON public.subcontract_agreements TO xp_budget_agreement_canceller;
CREATE FUNCTION public.xp_budget_subcontract_release_lock_only() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
 IF session_user IN ('xp_budget_certification_reverser','xp_budget_variation_reverser','xp_budget_agreement_canceller')
  AND NOT (session_user='xp_budget_agreement_canceller' AND TG_TABLE_NAME='subcontract_agreements') THEN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_SUBCONTRACT_RELEASE_SOURCE_LOCK_ONLY';
 END IF;
 RETURN NEW;
END;
$guard$;
DO $guard$
DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['companies','projects','supplier_quotations','quotation_awards','subcontract_agreements','subcontract_claims'] LOOP
 EXECUTE format('CREATE TRIGGER aaa_xp_budget_subcontract_release_lock_only BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_budget_subcontract_release_lock_only()',tbl);
 END LOOP;
END;
$guard$;
-- The closed identity-to-command map. The header is normalized so that the
-- same exact rules apply to a reversal and to a cancellation.
CREATE FUNCTION public.xp_budget_subcontract_release_command(OUT tbl text,OUT entity text,OUT replay text,OUT act text,OUT terminal text,OUT col text,OUT verb text,OUT reason_col text)
LANGUAGE sql STABLE SET search_path=pg_catalog AS $guard$
 SELECT c.* FROM (VALUES
  ('xp_budget_certification_reverser','subcontract_certifications','SUBCONTRACT_CERTIFICATION','CERTIFICATION_REVERSE','REVERSE','REVERSED','state','reversed','reversal_reason'),
  ('xp_budget_variation_reverser','subcontract_variations','SUBCONTRACT_VARIATION','VARIATION_REVERSE','REVERSE','REVERSED','state','reversed','reversal_reason'),
  ('xp_budget_agreement_canceller','subcontract_agreements','SUBCONTRACT_AGREEMENT','AGREEMENT_CANCEL','CANCEL','CANCELLED','approval_state','cancelled','cancellation_reason')
 ) AS m(login,tbl,entity,replay,act,terminal,col,verb,reason_col)
 CROSS JOIN LATERAL (SELECT m.tbl,m.entity,m.replay,m.act,m.terminal,m.col,m.verb,m.reason_col) c
 WHERE m.login=session_user;
$guard$;
CREATE FUNCTION public.xp_budget_subcontract_release_shape() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE k record; h jsonb; n jsonb:=to_jsonb(NEW); target uuid; ok boolean:=false;
BEGIN
 SELECT * INTO k FROM public.xp_budget_subcontract_release_command();
 IF k.tbl IS NULL THEN RETURN NEW; END IF;
 target:=CASE WHEN TG_TABLE_NAME=k.tbl THEN (to_jsonb(OLD)->>'id')::uuid ELSE (n->>'entity_id')::uuid END;
 EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE id=$1',k.tbl) INTO h USING target;
 IF h IS NOT NULL AND h->>'currency_code'='THB' THEN
  PERFORM public.xp_budget_require_project((h->>'company_id')::uuid,(h->>'project_id')::uuid);
  IF TG_TABLE_NAME='subcontract_action_replays' THEN
   ok:=n->>'company_id'=h->>'company_id' AND n->>'entity_type'=k.entity AND n->>'action_type'=k.replay
    AND n->>'payload_hash' ~ '^[a-f0-9]{64}$' AND h->>k.col='APPROVED' AND h->>(k.verb||'_at') IS NULL
    AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=(n->>'user_id')::uuid AND u.company_id=(h->>'company_id')::uuid AND u.is_active);
  ELSIF TG_TABLE_NAME=k.tbl THEN
   ok:=h->>k.col='APPROVED' AND h->>(k.verb||'_at') IS NULL AND n->>k.col=k.terminal AND n->>(k.verb||'_at') IS NOT NULL
    AND btrim(coalesce(n->>k.reason_col,''))<>''
    AND n-ARRAY[k.col,k.verb||'_at',k.verb||'_by_user_id',k.reason_col,'updated_at']=h-ARRAY[k.col,k.verb||'_at',k.verb||'_by_user_id',k.reason_col,'updated_at']
    AND (SELECT count(*) FROM public.subcontract_action_replays r WHERE r.company_id=(h->>'company_id')::uuid AND r.entity_id=target
      AND r.entity_type=k.entity AND r.action_type=k.replay AND r.user_id=(n->>(k.verb||'_by_user_id'))::uuid AND r.xmin=pg_current_xact_id()::xid)=1;
  ELSIF TG_TABLE_NAME='audit_logs' THEN
   ok:=n->>'company_id'=h->>'company_id' AND n->>'entity_type'=k.entity AND n->>'action'=k.act AND h->>k.col=k.terminal
    AND n->>'actor_user_id'=h->>(k.verb||'_by_user_id')
    AND n->'new_values'->>(CASE k.col WHEN 'state' THEN 'state' ELSE 'approvalState' END)=k.terminal;
  END IF;
 END IF;
 IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_SUBCONTRACT_RELEASE_SHAPE_HOLD'; END IF;
 RETURN NEW;
END;
$guard$;
-- At commit: one header, one replay and one audit, by one actor, all written
-- by this transaction. No partial release can survive.
CREATE FUNCTION public.xp_budget_subcontract_release_reciprocal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE k record; target uuid; ok boolean;
BEGIN
 SELECT * INTO k FROM public.xp_budget_subcontract_release_command();
 IF k.tbl IS NULL THEN RETURN NULL; END IF;
 target:=CASE WHEN TG_TABLE_NAME=k.tbl THEN (to_jsonb(NEW)->>'id')::uuid ELSE (to_jsonb(NEW)->>'entity_id')::uuid END;
 EXECUTE format('SELECT h.%1$I=$2 AND h.xmin=pg_current_xact_id()::xid
   AND (SELECT count(*)=1 AND bool_and(r.user_id=h.%2$I AND r.xmin=pg_current_xact_id()::xid) FROM public.subcontract_action_replays r
     WHERE r.company_id=h.company_id AND r.entity_id=h.id AND r.entity_type=$3 AND r.action_type=$4)
   AND (SELECT count(*)=1 AND bool_and(l.actor_user_id=h.%2$I AND l.xmin=pg_current_xact_id()::xid) FROM public.audit_logs l
     WHERE l.company_id=h.company_id AND l.entity_id=h.id AND l.entity_type=$3 AND l.action=$5)
   FROM public.%3$I h WHERE h.id=$1',k.col,k.verb||'_by_user_id',k.tbl)
 INTO ok USING target,k.terminal,k.entity,k.replay,k.act;
 IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_SUBCONTRACT_RELEASE_RECIPROCAL_HOLD'; END IF;
 RETURN NULL;
END;
$guard$;
DO $guard$
DECLARE tbl text; operation text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['subcontract_certifications','subcontract_variations','subcontract_agreements','subcontract_action_replays','audit_logs'] LOOP
 operation:=CASE WHEN tbl IN ('subcontract_action_replays','audit_logs') THEN 'INSERT' ELSE 'UPDATE' END;
 EXECUTE format('CREATE TRIGGER xp_budget_subcontract_release_shape BEFORE %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_budget_subcontract_release_shape()',operation,tbl);
 EXECUTE format('CREATE CONSTRAINT TRIGGER xp_budget_subcontract_release_reciprocal AFTER %s ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_budget_subcontract_release_reciprocal()',operation,tbl);
 END LOOP;
END;
$guard$;
REVOKE ALL ON FUNCTION public.xp_budget_subcontract_release_lock_only(),public.xp_budget_subcontract_release_command(),
 public.xp_budget_subcontract_release_shape(),public.xp_budget_subcontract_release_reciprocal() FROM PUBLIC;
DO $guard$
DECLARE role text; own text; tbl text;
BEGIN
 FOREACH role IN ARRAY ARRAY['xp_budget_certification_reverser','xp_budget_variation_reverser','xp_budget_agreement_canceller'] LOOP
  own:=CASE role WHEN 'xp_budget_certification_reverser' THEN 'subcontract_certifications' WHEN 'xp_budget_variation_reverser' THEN 'subcontract_variations' ELSE 'subcontract_agreements' END;
  IF EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=role))
  THEN RAISE EXCEPTION 'XP_BUDGET_SUBCONTRACT_RELEASE_ACL_HOLD'; END IF;
  FOREACH tbl IN ARRAY ARRAY['subcontract_certifications','subcontract_variations','subcontract_agreements','approval_instances','approval_actions',
   'purchase_orders','supplier_invoices','subcontract_agreement_versions','subcontract_claim_lines','subcontract_claim_assessments','subcontract_work_orders',
   'payments','budget_revisions','budget_revision_lines','xp_budget_writer_scopes','xp_project_budget_versions'] LOOP
   IF has_table_privilege(role,'public.'||tbl,'INSERT,UPDATE,DELETE,TRUNCATE') OR has_any_column_privilege(role,'public.'||tbl,'INSERT')
    OR EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=('public.'||tbl)::regclass AND a.attnum>0 AND NOT a.attisdropped
      AND has_column_privilege(role,a.attrelid,a.attnum,'UPDATE') AND NOT (tbl='subcontract_agreements' AND a.attname='updated_at')
      AND NOT (tbl=own AND a.attname IN ('state','approval_state','reversed_by_user_id','reversed_at','reversal_reason','cancelled_by_user_id','cancelled_at','cancellation_reason','updated_at')))
   THEN RAISE EXCEPTION 'XP_BUDGET_SUBCONTRACT_RELEASE_ACL_HOLD'; END IF;
  END LOOP;
 END LOOP;
END;
$guard$;
COMMIT;
