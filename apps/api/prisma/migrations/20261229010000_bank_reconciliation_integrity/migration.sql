-- Review F6 of PR #590: one bank match identity, late links for every kind of bank movement, salary transfers without a person's key,
-- a payroll lock that does not rely on the isolation level, and private papers that cannot be linked afterwards.
-- The salary match and ledger tables are new with this release, so no earlier salary identity has to be converted.
DO $check$ BEGIN
  IF EXISTS(SELECT 1 FROM public.bank_statement_salaries) OR EXISTS(SELECT 1 FROM public.ledger_entries WHERE kind='SALARY_PAID')
  THEN RAISE EXCEPTION 'SALARY_TRANSFER_IDENTITY_REQUIRES_EMPTY_HISTORY'; END IF;
END $check$;

-- AlterTable: a bank transfer has its own random identity, shared by the salaries it paid.
ALTER TABLE "hr_payroll_payments" ADD COLUMN "transfer_id" UUID NOT NULL DEFAULT gen_random_uuid();
CREATE INDEX "hr_payroll_payments_transfer_id_idx" ON "hr_payroll_payments"("transfer_id");
ALTER TABLE "bank_statement_salaries" DROP CONSTRAINT "bank_statement_salaries_payment_id_fkey";
ALTER TABLE "bank_statement_salaries" RENAME COLUMN "payment_id" TO "transfer_id";

-- CreateTable: whatever explains a statement line is claimed here once, across every match and late-link table.
CREATE TABLE "bank_statement_claims" (
    "source_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "claimed_by" VARCHAR(40) NOT NULL,

    CONSTRAINT "bank_statement_claims_pkey" PRIMARY KEY ("source_id")
);
CREATE INDEX "bank_statement_claims_company_id_idx" ON "bank_statement_claims"("company_id");

