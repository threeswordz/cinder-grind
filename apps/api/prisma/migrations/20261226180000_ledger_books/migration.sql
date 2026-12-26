-- CreateTable
CREATE TABLE "ledger_book_requests" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "period_id" UUID,
    "content" JSONB NOT NULL,
    "digest" VARCHAR(64) NOT NULL,
    "reference" VARCHAR(200) NOT NULL,
    "state" VARCHAR(10) NOT NULL DEFAULT 'PREPARED',
    "prepared_by_user_id" UUID NOT NULL,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_book_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ledger_book_requests_company_id_kind_created_at_idx" ON "ledger_book_requests"("company_id", "kind", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_book_requests_company_id_id_key" ON "ledger_book_requests"("company_id", "id");

-- AddForeignKey
ALTER TABLE "ledger_book_requests" ADD CONSTRAINT "ledger_book_requests_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_book_requests" ADD CONSTRAINT "ledger_book_requests_company_id_period_id_fkey" FOREIGN KEY ("company_id", "period_id") REFERENCES "gl_periods"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_book_requests" ADD CONSTRAINT "ledger_book_requests_company_id_prepared_by_user_id_fkey" FOREIGN KEY ("company_id", "prepared_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_book_requests" ADD CONSTRAINT "ledger_book_requests_company_id_decided_by_user_id_fkey" FOREIGN KEY ("company_id", "decided_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE "ledger_book_requests" ADD CONSTRAINT "ledger_book_requests_facts_check" CHECK ("kind" IN ('ACCOUNTS','PERIODS','OPENING','CLOSE') AND "state" IN ('PREPARED','APPROVED','RETURNED')
  AND ("kind" IN ('OPENING','CLOSE'))=("period_id" IS NOT NULL) AND btrim("reference")<>'' AND "digest" ~ '^[0-9a-f]{64}$' AND jsonb_typeof("content")='object'
  AND ("state"='PREPARED')=("decided_by_user_id" IS NULL) AND ("state"='PREPARED')=("decided_at" IS NULL) AND "decided_by_user_id" IS DISTINCT FROM "prepared_by_user_id" AND ("state"='RETURNED')=("reason" IS NOT NULL));
-- One request of each kind waits at a time, one opening balance is ever accepted, and a period closes once.
CREATE UNIQUE INDEX "ledger_book_requests_open_key" ON "ledger_book_requests"("company_id","kind") WHERE "state"='PREPARED';
CREATE UNIQUE INDEX "ledger_book_requests_opening_key" ON "ledger_book_requests"("company_id") WHERE "state"='APPROVED' AND "kind"='OPENING';
CREATE UNIQUE INDEX "ledger_book_requests_close_key" ON "ledger_book_requests"("company_id","period_id") WHERE "state"='APPROVED' AND "kind"='CLOSE';

CREATE FUNCTION public.ledger_book_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE changed text[]:=ARRAY['state','decided_by_user_id','decided_at','reason'];
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'LEDGER_BOOK_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF (TG_OP='INSERT' AND NEW.state<>'PREPARED') OR (TG_OP='UPDATE' AND (OLD.state<>'PREPARED' OR NEW.state='PREPARED' OR (to_jsonb(NEW)-changed) IS DISTINCT FROM (to_jsonb(OLD)-changed)))
 THEN RAISE EXCEPTION 'LEDGER_BOOK_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER ledger_book_request_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ledger_book_requests FOR EACH ROW EXECUTE FUNCTION public.ledger_book_guard();
CREATE TRIGGER ledger_book_request_no_truncate BEFORE TRUNCATE ON public.ledger_book_requests FOR EACH STATEMENT EXECUTE FUNCTION public.ledger_book_guard();

