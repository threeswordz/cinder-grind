-- CreateTable
CREATE TABLE "supplier_advances" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "supplier_id" UUID NOT NULL,
    "purchase_order_id" UUID,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency_code" VARCHAR(3) NOT NULL,
    "reason" TEXT NOT NULL,
    "recovery" VARCHAR(20) NOT NULL,
    "recovery_terms" TEXT NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'REQUESTED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "requested_by_user_id" UUID NOT NULL,
    "confirmed_by_user_id" UUID,
    "payment_id" UUID,
    "refund_due_reason" TEXT,
    "refunded_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "close_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "supplier_advances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_advance_events" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "advance_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "body_digest" VARCHAR(64) NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "amount" DECIMAL(18,2),
    "payment_id" UUID,
    "supplier_invoice_id" UUID,
    "occurred_on" DATE,
    "note" TEXT,
    "evidence" JSONB NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_advance_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "supplier_advances_payment_id_key" ON "supplier_advances"("payment_id");

-- CreateIndex
CREATE INDEX "supplier_advances_company_id_supplier_id_idx" ON "supplier_advances"("company_id", "supplier_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_advances_company_id_project_id_id_key" ON "supplier_advances"("company_id", "project_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_advances_company_id_project_id_payment_id_key" ON "supplier_advances"("company_id", "project_id", "payment_id");

-- CreateIndex
CREATE INDEX "supplier_advance_events_payment_id_supplier_invoice_id_idx" ON "supplier_advance_events"("payment_id", "supplier_invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_advance_events_company_id_actor_user_id_request_ke_key" ON "supplier_advance_events"("company_id", "actor_user_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_advance_events_advance_id_version_key" ON "supplier_advance_events"("advance_id", "version");

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_company_id_supplier_id_fkey" FOREIGN KEY ("company_id", "supplier_id") REFERENCES "suppliers"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_company_id_project_id_payment_id_fkey" FOREIGN KEY ("company_id", "project_id", "payment_id") REFERENCES "payments"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_company_id_requested_by_user_id_fkey" FOREIGN KEY ("company_id", "requested_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_company_id_confirmed_by_user_id_fkey" FOREIGN KEY ("company_id", "confirmed_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_advance_events" ADD CONSTRAINT "supplier_advance_events_company_id_project_id_advance_id_fkey" FOREIGN KEY ("company_id", "project_id", "advance_id") REFERENCES "supplier_advances"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_advance_events" ADD CONSTRAINT "supplier_advance_events_company_id_project_id_payment_id_fkey" FOREIGN KEY ("company_id", "project_id", "payment_id") REFERENCES "payments"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_advance_events" ADD CONSTRAINT "supplier_advance_events_company_id_project_id_supplier_inv_fkey" FOREIGN KEY ("company_id", "project_id", "supplier_invoice_id") REFERENCES "supplier_invoices"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "supplier_advance_events" ADD CONSTRAINT "supplier_advance_events_company_id_actor_user_id_fkey" FOREIGN KEY ("company_id", "actor_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE "supplier_advances"
  ADD CONSTRAINT "supplier_advances_state_check" CHECK ("state" IN ('REQUESTED','CONFIRMED','CANCELLED') AND "recovery" IN ('FIRST_BILL','INSTALMENTS')),
  ADD CONSTRAINT "supplier_advances_amount_check" CHECK ("amount" > 0 AND "refunded_amount" >= 0 AND "refunded_amount" <= "amount"),
  ADD CONSTRAINT "supplier_advances_facts_check" CHECK (("state" <> 'REQUESTED' OR ("confirmed_by_user_id" IS NULL AND "payment_id" IS NULL))
    AND ("state" <> 'CONFIRMED' OR "purchase_order_id" IS NOT NULL OR "confirmed_by_user_id" IS NOT NULL)
    AND "confirmed_by_user_id" IS DISTINCT FROM "requested_by_user_id" AND (("state" = 'CANCELLED') = ("close_reason" IS NOT NULL))
    AND ("payment_id" IS NOT NULL OR ("refunded_amount" = 0 AND "refund_due_reason" IS NULL)));
ALTER TABLE "supplier_advance_events"
  ADD CONSTRAINT "supplier_advance_events_facts_check" CHECK (jsonb_typeof("evidence") = 'array' AND ("amount" IS NULL OR "amount" > 0)
    AND (("action" = 'APPLY') = ("supplier_invoice_id" IS NOT NULL))
    AND ("action" NOT IN ('PAY','APPLY','REFUND') OR ("payment_id" IS NOT NULL AND "amount" IS NOT NULL)));

CREATE FUNCTION public.supplier_advance_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE p record; prior text; used numeric;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'SUPPLIER_ADVANCE_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.payment_id IS NOT NULL OR NEW.confirmed_by_user_id IS NOT NULL OR NEW.state='CANCELLED'
      OR (NEW.state='CONFIRMED') IS DISTINCT FROM (NEW.purchase_order_id IS NOT NULL)
      OR (NEW.purchase_order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.purchase_orders o JOIN public.approval_instances a ON a.id=o.approval_instance_id
        WHERE o.id=NEW.purchase_order_id AND o.company_id=NEW.company_id AND o.project_id=NEW.project_id AND o.supplier_id=NEW.supplier_id
          AND o.scope_kind='SINGLE_PROJECT' AND o.cancelled_at IS NULL AND a.approval_state='APPROVED'))
    THEN RAISE EXCEPTION 'SUPPLIER_ADVANCE_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.project_id,NEW.supplier_id,NEW.purchase_order_id,NEW.amount,NEW.currency_code,NEW.reason,NEW.recovery,NEW.recovery_terms,NEW.requested_by_user_id,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.project_id,OLD.supplier_id,OLD.purchase_order_id,OLD.amount,OLD.currency_code,OLD.reason,OLD.recovery,OLD.recovery_terms,OLD.requested_by_user_id,OLD.created_at)
    OR NEW.version<>OLD.version+1 OR NEW.refunded_amount<OLD.refunded_amount OR OLD.state='CANCELLED'
    OR (OLD.confirmed_by_user_id IS NOT NULL AND NEW.confirmed_by_user_id IS DISTINCT FROM OLD.confirmed_by_user_id)
    OR (OLD.state='CONFIRMED' AND NEW.state='REQUESTED') OR (OLD.payment_id IS NOT NULL AND NEW.payment_id IS NULL)
  THEN RAISE EXCEPTION 'SUPPLIER_ADVANCE_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.payment_id IS DISTINCT FROM OLD.payment_id THEN
    -- A replacement needs the earlier payment to have failed first.
    IF OLD.payment_id IS NOT NULL THEN SELECT x.state INTO prior FROM public.payments x WHERE x.id=OLD.payment_id FOR UPDATE; END IF;
    SELECT * INTO p FROM public.payments x WHERE x.id=NEW.payment_id FOR UPDATE;
    IF NEW.state<>'CONFIRMED' OR prior IN ('DRAFT','SUBMITTED','APPROVED') OR p.state IS DISTINCT FROM 'DRAFT' OR p.company_id<>NEW.company_id OR p.project_id<>NEW.project_id
      OR p.supplier_id IS DISTINCT FROM NEW.supplier_id OR p.payment_direction<>'OUTBOUND' OR p.amount<>NEW.amount OR p.currency_code<>NEW.currency_code
      OR EXISTS(SELECT 1 FROM public.supplier_payment_allocations a WHERE a.payment_id=NEW.payment_id)
    THEN RAISE EXCEPTION 'SUPPLIER_ADVANCE_PAYMENT_INVALID' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW.state='CANCELLED' AND EXISTS(SELECT 1 FROM public.payments x WHERE x.id=NEW.payment_id AND x.state IN ('DRAFT','SUBMITTED','APPROVED'))
  THEN RAISE EXCEPTION 'SUPPLIER_ADVANCE_PAYMENT_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.refunded_amount>OLD.refunded_amount THEN
    SELECT x.state INTO prior FROM public.payments x WHERE x.id=NEW.payment_id FOR UPDATE;
    SELECT COALESCE(sum(a.allocated_amount),0) INTO used FROM public.supplier_payment_allocations a WHERE a.payment_id=NEW.payment_id;
    IF prior IS DISTINCT FROM 'APPROVED' OR used+NEW.refunded_amount>NEW.amount THEN RAISE EXCEPTION 'SUPPLIER_ADVANCE_BALANCE_EXCEEDED' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER supplier_advance_guard BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_advances
  FOR EACH ROW EXECUTE FUNCTION public.supplier_advance_guard();

CREATE FUNCTION public.supplier_advance_history_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN RAISE EXCEPTION 'SUPPLIER_ADVANCE_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END $fn$;
CREATE TRIGGER supplier_advance_event_immutable BEFORE UPDATE OR DELETE ON public.supplier_advance_events
  FOR EACH ROW EXECUTE FUNCTION public.supplier_advance_history_guard();
CREATE TRIGGER supplier_advance_event_no_truncate BEFORE TRUNCATE ON public.supplier_advance_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.supplier_advance_history_guard();
CREATE TRIGGER supplier_advance_no_truncate BEFORE TRUNCATE ON public.supplier_advances
  FOR EACH STATEMENT EXECUTE FUNCTION public.supplier_advance_history_guard();

-- The deposit payment keeps its approved supplier and amount, and cannot be
-- cancelled after the supplier has returned part of it.
CREATE FUNCTION public.supplier_advance_payment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE a record;
BEGIN
  SELECT * INTO a FROM public.supplier_advances x WHERE x.payment_id=NEW.id;
  IF FOUND AND (NEW.amount<>a.amount OR NEW.supplier_id IS DISTINCT FROM a.supplier_id OR NEW.project_id<>a.project_id
    OR NEW.currency_code<>a.currency_code OR (NEW.state='CANCELLED' AND a.refunded_amount>0))
  THEN RAISE EXCEPTION 'SUPPLIER_ADVANCE_PAYMENT_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER supplier_advance_payment_guard BEFORE UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.supplier_advance_payment_guard();

-- Approved payments keep their bill links fixed. The one exception: a payment
-- registered as a supplier deposit may gain deductions after approval. Links
-- still cannot be changed or removed.
DO $deposit$
DECLARE ddl text; anchor text:=$anchor$IF payment_row."id" IS NULL OR payment_row."state" <> 'DRAFT' THEN$anchor$;
BEGIN
  SELECT pg_catalog.pg_get_functiondef('public.erp_supplier_payment_allocation_insert_guard()'::regprocedure) INTO ddl;
  IF length(ddl)-length(replace(ddl,anchor,''))<>length(anchor) THEN RAISE EXCEPTION 'SUPPLIER_ALLOCATION_GUARD_CHANGED'; END IF;
  EXECUTE replace(ddl,anchor,$new$IF payment_row."id" IS NULL OR (payment_row."state" <> 'DRAFT' AND NOT (payment_row."state" = 'APPROVED'
    AND EXISTS (SELECT 1 FROM public.supplier_advances d WHERE d.payment_id = payment_row."id"))) THEN$new$);
END $deposit$;

-- Deductions use only an approved deposit and never more than is left of it.
CREATE FUNCTION public.supplier_advance_allocation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE a record; p record; used numeric;
BEGIN
  SELECT * INTO p FROM public.payments x WHERE x.id=NEW.payment_id FOR UPDATE;
  SELECT * INTO a FROM public.supplier_advances x WHERE x.payment_id=NEW.payment_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT COALESCE(sum(x.allocated_amount),0) INTO used FROM public.supplier_payment_allocations x WHERE x.payment_id=NEW.payment_id AND x.id<>NEW.id;
  IF TG_OP='UPDATE' OR p.state<>'APPROVED' OR used+NEW.allocated_amount+a.refunded_amount>a.amount
  THEN RAISE EXCEPTION 'SUPPLIER_ADVANCE_BALANCE_EXCEEDED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER supplier_advance_allocation_guard BEFORE INSERT OR UPDATE ON public.supplier_payment_allocations
  FOR EACH ROW EXECUTE FUNCTION public.supplier_advance_allocation_guard();

-- At commit each version has one event, and the recorded deductions and refunds
-- equal the event history.
CREATE FUNCTION public.supplier_advance_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.supplier_advance_events e WHERE e.advance_id=NEW.id AND e.version=NEW.version AND e.state=NEW.state)
    OR NEW.refunded_amount<>(SELECT COALESCE(sum(e.amount),0) FROM public.supplier_advance_events e WHERE e.advance_id=NEW.id AND e.action='REFUND')
  THEN RAISE EXCEPTION 'SUPPLIER_ADVANCE_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER supplier_advance_commit_guard AFTER INSERT OR UPDATE ON public.supplier_advances
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.supplier_advance_commit_guard();

CREATE FUNCTION public.supplier_advance_link_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE pid uuid:=NEW.payment_id; iid uuid:=NEW.supplier_invoice_id; held numeric; told numeric;
BEGIN
  IF TG_TABLE_NAME='supplier_advance_events' THEN
    IF NOT EXISTS(SELECT 1 FROM public.supplier_advances a WHERE a.id=NEW.advance_id AND a.version>=NEW.version AND (NEW.payment_id IS NULL OR a.payment_id=NEW.payment_id))
    THEN RAISE EXCEPTION 'SUPPLIER_ADVANCE_INCOMPLETE' USING ERRCODE='23514'; END IF;
    IF iid IS NULL THEN RETURN NULL; END IF;
  ELSIF NOT EXISTS(SELECT 1 FROM public.supplier_advance_events e WHERE e.payment_id=pid) THEN RETURN NULL; END IF;
  SELECT COALESCE(sum(x.allocated_amount),0) INTO held FROM public.supplier_payment_allocations x WHERE x.payment_id=pid AND x.supplier_invoice_id=iid;
  SELECT COALESCE(sum(e.amount),0) INTO told FROM public.supplier_advance_events e
    WHERE e.payment_id=pid AND e.supplier_invoice_id=iid;
  IF held<>told THEN RAISE EXCEPTION 'SUPPLIER_ADVANCE_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER supplier_advance_event_link_guard AFTER INSERT ON public.supplier_advance_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.supplier_advance_link_guard();
CREATE CONSTRAINT TRIGGER supplier_advance_allocation_link_guard AFTER INSERT ON public.supplier_payment_allocations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.supplier_advance_link_guard();

-- Permission definitions only. No role receives them here.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'finance.advance.view','FINANCE','View supplier deposits and their history in authorized Projects'),
  (gen_random_uuid(),'finance.advance.request','FINANCE','Request a supplier deposit with its evidence'),
  (gen_random_uuid(),'finance.advance.confirm','FINANCE','Confirm the agreement behind a supplier deposit without a purchase order'),
  (gen_random_uuid(),'finance.advance.manage','FINANCE','Prepare the deposit payment, deduct it from bills and record refunds')
ON CONFLICT ("permission_code") DO NOTHING;