-- CreateTable: late links for movements that are not ordinary payments.
CREATE TABLE "bank_late_items" (
    "source_id" UUID NOT NULL,
    "source_kind" VARCHAR(15) NOT NULL,
    "company_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "facts" JSONB NOT NULL,
    "note" TEXT NOT NULL,
    "linked_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_late_items_pkey" PRIMARY KEY ("source_id")
);
CREATE INDEX "bank_late_items_reconciliation_id_line_number_idx" ON "bank_late_items"("reconciliation_id", "line_number");
ALTER TABLE "bank_late_items" ADD CONSTRAINT "bank_late_items_line_fkey" FOREIGN KEY ("company_id", "reconciliation_id", "line_number") REFERENCES "bank_statement_lines"("company_id", "reconciliation_id", "line_number") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "bank_late_items" ADD CONSTRAINT "bank_late_items_company_id_linked_by_user_id_fkey" FOREIGN KEY ("company_id", "linked_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "bank_late_items" ADD CONSTRAINT "bank_late_items_facts_check" CHECK ("source_kind" IN ('REIMBURSEMENT','SALARY','CASH','INCOME','BORROWING') AND "amount" > 0 AND btrim("note") <> '' AND jsonb_typeof("facts") = 'object');

INSERT INTO public.bank_statement_claims(source_id,company_id,claimed_by)
  SELECT payment_id,company_id,'bank_statement_matches' FROM public.bank_statement_matches
  UNION ALL SELECT event_id,company_id,'bank_statement_reimbursements' FROM public.bank_statement_reimbursements
  UNION ALL SELECT event_id,company_id,'bank_statement_cash' FROM public.bank_statement_cash
  UNION ALL SELECT event_id,company_id,'bank_statement_incomes' FROM public.bank_statement_incomes
  UNION ALL SELECT receipt_id,company_id,'bank_statement_borrowings' FROM public.bank_statement_borrowings
  UNION ALL SELECT payment_id,company_id,'bank_late_payments' FROM public.bank_late_payments;

-- The primary key holds at every isolation level: a second claim waits for the first and then fails.
CREATE FUNCTION public.bank_statement_claim() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP='INSERT' THEN
    INSERT INTO public.bank_statement_claims(source_id,company_id,claimed_by) VALUES ((to_jsonb(NEW)->>TG_ARGV[0])::uuid,NEW.company_id,TG_TABLE_NAME);
  ELSE
    DELETE FROM public.bank_statement_claims WHERE source_id=(to_jsonb(OLD)->>TG_ARGV[0])::uuid;
  END IF;
  RETURN NULL;
END $fn$;
CREATE TRIGGER bank_statement_match_claim AFTER INSERT OR DELETE ON public.bank_statement_matches FOR EACH ROW EXECUTE FUNCTION public.bank_statement_claim('payment_id');
CREATE TRIGGER bank_statement_reimbursement_claim AFTER INSERT OR DELETE ON public.bank_statement_reimbursements FOR EACH ROW EXECUTE FUNCTION public.bank_statement_claim('event_id');
CREATE TRIGGER bank_statement_salary_claim AFTER INSERT OR DELETE ON public.bank_statement_salaries FOR EACH ROW EXECUTE FUNCTION public.bank_statement_claim('transfer_id');
CREATE TRIGGER bank_statement_cash_claim AFTER INSERT OR DELETE ON public.bank_statement_cash FOR EACH ROW EXECUTE FUNCTION public.bank_statement_claim('event_id');
CREATE TRIGGER bank_statement_income_claim AFTER INSERT OR DELETE ON public.bank_statement_incomes FOR EACH ROW EXECUTE FUNCTION public.bank_statement_claim('event_id');
CREATE TRIGGER bank_statement_borrowing_claim AFTER INSERT OR DELETE ON public.bank_statement_borrowings FOR EACH ROW EXECUTE FUNCTION public.bank_statement_claim('receipt_id');
CREATE TRIGGER bank_late_payment_claim AFTER INSERT OR DELETE ON public.bank_late_payments FOR EACH ROW EXECUTE FUNCTION public.bank_statement_claim('payment_id');
CREATE TRIGGER bank_late_item_claim AFTER INSERT OR DELETE ON public.bank_late_items FOR EACH ROW EXECUTE FUNCTION public.bank_statement_claim('source_id');
-- Only the triggers above may release a claim.
CREATE FUNCTION public.bank_statement_claim_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP='DELETE' AND pg_trigger_depth()>1 THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'BANK_RECONCILIATION_HISTORY_IMMUTABLE' USING ERRCODE='23514';
END $fn$;
CREATE TRIGGER bank_statement_claim_guard BEFORE UPDATE OR DELETE ON public.bank_statement_claims FOR EACH ROW EXECUTE FUNCTION public.bank_statement_claim_guard();
CREATE TRIGGER bank_statement_claim_no_truncate BEFORE TRUNCATE ON public.bank_statement_claims FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();

-- Salary transfers are now named by their transfer identity.
CREATE OR REPLACE FUNCTION public.bank_statement_other_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE rid uuid; head record; line record; item record;
BEGIN
  IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN rid:=OLD.reconciliation_id; ELSE rid:=NEW.reconciliation_id; END IF;
  SELECT * INTO head FROM public.bank_reconciliations x WHERE x.id=rid FOR UPDATE;
  IF head.state IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  SELECT * INTO line FROM public.bank_statement_lines x WHERE x.reconciliation_id=NEW.reconciliation_id AND x.line_number=NEW.line_number;
  IF TG_TABLE_NAME='bank_statement_salaries' THEN
    SELECT p.company_id,p.paid_on AS moved_on,'OUTBOUND' AS direction INTO item FROM public.hr_payroll_payments p WHERE p.transfer_id=NEW.transfer_id LIMIT 1;
  ELSE
    SELECT e.company_id,r.settled_on AS moved_on,CASE r.kind WHEN 'RETURN' THEN 'INBOUND' ELSE 'OUTBOUND' END AS direction INTO item FROM public.petty_cash_events e
      JOIN public.petty_cash_funds f ON f.id=e.fund_id AND f.kind='MAIN' JOIN public.petty_cash_requests r ON r.id=e.request_id AND r.kind IN ('TOP_UP','RETURN') WHERE e.id=NEW.event_id AND e.action='RECEIVE';
  END IF;
  IF item.company_id IS DISTINCT FROM NEW.company_id OR line.direction IS DISTINCT FROM item.direction OR line.explanation IS NOT NULL OR item.moved_on>=(head.month+interval '1 month')
  THEN RAISE EXCEPTION 'BANK_STATEMENT_MATCH_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;

-- A transfer is complete when it is recorded: nothing joins one later, and it never spans payrolls or dates.
CREATE FUNCTION public.hr_payroll_transfer_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF EXISTS(SELECT 1 FROM public.hr_payroll_payments p WHERE p.transfer_id=NEW.transfer_id AND (p.company_id,p.run_id,p.run_version,p.paid_on) IS DISTINCT FROM (NEW.company_id,NEW.run_id,NEW.run_version,NEW.paid_on))
    OR EXISTS(SELECT 1 FROM public.bank_statement_claims c WHERE c.source_id=NEW.transfer_id) OR EXISTS(SELECT 1 FROM public.ledger_entries l WHERE l.source_id=NEW.transfer_id)
  THEN RAISE EXCEPTION 'PAYROLL_TRANSFER_CLOSED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER hr_payroll_transfer_guard BEFORE INSERT ON public.hr_payroll_payments FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_transfer_guard();

-- Whether a movement still stands as money that went through the bank.
CREATE FUNCTION public.bank_source_live(source_kind text,source uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT CASE source_kind
    WHEN 'REIMBURSEMENT' THEN public.reimbursement_transfer_live(source)
    WHEN 'INCOME' THEN public.other_income_receipt_live(source)
    WHEN 'BORROWING' THEN EXISTS(SELECT 1 FROM public.borrowing_receipts r WHERE r.id=source AND r.state='CONFIRMED')
    WHEN 'SALARY' THEN EXISTS(SELECT 1 FROM public.hr_payroll_payments p WHERE p.transfer_id=source)
    ELSE EXISTS(SELECT 1 FROM public.petty_cash_events e WHERE e.id=source AND e.action='RECEIVE') END
$fn$;
-- What late links already explain of one line, counting only movements that still stand.
CREATE FUNCTION public.bank_late_explained(head uuid,line integer) RETURNS numeric LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT (SELECT COALESCE(sum(p.amount),0) FROM public.bank_late_payments x JOIN public.payments p ON p.id=x.payment_id AND p.state='APPROVED' WHERE x.reconciliation_id=head AND x.line_number=line)
       + (SELECT COALESCE(sum(i.amount),0) FROM public.bank_late_items i WHERE i.reconciliation_id=head AND i.line_number=line AND public.bank_source_live(i.source_kind,i.source_id))
$fn$;
CREATE OR REPLACE FUNCTION public.bank_late_payment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE head record; line record; pay record;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'BANK_RECONCILIATION_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO head FROM public.bank_reconciliations x WHERE x.id=NEW.reconciliation_id FOR UPDATE;
  SELECT * INTO line FROM public.bank_statement_lines x WHERE x.reconciliation_id=NEW.reconciliation_id AND x.line_number=NEW.line_number;
  SELECT * INTO pay FROM public.payments x WHERE x.id=NEW.payment_id FOR SHARE;
  IF head.state IS DISTINCT FROM 'CHECKED' OR line.explanation IS NULL OR pay.company_id IS DISTINCT FROM NEW.company_id OR pay.state<>'APPROVED' OR pay.currency_code<>'THB'
    OR pay.payment_direction<>line.direction OR pay.payment_date<(head.month+interval '1 month') OR EXISTS(SELECT 1 FROM public.bank_statement_matches m WHERE m.payment_id=NEW.payment_id)
    OR pay.amount+public.bank_late_explained(NEW.reconciliation_id,NEW.line_number)>line.amount
  THEN RAISE EXCEPTION 'BANK_LATE_PAYMENT_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE FUNCTION public.bank_late_item_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE head record; line record; item record;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'BANK_RECONCILIATION_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO head FROM public.bank_reconciliations x WHERE x.id=NEW.reconciliation_id FOR UPDATE;
  SELECT * INTO line FROM public.bank_statement_lines x WHERE x.reconciliation_id=NEW.reconciliation_id AND x.line_number=NEW.line_number;
  SELECT x.company_id,x.moved_on,x.direction,x.amount INTO item FROM (
    SELECT r.company_id,r.paid_on AS moved_on,'OUTBOUND' AS direction,r.amount FROM public.employee_reimbursement_events e JOIN public.employee_reimbursements r ON r.id=e.reimbursement_id
      WHERE NEW.source_kind='REIMBURSEMENT' AND e.id=NEW.source_id
    UNION ALL
    -- Pay stays encrypted, so a salary amount is the service's transfer total.
    SELECT p.company_id,p.paid_on,'OUTBOUND',NEW.amount FROM public.hr_payroll_payments p WHERE NEW.source_kind='SALARY' AND p.transfer_id=NEW.source_id
    UNION ALL
    SELECT e.company_id,r.settled_on,CASE r.kind WHEN 'RETURN' THEN 'INBOUND' ELSE 'OUTBOUND' END,r.settled_amount FROM public.petty_cash_events e
      JOIN public.petty_cash_funds f ON f.id=e.fund_id AND f.kind='MAIN' JOIN public.petty_cash_requests r ON r.id=e.request_id AND r.kind IN ('TOP_UP','RETURN')
      WHERE NEW.source_kind='CASH' AND e.id=NEW.source_id AND e.action='RECEIVE'
    UNION ALL
    SELECT i.company_id,i.received_on,'INBOUND',i.amount-i.withheld_amount FROM public.other_income_events e JOIN public.other_incomes i ON i.id=e.income_id
      WHERE NEW.source_kind='INCOME' AND e.id=NEW.source_id AND i.received_method<>'CASH'
    UNION ALL
    SELECT r.company_id,r.received_on,'INBOUND',r.amount FROM public.borrowing_receipts r WHERE NEW.source_kind='BORROWING' AND r.id=NEW.source_id AND r.method<>'CASH'
  ) x LIMIT 1;
  IF head.state IS DISTINCT FROM 'CHECKED' OR line.explanation IS NULL OR item.company_id IS DISTINCT FROM NEW.company_id OR NOT public.bank_source_live(NEW.source_kind,NEW.source_id)
    OR item.direction IS DISTINCT FROM line.direction OR item.moved_on<(head.month+interval '1 month') OR item.amount IS DISTINCT FROM NEW.amount
    OR NEW.amount+public.bank_late_explained(NEW.reconciliation_id,NEW.line_number)>line.amount
  THEN RAISE EXCEPTION 'BANK_LATE_PAYMENT_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER bank_late_item_guard BEFORE INSERT OR UPDATE OR DELETE ON public.bank_late_items FOR EACH ROW EXECUTE FUNCTION public.bank_late_item_guard();
CREATE TRIGGER bank_late_item_no_truncate BEFORE TRUNCATE ON public.bank_late_items FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();

-- Attendance and payroll approval take the same per-company lock as the payroll service, so they serialize at any isolation level.
CREATE OR REPLACE FUNCTION public.hr_attendance_payroll_lock() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('hr-payroll:'||b.company_id::text,0)) FROM public.hr_attendance_batches b WHERE b.id=NEW.batch_id;
  IF EXISTS(SELECT 1 FROM public.hr_attendance_batches b JOIN public.hr_payroll_runs r ON r.company_id=b.company_id AND r.period_start=b.period_start WHERE b.id=NEW.batch_id AND r.state IN ('APPROVED','PAID'))
  THEN RAISE EXCEPTION 'PAYROLL_PERIOD_LOCKED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE FUNCTION public.hr_payroll_approval_lock() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('hr-payroll:'||NEW.company_id::text,0));
  RETURN NEW;
END $fn$;
CREATE TRIGGER hr_payroll_approval_lock BEFORE UPDATE ON public.hr_payroll_runs FOR EACH ROW WHEN (NEW.state IN ('APPROVED','PAID')) EXECUTE FUNCTION public.hr_payroll_approval_lock();

-- A private borrowing or petty cash paper gains no Project or record link afterwards, so no general document route reaches it.
CREATE FUNCTION public.private_file_document_lock() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  PERFORM 1 FROM public.documents d WHERE d.id=NEW.document_id FOR NO KEY UPDATE;
  RETURN NEW;
END $fn$;
-- Runs as its owner: a login that may add links need not be able to read the private file tables.
CREATE FUNCTION public.private_file_link_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  PERFORM 1 FROM public.documents d WHERE d.id=NEW.document_id FOR NO KEY UPDATE;
  IF EXISTS(SELECT 1 FROM public.borrowing_files f WHERE f.document_id=NEW.document_id) OR EXISTS(SELECT 1 FROM public.petty_cash_files f WHERE f.document_id=NEW.document_id)
  THEN RAISE EXCEPTION 'PRIVATE_FILE_NOT_LINKABLE' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER aa_private_file_link_guard BEFORE INSERT OR UPDATE ON public.document_links FOR EACH ROW EXECUTE FUNCTION public.private_file_link_guard();
-- Named to run before the existing file guards, so they see a link committed while they waited.
CREATE TRIGGER aa_borrowing_file_lock BEFORE INSERT ON public.borrowing_files FOR EACH ROW EXECUTE FUNCTION public.private_file_document_lock();
CREATE TRIGGER aa_petty_cash_file_lock BEFORE INSERT ON public.petty_cash_files FOR EACH ROW EXECUTE FUNCTION public.private_file_document_lock();

-- The posted salary entry names its transfer.
CREATE OR REPLACE FUNCTION public.ledger_journal_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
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
  IF NOT EXISTS(SELECT 1 FROM public.hr_payroll_payments p WHERE p.transfer_id=e.source_id AND p.company_id=e.company_id AND p.paid_on=e.occurred_on) THEN RAISE EXCEPTION 'LEDGER_ENTRY_SOURCE_CHANGED' USING ERRCODE='23514'; END IF;
 ELSIF NOT EXISTS(SELECT 1 FROM public.ledger_movements(e.company_id,e.occurred_on,e.occurred_on) m WHERE m.kind=e.kind AND m.source_id=e.source_id AND m.amount=e.amount AND m.project_id IS NOT DISTINCT FROM e.project_id)
 THEN RAISE EXCEPTION 'LEDGER_ENTRY_SOURCE_CHANGED' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $fn$;
