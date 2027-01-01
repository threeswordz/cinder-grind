-- ACC15.1 (Owner, 16 November 2026): the Company borrows from directors, finance companies and individuals.
-- The principal is a debt, never income. Repayments, schedules and interest calculation are not here: the Owner still decides them.
-- CreateTable
CREATE TABLE "company_borrowings" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "lender_kind" VARCHAR(10) NOT NULL,
    "lender_name" VARCHAR(200) NOT NULL,
    "lender_tax_id" VARCHAR(20),
    "lender_address" VARCHAR(500),
    "agreement_reference" VARCHAR(100) NOT NULL,
    "agreed_on" DATE NOT NULL,
    "purpose" TEXT NOT NULL,
    "principal" DECIMAL(18,2) NOT NULL,
    "interest_terms" TEXT,
    "state" VARCHAR(20) NOT NULL DEFAULT 'SUBMITTED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "prepared_by_user_id" UUID NOT NULL,
    "approved_by_user_id" UUID,
    "agreement_checksum" VARCHAR(64) NOT NULL,
    "close_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "company_borrowings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "borrowing_receipts" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "borrowing_id" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "method" VARCHAR(10) NOT NULL,
    "received_on" DATE NOT NULL,
    "reference" VARCHAR(200),
    "proof_checksum" VARCHAR(64) NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'RECORDED',
    "recorded_by_user_id" UUID NOT NULL,
    "decided_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "borrowing_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "borrowing_events" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "borrowing_id" UUID NOT NULL,
    "receipt_id" UUID,
    "version" INTEGER NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "body_digest" VARCHAR(64) NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "receipt_state" VARCHAR(20),
    "note" TEXT,
    "evidence" JSONB NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "borrowing_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "borrowing_files" (
    "document_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "borrowing_files_pkey" PRIMARY KEY ("document_id")
);

-- CreateTable
CREATE TABLE "bank_statement_borrowings" (
    "receipt_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,

    CONSTRAINT "bank_statement_borrowings_pkey" PRIMARY KEY ("receipt_id")
);

