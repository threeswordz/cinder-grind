-- CreateTable
CREATE TABLE "bank_reconciliations" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "bank_name" VARCHAR(120) NOT NULL,
    "account_number" VARCHAR(30) NOT NULL,
    "month" DATE NOT NULL,
    "opening_balance" DECIMAL(18,2) NOT NULL,
    "closing_balance" DECIMAL(18,2) NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "prepared_by_user_id" UUID NOT NULL,
    "checked_by_user_id" UUID,
    "checked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bank_reconciliations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_statement_lines" (
    "company_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,
    "occurred_on" DATE NOT NULL,
    "direction" VARCHAR(20) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "reference" VARCHAR(200),
    "description" TEXT,
    "explanation" TEXT,

    CONSTRAINT "bank_statement_lines_pkey" PRIMARY KEY ("reconciliation_id","line_number")
);

-- CreateTable
CREATE TABLE "bank_statement_matches" (
    "payment_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,

    CONSTRAINT "bank_statement_matches_pkey" PRIMARY KEY ("payment_id")
);

-- CreateTable
CREATE TABLE "bank_reconciliation_events" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "body_digest" VARCHAR(64) NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "note" TEXT,
    "snapshot" JSONB NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_reconciliation_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "bank_reconciliations_company_id_month_idx" ON "bank_reconciliations"("company_id", "month");

