-- CreateTable
CREATE TABLE "petty_cash_funds" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "project_id" UUID,
    "custodian_user_id" UUID NOT NULL,
    "limit_amount" DECIMAL(18,2),
    "balance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "petty_cash_funds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "petty_cash_requests" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "fund_id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "project_id" UUID,
    "amount" DECIMAL(18,2) NOT NULL,
    "description" TEXT NOT NULL,
    "needs_review" BOOLEAN NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'SUBMITTED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "requested_by_user_id" UUID NOT NULL,
    "reviewed_by_user_id" UUID,
    "approved_by_user_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "settled_amount" DECIMAL(18,2),
    "settled_on" DATE,
    "recipient_name" VARCHAR(200),
    "receipt_missing_reason" TEXT,
    "close_reason" TEXT,
    "top_up_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "petty_cash_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "petty_cash_events" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "fund_id" UUID NOT NULL,
    "fund_version" INTEGER NOT NULL,
    "request_id" UUID,
    "request_version" INTEGER,
    "transfer_request_id" UUID,
    "actor_user_id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "body_digest" VARCHAR(64) NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "cash_delta" DECIMAL(18,2) NOT NULL,
    "balance_after" DECIMAL(18,2) NOT NULL,
    "note" TEXT,
    "evidence" JSONB NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "petty_cash_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "petty_cash_files" (
    "document_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "petty_cash_files_pkey" PRIMARY KEY ("document_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "petty_cash_funds_company_id_id_key" ON "petty_cash_funds"("company_id", "id");

-- CreateIndex
CREATE INDEX "petty_cash_requests_company_id_state_id_idx" ON "petty_cash_requests"("company_id", "state", "id");