-- CreateIndex
CREATE INDEX "company_borrowings_company_id_state_idx" ON "company_borrowings"("company_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "company_borrowings_company_id_id_key" ON "company_borrowings"("company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "borrowing_receipts_company_id_borrowing_id_id_key" ON "borrowing_receipts"("company_id", "borrowing_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "borrowing_receipts_company_id_id_key" ON "borrowing_receipts"("company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "borrowing_events_company_id_actor_user_id_request_key_key" ON "borrowing_events"("company_id", "actor_user_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "borrowing_events_borrowing_id_version_key" ON "borrowing_events"("borrowing_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "borrowing_files_company_id_document_id_key" ON "borrowing_files"("company_id", "document_id");

-- CreateIndex
CREATE INDEX "bank_statement_borrowings_reconciliation_id_line_number_idx" ON "bank_statement_borrowings"("reconciliation_id", "line_number");

-- CreateIndex
CREATE UNIQUE INDEX "bank_statement_borrowings_company_id_receipt_id_key" ON "bank_statement_borrowings"("company_id", "receipt_id");

-- AddForeignKey
ALTER TABLE "company_borrowings" ADD CONSTRAINT "company_borrowings_company_id_prepared_by_user_id_fkey" FOREIGN KEY ("company_id", "prepared_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "company_borrowings" ADD CONSTRAINT "company_borrowings_company_id_approved_by_user_id_fkey" FOREIGN KEY ("company_id", "approved_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "borrowing_receipts" ADD CONSTRAINT "borrowing_receipts_company_id_borrowing_id_fkey" FOREIGN KEY ("company_id", "borrowing_id") REFERENCES "company_borrowings"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "borrowing_receipts" ADD CONSTRAINT "borrowing_receipts_company_id_recorded_by_user_id_fkey" FOREIGN KEY ("company_id", "recorded_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "borrowing_receipts" ADD CONSTRAINT "borrowing_receipts_company_id_decided_by_user_id_fkey" FOREIGN KEY ("company_id", "decided_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "borrowing_events" ADD CONSTRAINT "borrowing_events_company_id_borrowing_id_fkey" FOREIGN KEY ("company_id", "borrowing_id") REFERENCES "company_borrowings"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "borrowing_events" ADD CONSTRAINT "borrowing_events_company_id_borrowing_id_receipt_id_fkey" FOREIGN KEY ("company_id", "borrowing_id", "receipt_id") REFERENCES "borrowing_receipts"("company_id", "borrowing_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "borrowing_events" ADD CONSTRAINT "borrowing_events_company_id_actor_user_id_fkey" FOREIGN KEY ("company_id", "actor_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "borrowing_files" ADD CONSTRAINT "borrowing_files_company_id_document_id_fkey" FOREIGN KEY ("company_id", "document_id") REFERENCES "documents"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_statement_borrowings" ADD CONSTRAINT "bank_statement_borrowings_company_id_receipt_id_fkey" FOREIGN KEY ("company_id", "receipt_id") REFERENCES "borrowing_receipts"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_statement_borrowings" ADD CONSTRAINT "bank_statement_borrowings_line_fkey" FOREIGN KEY ("company_id", "reconciliation_id", "line_number") REFERENCES "bank_statement_lines"("company_id", "reconciliation_id", "line_number") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "company_borrowings"
  ADD CONSTRAINT "company_borrowings_state_check" CHECK ("state" IN ('SUBMITTED','APPROVED','REJECTED','CANCELLED') AND "lender_kind" IN ('DIRECTOR','LENDER','PERSON') AND "principal" > 0),
  ADD CONSTRAINT "company_borrowings_people_check" CHECK ("approved_by_user_id" IS DISTINCT FROM "prepared_by_user_id" AND ("state" <> 'APPROVED' OR "approved_by_user_id" IS NOT NULL)),
  ADD CONSTRAINT "company_borrowings_facts_check" CHECK (btrim("lender_name") <> '' AND btrim("purpose") <> '' AND btrim("agreement_reference") <> '' AND ("interest_terms" IS NULL OR btrim("interest_terms") <> '')
    AND ("state" IN ('REJECTED','CANCELLED')) = ("close_reason" IS NOT NULL));
-- One signed agreement is one debt.
CREATE UNIQUE INDEX "company_borrowings_live_agreement_key" ON "company_borrowings"("company_id","agreement_checksum") WHERE "state" IN ('SUBMITTED','APPROVED');
ALTER TABLE "borrowing_receipts"
  ADD CONSTRAINT "borrowing_receipts_state_check" CHECK ("state" IN ('RECORDED','CONFIRMED','REFUSED','WITHDRAWN','RETURNED') AND "method" IN ('TRANSFER','CHEQUE','CASH') AND "amount" > 0
    AND ("method" = 'CASH' OR "reference" IS NOT NULL) AND ("state" <> 'RETURNED' OR "method" <> 'CASH')),
  ADD CONSTRAINT "borrowing_receipts_people_check" CHECK ("decided_by_user_id" IS DISTINCT FROM "recorded_by_user_id" AND ("state" IN ('CONFIRMED','REFUSED','RETURNED')) = ("decided_by_user_id" IS NOT NULL));
-- One payment paper proves one receipt. A receipt that no longer counts frees it.
CREATE UNIQUE INDEX "borrowing_receipts_live_proof_key" ON "borrowing_receipts"("company_id","proof_checksum") WHERE "state" IN ('RECORDED','CONFIRMED');
ALTER TABLE "borrowing_events" ADD CONSTRAINT "borrowing_events_evidence_check" CHECK (jsonb_typeof("evidence") = 'array' AND ("receipt_id" IS NULL) = ("receipt_state" IS NULL));

CREATE FUNCTION public.company_borrowing_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE changed text[]:=ARRAY['state','version','approved_by_user_id','close_reason','updated_at'];
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'BORROWING_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.state<>'SUBMITTED' OR NEW.approved_by_user_id IS NOT NULL THEN RAISE EXCEPTION 'BORROWING_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-changed) IS DISTINCT FROM (to_jsonb(OLD)-changed) OR NEW.version<>OLD.version+1
    OR (NEW.approved_by_user_id IS DISTINCT FROM OLD.approved_by_user_id AND NOT (OLD.state='SUBMITTED' AND NEW.state='APPROVED'))
    OR (OLD.state,NEW.state) NOT IN (('SUBMITTED','APPROVED'),('SUBMITTED','REJECTED'),('SUBMITTED','CANCELLED'),('APPROVED','APPROVED'),('APPROVED','CANCELLED'))
    OR (NEW.state='CANCELLED' AND EXISTS(SELECT 1 FROM public.borrowing_receipts r WHERE r.borrowing_id=NEW.id AND r.state IN ('RECORDED','CONFIRMED')))
  THEN RAISE EXCEPTION 'BORROWING_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER company_borrowing_guard BEFORE INSERT OR UPDATE OR DELETE ON public.company_borrowings FOR EACH ROW EXECUTE FUNCTION public.company_borrowing_guard();
CREATE FUNCTION public.borrowing_receipt_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE loan record; counted numeric;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'BORROWING_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    SELECT * INTO loan FROM public.company_borrowings b WHERE b.id=NEW.borrowing_id AND b.company_id=NEW.company_id FOR UPDATE;
    SELECT COALESCE(sum(r.amount),0) INTO counted FROM public.borrowing_receipts r WHERE r.borrowing_id=NEW.borrowing_id AND r.state IN ('RECORDED','CONFIRMED');
    IF NEW.state<>'RECORDED' OR loan.state IS DISTINCT FROM 'APPROVED' OR counted+NEW.amount>loan.principal THEN RAISE EXCEPTION 'BORROWING_RECEIPT_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-'state'-'decided_by_user_id') IS DISTINCT FROM (to_jsonb(OLD)-'state'-'decided_by_user_id')
    OR (OLD.state,NEW.state) NOT IN (('RECORDED','CONFIRMED'),('RECORDED','REFUSED'),('RECORDED','WITHDRAWN'),('CONFIRMED','RETURNED'))
    OR (OLD.decided_by_user_id IS NOT NULL AND NEW.decided_by_user_id IS DISTINCT FROM OLD.decided_by_user_id)
  THEN RAISE EXCEPTION 'BORROWING_RECEIPT_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER borrowing_receipt_guard BEFORE INSERT OR UPDATE OR DELETE ON public.borrowing_receipts FOR EACH ROW EXECUTE FUNCTION public.borrowing_receipt_guard();
-- At commit every version and every receipt state has its event.
CREATE FUNCTION public.company_borrowing_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.borrowing_events e WHERE e.borrowing_id=NEW.id AND e.version=NEW.version AND e.state=NEW.state)
  THEN RAISE EXCEPTION 'BORROWING_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE FUNCTION public.borrowing_receipt_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.borrowing_events e JOIN public.company_borrowings b ON b.id=e.borrowing_id AND b.version>=e.version
    WHERE e.receipt_id=NEW.id AND e.receipt_state=NEW.state)
  THEN RAISE EXCEPTION 'BORROWING_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER company_borrowing_commit_guard AFTER INSERT OR UPDATE ON public.company_borrowings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.company_borrowing_commit_guard();
CREATE CONSTRAINT TRIGGER borrowing_receipt_commit_guard AFTER INSERT OR UPDATE ON public.borrowing_receipts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.borrowing_receipt_commit_guard();
CREATE TRIGGER company_borrowing_no_truncate BEFORE TRUNCATE ON public.company_borrowings FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER borrowing_receipt_no_truncate BEFORE TRUNCATE ON public.borrowing_receipts FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER borrowing_event_immutable BEFORE UPDATE OR DELETE ON public.borrowing_events FOR EACH ROW EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER borrowing_event_no_truncate BEFORE TRUNCATE ON public.borrowing_events FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();
-- A private paper is in no Project's files and on no petty cash claim.
CREATE FUNCTION public.borrowing_file_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'BORROWING_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM public.document_links l WHERE l.document_id=NEW.document_id) OR EXISTS(SELECT 1 FROM public.petty_cash_files f WHERE f.document_id=NEW.document_id)
  THEN RAISE EXCEPTION 'BORROWING_FILE_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER borrowing_file_guard BEFORE INSERT OR UPDATE OR DELETE ON public.borrowing_files FOR EACH ROW EXECUTE FUNCTION public.borrowing_file_guard();
CREATE TRIGGER borrowing_file_no_truncate BEFORE TRUNCATE ON public.borrowing_files FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();

CREATE FUNCTION public.bank_statement_borrowing_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE rid uuid; head record; line record; receipt record;
BEGIN
  IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN rid:=OLD.reconciliation_id; ELSE rid:=NEW.reconciliation_id; END IF;
  SELECT * INTO head FROM public.bank_reconciliations x WHERE x.id=rid FOR UPDATE;
  IF head.state IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  SELECT * INTO line FROM public.bank_statement_lines x WHERE x.reconciliation_id=NEW.reconciliation_id AND x.line_number=NEW.line_number;
  SELECT * INTO receipt FROM public.borrowing_receipts r WHERE r.id=NEW.receipt_id AND r.company_id=NEW.company_id FOR SHARE;
  IF line.direction IS DISTINCT FROM 'INBOUND' OR line.explanation IS NOT NULL OR receipt.state IS DISTINCT FROM 'CONFIRMED' OR receipt.method='CASH' OR receipt.received_on>=(head.month+interval '1 month')
  THEN RAISE EXCEPTION 'BANK_STATEMENT_MATCH_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER bank_statement_borrowing_guard BEFORE INSERT OR UPDATE OR DELETE ON public.bank_statement_borrowings FOR EACH ROW EXECUTE FUNCTION public.bank_statement_borrowing_guard();
CREATE TRIGGER bank_statement_borrowing_no_truncate BEFORE TRUNCATE ON public.bank_statement_borrowings FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();

-- Same commit rule as before, now also counting borrowed money.
CREATE OR REPLACE FUNCTION public.bank_reconciliation_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE net numeric;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.bank_reconciliation_events e WHERE e.reconciliation_id=NEW.id AND e.version=NEW.version AND e.state=NEW.state)
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state='CANCELLED' AND (EXISTS(SELECT 1 FROM public.bank_statement_matches m WHERE m.reconciliation_id=NEW.id)
    OR EXISTS(SELECT 1 FROM public.bank_statement_reimbursements m WHERE m.reconciliation_id=NEW.id)
    OR EXISTS(SELECT 1 FROM public.bank_statement_salaries m WHERE m.reconciliation_id=NEW.id) OR EXISTS(SELECT 1 FROM public.bank_statement_cash m WHERE m.reconciliation_id=NEW.id)
    OR EXISTS(SELECT 1 FROM public.bank_statement_incomes m WHERE m.reconciliation_id=NEW.id)
    OR EXISTS(SELECT 1 FROM public.bank_statement_borrowings m WHERE m.reconciliation_id=NEW.id))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state NOT IN ('SUBMITTED','CHECKED') THEN RETURN NULL; END IF;
  SELECT COALESCE(sum(CASE l.direction WHEN 'INBOUND' THEN l.amount ELSE -l.amount END),0) INTO net FROM public.bank_statement_lines l WHERE l.reconciliation_id=NEW.id;
  IF NEW.opening_balance+net<>NEW.closing_balance OR EXISTS(
    SELECT 1 FROM public.bank_statement_lines l
    LEFT JOIN (
      SELECT m.line_number,p.amount FROM public.bank_statement_matches m LEFT JOIN public.payments p ON p.id=m.payment_id AND p.state='APPROVED' WHERE m.reconciliation_id=NEW.id
      UNION ALL
      SELECT m.line_number,CASE WHEN public.reimbursement_transfer_live(m.event_id) THEN r.amount END FROM public.bank_statement_reimbursements m
        JOIN public.employee_reimbursement_events e ON e.id=m.event_id JOIN public.employee_reimbursements r ON r.id=e.reimbursement_id WHERE m.reconciliation_id=NEW.id
      UNION ALL
      SELECT m.line_number,m.amount FROM public.bank_statement_salaries m WHERE m.reconciliation_id=NEW.id
      UNION ALL
      SELECT m.line_number,r.settled_amount FROM public.bank_statement_cash m JOIN public.petty_cash_events e ON e.id=m.event_id JOIN public.petty_cash_requests r ON r.id=e.request_id WHERE m.reconciliation_id=NEW.id
      UNION ALL
      SELECT m.line_number,CASE WHEN public.other_income_receipt_live(m.event_id) THEN i.amount-i.withheld_amount END FROM public.bank_statement_incomes m
        JOIN public.other_income_events e ON e.id=m.event_id JOIN public.other_incomes i ON i.id=e.income_id WHERE m.reconciliation_id=NEW.id
      UNION ALL
      SELECT m.line_number,CASE WHEN r.state='CONFIRMED' THEN r.amount END FROM public.bank_statement_borrowings m JOIN public.borrowing_receipts r ON r.id=m.receipt_id WHERE m.reconciliation_id=NEW.id
    ) x ON x.line_number=l.line_number
    WHERE l.reconciliation_id=NEW.id GROUP BY l.line_number,l.amount,l.explanation
    HAVING count(x.line_number)<>count(x.amount) OR (l.explanation IS NULL AND COALESCE(sum(x.amount),0)<>l.amount) OR (l.explanation IS NOT NULL AND count(x.line_number)>0))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state='CHECKED' AND EXISTS(SELECT 1 FROM public.bank_reconciliation_events e WHERE e.reconciliation_id=NEW.id
    AND e.actor_user_id=NEW.checked_by_user_id AND e.action IN ('START','SAVE','SUBMIT'))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_SELF_CHECK' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;

-- Same movements as before, with borrowed money added. The account rules stay empty until two people agree them.
ALTER TABLE "ledger_entry_rules" DROP CONSTRAINT "ledger_entry_rules_facts_check";
ALTER TABLE "ledger_entry_rules" ADD CONSTRAINT "ledger_entry_rules_facts_check" CHECK ("state" IN ('PREPARED','APPROVED','REJECTED') AND "debit_account_id"<>"credit_account_id" AND btrim("reference")<>''
  AND ("state"='PREPARED')=("decided_by_user_id" IS NULL) AND ("state"='PREPARED')=("decided_at" IS NULL) AND "decided_by_user_id" IS DISTINCT FROM "prepared_by_user_id" AND ("state"='REJECTED')=("reason" IS NOT NULL)
  AND "kind" IN ('PETTY_CASH_DRAWN','PETTY_CASH_BANKED','PETTY_CASH_SUPPLIED','PETTY_CASH_RETURNED','PETTY_CASH_EXPENSE','REIMBURSEMENT_TRANSFER','REIMBURSEMENT_CASH','REIMBURSEMENT_FAILED',
    'DEPOSIT_PAID','DEPOSIT_DEDUCTED','DEPOSIT_REFUNDED','SUBCONTRACTOR_PAID','SALARY_PAID',
    'INCOME_SCRAP_BANK','INCOME_SCRAP_CASH','INCOME_SCRAP_TAX','INCOME_SCRAP_BANK_BACK','INCOME_SCRAP_TAX_BACK',
    'INCOME_RENTAL_BANK','INCOME_RENTAL_CASH','INCOME_RENTAL_TAX','INCOME_RENTAL_BANK_BACK','INCOME_RENTAL_TAX_BACK',
    'INCOME_ASSET_BANK','INCOME_ASSET_CASH','INCOME_ASSET_TAX','INCOME_ASSET_BANK_BACK','INCOME_ASSET_TAX_BACK',
    'INCOME_SERVICE_BANK','INCOME_SERVICE_CASH','INCOME_SERVICE_TAX','INCOME_SERVICE_BANK_BACK','INCOME_SERVICE_TAX_BACK',
    'BORROWING_DIRECTOR_BANK','BORROWING_DIRECTOR_CASH','BORROWING_DIRECTOR_BANK_BACK','BORROWING_LENDER_BANK','BORROWING_LENDER_CASH','BORROWING_LENDER_BANK_BACK','BORROWING_PERSON_BANK','BORROWING_PERSON_CASH','BORROWING_PERSON_BANK_BACK'));
CREATE OR REPLACE FUNCTION public.ledger_movements(cid uuid,from_date date,to_date date)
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
  -- Cancelling the deposit payment gives its deductions back to the bill, so they are no longer movements.
  FROM public.supplier_advance_events e JOIN public.supplier_advances a ON a.id=e.advance_id JOIN public.payments p ON p.id=a.payment_id JOIN public.suppliers s ON s.id=a.supplier_id
  WHERE e.company_id=cid AND e.action IN ('APPLY','REFUND') AND a.currency_code='THB' AND p.state='APPROVED'
  UNION ALL
  SELECT 'SUBCONTRACTOR_PAID',p.id,p.payment_date,p.amount,p.project_id,p.payment_number||' · '||s.subcontractor_name
  FROM public.payments p JOIN public.subcontractors s ON s.id=p.subcontractor_id WHERE p.company_id=cid AND p.payment_direction='OUTBOUND' AND p.state='APPROVED' AND p.currency_code='THB'
  UNION ALL
  -- The money received and the tax the payer kept back are two movements, each with its own account rule.
  SELECT 'INCOME_'||i.kind||x.part,e.id,i.received_on,x.amount,i.project_id,i.payer_name||' · '||i.description
  FROM public.other_income_events e JOIN public.other_incomes i ON i.id=e.income_id
   CROSS JOIN LATERAL (VALUES (CASE i.received_method WHEN 'CASH' THEN '_CASH' ELSE '_BANK' END,i.amount-i.withheld_amount),('_TAX',i.withheld_amount)) AS x(part,amount)
  WHERE e.company_id=cid AND e.action='RECEIVE' AND public.other_income_receipt_live(e.id) AND x.amount>0
  UNION ALL
  -- Money that went back before it was posted needs no entry. After posting, its return is a movement of its own.
  SELECT l.kind||'_BACK',e.id,(e.recorded_at AT TIME ZONE 'Asia/Bangkok')::date,l.amount,l.project_id,l.detail
  FROM public.other_income_events e JOIN public.other_income_events p ON p.income_id=e.income_id AND p.action='RECEIVE'
    AND p.version=(SELECT max(x.version) FROM public.other_income_events x WHERE x.income_id=e.income_id AND x.version<e.version AND x.action='RECEIVE')
   JOIN public.ledger_entries l ON l.company_id=e.company_id AND l.source_id=p.id AND l.kind LIKE 'INCOME\_%' AND l.journal_id IS NOT NULL
  WHERE e.company_id=cid AND e.action='RETURN'
  UNION ALL
  -- Borrowed money is a debt. It has its own movements and never uses those of income.
  SELECT 'BORROWING_'||b.lender_kind||CASE r.method WHEN 'CASH' THEN '_CASH' ELSE '_BANK' END,r.id,r.received_on,r.amount,NULL::uuid,
   -- The lender and the agreement stay behind the borrowing right, as in the accountant file.
   CASE b.lender_kind WHEN 'DIRECTOR' THEN 'Borrowed from a director' WHEN 'LENDER' THEN 'Borrowed from a finance company' ELSE 'Borrowed from an individual' END
  FROM public.borrowing_receipts r JOIN public.company_borrowings b ON b.id=r.borrowing_id WHERE r.company_id=cid AND r.state='CONFIRMED'
  UNION ALL
  SELECT l.kind||'_BACK',r.id,(e.recorded_at AT TIME ZONE 'Asia/Bangkok')::date,l.amount,l.project_id,l.detail
  FROM public.borrowing_receipts r JOIN public.borrowing_events e ON e.receipt_id=r.id AND e.receipt_state='RETURNED'
   JOIN public.ledger_entries l ON l.company_id=r.company_id AND l.source_id=r.id AND l.kind LIKE 'BORROWING\_%\_BANK' AND l.journal_id IS NOT NULL
  WHERE r.company_id=cid AND r.state='RETURNED')
 SELECT m.kind,m.source_id,m.occurred_on,m.amount,m.project_id,left(m.detail,300) FROM m WHERE m.occurred_on BETWEEN from_date AND to_date
$fn$;
-- Owner: borrowed principal is never sales or service revenue. Its account rule must use a debt account, whoever agrees it.
CREATE FUNCTION public.borrowing_rule_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NEW.kind LIKE 'BORROWING\_%' AND NOT EXISTS(SELECT 1 FROM public.gl_accounts a WHERE a.company_id=NEW.company_id AND a.account_type='LIABILITY'
    AND a.id=CASE WHEN NEW.kind LIKE '%\_BACK' THEN NEW.debit_account_id ELSE NEW.credit_account_id END)
  THEN RAISE EXCEPTION 'BORROWING_NOT_A_DEBT_ACCOUNT' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER borrowing_rule_guard BEFORE INSERT ON public.ledger_entry_rules FOR EACH ROW EXECUTE FUNCTION public.borrowing_rule_guard();

-- Permission definitions only. No role receives them here.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'finance.borrowing.view','FINANCE','View company borrowing and its private agreements'),
  (gen_random_uuid(),'finance.borrowing.prepare','FINANCE','Record and withdraw company borrowing agreements'),
  (gen_random_uuid(),'finance.borrowing.approve','FINANCE','Approve borrowing, and confirm borrowed money, recorded by someone else'),
  (gen_random_uuid(),'finance.borrowing.receive','FINANCE','Record borrowed money received, or money that went back')
ON CONFLICT ("permission_code") DO NOTHING;
