-- CreateTable
CREATE TABLE "ledger_entry_rules" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "kind" VARCHAR(30) NOT NULL,
    "effective_from" DATE NOT NULL,
    "debit_account_id" UUID NOT NULL,
    "credit_account_id" UUID NOT NULL,
    "reference" VARCHAR(200) NOT NULL,
    "state" VARCHAR(10) NOT NULL DEFAULT 'PREPARED',
    "prepared_by_user_id" UUID NOT NULL,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_entry_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entry_batches" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "period_id" UUID NOT NULL,
    "state" VARCHAR(10) NOT NULL DEFAULT 'PREPARED',
    "digest" VARCHAR(64) NOT NULL,
    "prepared_by_user_id" UUID NOT NULL,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ledger_entry_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ledger_entries" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "kind" VARCHAR(30) NOT NULL,
    "source_id" UUID NOT NULL,
    "occurred_on" DATE NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "project_id" UUID,
    "detail" VARCHAR(300) NOT NULL,
    "rule_id" UUID NOT NULL,
    "live" BOOLEAN NOT NULL DEFAULT true,
    "journal_id" UUID,

    CONSTRAINT "ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ledger_entry_rules_company_id_kind_effective_from_idx" ON "ledger_entry_rules"("company_id", "kind", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_entry_rules_company_id_id_key" ON "ledger_entry_rules"("company_id", "id");

-- CreateIndex
CREATE INDEX "ledger_entry_batches_company_id_period_id_idx" ON "ledger_entry_batches"("company_id", "period_id");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_entry_batches_company_id_id_key" ON "ledger_entry_batches"("company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_entries_journal_id_key" ON "ledger_entries"("journal_id");

-- CreateIndex
CREATE INDEX "ledger_entries_batch_id_idx" ON "ledger_entries"("batch_id");

-- CreateIndex
CREATE INDEX "ledger_entries_company_id_kind_source_id_idx" ON "ledger_entries"("company_id", "kind", "source_id");

-- CreateIndex
CREATE UNIQUE INDEX "ledger_entries_company_id_journal_id_key" ON "ledger_entries"("company_id", "journal_id");

-- AddForeignKey
ALTER TABLE "ledger_entry_rules" ADD CONSTRAINT "ledger_entry_rules_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entry_rules" ADD CONSTRAINT "ledger_entry_rules_company_id_debit_account_id_fkey" FOREIGN KEY ("company_id", "debit_account_id") REFERENCES "gl_accounts"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entry_rules" ADD CONSTRAINT "ledger_entry_rules_company_id_credit_account_id_fkey" FOREIGN KEY ("company_id", "credit_account_id") REFERENCES "gl_accounts"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entry_rules" ADD CONSTRAINT "ledger_entry_rules_company_id_prepared_by_user_id_fkey" FOREIGN KEY ("company_id", "prepared_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entry_rules" ADD CONSTRAINT "ledger_entry_rules_company_id_decided_by_user_id_fkey" FOREIGN KEY ("company_id", "decided_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entry_batches" ADD CONSTRAINT "ledger_entry_batches_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entry_batches" ADD CONSTRAINT "ledger_entry_batches_company_id_period_id_fkey" FOREIGN KEY ("company_id", "period_id") REFERENCES "gl_periods"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entry_batches" ADD CONSTRAINT "ledger_entry_batches_company_id_prepared_by_user_id_fkey" FOREIGN KEY ("company_id", "prepared_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entry_batches" ADD CONSTRAINT "ledger_entry_batches_company_id_decided_by_user_id_fkey" FOREIGN KEY ("company_id", "decided_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_company_id_batch_id_fkey" FOREIGN KEY ("company_id", "batch_id") REFERENCES "ledger_entry_batches"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_company_id_rule_id_fkey" FOREIGN KEY ("company_id", "rule_id") REFERENCES "ledger_entry_rules"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_company_id_journal_id_fkey" FOREIGN KEY ("company_id", "journal_id") REFERENCES "gl_journals"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE "ledger_entry_rules" ADD CONSTRAINT "ledger_entry_rules_facts_check" CHECK ("state" IN ('PREPARED','APPROVED','REJECTED') AND "debit_account_id"<>"credit_account_id" AND btrim("reference")<>''
  AND ("state"='PREPARED')=("decided_by_user_id" IS NULL) AND ("state"='PREPARED')=("decided_at" IS NULL) AND "decided_by_user_id" IS DISTINCT FROM "prepared_by_user_id" AND ("state"='REJECTED')=("reason" IS NOT NULL)
  AND "kind" IN ('PETTY_CASH_DRAWN','PETTY_CASH_BANKED','PETTY_CASH_SUPPLIED','PETTY_CASH_RETURNED','PETTY_CASH_EXPENSE','REIMBURSEMENT_TRANSFER','REIMBURSEMENT_CASH','REIMBURSEMENT_FAILED',
    'DEPOSIT_PAID','DEPOSIT_DEDUCTED','DEPOSIT_REFUNDED','SUBCONTRACTOR_PAID','SALARY_PAID'));
ALTER TABLE "ledger_entry_batches" ADD CONSTRAINT "ledger_entry_batches_facts_check" CHECK ("state" IN ('PREPARED','POSTED','RETURNED') AND ("state"='PREPARED')=("decided_by_user_id" IS NULL)
  AND ("state"='PREPARED')=("decided_at" IS NULL) AND "decided_by_user_id" IS DISTINCT FROM "prepared_by_user_id" AND ("state"='RETURNED')=("reason" IS NOT NULL));
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_facts_check" CHECK ("amount">0 AND ("live" OR "journal_id" IS NULL));
CREATE UNIQUE INDEX "ledger_entry_rules_approved_key" ON "ledger_entry_rules"("company_id","kind","effective_from") WHERE "state"='APPROVED';
CREATE UNIQUE INDEX "ledger_entry_batches_open_key" ON "ledger_entry_batches"("company_id","period_id") WHERE "state"='PREPARED';
-- One movement reaches the ledger once; a returned sheet releases it.
CREATE UNIQUE INDEX "ledger_entries_live_key" ON "ledger_entries"("company_id","kind","source_id") WHERE "live";

-- The one definition of a finance movement, used by the screens and by the guards below.
-- Salary transfers are added by the application, because their amounts are encrypted.
CREATE FUNCTION public.ledger_movements(cid uuid,from_date date,to_date date)
RETURNS TABLE(kind text,source_id uuid,occurred_on date,amount numeric,project_id uuid,detail text) LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
 WITH m(kind,source_id,occurred_on,amount,project_id,detail) AS (
  SELECT CASE WHEN r.kind='EXPENSE' THEN 'PETTY_CASH_EXPENSE' WHEN f.kind='MAIN' AND r.kind='TOP_UP' THEN 'PETTY_CASH_DRAWN' WHEN f.kind='MAIN' THEN 'PETTY_CASH_BANKED'
    WHEN r.kind='TOP_UP' THEN 'PETTY_CASH_SUPPLIED' ELSE 'PETTY_CASH_RETURNED' END,
   e.id,r.settled_on,r.settled_amount,COALESCE(r.project_id,f.project_id),r.description
  FROM public.petty_cash_events e JOIN public.petty_cash_requests r ON r.id=e.request_id JOIN public.petty_cash_funds f ON f.id=e.fund_id
  WHERE e.company_id=cid AND ((e.action='PAY' AND r.kind='EXPENSE') OR (e.action='RECEIVE' AND r.kind IN ('TOP_UP','RETURN')))
  UNION ALL
  -- A transfer that failed before it was posted needs no entry. After posting, the failure is its own movement.
  SELECT CASE r.payment_method WHEN 'CASH' THEN 'REIMBURSEMENT_CASH' ELSE 'REIMBURSEMENT_TRANSFER' END,e.id,r.paid_on,r.amount,r.project_id,r.description
  FROM public.employee_reimbursement_events e JOIN public.employee_reimbursements r ON r.id=e.reimbursement_id
  WHERE e.company_id=cid AND e.action='PAY' AND r.state IN ('PAID','RECEIVED')
   AND NOT EXISTS(SELECT 1 FROM public.employee_reimbursement_events x WHERE x.reimbursement_id=e.reimbursement_id AND x.action='FAIL' AND x.version>e.version)
  UNION ALL
  SELECT 'REIMBURSEMENT_FAILED',e.id,(e.recorded_at AT TIME ZONE 'Asia/Bangkok')::date,r.amount,r.project_id,r.description
  FROM public.employee_reimbursement_events e JOIN public.employee_reimbursements r ON r.id=e.reimbursement_id
  WHERE e.company_id=cid AND e.action='FAIL' AND EXISTS(SELECT 1 FROM public.employee_reimbursement_events p JOIN public.ledger_entries l ON l.source_id=p.id AND l.kind='REIMBURSEMENT_TRANSFER' AND l.journal_id IS NOT NULL
    WHERE p.reimbursement_id=e.reimbursement_id AND p.action='PAY' AND p.version=e.version-1)
  UNION ALL
  SELECT 'DEPOSIT_PAID',p.id,p.payment_date,p.amount,p.project_id,p.payment_number||' · '||s.supplier_name
  FROM public.supplier_advances a JOIN public.payments p ON p.id=a.payment_id JOIN public.suppliers s ON s.id=a.supplier_id WHERE a.company_id=cid AND p.state='APPROVED' AND p.currency_code='THB'
  UNION ALL
  SELECT CASE e.action WHEN 'APPLY' THEN 'DEPOSIT_DEDUCTED' ELSE 'DEPOSIT_REFUNDED' END,e.id,COALESCE(e.occurred_on,(e.recorded_at AT TIME ZONE 'Asia/Bangkok')::date),e.amount,e.project_id,s.supplier_name
  FROM public.supplier_advance_events e JOIN public.supplier_advances a ON a.id=e.advance_id JOIN public.suppliers s ON s.id=a.supplier_id WHERE e.company_id=cid AND e.action IN ('APPLY','REFUND') AND a.currency_code='THB'
  UNION ALL
  SELECT 'SUBCONTRACTOR_PAID',p.id,p.payment_date,p.amount,p.project_id,p.payment_number||' · '||s.subcontractor_name
  FROM public.payments p JOIN public.subcontractors s ON s.id=p.subcontractor_id WHERE p.company_id=cid AND p.payment_direction='OUTBOUND' AND p.state='APPROVED' AND p.currency_code='THB')
 SELECT m.kind,m.source_id,m.occurred_on,m.amount,m.project_id,left(m.detail,300) FROM m WHERE m.occurred_on BETWEEN from_date AND to_date
$fn$;

CREATE FUNCTION public.ledger_entry_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE head record; changed text[]:=ARRAY['state','decided_by_user_id','decided_at','reason'];
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'LEDGER_ENTRY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_TABLE_NAME='ledger_entries' THEN
  SELECT * INTO head FROM public.ledger_entry_batches b WHERE b.id=NEW.batch_id FOR UPDATE;
  IF TG_OP='INSERT' THEN
   IF head.state<>'PREPARED' OR NOT NEW.live OR NEW.journal_id IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM public.gl_periods p WHERE p.id=head.period_id AND p.closed_at IS NULL AND NEW.occurred_on BETWEEN p.start_date AND p.end_date)
    OR NOT EXISTS(SELECT 1 FROM public.ledger_entry_rules r WHERE r.id=NEW.rule_id AND r.company_id=NEW.company_id AND r.kind=NEW.kind AND r.state='APPROVED' AND r.effective_from<=NEW.occurred_on)
    OR EXISTS(SELECT 1 FROM public.ledger_entry_rules r JOIN public.ledger_entry_rules u ON u.id=NEW.rule_id WHERE r.company_id=NEW.company_id AND r.kind=NEW.kind AND r.state='APPROVED' AND r.effective_from<=NEW.occurred_on AND r.effective_from>u.effective_from)
   THEN RAISE EXCEPTION 'LEDGER_ENTRY_INVALID' USING ERRCODE='23514'; END IF;
  ELSIF (to_jsonb(NEW)-ARRAY['live','journal_id']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['live','journal_id']) OR NOT OLD.live OR OLD.journal_id IS NOT NULL
   OR NOT ((head.state='RETURNED' AND NOT NEW.live) OR (head.state='POSTED' AND NEW.live AND NEW.journal_id IS NOT NULL))
  THEN RAISE EXCEPTION 'LEDGER_ENTRY_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF (TG_OP='INSERT' AND NEW.state<>'PREPARED') OR (TG_OP='UPDATE' AND (OLD.state<>'PREPARED' OR NEW.state='PREPARED' OR (to_jsonb(NEW)-changed) IS DISTINCT FROM (to_jsonb(OLD)-changed)))
 THEN RAISE EXCEPTION 'LEDGER_ENTRY_INVALID' USING ERRCODE='23514'; END IF;
 -- A rule never starts on or before a movement that already used an older one.
 IF TG_TABLE_NAME='ledger_entry_rules' AND NEW.state='APPROVED' THEN
  IF EXISTS(SELECT 1 FROM public.ledger_entries l JOIN public.ledger_entry_rules u ON u.id=l.rule_id WHERE l.company_id=NEW.company_id AND l.kind=NEW.kind AND l.live AND l.occurred_on>=NEW.effective_from AND u.effective_from<NEW.effective_from)
  THEN RAISE EXCEPTION 'LEDGER_ENTRY_INVALID' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER ledger_entry_rule_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ledger_entry_rules FOR EACH ROW EXECUTE FUNCTION public.ledger_entry_guard();
CREATE TRIGGER ledger_entry_rule_no_truncate BEFORE TRUNCATE ON public.ledger_entry_rules FOR EACH STATEMENT EXECUTE FUNCTION public.ledger_entry_guard();
CREATE TRIGGER ledger_entry_batch_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ledger_entry_batches FOR EACH ROW EXECUTE FUNCTION public.ledger_entry_guard();
CREATE TRIGGER ledger_entry_batch_no_truncate BEFORE TRUNCATE ON public.ledger_entry_batches FOR EACH STATEMENT EXECUTE FUNCTION public.ledger_entry_guard();
CREATE TRIGGER ledger_entry_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ledger_entries FOR EACH ROW EXECUTE FUNCTION public.ledger_entry_guard();
CREATE TRIGGER ledger_entry_no_truncate BEFORE TRUNCATE ON public.ledger_entries FOR EACH STATEMENT EXECUTE FUNCTION public.ledger_entry_guard();

-- At commit a sheet has entries, and a decided sheet has settled every one of them.
CREATE FUNCTION public.ledger_batch_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE st text;
BEGIN
 SELECT b.state INTO st FROM public.ledger_entry_batches b WHERE b.id=NEW.id;
 IF NOT EXISTS(SELECT 1 FROM public.ledger_entries l WHERE l.batch_id=NEW.id) OR EXISTS(SELECT 1 FROM public.ledger_entries l WHERE l.batch_id=NEW.id
   AND (l.live IS DISTINCT FROM (st<>'RETURNED') OR (l.journal_id IS NOT NULL) IS DISTINCT FROM (st='POSTED')))
 THEN RAISE EXCEPTION 'LEDGER_ENTRY_INCOMPLETE' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER ledger_entry_batch_commit_guard AFTER INSERT OR UPDATE ON public.ledger_entry_batches DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ledger_batch_commit_guard();

-- Only an approved rule can create the ledger's own rule record, under the same id.
CREATE FUNCTION public.ledger_rule_revision_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
 IF (NEW.source_type='FINANCE_ENTRY' OR NEW.evidence_reference LIKE 'FINANCE_ENTRY:%') AND NOT EXISTS(SELECT 1 FROM public.ledger_entry_rules r WHERE r.id=NEW.id AND r.company_id=NEW.company_id AND r.state='APPROVED'
   AND NEW.source_type='FINANCE_ENTRY' AND NEW.rule_code=r.kind AND NEW.evidence_reference='FINANCE_ENTRY:'||r.id AND NEW.synthetic_mapping IS NULL)
 THEN RAISE EXCEPTION 'LEDGER_ENTRY_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER ledger_entry_revision_guard BEFORE INSERT ON public.gl_rule_revisions FOR EACH ROW EXECUTE FUNCTION public.ledger_rule_revision_guard();

-- No reversal policy is approved, so these journals cannot be reversed. A supplier deposit
-- is posted here only: once fully deducted it would otherwise also qualify as an ordinary payment.
CREATE FUNCTION public.ledger_journal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
 IF (NEW.source_type='FINANCE_ENTRY')<>(NEW.source_event_key LIKE 'FINANCE_ENTRY:%') OR (NEW.source_type='FINANCE_ENTRY' AND (NEW.reverses_journal_id IS NOT NULL OR NEW.draft_revision_id IS NOT NULL))
  OR EXISTS(SELECT 1 FROM public.gl_journals o WHERE o.id=NEW.reverses_journal_id AND o.source_type='FINANCE_ENTRY')
  OR (NEW.source_event_key LIKE 'OPERATIONAL_PAYMENT:%' AND EXISTS(SELECT 1 FROM public.supplier_advances a WHERE a.company_id=NEW.company_id AND a.payment_id::text=substr(NEW.source_event_key,21)))
 THEN RAISE EXCEPTION 'LEDGER_ENTRY_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER ledger_entry_journal_guard BEFORE INSERT ON public.gl_journals FOR EACH ROW EXECUTE FUNCTION public.ledger_journal_guard();

-- At commit each journal is exactly its approved entry, and the movement is still true.
CREATE FUNCTION public.ledger_journal_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE e record; cents bigint;
BEGIN
 IF NEW.source_type<>'FINANCE_ENTRY' THEN RETURN NULL; END IF;
 SELECT l.*,b.state,b.decided_by_user_id,b.period_id,r.debit_account_id,r.credit_account_id INTO e FROM public.ledger_entries l
  JOIN public.ledger_entry_batches b ON b.id=l.batch_id JOIN public.ledger_entry_rules r ON r.id=l.rule_id WHERE l.journal_id=NEW.id AND l.company_id=NEW.company_id;
 cents:=(e.amount*100)::bigint;
 IF e.id IS NULL OR e.state<>'POSTED' OR NEW.actor_user_id<>e.decided_by_user_id OR NEW.period_id<>e.period_id OR NEW.rule_revision_id<>e.rule_id OR NEW.posting_date<>e.occurred_on
  OR NEW.source_event_key<>'FINANCE_ENTRY:'||e.kind||':'||e.source_id
  OR (SELECT count(*) FROM public.gl_journal_lines x WHERE x.journal_id=NEW.id)<>2
  OR (SELECT count(*) FROM public.gl_journal_lines x WHERE x.journal_id=NEW.id AND x.amount_satang=cents AND x.project_id IS NOT DISTINCT FROM e.project_id
    AND ((x.line_no=1 AND x.side='DEBIT' AND x.account_id=e.debit_account_id) OR (x.line_no=2 AND x.side='CREDIT' AND x.account_id=e.credit_account_id)))<>2
 THEN RAISE EXCEPTION 'LEDGER_ENTRY_INVALID' USING ERRCODE='23514'; END IF;
 IF e.kind IN ('DEPOSIT_PAID','SUBCONTRACTOR_PAID') THEN PERFORM 1 FROM public.payments p WHERE p.id=e.source_id FOR SHARE; END IF;
 IF e.kind='SALARY_PAID' THEN
  IF NOT EXISTS(SELECT 1 FROM public.hr_payroll_payments p WHERE p.id=e.source_id AND p.company_id=e.company_id AND p.paid_on=e.occurred_on) THEN RAISE EXCEPTION 'LEDGER_ENTRY_SOURCE_CHANGED' USING ERRCODE='23514'; END IF;
 ELSIF NOT EXISTS(SELECT 1 FROM public.ledger_movements(e.company_id,e.occurred_on,e.occurred_on) m WHERE m.kind=e.kind AND m.source_id=e.source_id AND m.amount=e.amount AND m.project_id IS NOT DISTINCT FROM e.project_id)
 THEN RAISE EXCEPTION 'LEDGER_ENTRY_SOURCE_CHANGED' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER ledger_entry_journal_commit_guard AFTER INSERT ON public.gl_journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ledger_journal_commit_guard();

-- A payment already in the ledger, itself or through its deposit deductions, keeps its state until a reversal policy exists.
CREATE FUNCTION public.ledger_payment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
 IF NEW.state IS DISTINCT FROM OLD.state AND EXISTS(SELECT 1 FROM public.ledger_entries l WHERE l.company_id=OLD.company_id AND l.journal_id IS NOT NULL AND ((l.source_id=OLD.id AND l.kind IN ('DEPOSIT_PAID','SUBCONTRACTOR_PAID'))
   OR (l.kind IN ('DEPOSIT_DEDUCTED','DEPOSIT_REFUNDED') AND l.source_id IN (SELECT e.id FROM public.supplier_advance_events e JOIN public.supplier_advances a ON a.id=e.advance_id WHERE a.payment_id=OLD.id))))
 THEN RAISE EXCEPTION 'PAYMENT_IN_LEDGER' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER ledger_entry_payment_guard BEFORE UPDATE OF state ON public.payments FOR EACH ROW EXECUTE FUNCTION public.ledger_payment_guard();

-- A period cannot close while a sheet for it still waits for a decision.
CREATE FUNCTION public.ledger_period_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
 IF OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND EXISTS(SELECT 1 FROM public.ledger_entry_batches b WHERE b.period_id=OLD.id AND b.state='PREPARED')
 THEN RAISE EXCEPTION 'LEDGER_ENTRY_SHEET_OPEN' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER ledger_entry_period_guard BEFORE UPDATE ON public.gl_periods FOR EACH ROW EXECUTE FUNCTION public.ledger_period_guard();

-- Permission definitions only. No role receives them here.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'accounting.entry.view','FINANCE','View finance movements and their ledger entries for the whole Company'),
  (gen_random_uuid(),'accounting.entry.prepare','FINANCE','Propose account rules and prepare the ledger entries of a period'),
  (gen_random_uuid(),'accounting.entry.approve','FINANCE','Approve account rules and post ledger entries prepared by someone else')
ON CONFLICT ("permission_code") DO NOTHING;