-- At commit an approved request has been carried out exactly.
CREATE FUNCTION public.ledger_book_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE bad boolean;
BEGIN
 IF NEW.state<>'APPROVED' THEN RETURN NULL; END IF;
 IF NEW.kind='ACCOUNTS' THEN
  bad:=EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.content->'add') x WHERE NOT EXISTS(SELECT 1 FROM public.gl_accounts a WHERE a.company_id=NEW.company_id AND a.code=x->>'code' AND a.name=x->>'name' AND a.account_type=x->>'accountType' AND a.is_active))
   OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(NEW.content->'stop') x WHERE NOT EXISTS(SELECT 1 FROM public.gl_accounts a WHERE a.company_id=NEW.company_id AND a.id=x::uuid AND NOT a.is_active))
   OR EXISTS(SELECT 1 FROM jsonb_array_elements_text(NEW.content->'resume') x WHERE NOT EXISTS(SELECT 1 FROM public.gl_accounts a WHERE a.company_id=NEW.company_id AND a.id=x::uuid AND a.is_active));
 ELSIF NEW.kind='PERIODS' THEN
  bad:=EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.content->'periods') x WHERE NOT EXISTS(SELECT 1 FROM public.gl_periods p WHERE p.company_id=NEW.company_id AND p.start_date=(x->>'startDate')::date AND p.end_date=(x->>'endDate')::date));
 ELSIF NEW.kind='CLOSE' THEN
  bad:=NOT EXISTS(SELECT 1 FROM public.gl_periods p WHERE p.id=NEW.period_id AND p.closed_at IS NOT NULL);
 ELSE
  bad:=NOT EXISTS(SELECT 1 FROM public.gl_journals j WHERE j.company_id=NEW.company_id AND j.period_id=NEW.period_id AND j.rule_revision_id=NEW.id AND j.source_type='OPENING_BALANCE' AND j.sealed_at IS NOT NULL);
 END IF;
 IF bad THEN RAISE EXCEPTION 'LEDGER_BOOK_INCOMPLETE' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER ledger_book_request_commit_guard AFTER INSERT OR UPDATE ON public.ledger_book_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ledger_book_commit_guard();

-- Code, name and type never change once an account exists, because posted entries point to it.
-- After a Company uses these requests, its accounts and periods change only by an approved one.
CREATE FUNCTION public.ledger_account_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
 IF TG_OP='UPDATE' AND (to_jsonb(NEW)-'is_active') IS DISTINCT FROM (to_jsonb(OLD)-'is_active') THEN RAISE EXCEPTION 'LEDGER_ACCOUNT_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM public.ledger_book_requests r WHERE r.company_id=NEW.company_id AND r.state='APPROVED') AND NOT EXISTS(
  SELECT 1 FROM public.ledger_book_requests r WHERE r.company_id=NEW.company_id AND r.state='APPROVED' AND r.kind='ACCOUNTS' AND CASE
   WHEN TG_OP='INSERT' THEN NEW.is_active AND r.content->'add' @> jsonb_build_array(jsonb_build_object('code',NEW.code,'name',NEW.name,'accountType',NEW.account_type))
   ELSE r.content->(CASE WHEN NEW.is_active THEN 'resume' ELSE 'stop' END) ? NEW.id::text END)
 THEN RAISE EXCEPTION 'LEDGER_BOOK_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER ledger_book_account_guard BEFORE INSERT OR UPDATE ON public.gl_accounts FOR EACH ROW EXECUTE FUNCTION public.ledger_account_guard();

CREATE FUNCTION public.ledger_book_period_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
 IF EXISTS(SELECT 1 FROM public.ledger_book_requests r WHERE r.company_id=NEW.company_id AND r.state='APPROVED') AND NOT EXISTS(
  SELECT 1 FROM public.ledger_book_requests r WHERE r.company_id=NEW.company_id AND r.state='APPROVED' AND CASE
   WHEN TG_OP='INSERT' THEN r.kind='PERIODS' AND r.content->'periods' @> jsonb_build_array(jsonb_build_object('startDate',to_char(NEW.start_date,'YYYY-MM-DD'),'endDate',to_char(NEW.end_date,'YYYY-MM-DD')))
   ELSE r.kind='CLOSE' AND r.period_id=NEW.id END)
 THEN RAISE EXCEPTION 'LEDGER_BOOK_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER ledger_book_period_guard BEFORE INSERT OR UPDATE ON public.gl_periods FOR EACH ROW EXECUTE FUNCTION public.ledger_book_period_guard();

