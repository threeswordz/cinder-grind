-- ACC03 selected confirmation integrity for existing receipt INSERT/transition guards.
-- Preserve predecessor bodies, trigger identity, grants, money/lock semantics and legacy APPROVED path.
BEGIN;
LOCK TABLE public.payments, public.client_receipt_allocations IN SHARE ROW EXCLUSIVE MODE;
DO $preflight$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_catalog.pg_trigger t ON t.tgfoid=p.oid
    WHERE n.nspname='public' AND p.proname='erp_client_receipt_allocation_insert_guard'
      AND p.pronargs=0 AND NOT p.prosecdef AND p.proconfig IS NULL
      AND t.tgrelid='public.client_receipt_allocations'::regclass AND t.tgname='client_receipt_allocation_insert_guard'
      AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgtype=7
      AND btrim(p.prosrc)=btrim($prior_insert$
DECLARE
  payment_row "payments"%ROWTYPE;
  invoice_row "client_invoices"%ROWTYPE;
  payment_total DECIMAL(18,2);
  target_total DECIMAL(18,2);
BEGIN
  SELECT * INTO payment_row
  FROM "payments"
  WHERE "id" = NEW."payment_id"
  FOR UPDATE;

  IF payment_row."id" IS NULL OR payment_row."state" <> 'DRAFT' THEN
    RAISE EXCEPTION 'PAYMENT_ALLOCATION_HISTORY_IMMUTABLE';
  END IF;

  SELECT * INTO invoice_row
  FROM "client_invoices"
  WHERE "id" = NEW."client_invoice_id"
  FOR UPDATE;

  IF
       invoice_row."id" IS NULL
    OR invoice_row."company_id" <> payment_row."company_id"
    OR invoice_row."project_id" <> payment_row."project_id"
    OR NOT (
      (invoice_row."state" = 'APPROVED' AND NOT EXISTS (
        SELECT 1 FROM public.client_billing_issuances x
        WHERE x.client_invoice_id=invoice_row."id"
      ))
      OR
      (invoice_row."state" = 'ISSUED'
        AND invoice_row."approval_instance_id" IS NULL
        AND invoice_row."currency_code" = 'THB'
        AND (SELECT count(*) FROM public.client_billing_issuances x
             WHERE x.client_invoice_id=invoice_row."id")=1
        AND EXISTS (
          SELECT 1 FROM public.client_billing_issuances x
          JOIN public.client_billing_confirmations c ON c.id=x.confirmation_id
          WHERE x.client_invoice_id=invoice_row."id"
            AND x.company_id=invoice_row."company_id" AND x.project_id=invoice_row."project_id"
            AND c.client_invoice_id=invoice_row."id" AND c.company_id=x.company_id AND c.project_id=x.project_id
            AND c.confirmed_by_user_id<>x.issued_by_user_id
            AND c.snapshot_hash=x.snapshot_hash AND x.snapshot_hash ~ '^[a-f0-9]{64}$'
            AND (SELECT count(*)=1 AND COALESCE(bool_and(
                  a.actor_user_id=x.issued_by_user_id
                  AND a.new_values=jsonb_build_object('issuanceId',x.id::text,'confirmationId',c.id::text,'snapshotHash',x.snapshot_hash,'glPosted',false)
                ),false)
                FROM public.audit_logs a
                WHERE a.company_id=x.company_id AND a.entity_type='CLIENT_INVOICE'
                  AND a.entity_id=x.client_invoice_id AND a.action='BILLING_ISSUED')
        ))
    )
    OR invoice_row."currency_code" <> payment_row."currency_code"
    OR payment_row."payment_direction" <> 'INBOUND'
    OR payment_row."customer_id" IS NULL
    OR invoice_row."customer_id" <> payment_row."customer_id"
  THEN
    RAISE EXCEPTION 'PAYMENT_CLIENT_TARGET_INVALID';
  END IF;

  payment_total := erp_payment_total_allocated(payment_row."id");
  IF payment_total + NEW."allocated_amount" > payment_row."amount" THEN
    RAISE EXCEPTION 'PAYMENT_ALLOCATION_EXCEEDS_PAYMENT';
  END IF;

  SELECT COALESCE(SUM(a."allocated_amount"), 0)
    INTO target_total
  FROM "client_receipt_allocations" a
  JOIN "payments" p ON p."id" = a."payment_id"
  WHERE
    a."client_invoice_id" = NEW."client_invoice_id"
    AND p."state" IN ('DRAFT','SUBMITTED','APPROVED');

  IF target_total + NEW."allocated_amount" > invoice_row."total_amount" THEN
    RAISE EXCEPTION 'PAYMENT_TARGET_OUTSTANDING_EXCEEDED';
  END IF;

  RETURN NEW;
END;
$prior_insert$)
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    JOIN pg_catalog.pg_trigger t ON t.tgfoid=p.oid
    WHERE n.nspname='public' AND p.proname='acc03_client_receipt_transition_guard'
      AND p.pronargs=0 AND NOT p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog']
      AND t.tgrelid='public.payments'::regclass AND t.tgname='acc03_client_receipt_transition_guard'
      AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgtype=19
      AND btrim(p.prosrc)=btrim($prior_transition$
DECLARE allocation record; invoice_row public.client_invoices%ROWTYPE;
        target_total numeric;
BEGIN
  IF NEW.state IS NOT DISTINCT FROM OLD.state OR NEW.state NOT IN ('SUBMITTED','APPROVED') THEN
    RETURN NEW;
  END IF;
  FOR allocation IN SELECT a.client_invoice_id FROM public.client_receipt_allocations a
    WHERE a.payment_id=NEW.id ORDER BY a.client_invoice_id
  LOOP
    SELECT * INTO invoice_row FROM public.client_invoices
      WHERE id=allocation.client_invoice_id FOR UPDATE;
  IF
       invoice_row."id" IS NULL
    OR invoice_row."company_id" <> NEW."company_id"
    OR invoice_row."project_id" <> NEW."project_id"
    OR NOT (
      (invoice_row."state" = 'APPROVED' AND NOT EXISTS (
        SELECT 1 FROM public.client_billing_issuances x
        WHERE x.client_invoice_id=invoice_row."id"
      ))
      OR
      (invoice_row."state" = 'ISSUED'
        AND invoice_row."approval_instance_id" IS NULL
        AND invoice_row."currency_code" = 'THB'
        AND (SELECT count(*) FROM public.client_billing_issuances x
             WHERE x.client_invoice_id=invoice_row."id")=1
        AND EXISTS (
          SELECT 1 FROM public.client_billing_issuances x
          JOIN public.client_billing_confirmations c ON c.id=x.confirmation_id
          WHERE x.client_invoice_id=invoice_row."id"
            AND x.company_id=invoice_row."company_id" AND x.project_id=invoice_row."project_id"
            AND c.client_invoice_id=invoice_row."id" AND c.company_id=x.company_id AND c.project_id=x.project_id
            AND c.confirmed_by_user_id<>x.issued_by_user_id
            AND c.snapshot_hash=x.snapshot_hash AND x.snapshot_hash ~ '^[a-f0-9]{64}$'
            AND (SELECT count(*)=1 AND COALESCE(bool_and(
                  a.actor_user_id=x.issued_by_user_id
                  AND a.new_values=jsonb_build_object('issuanceId',x.id::text,'confirmationId',c.id::text,'snapshotHash',x.snapshot_hash,'glPosted',false)
                ),false)
                FROM public.audit_logs a
                WHERE a.company_id=x.company_id AND a.entity_type='CLIENT_INVOICE'
                  AND a.entity_id=x.client_invoice_id AND a.action='BILLING_ISSUED')
        ))
    )
    OR invoice_row."currency_code" <> NEW."currency_code"
    OR NEW."payment_direction" <> 'INBOUND'
    OR NEW."customer_id" IS NULL
    OR invoice_row."customer_id" <> NEW."customer_id"
  THEN
    RAISE EXCEPTION 'PAYMENT_CLIENT_TARGET_INVALID';
  END IF;
    SELECT COALESCE(sum(a.allocated_amount),0) INTO target_total
      FROM public.client_receipt_allocations a JOIN public.payments p ON p.id=a.payment_id
      WHERE a.client_invoice_id=allocation.client_invoice_id
        AND (p.id=NEW.id OR p.state IN ('DRAFT','SUBMITTED','APPROVED'));
    IF target_total > invoice_row.total_amount THEN
      RAISE EXCEPTION 'PAYMENT_TARGET_OUTSTANDING_EXCEEDED';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$prior_transition$)
  ) THEN RAISE EXCEPTION 'ACC03_RECEIPT_R16_PREDECESSOR_DRIFT'; END IF;