-- CreateIndex
CREATE UNIQUE INDEX "bank_reconciliations_company_id_id_key" ON "bank_reconciliations"("company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_lines_company_id_reconciliation_id_line_numb_key" ON "bank_statement_lines"("company_id", "reconciliation_id", "line_number");

-- CreateIndex
CREATE INDEX "bank_statement_matches_reconciliation_id_line_number_idx" ON "bank_statement_matches"("reconciliation_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_matches_company_id_project_id_payment_id_key" ON "bank_statement_matches"("company_id", "project_id", "payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "bank_reconciliation_events_company_id_actor_user_id_request_key" ON "bank_reconciliation_events"("company_id", "actor_user_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "bank_reconciliation_events_reconciliation_id_version_key" ON "bank_reconciliation_events"("reconciliation_id", "version");

-- AddForeignKey
ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_company_id_prepared_by_user_id_fkey" FOREIGN KEY ("company_id", "prepared_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_reconciliations" ADD CONSTRAINT "bank_reconciliations_company_id_checked_by_user_id_fkey" FOREIGN KEY ("company_id", "checked_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_statement_lines" ADD CONSTRAINT "bank_statement_lines_company_id_reconciliation_id_fkey" FOREIGN KEY ("company_id", "reconciliation_id") REFERENCES "bank_reconciliations"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_statement_matches" ADD CONSTRAINT "bank_statement_matches_company_id_project_id_payment_id_fkey" FOREIGN KEY ("company_id", "project_id", "payment_id") REFERENCES "payments"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_statement_matches" ADD CONSTRAINT "bank_statement_matches_company_id_reconciliation_id_line_n_fkey" FOREIGN KEY ("company_id", "reconciliation_id", "line_number") REFERENCES "bank_statement_lines"("company_id", "reconciliation_id", "line_number") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_reconciliation_events" ADD CONSTRAINT "bank_reconciliation_events_company_id_reconciliation_id_fkey" FOREIGN KEY ("company_id", "reconciliation_id") REFERENCES "bank_reconciliations"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_reconciliation_events" ADD CONSTRAINT "bank_reconciliation_events_company_id_actor_user_id_fkey" FOREIGN KEY ("company_id", "actor_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- One live record per account and month; a cancelled draft frees the month.
CREATE UNIQUE INDEX "bank_reconciliations_live_month_key" ON "bank_reconciliations"("company_id","bank_name","account_number","month") WHERE "state" <> 'CANCELLED';
ALTER TABLE "bank_reconciliations"
  ADD CONSTRAINT "bank_reconciliations_facts_check" CHECK ("state" IN ('DRAFT','SUBMITTED','CHECKED','CANCELLED') AND EXTRACT(DAY FROM "month") = 1
    AND (("state" = 'CHECKED') = ("checked_by_user_id" IS NOT NULL)) AND (("state" = 'CHECKED') = ("checked_at" IS NOT NULL))
    AND "checked_by_user_id" IS DISTINCT FROM "prepared_by_user_id");
ALTER TABLE "bank_statement_lines"
  ADD CONSTRAINT "bank_statement_lines_facts_check" CHECK ("line_number" > 0 AND "amount" > 0 AND "direction" IN ('INBOUND','OUTBOUND')
    AND ("explanation" IS NULL OR btrim("explanation") <> ''));

CREATE FUNCTION public.bank_reconciliation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'BANK_RECONCILIATION_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.state<>'DRAFT' THEN RAISE EXCEPTION 'BANK_RECONCILIATION_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.bank_name,NEW.account_number,NEW.month,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.bank_name,OLD.account_number,OLD.month,OLD.created_at)
    OR NEW.version<>OLD.version+1
    OR (OLD.state<>'DRAFT' AND (NEW.opening_balance,NEW.closing_balance,NEW.prepared_by_user_id) IS DISTINCT FROM (OLD.opening_balance,OLD.closing_balance,OLD.prepared_by_user_id))
    OR NOT ((OLD.state='DRAFT' AND NEW.state IN ('DRAFT','SUBMITTED','CANCELLED')) OR (OLD.state='SUBMITTED' AND NEW.state IN ('DRAFT','CHECKED')))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER bank_reconciliation_guard BEFORE INSERT OR UPDATE OR DELETE ON public.bank_reconciliations
  FOR EACH ROW EXECUTE FUNCTION public.bank_reconciliation_guard();

CREATE FUNCTION public.bank_reconciliation_history_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN RAISE EXCEPTION 'BANK_RECONCILIATION_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END $fn$;
CREATE TRIGGER bank_reconciliation_event_immutable BEFORE UPDATE OR DELETE ON public.bank_reconciliation_events
  FOR EACH ROW EXECUTE FUNCTION public.bank_reconciliation_history_guard();
CREATE TRIGGER bank_reconciliation_event_no_truncate BEFORE TRUNCATE ON public.bank_reconciliation_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();
CREATE TRIGGER bank_reconciliation_no_truncate BEFORE TRUNCATE ON public.bank_reconciliations
  FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();
CREATE TRIGGER bank_statement_line_no_truncate BEFORE TRUNCATE ON public.bank_statement_lines
  FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();
CREATE TRIGGER bank_statement_match_no_truncate BEFORE TRUNCATE ON public.bank_statement_matches
  FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();

-- Statement lines and matches change only while the month is a draft.
CREATE FUNCTION public.bank_statement_child_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE rid uuid; head record; line record; pay record;
BEGIN
  IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN rid:=OLD.reconciliation_id; ELSE rid:=NEW.reconciliation_id; END IF;
  SELECT * INTO head FROM public.bank_reconciliations x WHERE x.id=rid FOR UPDATE;
  IF head.state IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF TG_TABLE_NAME='bank_statement_lines' THEN
    IF date_trunc('month',NEW.occurred_on)<>head.month THEN RAISE EXCEPTION 'BANK_STATEMENT_LINE_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO line FROM public.bank_statement_lines x WHERE x.reconciliation_id=NEW.reconciliation_id AND x.line_number=NEW.line_number;
  SELECT * INTO pay FROM public.payments x WHERE x.id=NEW.payment_id FOR SHARE;
  IF line.direction IS NULL OR line.explanation IS NOT NULL OR pay.company_id IS DISTINCT FROM NEW.company_id OR pay.state<>'APPROVED' OR pay.currency_code<>'THB'
    OR pay.payment_direction<>line.direction OR pay.payment_date>=(head.month+interval '1 month')
  THEN RAISE EXCEPTION 'BANK_STATEMENT_MATCH_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER bank_statement_line_guard BEFORE INSERT OR UPDATE OR DELETE ON public.bank_statement_lines
  FOR EACH ROW EXECUTE FUNCTION public.bank_statement_child_guard();
CREATE TRIGGER bank_statement_match_guard BEFORE INSERT OR UPDATE OR DELETE ON public.bank_statement_matches
  FOR EACH ROW EXECUTE FUNCTION public.bank_statement_child_guard();

-- At commit each version has its event. A submitted or checked month adds up, every
-- line is matched exactly or explained, and the checker never prepared any of it.
CREATE FUNCTION public.bank_reconciliation_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE net numeric;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.bank_reconciliation_events e WHERE e.reconciliation_id=NEW.id AND e.version=NEW.version AND e.state=NEW.state)
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state='CANCELLED' AND EXISTS(SELECT 1 FROM public.bank_statement_matches m WHERE m.reconciliation_id=NEW.id)
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state NOT IN ('SUBMITTED','CHECKED') THEN RETURN NULL; END IF;
  SELECT COALESCE(sum(CASE l.direction WHEN 'INBOUND' THEN l.amount ELSE -l.amount END),0) INTO net FROM public.bank_statement_lines l WHERE l.reconciliation_id=NEW.id;
  IF NEW.opening_balance+net<>NEW.closing_balance OR EXISTS(
    SELECT 1 FROM public.bank_statement_lines l
    LEFT JOIN public.bank_statement_matches m ON m.reconciliation_id=l.reconciliation_id AND m.line_number=l.line_number
    LEFT JOIN public.payments p ON p.id=m.payment_id AND p.state='APPROVED'
    WHERE l.reconciliation_id=NEW.id GROUP BY l.line_number,l.amount,l.explanation
    HAVING count(m.payment_id)<>count(p.id) OR (l.explanation IS NULL AND COALESCE(sum(p.amount),0)<>l.amount) OR (l.explanation IS NOT NULL AND count(m.payment_id)>0))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state='CHECKED' AND EXISTS(SELECT 1 FROM public.bank_reconciliation_events e WHERE e.reconciliation_id=NEW.id
    AND e.actor_user_id=NEW.checked_by_user_id AND e.action IN ('START','SAVE','SUBMIT'))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_SELF_CHECK' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER bank_reconciliation_commit_guard AFTER INSERT OR UPDATE ON public.bank_reconciliations
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.bank_reconciliation_commit_guard();

-- Permission definitions only. No role receives them here.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'finance.bank_reconciliation.view','FINANCE','View monthly bank reconciliations of the whole Company'),
  (gen_random_uuid(),'finance.bank_reconciliation.prepare','FINANCE','Prepare and submit a monthly bank reconciliation'),
  (gen_random_uuid(),'finance.bank_reconciliation.check','FINANCE','Check or return a monthly bank reconciliation prepared by someone else')
ON CONFLICT ("permission_code") DO NOTHING;
