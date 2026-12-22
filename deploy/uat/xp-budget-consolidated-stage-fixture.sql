-- Owned PG17.11 synthetic fixture ONLY. Do not install on a retained target.
-- Replace the three dormant-stage blocks in this isolated database with
-- identity-scoped seed/submit guards while preserving all migrated source,
-- allocation, FK, revision, receipt immutability and budget writer proofs.
BEGIN;
SELECT set_config('xp_budget_fixture.expected_identity', :'fixture_identity', true);
DO $guard$
DECLARE t text:=current_setting('xp_budget_fixture.expected_identity',true);
BEGIN
 IF t IS NULL OR t !~ '^[a-f0-9]{32}$' OR session_user<>'erp_ci' OR current_user<>session_user
 OR current_database()<>'erp_xp_budget_'||t OR current_setting('xp_budget_fixture.identity',true) IS DISTINCT FROM t
 OR current_setting('server_version_num')::int<>170011
 OR to_regclass('public._prisma_migrations') IS NULL OR EXISTS(SELECT 1 FROM public.companies)
 THEN RAISE EXCEPTION 'XP_BUDGET_CONSOLIDATED_STAGE_IDENTITY_HOLD'; END IF;
END;
$guard$;
-- Identity guard is in addition to the existing structural scope checks.
-- No global function replacement, trigger disabling or migration rewrite.
ALTER TABLE public.purchase_orders DROP CONSTRAINT xp_po_header_stage_hold;
ALTER TABLE public.purchase_order_lines DROP CONSTRAINT xp_allocation_stage_hold;
DROP TRIGGER xp_root_stage_hold ON public.xp_po_operations;
CREATE FUNCTION public.xp_budget_consolidated_stage_fixture_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $guard$
DECLARE t text:=current_setting('xp_budget_fixture.identity',true); oid uuid; header record;
BEGIN
 IF t IS NULL OR t !~ '^[a-f0-9]{32}$' OR current_database()<>'erp_xp_budget_'||t
 OR current_setting('server_version_num')::int<>170011
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CONSOLIDATED_STAGE_IDENTITY_HOLD'; END IF;
 IF TG_TABLE_NAME='purchase_orders' THEN
   IF (TG_OP='DELETE' AND OLD.scope_kind='SINGLE_PROJECT') OR
      (TG_OP='INSERT' AND NEW.scope_kind='SINGLE_PROJECT') OR
      (TG_OP='UPDATE' AND OLD.scope_kind='SINGLE_PROJECT' AND NEW.scope_kind='SINGLE_PROJECT') THEN
      IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
   END IF;
   IF TG_OP='INSERT' AND session_user='erp_ci' AND NEW.scope_kind='CONSOLIDATED'
       AND NEW.project_id IS NULL AND NEW.currency_code='THB' AND NEW.approval_instance_id IS NULL
       AND NEW.submitted_at IS NULL AND NEW.cancelled_at IS NULL THEN RETURN NEW; END IF;
   -- Seed-only explicit commercial basis on a draft; never turn unknown
   -- commercial amounts into zero during actual submission. The owned seed
   -- may explicitly set one-baht/one-percent components for denial cases,
   -- or retain exactly one unknown component while explicitly setting the
   -- other three to zero. This first-write exception belongs only to the
   -- owned seed; it cannot normalize an unknown value during submission.
   IF TG_OP='UPDATE' AND session_user='erp_ci' AND OLD.scope_kind='CONSOLIDATED'
       AND OLD.approval_instance_id IS NULL AND OLD.submitted_at IS NULL AND OLD.cancelled_at IS NULL
       AND OLD.discount_amount IS NULL AND OLD.freight_amount IS NULL AND OLD.additional_charge_amount IS NULL AND OLD.vat_rate_percent IS NULL
       AND ((NEW.discount_amount IN (0,1) AND NEW.freight_amount IN (0,1) AND NEW.additional_charge_amount IN (0,1) AND NEW.vat_rate_percent IN (0,1))
         OR (num_nonnulls(NEW.discount_amount,NEW.freight_amount,NEW.additional_charge_amount,NEW.vat_rate_percent)=3
           AND COALESCE(NEW.discount_amount,0)=0 AND COALESCE(NEW.freight_amount,0)=0
           AND COALESCE(NEW.additional_charge_amount,0)=0 AND COALESCE(NEW.vat_rate_percent,0)=0))
       AND (to_jsonb(NEW)-ARRAY['discount_amount','freight_amount','additional_charge_amount','vat_rate_percent','updated_at'])
         = (to_jsonb(OLD)-ARRAY['discount_amount','freight_amount','additional_charge_amount','vat_rate_percent','updated_at'])
       THEN RETURN NEW; END IF;
   -- The fixture owner may seed a real approved predecessor, a revised draft
   -- and submitted successor before installing the held execution ACL.
   IF TG_OP='UPDATE' AND session_user='erp_ci' AND OLD.scope_kind='CONSOLIDATED'
       AND NEW.scope_kind='CONSOLIDATED' AND OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NULL
       AND ((to_jsonb(OLD)=to_jsonb(NEW)) OR
         (OLD.approval_instance_id IS NULL AND OLD.submitted_at IS NULL
          AND (to_jsonb(NEW)-ARRAY['approval_instance_id','submitted_by_user_id','submitted_at','updated_at'])
              =(to_jsonb(OLD)-ARRAY['approval_instance_id','submitted_by_user_id','submitted_at','updated_at'])))
       THEN RETURN NEW; END IF;
   -- A protected cancellation changes only terminal fields; the separate
   -- writer-scope, shape and deferred reciprocal triggers still apply.
   IF TG_OP='UPDATE' AND session_user='xp_budget_po_canceller' AND OLD.scope_kind='CONSOLIDATED'
       AND OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL
       AND (to_jsonb(NEW)-ARRAY['cancelled_at','cancelled_by_user_id','cancellation_reason','updated_at'])
         =(to_jsonb(OLD)-ARRAY['cancelled_at','cancelled_by_user_id','cancellation_reason','updated_at'])
       THEN RETURN NEW; END IF;
   IF TG_OP='UPDATE' AND session_user='xp_budget_consolidated_submitter' AND OLD.scope_kind='CONSOLIDATED'
       AND NEW.scope_kind='CONSOLIDATED' AND OLD.project_id IS NULL AND NEW.project_id IS NULL
       AND OLD.approval_instance_id IS NULL AND OLD.submitted_at IS NULL AND OLD.cancelled_at IS NULL
       AND NEW.approval_instance_id IS NOT NULL AND NEW.submitted_at IS NOT NULL AND NEW.cancelled_at IS NULL
       AND NEW.currency_code='THB' THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='purchase_order_lines' THEN
   IF TG_OP='DELETE' THEN oid:=OLD.purchase_order_id; ELSE oid:=NEW.purchase_order_id; END IF;
   SELECT * INTO header FROM public.purchase_orders WHERE id=oid;
   IF header.scope_kind='SINGLE_PROJECT' THEN
     IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
   END IF;
   IF TG_OP='INSERT' AND session_user='erp_ci' AND header.scope_kind='CONSOLIDATED'
      AND header.approval_instance_id IS NULL AND header.submitted_at IS NULL
      AND NEW.allocation_company_id=header.company_id AND NEW.allocation_project_id IS NOT NULL THEN RETURN NEW; END IF;
   IF TG_OP='UPDATE' AND session_user='erp_ci' AND header.scope_kind='CONSOLIDATED'
      AND header.approval_instance_id IS NULL AND header.submitted_at IS NULL
      AND (to_jsonb(NEW)-ARRAY['quantity','unit_price','amount','updated_at'])
          =(to_jsonb(OLD)-ARRAY['quantity','unit_price','amount','updated_at'])
      THEN RETURN NEW; END IF;
 ELSIF TG_TABLE_NAME='xp_po_operations' THEN
   IF TG_OP='INSERT' THEN
     SELECT * INTO header FROM public.purchase_orders WHERE id=NEW.purchase_order_id AND company_id=NEW.company_id AND scope_kind='CONSOLIDATED';
     IF FOUND AND ((session_user='erp_ci' AND NEW.action IN ('CREATE_DRAFT','CREATE_REVISION','EDIT_DRAFT') AND header.approval_instance_id IS NULL)
       OR (session_user='erp_ci' AND NEW.action='SUBMIT' AND header.approval_instance_id IS NOT NULL)
       OR (session_user='xp_budget_consolidated_submitter' AND NEW.action='SUBMIT' AND header.approval_instance_id IS NOT NULL))
       THEN RETURN NEW; END IF;
   END IF;
 END IF;
 RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_CONSOLIDATED_STAGE_HOLD';
END;
$guard$;
CREATE TRIGGER aaa_xp_budget_consolidated_stage_fixture BEFORE INSERT OR UPDATE OR DELETE ON public.purchase_orders
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_consolidated_stage_fixture_guard();
CREATE TRIGGER aaa_xp_budget_consolidated_stage_fixture BEFORE INSERT OR UPDATE OR DELETE ON public.purchase_order_lines
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_consolidated_stage_fixture_guard();
CREATE TRIGGER xp_budget_consolidated_stage_fixture BEFORE INSERT OR UPDATE OR DELETE ON public.xp_po_operations
 FOR EACH ROW EXECUTE FUNCTION public.xp_budget_consolidated_stage_fixture_guard();
REVOKE ALL ON FUNCTION public.xp_budget_consolidated_stage_fixture_guard() FROM PUBLIC;
COMMIT;
