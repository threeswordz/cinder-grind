-- CreateTable
CREATE TABLE "payment_cheques" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "bank_name" VARCHAR(120) NOT NULL,
    "account_number" VARCHAR(30) NOT NULL,
    "cheque_number" VARCHAR(20) NOT NULL,
    "cheque_date" DATE NOT NULL,
    "payee_name" VARCHAR(200) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "currency_code" VARCHAR(3) NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'PREPARED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "recipient_name" VARCHAR(200),
    "delivered_on" DATE,
    "cleared_on" DATE,
    "close_reason" TEXT,
    "replaces_cheque_id" UUID,
    "prepared_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payment_cheques_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_cheque_events" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "cheque_id" UUID NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "body_digest" VARCHAR(64) NOT NULL,
    "version" INTEGER NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "note" TEXT,
    "evidence" JSONB NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_cheque_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_cheques_replaces_cheque_id_key" ON "payment_cheques"("replaces_cheque_id");

-- CreateIndex
CREATE INDEX "payment_cheques_company_id_project_id_state_id_idx" ON "payment_cheques"("company_id", "project_id", "state", "id");

-- CreateIndex
CREATE INDEX "payment_cheques_payment_id_idx" ON "payment_cheques"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_cheques_company_id_project_id_id_key" ON "payment_cheques"("company_id", "project_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_cheques_company_id_bank_name_account_number_cheque__key" ON "payment_cheques"("company_id", "bank_name", "account_number", "cheque_number");

-- CreateIndex
CREATE UNIQUE INDEX "payment_cheque_events_company_id_actor_user_id_request_key_key" ON "payment_cheque_events"("company_id", "actor_user_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "payment_cheque_events_cheque_id_version_key" ON "payment_cheque_events"("cheque_id", "version");

-- AddForeignKey
ALTER TABLE "payment_cheques" ADD CONSTRAINT "payment_cheques_company_id_project_id_payment_id_fkey" FOREIGN KEY ("company_id", "project_id", "payment_id") REFERENCES "payments"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_cheques" ADD CONSTRAINT "payment_cheques_company_id_prepared_by_user_id_fkey" FOREIGN KEY ("company_id", "prepared_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_cheques" ADD CONSTRAINT "payment_cheques_company_id_project_id_replaces_cheque_id_fkey" FOREIGN KEY ("company_id", "project_id", "replaces_cheque_id") REFERENCES "payment_cheques"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_cheque_events" ADD CONSTRAINT "payment_cheque_events_company_id_project_id_cheque_id_fkey" FOREIGN KEY ("company_id", "project_id", "cheque_id") REFERENCES "payment_cheques"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_cheque_events" ADD CONSTRAINT "payment_cheque_events_company_id_actor_user_id_fkey" FOREIGN KEY ("company_id", "actor_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- One live cheque per Payment. A returned or cancelled cheque frees nothing by
-- itself: the application cancels the Payment in the same transaction.
CREATE UNIQUE INDEX "payment_cheques_one_live_key" ON "payment_cheques"("payment_id")
  WHERE "state" NOT IN ('RETURNED','CANCELLED');
ALTER TABLE "payment_cheques"
  ADD CONSTRAINT "payment_cheques_state_check" CHECK ("state" IN ('PREPARED','SIGNED','DELIVERED','CLEARED','RETURNED','CANCELLED')),
  ADD CONSTRAINT "payment_cheques_amount_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "payment_cheques_number_check" CHECK ("cheque_number" ~ '^[0-9]{1,20}$' AND "account_number" ~ '^[0-9]{4,30}$'),
  ADD CONSTRAINT "payment_cheques_facts_check" CHECK (
    ("state" NOT IN ('PREPARED','SIGNED') OR ("recipient_name" IS NULL AND "delivered_on" IS NULL))
    AND ("state" NOT IN ('DELIVERED','CLEARED','RETURNED') OR ("recipient_name" IS NOT NULL AND "delivered_on" IS NOT NULL))
    AND (("state" = 'CLEARED') = ("cleared_on" IS NOT NULL))
    AND ("cleared_on" IS NULL OR ("cleared_on" >= "cheque_date" AND "cleared_on" >= "delivered_on"))
    AND (("state" IN ('RETURNED','CANCELLED')) = ("close_reason" IS NOT NULL)));
ALTER TABLE "payment_cheque_events"
  ADD CONSTRAINT "payment_cheque_events_evidence_check" CHECK (jsonb_typeof("evidence") = 'array');

CREATE FUNCTION public.payment_cheque_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE p record; prior record;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PAYMENT_CHEQUE_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    SELECT * INTO p FROM public.payments WHERE id=NEW.payment_id AND company_id=NEW.company_id AND project_id=NEW.project_id FOR UPDATE;
    IF NOT FOUND OR p.state<>'APPROVED' OR p.payment_direction<>'OUTBOUND' OR p.amount<>NEW.amount
      OR p.currency_code<>NEW.currency_code OR NEW.state<>'PREPARED' OR NEW.version<>1
    THEN RAISE EXCEPTION 'PAYMENT_CHEQUE_SOURCE_INVALID' USING ERRCODE='23514'; END IF;
    IF NEW.replaces_cheque_id IS NOT NULL THEN
      SELECT c.state,o.supplier_id,o.subcontractor_id INTO prior FROM public.payment_cheques c
        JOIN public.payments o ON o.id=c.payment_id
        WHERE c.id=NEW.replaces_cheque_id AND c.company_id=NEW.company_id AND c.project_id=NEW.project_id;
      IF NOT FOUND OR prior.state NOT IN ('RETURNED','CANCELLED') OR prior.supplier_id IS DISTINCT FROM p.supplier_id
        OR prior.subcontractor_id IS DISTINCT FROM p.subcontractor_id
      THEN RAISE EXCEPTION 'PAYMENT_CHEQUE_REISSUE_INVALID' USING ERRCODE='23514'; END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.project_id,NEW.payment_id,NEW.bank_name,NEW.account_number,NEW.cheque_number,NEW.cheque_date,
      NEW.payee_name,NEW.amount,NEW.currency_code,NEW.replaces_cheque_id,NEW.prepared_by_user_id,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.project_id,OLD.payment_id,OLD.bank_name,OLD.account_number,OLD.cheque_number,OLD.cheque_date,
      OLD.payee_name,OLD.amount,OLD.currency_code,OLD.replaces_cheque_id,OLD.prepared_by_user_id,OLD.created_at)
    OR NEW.version<>OLD.version+1
    OR (OLD.delivered_on IS NOT NULL AND (NEW.delivered_on,NEW.recipient_name) IS DISTINCT FROM (OLD.delivered_on,OLD.recipient_name))
    OR NOT ((OLD.state='PREPARED' AND NEW.state IN ('SIGNED','CANCELLED'))
      OR (OLD.state='SIGNED' AND NEW.state IN ('DELIVERED','CANCELLED'))
      OR (OLD.state='DELIVERED' AND NEW.state IN ('CLEARED','RETURNED','CANCELLED')))
  THEN RAISE EXCEPTION 'PAYMENT_CHEQUE_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER payment_cheque_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payment_cheques
  FOR EACH ROW EXECUTE FUNCTION public.payment_cheque_guard();