END;
$preflight$;
CREATE OR REPLACE FUNCTION public.erp_client_receipt_allocation_insert_guard()
RETURNS trigger AS $$
DECLARE
  payment_row "payments"%ROWTYPE;
  invoice_row "client_invoices"%ROWTYPE;
  payment_total DECIMAL(18,2);
  target_total DECIMAL(18,2);
BEGIN
  SELECT * INTO payment_row
  FROM "payments"
  WHERE "id" = NEW."payment_id"
  FOR UPDATE;

  IF payment_row."id" IS NULL OR payment_row."state" <> 'DRAFT' THEN
    RAISE EXCEPTION 'PAYMENT_ALLOCATION_HISTORY_IMMUTABLE';
  END IF;

  SELECT * INTO invoice_row
  FROM "client_invoices"
  WHERE "id" = NEW."client_invoice_id"
  FOR UPDATE;

  IF
       invoice_row."id" IS NULL
    OR invoice_row."company_id" <> payment_row."company_id"
    OR invoice_row."project_id" <> payment_row."project_id"
    OR NOT (
      (invoice_row."state" = 'APPROVED' AND NOT EXISTS (
        SELECT 1 FROM public.client_billing_issuances x
        WHERE x.client_invoice_id=invoice_row."id"
      ))
      OR
      (invoice_row."state" = 'ISSUED'
        AND invoice_row."approval_instance_id" IS NULL
        AND invoice_row."currency_code" = 'THB'
        AND (SELECT count(*) FROM public.client_billing_issuances x
             WHERE x.client_invoice_id=invoice_row."id")=1
        AND EXISTS (
          SELECT 1 FROM public.client_billing_issuances x
          JOIN public.client_billing_confirmations c ON c.id=x.confirmation_id
          WHERE x.client_invoice_id=invoice_row."id"
            AND x.company_id=invoice_row."company_id" AND x.project_id=invoice_row."project_id"
            AND c.client_invoice_id=invoice_row."id" AND c.company_id=x.company_id AND c.project_id=x.project_id
            AND c.confirmed_by_user_id<>x.issued_by_user_id
            AND c.snapshot_hash=x.snapshot_hash AND x.snapshot_hash ~ '^[a-f0-9]{64}
            AND (SELECT count(*)=1 AND COALESCE(bool_and(
                  a.actor_user_id=x.issued_by_user_id
                  AND a.new_values=jsonb_build_object('issuanceId',x.id::text,'confirmationId',c.id::text,'snapshotHash',x.snapshot_hash,'glPosted',false)
                ),false)
                FROM public.audit_logs a
                WHERE a.company_id=x.company_id AND a.entity_type='CLIENT_INVOICE'
                  AND a.entity_id=x.client_invoice_id AND a.action='BILLING_ISSUED')
        ))
    )
    OR invoice_row."currency_code" <> payment_row."currency_code"
    OR payment_row."payment_direction" <> 'INBOUND'
    OR payment_row."customer_id" IS NULL
    OR invoice_row."customer_id" <> payment_row."customer_id"
  THEN
    RAISE EXCEPTION 'PAYMENT_CLIENT_TARGET_INVALID';
  END IF;

  payment_total := erp_payment_total_allocated(payment_row."id");
  IF payment_total + NEW."allocated_amount" > payment_row."amount" THEN
    RAISE EXCEPTION 'PAYMENT_ALLOCATION_EXCEEDS_PAYMENT';
  END IF;

  SELECT COALESCE(SUM(a."allocated_amount"), 0)
    INTO target_total
  FROM "client_receipt_allocations" a
  JOIN "payments" p ON p."id" = a."payment_id"
  WHERE
    a."client_invoice_id" = NEW."client_invoice_id"
    AND p."state" IN ('DRAFT','SUBMITTED','APPROVED');

  IF target_total + NEW."allocated_amount" > invoice_row."total_amount" THEN
    RAISE EXCEPTION 'PAYMENT_TARGET_OUTSTANDING_EXCEEDED';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
            AND c.snapshot_hash=encode(sha256(convert_to(c.snapshot::text,'UTF8')),'hex')
            AND (SELECT count(*)=1 AND COALESCE(bool_and(
                  a.actor_user_id=c.confirmed_by_user_id
                  AND a.new_values=jsonb_build_object('confirmationId',c.id::text,'snapshotHash',c.snapshot_hash,'arRecognized',false,'issued',false)
                ),false)
                FROM public.audit_logs a
                WHERE a.company_id=c.company_id AND a.entity_type='CLIENT_INVOICE'
                  AND a.entity_id=c.client_invoice_id AND a.action='BILLING_CONFIRMATION_EVIDENCE'
                  AND a.new_values->>'confirmationId'=c.id::text)
            AND (SELECT count(*)=1 AND COALESCE(bool_and(
                  a.actor_user_id=x.issued_by_user_id
                  AND a.new_values=jsonb_build_object('issuanceId',x.id::text,'confirmationId',c.id::text,'snapshotHash',x.snapshot_hash,'glPosted',false)
                ),false)
                FROM public.audit_logs a
                WHERE a.company_id=x.company_id AND a.entity_type='CLIENT_INVOICE'
                  AND a.entity_id=x.client_invoice_id AND a.action='BILLING_ISSUED')
        ))
    )
    OR invoice_row."currency_code" <> payment_row."currency_code"
    OR payment_row."payment_direction" <> 'INBOUND'
    OR payment_row."customer_id" IS NULL
    OR invoice_row."customer_id" <> payment_row."customer_id"
  THEN
    RAISE EXCEPTION 'PAYMENT_CLIENT_TARGET_INVALID';
  END IF;

  payment_total := erp_payment_total_allocated(payment_row."id");
  IF payment_total + NEW."allocated_amount" > payment_row."amount" THEN
    RAISE EXCEPTION 'PAYMENT_ALLOCATION_EXCEEDS_PAYMENT';
  END IF;

  SELECT COALESCE(SUM(a."allocated_amount"), 0)
    INTO target_total
  FROM "client_receipt_allocations" a
  JOIN "payments" p ON p."id" = a."payment_id"
  WHERE
    a."client_invoice_id" = NEW."client_invoice_id"
    AND p."state" IN ('DRAFT','SUBMITTED','APPROVED');

  IF target_total + NEW."allocated_amount" > invoice_row."total_amount" THEN
    RAISE EXCEPTION 'PAYMENT_TARGET_OUTSTANDING_EXCEEDED';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE OR REPLACE FUNCTION public.acc03_client_receipt_transition_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $transition$