-- The opening balance: one rule record and one journal, both under the approved request.
CREATE FUNCTION public.ledger_opening_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
 IF TG_TABLE_NAME='gl_rule_revisions' THEN
  IF NEW.source_type='OPENING_BALANCE' AND NOT EXISTS(SELECT 1 FROM public.ledger_book_requests r WHERE r.id=NEW.id AND r.company_id=NEW.company_id AND r.kind='OPENING' AND r.state='APPROVED'
   AND NEW.rule_code='OPENING_BALANCE' AND NEW.version=1 AND NEW.evidence_reference='OPENING_BALANCE:'||r.id AND NEW.synthetic_mapping IS NULL)
  THEN RAISE EXCEPTION 'LEDGER_BOOK_REQUIRED' USING ERRCODE='23514'; END IF;
 ELSE
  IF (NEW.source_type='OPENING_BALANCE')<>(NEW.source_event_key LIKE 'OPENING_BALANCE:%') OR (NEW.source_type='OPENING_BALANCE' AND (NEW.reverses_journal_id IS NOT NULL OR NEW.draft_revision_id IS NOT NULL))
   OR EXISTS(SELECT 1 FROM public.gl_journals o WHERE o.id=NEW.reverses_journal_id AND o.source_type='OPENING_BALANCE')
  THEN RAISE EXCEPTION 'LEDGER_BOOK_INVALID' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER ledger_book_revision_guard BEFORE INSERT ON public.gl_rule_revisions FOR EACH ROW EXECUTE FUNCTION public.ledger_opening_guard();
CREATE TRIGGER ledger_book_journal_guard BEFORE INSERT ON public.gl_journals FOR EACH ROW EXECUTE FUNCTION public.ledger_opening_guard();

CREATE FUNCTION public.ledger_opening_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE r record;
BEGIN
 IF NEW.source_type<>'OPENING_BALANCE' THEN RETURN NULL; END IF;
 SELECT b.*,p.start_date INTO r FROM public.ledger_book_requests b JOIN public.gl_periods p ON p.id=b.period_id WHERE b.id=NEW.rule_revision_id AND b.company_id=NEW.company_id AND b.kind='OPENING' AND b.state='APPROVED';
 IF r.id IS NULL OR NEW.period_id<>r.period_id OR NEW.posting_date<>r.start_date OR NEW.actor_user_id<>r.decided_by_user_id OR NEW.source_event_key<>'OPENING_BALANCE:'||NEW.company_id
  OR EXISTS(SELECT 1 FROM public.gl_periods p WHERE p.company_id=NEW.company_id AND p.start_date<r.start_date)
  OR (SELECT jsonb_agg(jsonb_build_object('accountId',l.account_id::text,'side',l.side,'amount',(l.amount_satang::numeric/100)::numeric(18,2)::text) ORDER BY l.line_no) FROM public.gl_journal_lines l WHERE l.journal_id=NEW.id AND l.project_id IS NULL)
   IS DISTINCT FROM r.content->'lines' OR EXISTS(SELECT 1 FROM public.gl_journal_lines l WHERE l.journal_id=NEW.id AND l.project_id IS NOT NULL)
 THEN RAISE EXCEPTION 'LEDGER_BOOK_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER ledger_book_opening_commit_guard AFTER INSERT ON public.gl_journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ledger_opening_commit_guard();

-- Permission definitions only. No role receives them here.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'accounting.books.prepare','FINANCE','Prepare accounts, periods, opening balances and month closing'),
  (gen_random_uuid(),'accounting.books.approve','FINANCE','Approve accounts, periods, opening balances and month closing prepared by someone else')
ON CONFLICT ("permission_code") DO NOTHING;