CREATE FUNCTION public.payment_cheque_event_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN RAISE EXCEPTION 'PAYMENT_CHEQUE_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END $fn$;
CREATE TRIGGER payment_cheque_event_immutable BEFORE UPDATE OR DELETE ON public.payment_cheque_events
  FOR EACH ROW EXECUTE FUNCTION public.payment_cheque_event_guard();
CREATE TRIGGER payment_cheque_event_no_truncate BEFORE TRUNCATE ON public.payment_cheque_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.payment_cheque_event_guard();
CREATE TRIGGER payment_cheque_no_truncate BEFORE TRUNCATE ON public.payment_cheques
  FOR EACH STATEMENT EXECUTE FUNCTION public.payment_cheque_event_guard();

-- At commit every version has its own event, and a failed cheque has restored
-- the payable by cancelling its Payment.
CREATE FUNCTION public.payment_cheque_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.payment_cheque_events e WHERE e.cheque_id=NEW.id AND e.version=NEW.version AND e.state=NEW.state)
    OR (NEW.state IN ('RETURNED','CANCELLED') AND NOT EXISTS(SELECT 1 FROM public.payments p WHERE p.id=NEW.payment_id AND p.state='CANCELLED'))
  THEN RAISE EXCEPTION 'PAYMENT_CHEQUE_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER payment_cheque_commit_guard AFTER INSERT OR UPDATE ON public.payment_cheques
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.payment_cheque_commit_guard();

-- A Payment cannot be cancelled while its cheque is still live or has cleared.
CREATE FUNCTION public.payment_live_cheque_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF EXISTS(SELECT 1 FROM public.payment_cheques c WHERE c.payment_id=OLD.id AND c.state NOT IN ('RETURNED','CANCELLED'))
  THEN RAISE EXCEPTION 'PAYMENT_LIVE_CHEQUE_EXISTS' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER payment_live_cheque_guard BEFORE UPDATE OF state ON public.payments
  FOR EACH ROW WHEN (OLD.state='APPROVED' AND NEW.state IS DISTINCT FROM OLD.state) EXECUTE FUNCTION public.payment_live_cheque_guard();

-- Permission definitions only. No role receives them here.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'finance.cheque.view','FINANCE','View cheques and their retained history for authorized Payments'),
  (gen_random_uuid(),'finance.cheque.track','FINANCE','Prepare cheques and record delivery, clearance, return or cancellation'),
  (gen_random_uuid(),'finance.cheque.sign','FINANCE','Record the authorized signature of a prepared cheque')
ON CONFLICT ("permission_code") DO NOTHING;