-- CreateIndex
CREATE INDEX "petty_cash_requests_fund_id_created_at_idx" ON "petty_cash_requests"("fund_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "petty_cash_requests_company_id_id_key" ON "petty_cash_requests"("company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "petty_cash_requests_fund_id_id_key" ON "petty_cash_requests"("fund_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "petty_cash_events_company_id_actor_user_id_request_key_key" ON "petty_cash_events"("company_id", "actor_user_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "petty_cash_events_fund_id_fund_version_key" ON "petty_cash_events"("fund_id", "fund_version");

-- CreateIndex
CREATE UNIQUE INDEX "petty_cash_events_request_id_request_version_key" ON "petty_cash_events"("request_id", "request_version");

-- CreateIndex
CREATE UNIQUE INDEX "petty_cash_events_company_id_transfer_request_id_key" ON "petty_cash_events"("company_id", "transfer_request_id");

-- CreateIndex
CREATE INDEX "petty_cash_files_company_id_request_id_idx" ON "petty_cash_files"("company_id", "request_id");

-- CreateIndex
CREATE UNIQUE INDEX "petty_cash_files_company_id_document_id_key" ON "petty_cash_files"("company_id", "document_id");

-- AddForeignKey
ALTER TABLE "petty_cash_funds" ADD CONSTRAINT "petty_cash_funds_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_funds" ADD CONSTRAINT "petty_cash_funds_company_id_custodian_user_id_fkey" FOREIGN KEY ("company_id", "custodian_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_requests" ADD CONSTRAINT "petty_cash_requests_company_id_fund_id_fkey" FOREIGN KEY ("company_id", "fund_id") REFERENCES "petty_cash_funds"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_requests" ADD CONSTRAINT "petty_cash_requests_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_requests" ADD CONSTRAINT "petty_cash_requests_company_id_requested_by_user_id_fkey" FOREIGN KEY ("company_id", "requested_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_requests" ADD CONSTRAINT "petty_cash_requests_company_id_reviewed_by_user_id_fkey" FOREIGN KEY ("company_id", "reviewed_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_requests" ADD CONSTRAINT "petty_cash_requests_company_id_approved_by_user_id_fkey" FOREIGN KEY ("company_id", "approved_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_requests" ADD CONSTRAINT "petty_cash_requests_fund_id_top_up_id_fkey" FOREIGN KEY ("fund_id", "top_up_id") REFERENCES "petty_cash_requests"("fund_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_events" ADD CONSTRAINT "petty_cash_events_company_id_fund_id_fkey" FOREIGN KEY ("company_id", "fund_id") REFERENCES "petty_cash_funds"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_events" ADD CONSTRAINT "petty_cash_events_fund_id_request_id_fkey" FOREIGN KEY ("fund_id", "request_id") REFERENCES "petty_cash_requests"("fund_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_events" ADD CONSTRAINT "petty_cash_events_company_id_transfer_request_id_fkey" FOREIGN KEY ("company_id", "transfer_request_id") REFERENCES "petty_cash_requests"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_events" ADD CONSTRAINT "petty_cash_events_company_id_actor_user_id_fkey" FOREIGN KEY ("company_id", "actor_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_files" ADD CONSTRAINT "petty_cash_files_company_id_document_id_fkey" FOREIGN KEY ("company_id", "document_id") REFERENCES "documents"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "petty_cash_files" ADD CONSTRAINT "petty_cash_files_company_id_request_id_fkey" FOREIGN KEY ("company_id", "request_id") REFERENCES "petty_cash_requests"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- One main and one field-central fund per Company, one fund per site.
CREATE UNIQUE INDEX "petty_cash_funds_one_central_key" ON "petty_cash_funds"("company_id","kind") WHERE "kind" <> 'SITE';
CREATE UNIQUE INDEX "petty_cash_funds_one_site_key" ON "petty_cash_funds"("project_id") WHERE "kind" = 'SITE';
CREATE UNIQUE INDEX "petty_cash_requests_one_open_key" ON "petty_cash_requests"("fund_id","kind")
  WHERE "kind" <> 'EXPENSE' AND ("state" = 'SUBMITTED' OR ("kind" = 'TOP_UP' AND "state" = 'APPROVED'));
ALTER TABLE "petty_cash_funds"
  ADD CONSTRAINT "petty_cash_funds_kind_check" CHECK ("kind" IN ('MAIN','FIELD','SITE') AND (("kind" = 'SITE') = ("project_id" IS NOT NULL))),
  ADD CONSTRAINT "petty_cash_funds_cash_check" CHECK ("balance" >= 0 AND ("limit_amount" IS NULL OR "limit_amount" > 0));
ALTER TABLE "petty_cash_requests"
  ADD CONSTRAINT "petty_cash_requests_kind_check" CHECK ("kind" IN ('LIMIT','EXPENSE','TOP_UP') AND "amount" > 0
    AND ("kind" = 'EXPENSE' OR "project_id" IS NULL) AND ("needs_review" = false OR "kind" = 'EXPENSE')),
  ADD CONSTRAINT "petty_cash_requests_state_check" CHECK ("state" IN ('SUBMITTED','APPROVED','REJECTED','CANCELLED')
    OR ("kind" = 'EXPENSE' AND "state" IN ('REVIEWED','PAID')) OR ("kind" = 'TOP_UP' AND "state" = 'RECEIVED')),
  ADD CONSTRAINT "petty_cash_requests_facts_check" CHECK (
    (("approved_by_user_id" IS NULL) = ("approved_at" IS NULL))
    AND ("state" NOT IN ('SUBMITTED','REVIEWED') OR "approved_by_user_id" IS NULL)
    AND ("state" NOT IN ('APPROVED','PAID','RECEIVED') OR ("approved_by_user_id" IS NOT NULL AND ("needs_review" = false OR "reviewed_by_user_id" IS NOT NULL)))
    AND ("state" <> 'REVIEWED' OR ("needs_review" AND "reviewed_by_user_id" IS NOT NULL))
    AND (("state" IN ('PAID','RECEIVED')) = ("settled_amount" IS NOT NULL)) AND (("settled_amount" IS NULL) = ("settled_on" IS NULL))
    AND ("settled_amount" IS NULL OR ("settled_amount" > 0 AND "settled_amount" <= "amount" AND ("state" = 'PAID' OR "settled_amount" = "amount")))
    AND (("state" = 'PAID') = ("recipient_name" IS NOT NULL)) AND ("receipt_missing_reason" IS NULL OR "state" = 'PAID')
    AND (("state" IN ('REJECTED','CANCELLED')) = ("close_reason" IS NOT NULL)) AND ("top_up_id" IS NULL OR "state" = 'PAID')),
  ADD CONSTRAINT "petty_cash_requests_reviewer_check" CHECK ("reviewed_by_user_id" IS NULL
    OR ("reviewed_by_user_id" <> "requested_by_user_id" AND "reviewed_by_user_id" IS DISTINCT FROM "approved_by_user_id"));
ALTER TABLE "petty_cash_events"
  ADD CONSTRAINT "petty_cash_events_evidence_check" CHECK (jsonb_typeof("evidence") = 'array'),
  ADD CONSTRAINT "petty_cash_events_request_check" CHECK (("request_id" IS NULL) = ("request_version" IS NULL)
    AND (("request_id" IS NULL) = ("action" IN ('OPEN','TRANSFER'))) AND (("transfer_request_id" IS NOT NULL) = ("action" = 'TRANSFER')) AND "balance_after" >= 0);

CREATE FUNCTION public.petty_cash_fund_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PETTY_CASH_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  -- A new fund is empty and has no limit: both come from approved requests.
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.balance<>0 OR NEW.limit_amount IS NOT NULL THEN RAISE EXCEPTION 'PETTY_CASH_FUND_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.kind,NEW.project_id,NEW.custodian_user_id,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.kind,OLD.project_id,OLD.custodian_user_id,OLD.created_at) OR NEW.version<>OLD.version+1
  THEN RAISE EXCEPTION 'PETTY_CASH_FUND_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.balance>OLD.balance AND NEW.balance>COALESCE(NEW.limit_amount,0) THEN RAISE EXCEPTION 'PETTY_CASH_LIMIT_EXCEEDED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER petty_cash_fund_guard BEFORE INSERT OR UPDATE OR DELETE ON public.petty_cash_funds
  FOR EACH ROW EXECUTE FUNCTION public.petty_cash_fund_guard();

CREATE FUNCTION public.petty_cash_request_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE f record;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PETTY_CASH_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO f FROM public.petty_cash_funds WHERE id=NEW.fund_id AND company_id=NEW.company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PETTY_CASH_REQUEST_INVALID' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'SUBMITTED' OR NEW.version<>1 OR NEW.reviewed_by_user_id IS NOT NULL
      OR (NEW.kind='EXPENSE' AND f.kind='SITE' AND NEW.project_id IS DISTINCT FROM f.project_id)
      OR (NEW.kind='EXPENSE' AND f.kind='FIELD' AND NEW.project_id IS NULL)
      OR ((NEW.kind<>'LIMIT' OR f.kind<>'SITE') AND NEW.requested_by_user_id<>f.custodian_user_id)
      OR (NEW.kind<>'LIMIT' AND f.limit_amount IS NULL)
    THEN RAISE EXCEPTION 'PETTY_CASH_REQUEST_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.fund_id,NEW.kind,NEW.project_id,NEW.amount,NEW.description,NEW.needs_review,NEW.requested_by_user_id,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.fund_id,OLD.kind,OLD.project_id,OLD.amount,OLD.description,OLD.needs_review,OLD.requested_by_user_id,OLD.created_at)
    OR (OLD.reviewed_by_user_id IS NOT NULL AND NEW.reviewed_by_user_id IS DISTINCT FROM OLD.reviewed_by_user_id)
    OR (OLD.approved_by_user_id IS NOT NULL AND (NEW.approved_by_user_id,NEW.approved_at) IS DISTINCT FROM (OLD.approved_by_user_id,OLD.approved_at))
  THEN RAISE EXCEPTION 'PETTY_CASH_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  -- A paid expense only gains or releases the top-up that uses its receipts.
  IF NEW.version=OLD.version THEN
    IF OLD.state<>'PAID' OR (pg_catalog.to_jsonb(NEW)-'top_up_id'-'updated_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD)-'top_up_id'-'updated_at')
      OR (OLD.top_up_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.petty_cash_requests t WHERE t.id=OLD.top_up_id AND t.state IN ('SUBMITTED','APPROVED','RECEIVED')))
      OR (NEW.top_up_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.petty_cash_requests t WHERE t.id=NEW.top_up_id AND t.fund_id=NEW.fund_id AND t.kind='TOP_UP' AND t.state='SUBMITTED'))
    THEN RAISE EXCEPTION 'PETTY_CASH_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.version<>OLD.version+1 OR NEW.top_up_id IS DISTINCT FROM OLD.top_up_id
    OR NOT ((OLD.state='SUBMITTED' AND NEW.state IN ('REJECTED','CANCELLED'))
      OR (OLD.state='SUBMITTED' AND NEW.state=CASE WHEN OLD.needs_review THEN 'REVIEWED' ELSE 'APPROVED' END)
      OR (OLD.state='REVIEWED' AND NEW.state IN ('APPROVED','REJECTED','CANCELLED'))
      OR (OLD.state='APPROVED' AND OLD.kind='EXPENSE' AND NEW.state IN ('PAID','CANCELLED'))
      OR (OLD.state='APPROVED' AND OLD.kind='TOP_UP' AND NEW.state IN ('RECEIVED','CANCELLED')))
    -- Owner exception: only the main fund's own custodian approves their own request.
    OR (NEW.state='APPROVED' AND NEW.approved_by_user_id=NEW.requested_by_user_id AND NOT (f.kind='MAIN' AND f.custodian_user_id=NEW.approved_by_user_id))
  THEN RAISE EXCEPTION 'PETTY_CASH_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER petty_cash_request_guard BEFORE INSERT OR UPDATE OR DELETE ON public.petty_cash_requests
  FOR EACH ROW EXECUTE FUNCTION public.petty_cash_request_guard();

CREATE FUNCTION public.petty_cash_history_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN RAISE EXCEPTION 'PETTY_CASH_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END $fn$;
CREATE TRIGGER petty_cash_event_immutable BEFORE UPDATE OR DELETE ON public.petty_cash_events
  FOR EACH ROW EXECUTE FUNCTION public.petty_cash_history_guard();
CREATE TRIGGER petty_cash_event_no_truncate BEFORE TRUNCATE ON public.petty_cash_events
  FOR EACH STATEMENT EXECUTE FUNCTION public.petty_cash_history_guard();
CREATE TRIGGER petty_cash_request_no_truncate BEFORE TRUNCATE ON public.petty_cash_requests
  FOR EACH STATEMENT EXECUTE FUNCTION public.petty_cash_history_guard();
CREATE TRIGGER petty_cash_fund_no_truncate BEFORE TRUNCATE ON public.petty_cash_funds
  FOR EACH STATEMENT EXECUTE FUNCTION public.petty_cash_history_guard();

CREATE FUNCTION public.petty_cash_file_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'PETTY_CASH_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.petty_cash_requests r WHERE r.id=NEW.request_id AND r.company_id=NEW.company_id
      AND r.kind='EXPENSE' AND r.project_id IS NULL AND r.state IN ('SUBMITTED','APPROVED'))
    OR EXISTS(SELECT 1 FROM public.document_links l WHERE l.document_id=NEW.document_id)
  THEN RAISE EXCEPTION 'PETTY_CASH_FILE_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER petty_cash_file_guard BEFORE INSERT OR UPDATE OR DELETE ON public.petty_cash_files
  FOR EACH ROW EXECUTE FUNCTION public.petty_cash_file_guard();
CREATE TRIGGER petty_cash_file_no_truncate BEFORE TRUNCATE ON public.petty_cash_files
  FOR EACH STATEMENT EXECUTE FUNCTION public.petty_cash_history_guard();

-- At commit every fund and request version has one event, cash moves only by a
-- payment or a received top-up, and a limit only by its approved request.
CREATE FUNCTION public.petty_cash_fund_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE e record; moved numeric:=NEW.balance; changed boolean:=false;
BEGIN
  IF TG_OP='UPDATE' THEN moved:=NEW.balance-OLD.balance; changed:=NEW.limit_amount IS DISTINCT FROM OLD.limit_amount; END IF;
  SELECT x.action,x.cash_delta,x.balance_after,r.kind,r.amount INTO e FROM public.petty_cash_events x
    LEFT JOIN public.petty_cash_requests r ON r.id=x.request_id WHERE x.fund_id=NEW.id AND x.fund_version=NEW.version;
  IF NOT FOUND OR e.cash_delta<>moved OR e.balance_after<>NEW.balance
    OR changed IS DISTINCT FROM COALESCE(e.action='APPROVE' AND e.kind='LIMIT' AND e.amount=NEW.limit_amount AND changed,false)
    OR (e.action='APPROVE' AND e.kind='LIMIT' AND NEW.limit_amount IS DISTINCT FROM e.amount)
  THEN RAISE EXCEPTION 'PETTY_CASH_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER petty_cash_fund_commit_guard AFTER INSERT OR UPDATE ON public.petty_cash_funds
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.petty_cash_fund_commit_guard();

CREATE FUNCTION public.petty_cash_request_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.petty_cash_events e WHERE e.request_id=NEW.id AND e.request_version=NEW.version AND e.state=NEW.state)
    OR (NEW.kind='TOP_UP' AND NEW.state IN ('REJECTED','CANCELLED') AND EXISTS(SELECT 1 FROM public.petty_cash_requests c WHERE c.top_up_id=NEW.id))
    -- Owner decision: the main fund supplies every other fund's top-up.
    OR (NEW.kind='TOP_UP' AND NEW.state='RECEIVED' AND EXISTS(SELECT 1 FROM public.petty_cash_funds f WHERE f.id=NEW.fund_id AND f.kind<>'MAIN')
      AND NOT EXISTS(SELECT 1 FROM public.petty_cash_events t WHERE t.company_id=NEW.company_id AND t.transfer_request_id=NEW.id))
  THEN RAISE EXCEPTION 'PETTY_CASH_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER petty_cash_request_commit_guard AFTER INSERT OR UPDATE ON public.petty_cash_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.petty_cash_request_commit_guard();

CREATE FUNCTION public.petty_cash_event_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE r record; expected numeric:=0;
BEGIN
  IF NEW.request_id IS NOT NULL THEN
    SELECT * INTO r FROM public.petty_cash_requests WHERE id=NEW.request_id AND fund_id=NEW.fund_id;
    IF NOT FOUND OR r.version<NEW.request_version OR (NEW.action IN ('PAY','RECEIVE') AND r.version<>NEW.request_version)
      OR (NEW.action='PAY') IS DISTINCT FROM (NEW.state='PAID') OR (NEW.action='RECEIVE') IS DISTINCT FROM (NEW.state='RECEIVED')
    THEN RAISE EXCEPTION 'PETTY_CASH_INCOMPLETE' USING ERRCODE='23514'; END IF;
    expected:=CASE NEW.action WHEN 'PAY' THEN -r.settled_amount WHEN 'RECEIVE' THEN r.settled_amount ELSE 0 END;
  END IF;
  IF NEW.transfer_request_id IS NOT NULL THEN
    SELECT -q.settled_amount INTO expected FROM public.petty_cash_requests q JOIN public.petty_cash_funds o ON o.id=q.fund_id AND o.kind<>'MAIN'
      JOIN public.petty_cash_funds m ON m.id=NEW.fund_id AND m.kind='MAIN' AND m.company_id=q.company_id
      WHERE q.id=NEW.transfer_request_id AND q.company_id=NEW.company_id AND q.kind='TOP_UP' AND q.state='RECEIVED';
    IF NOT FOUND THEN RAISE EXCEPTION 'PETTY_CASH_INCOMPLETE' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW.cash_delta IS DISTINCT FROM expected
    OR NOT EXISTS(SELECT 1 FROM public.petty_cash_funds f WHERE f.id=NEW.fund_id AND f.version>=NEW.fund_version)
  THEN RAISE EXCEPTION 'PETTY_CASH_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER petty_cash_event_commit_guard AFTER INSERT ON public.petty_cash_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.petty_cash_event_commit_guard();

-- Permission definitions only. No role receives them here.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'finance.petty_cash.view','FINANCE','View own petty cash fund and site funds in authorized Projects'),
  (gen_random_uuid(),'finance.petty_cash.view_central','FINANCE','View the Company main and field-central petty cash funds'),
  (gen_random_uuid(),'finance.petty_cash.request','FINANCE','Request, pay and receive petty cash as the fund custodian'),
  (gen_random_uuid(),'finance.petty_cash.review','FINANCE','Review site petty cash claims and propose site fund limits'),
  (gen_random_uuid(),'finance.petty_cash.approve','FINANCE','Open petty cash funds and approve limits, claims and top-ups')
ON CONFLICT ("permission_code") DO NOTHING;