DECLARE allocation record; invoice_row public.client_invoices%ROWTYPE;
        target_total numeric;
BEGIN
  IF NEW.state IS NOT DISTINCT FROM OLD.state OR NEW.state NOT IN ('SUBMITTED','APPROVED') THEN
    RETURN NEW;
  END IF;
  FOR allocation IN SELECT a.client_invoice_id FROM public.client_receipt_allocations a
    WHERE a.payment_id=NEW.id ORDER BY a.client_invoice_id
  LOOP
    SELECT * INTO invoice_row FROM public.client_invoices
      WHERE id=allocation.client_invoice_id FOR UPDATE;
  IF
       invoice_row."id" IS NULL
    OR invoice_row."company_id" <> NEW."company_id"
    OR invoice_row."project_id" <> NEW."project_id"
    OR NOT (
      (invoice_row."state" = 'APPROVED' AND NOT EXISTS (
        SELECT 1 FROM public.client_billing_issuances x
        WHERE x.client_invoice_id=invoice_row."id"
      ))
      OR
      (invoice_row."state" = 'ISSUED'
        AND invoice_row."approval_instance_id" IS NULL
        AND invoice_row."currency_code" = 'THB'
        AND (SELECT count(*) FROM public.client_billing_issuances x
             WHERE x.client_invoice_id=invoice_row."id")=1
        AND EXISTS (
          SELECT 1 FROM public.client_billing_issuances x
          JOIN public.client_billing_confirmations c ON c.id=x.confirmation_id
          WHERE x.client_invoice_id=invoice_row."id"
            AND x.company_id=invoice_row."company_id" AND x.project_id=invoice_row."project_id"
            AND c.client_invoice_id=invoice_row."id" AND c.company_id=x.company_id AND c.project_id=x.project_id
            AND c.confirmed_by_user_id<>x.issued_by_user_id
            AND c.snapshot_hash=x.snapshot_hash AND x.snapshot_hash ~ '^[a-f0-9]{64}
            AND (SELECT count(*)=1 AND COALESCE(bool_and(
                  a.actor_user_id=x.issued_by_user_id
                  AND a.new_values=jsonb_build_object('issuanceId',x.id::text,'confirmationId',c.id::text,'snapshotHash',x.snapshot_hash,'glPosted',false)
                ),false)
                FROM public.audit_logs a
                WHERE a.company_id=x.company_id AND a.entity_type='CLIENT_INVOICE'
                  AND a.entity_id=x.client_invoice_id AND a.action='BILLING_ISSUED')
        ))
    )
    OR invoice_row."currency_code" <> NEW."currency_code"
    OR NEW."payment_direction" <> 'INBOUND'
    OR NEW."customer_id" IS NULL
    OR invoice_row."customer_id" <> NEW."customer_id"
  THEN
    RAISE EXCEPTION 'PAYMENT_CLIENT_TARGET_INVALID';
  END IF;
    SELECT COALESCE(sum(a.allocated_amount),0) INTO target_total
      FROM public.client_receipt_allocations a JOIN public.payments p ON p.id=a.payment_id
      WHERE a.client_invoice_id=allocation.client_invoice_id
        AND (p.id=NEW.id OR p.state IN ('DRAFT','SUBMITTED','APPROVED'));
    IF target_total > invoice_row.total_amount THEN
      RAISE EXCEPTION 'PAYMENT_TARGET_OUTSTANDING_EXCEEDED';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$transition$;
            AND c.snapshot_hash=encode(sha256(convert_to(c.snapshot::text,'UTF8')),'hex')
            AND (SELECT count(*)=1 AND COALESCE(bool_and(
                  a.actor_user_id=c.confirmed_by_user_id
                  AND a.new_values=jsonb_build_object('confirmationId',c.id::text,'snapshotHash',c.snapshot_hash,'arRecognized',false,'issued',false)
                ),false)
                FROM public.audit_logs a
                WHERE a.company_id=c.company_id AND a.entity_type='CLIENT_INVOICE'
                  AND a.entity_id=c.client_invoice_id AND a.action='BILLING_CONFIRMATION_EVIDENCE'
                  AND a.new_values->>'confirmationId'=c.id::text)
            AND (SELECT count(*)=1 AND COALESCE(bool_and(
                  a.actor_user_id=x.issued_by_user_id
                  AND a.new_values=jsonb_build_object('issuanceId',x.id::text,'confirmationId',c.id::text,'snapshotHash',x.snapshot_hash,'glPosted',false)
                ),false)
                FROM public.audit_logs a
                WHERE a.company_id=x.company_id AND a.entity_type='CLIENT_INVOICE'
                  AND a.entity_id=x.client_invoice_id AND a.action='BILLING_ISSUED')
        ))
    )
    OR invoice_row."currency_code" <> NEW."currency_code"
    OR NEW."payment_direction" <> 'INBOUND'
    OR NEW."customer_id" IS NULL
    OR invoice_row."customer_id" <> NEW."customer_id"
  THEN
    RAISE EXCEPTION 'PAYMENT_CLIENT_TARGET_INVALID';
  END IF;
    SELECT COALESCE(sum(a.allocated_amount),0) INTO target_total
      FROM public.client_receipt_allocations a JOIN public.payments p ON p.id=a.payment_id
      WHERE a.client_invoice_id=allocation.client_invoice_id
        AND (p.id=NEW.id OR p.state IN ('DRAFT','SUBMITTED','APPROVED'));
    IF target_total > invoice_row.total_amount THEN
      RAISE EXCEPTION 'PAYMENT_TARGET_OUTSTANDING_EXCEEDED';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$transition$;
REVOKE ALL ON FUNCTION public.acc03_client_receipt_transition_guard() FROM PUBLIC;
COMMIT;
