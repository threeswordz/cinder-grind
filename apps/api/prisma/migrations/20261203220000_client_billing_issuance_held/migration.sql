-- ACC03 held issuance increment: distinct ISSUED lifecycle, no historical APPROVED fabrication.
-- No HTTP registration, runtime grants, AR consumer activation or GL mapping in this increment.
BEGIN;
CREATE TABLE public.client_billing_issuances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  project_id uuid NOT NULL,
  client_invoice_id uuid NOT NULL,
  confirmation_id uuid NOT NULL,
  issued_by_user_id uuid NOT NULL,
  request_key varchar(120) NOT NULL CHECK(request_key ~ '^[A-Za-z0-9._:-]{1,120}$'),
  snapshot_hash varchar(64) NOT NULL CHECK(snapshot_hash ~ '^[a-f0-9]{64}$'),
  issued_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT client_billing_issuance_invoice_fk FOREIGN KEY(company_id,project_id,client_invoice_id)
    REFERENCES public.client_invoices(company_id,project_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT client_billing_issuance_confirmation_fk FOREIGN KEY(confirmation_id)
    REFERENCES public.client_billing_confirmations(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT client_billing_issuance_actor_fk FOREIGN KEY(company_id,issued_by_user_id)
    REFERENCES public.users(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT client_billing_issuance_invoice_key UNIQUE(company_id,project_id,client_invoice_id),
  CONSTRAINT client_billing_issuance_request_key UNIQUE(company_id,issued_by_user_id,request_key)
);
ALTER TABLE public.client_invoices DROP CONSTRAINT client_invoices_state_check;
ALTER TABLE public.client_invoices ADD CONSTRAINT client_invoices_state_check
  CHECK(state IN ('DRAFT','SUBMITTED','APPROVED','REJECTED','ISSUED'));
CREATE OR REPLACE FUNCTION erp_client_invoice_header_guard()
RETURNS trigger AS $$
DECLARE
  line_total DECIMAL(18,2);
  line_count INTEGER;
BEGIN
  -- The only new transition is from clean DRAFT to ISSUED with a fresh
  -- immutable issuance row written in this very transaction. Every legacy
  -- transition continues through the unchanged original checks below.
  IF OLD.state='DRAFT' AND NEW.state='ISSUED' THEN
    IF (to_jsonb(NEW)-'state') IS DISTINCT FROM (to_jsonb(OLD)-'state') OR
       current_setting('transaction_isolation')<>'serializable' OR
       NOT EXISTS (SELECT 1 FROM public.client_billing_issuances i
         WHERE i.company_id=OLD.company_id AND i.project_id=OLD.project_id
           AND i.client_invoice_id=OLD.id AND i.xmin=pg_current_xact_id()::xid)
    THEN RAISE EXCEPTION 'CLIENT_BILLING_ISSUANCE_TRANSITION_DENIED'; END IF;
    RETURN NEW;
  END IF;
  IF OLD.state='ISSUED' THEN
    RAISE EXCEPTION 'CLIENT_INVOICE_HISTORY_IMMUTABLE';
  END IF;
  IF NEW."client_invoice_number" IS DISTINCT FROM OLD."client_invoice_number"
    OR NEW."company_id" IS DISTINCT FROM OLD."company_id"
    OR NEW."project_id" IS DISTINCT FROM OLD."project_id"
    OR NEW."customer_id" IS DISTINCT FROM OLD."customer_id"
    OR NEW."currency_code" IS DISTINCT FROM OLD."currency_code"
    OR NEW."create_key" IS DISTINCT FROM OLD."create_key"
    OR NEW."create_payload_hash" IS DISTINCT FROM OLD."create_payload_hash"
    OR NEW."created_by_user_id" IS DISTINCT FROM OLD."created_by_user_id"
  THEN
    RAISE EXCEPTION 'CLIENT_INVOICE_HISTORY_IMMUTABLE';
  END IF;

  IF OLD."state" = 'DRAFT' THEN
    IF NEW."state" NOT IN ('DRAFT','SUBMITTED') THEN
      RAISE EXCEPTION 'CLIENT_INVOICE_STATE_TRANSITION_INVALID';
    END IF;

    IF NEW."state" = 'DRAFT' THEN
      IF NEW."approval_instance_id" IS DISTINCT FROM OLD."approval_instance_id"
        OR NEW."submitted_by_user_id" IS DISTINCT FROM OLD."submitted_by_user_id"
        OR NEW."approved_by_user_id" IS DISTINCT FROM OLD."approved_by_user_id"
        OR NEW."rejected_by_user_id" IS DISTINCT FROM OLD."rejected_by_user_id"
        OR NEW."submitted_at" IS DISTINCT FROM OLD."submitted_at"
        OR NEW."decided_at" IS DISTINCT FROM OLD."decided_at"
        OR NEW."approved_at" IS DISTINCT FROM OLD."approved_at"
        OR NEW."rejected_at" IS DISTINCT FROM OLD."rejected_at"
        OR NEW."rejection_reason" IS DISTINCT FROM OLD."rejection_reason"
      THEN
        RAISE EXCEPTION 'CLIENT_INVOICE_HISTORY_IMMUTABLE';
      END IF;
    ELSE
      SELECT COUNT(*), COALESCE(SUM("amount"),0)
        INTO line_count,line_total
      FROM "client_invoice_items"
      WHERE "client_invoice_id" = OLD."id";

      IF line_count = 0 OR line_total <> NEW."total_amount" THEN
        RAISE EXCEPTION 'CLIENT_INVOICE_TOTAL_MISMATCH';
      END IF;

      IF NEW."approval_instance_id" IS NULL
        OR NEW."submitted_by_user_id" IS NULL
        OR NEW."submitted_at" IS NULL
        OR NEW."approved_by_user_id" IS NOT NULL
        OR NEW."rejected_by_user_id" IS NOT NULL
        OR NEW."decided_at" IS NOT NULL
        OR NEW."approved_at" IS NOT NULL
        OR NEW."rejected_at" IS NOT NULL
        OR NEW."rejection_reason" IS NOT NULL
      THEN
        RAISE EXCEPTION 'CLIENT_INVOICE_SUBMISSION_METADATA_INVALID';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  IF NEW."invoice_date" IS DISTINCT FROM OLD."invoice_date"
    OR NEW."due_date" IS DISTINCT FROM OLD."due_date"
    OR NEW."total_amount" IS DISTINCT FROM OLD."total_amount"
    OR NEW."approval_instance_id" IS DISTINCT FROM OLD."approval_instance_id"
    OR NEW."submitted_by_user_id" IS DISTINCT FROM OLD."submitted_by_user_id"
    OR NEW."submitted_at" IS DISTINCT FROM OLD."submitted_at"
  THEN
    RAISE EXCEPTION 'CLIENT_INVOICE_HISTORY_IMMUTABLE';
  END IF;

  IF OLD."state" = 'SUBMITTED' THEN
    IF NEW."state" NOT IN ('SUBMITTED','APPROVED','REJECTED') THEN
      RAISE EXCEPTION 'CLIENT_INVOICE_STATE_TRANSITION_INVALID';
    END IF;

    IF NEW."state" = 'SUBMITTED' THEN
      IF NEW."approved_by_user_id" IS DISTINCT FROM OLD."approved_by_user_id"
        OR NEW."rejected_by_user_id" IS DISTINCT FROM OLD."rejected_by_user_id"
        OR NEW."decided_at" IS DISTINCT FROM OLD."decided_at"
        OR NEW."approved_at" IS DISTINCT FROM OLD."approved_at"
        OR NEW."rejected_at" IS DISTINCT FROM OLD."rejected_at"
        OR NEW."rejection_reason" IS DISTINCT FROM OLD."rejection_reason"
      THEN
        RAISE EXCEPTION 'CLIENT_INVOICE_HISTORY_IMMUTABLE';
      END IF;
    ELSIF NEW."state" = 'APPROVED' THEN
      IF NEW."approved_by_user_id" IS NULL
        OR NEW."approved_at" IS NULL
        OR NEW."decided_at" IS NULL
        OR NEW."rejected_by_user_id" IS NOT NULL
        OR NEW."rejected_at" IS NOT NULL
        OR NEW."rejection_reason" IS NOT NULL
      THEN
        RAISE EXCEPTION 'CLIENT_INVOICE_APPROVAL_METADATA_INVALID';
      END IF;
    ELSE
      IF NEW."rejected_by_user_id" IS NULL
        OR NEW."rejected_at" IS NULL
        OR NEW."decided_at" IS NULL
        OR NEW."approved_by_user_id" IS NOT NULL
        OR NEW."approved_at" IS NOT NULL
      THEN
        RAISE EXCEPTION 'CLIENT_INVOICE_REJECTION_METADATA_INVALID';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  IF OLD."state" IN ('APPROVED','REJECTED') THEN
    IF NEW."state" <> OLD."state"
      OR NEW."approved_by_user_id" IS DISTINCT FROM OLD."approved_by_user_id"
      OR NEW."rejected_by_user_id" IS DISTINCT FROM OLD."rejected_by_user_id"
      OR NEW."decided_at" IS DISTINCT FROM OLD."decided_at"
      OR NEW."approved_at" IS DISTINCT FROM OLD."approved_at"
      OR NEW."rejected_at" IS DISTINCT FROM OLD."rejected_at"
      OR NEW."rejection_reason" IS DISTINCT FROM OLD."rejection_reason"
    THEN
      RAISE EXCEPTION 'CLIENT_INVOICE_HISTORY_IMMUTABLE';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'CLIENT_INVOICE_STATE_TRANSITION_INVALID';
END;
$$ LANGUAGE plpgsql;
-- Recompute the exact previously confirmed source snapshot under the same
-- parent lock as legacy draft writers. Require independent issuer and live
-- role/permission/Project membership. Service separately checks session and
-- first-statement Company authority fence; no direct runtime grants here.
CREATE FUNCTION public.client_billing_issuance_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $body$
DECLARE pin record; actual jsonb;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'CLIENT_BILLING_ISSUANCE_IMMUTABLE'; END IF;
  IF current_setting('transaction_isolation')<>'serializable' THEN
    RAISE EXCEPTION 'CLIENT_BILLING_ISSUANCE_SERIALIZABLE_REQUIRED'; END IF;
  PERFORM 1 FROM public.client_invoices i WHERE i.id=NEW.client_invoice_id
    AND i.company_id=NEW.company_id AND i.project_id=NEW.project_id AND i.state='DRAFT' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLIENT_BILLING_ISSUANCE_STALE'; END IF;
  SELECT * INTO pin FROM public.client_billing_confirmations c WHERE c.id=NEW.confirmation_id
    AND c.company_id=NEW.company_id AND c.project_id=NEW.project_id AND c.client_invoice_id=NEW.client_invoice_id
    AND c.snapshot_hash=NEW.snapshot_hash AND c.confirmed_by_user_id<>NEW.issued_by_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLIENT_BILLING_ISSUANCE_STALE'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u JOIN public.employees e ON e.id=u.employee_id
    AND e.company_id=u.company_id AND e.is_active
    JOIN public.user_roles ur ON ur.user_id=u.id AND ur.company_id=u.company_id
    JOIN public.roles r ON r.id=ur.role_id AND r.company_id=u.company_id AND r.is_active AND r.role_code='FINANCE_OFFICER'
    JOIN public.role_permissions rp ON rp.role_id=r.id JOIN public.permissions p ON p.id=rp.permission_id
    WHERE u.id=NEW.issued_by_user_id AND u.company_id=NEW.company_id AND u.is_active
      AND p.permission_code='finance.client_billing.issue'
      AND (EXISTS(SELECT 1 FROM public.project_members pm WHERE pm.project_id=NEW.project_id AND pm.employee_id=e.id AND pm.is_active)
        OR EXISTS(SELECT 1 FROM public.user_roles ar JOIN public.roles rr ON rr.id=ar.role_id AND rr.company_id=u.company_id AND rr.is_active
          JOIN public.role_permissions ap ON ap.role_id=rr.id JOIN public.permissions pp ON pp.id=ap.permission_id
          WHERE ar.user_id=u.id AND ar.company_id=u.company_id AND pp.permission_code='projects.access_all')))
  THEN RAISE EXCEPTION 'CLIENT_BILLING_ISSUANCE_AUTHORITY_DENIED'; END IF;
  actual:=public.client_billing_confirmation_snapshot(NEW.company_id,NEW.project_id,NEW.client_invoice_id,pin.source_document_ids);
  IF actual IS NULL OR actual IS DISTINCT FROM pin.snapshot OR
    encode(sha256(convert_to(actual::text,'UTF8')),'hex') IS DISTINCT FROM NEW.snapshot_hash
  THEN RAISE EXCEPTION 'CLIENT_BILLING_ISSUANCE_STALE'; END IF;
  NEW.issued_at:=clock_timestamp();
  RETURN NEW;
END;
$body$;
CREATE TRIGGER client_billing_issuance_guard BEFORE INSERT OR UPDATE OR DELETE ON public.client_billing_issuances
  FOR EACH ROW EXECUTE FUNCTION public.client_billing_issuance_guard();
CREATE TRIGGER client_billing_issuance_no_truncate BEFORE TRUNCATE ON public.client_billing_issuances
  FOR EACH STATEMENT EXECUTE FUNCTION public.client_billing_issuance_guard();
CREATE FUNCTION public.client_billing_issuance_apply() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $body$
BEGIN
  UPDATE public.client_invoices SET state='ISSUED' WHERE id=NEW.client_invoice_id
    AND company_id=NEW.company_id AND project_id=NEW.project_id AND state='DRAFT';
  IF NOT FOUND THEN RAISE EXCEPTION 'CLIENT_BILLING_ISSUANCE_TRANSITION_DENIED'; END IF;
  RETURN NEW;
END;
$body$;
CREATE TRIGGER client_billing_issuance_apply AFTER INSERT ON public.client_billing_issuances
  FOR EACH ROW EXECUTE FUNCTION public.client_billing_issuance_apply();
INSERT INTO public.permissions(id,permission_code,module_code,description)
 VALUES(gen_random_uuid(),'finance.client_billing.issue','FINANCE','Issue confirmed Client Invoice (held; no live grant)') ON CONFLICT(permission_code) DO NOTHING;
REVOKE ALL ON TABLE public.client_billing_issuances FROM PUBLIC;
REVOKE ALL ON FUNCTION public.client_billing_issuance_guard(),public.client_billing_issuance_apply() FROM PUBLIC;
COMMIT;
