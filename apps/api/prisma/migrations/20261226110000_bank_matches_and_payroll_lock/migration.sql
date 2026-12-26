-- Bank matching for salaries and main-fund cash, late payments of a checked month, and the payroll period lock.
-- CreateTable
CREATE TABLE "bank_statement_salaries" (
    "payment_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "bank_statement_salaries_pkey" PRIMARY KEY ("payment_id")
);

-- CreateTable
CREATE TABLE "bank_statement_cash" (
    "event_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,

    CONSTRAINT "bank_statement_cash_pkey" PRIMARY KEY ("event_id")
);

-- CreateTable
CREATE TABLE "bank_late_payments" (
    "payment_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,
    "note" TEXT NOT NULL,
    "linked_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bank_late_payments_pkey" PRIMARY KEY ("payment_id")
);

-- CreateIndex
CREATE INDEX "bank_statement_salaries_reconciliation_id_line_number_idx" ON "bank_statement_salaries"("reconciliation_id", "line_number");

-- CreateIndex
CREATE INDEX "bank_statement_cash_reconciliation_id_line_number_idx" ON "bank_statement_cash"("reconciliation_id", "line_number");

-- CreateIndex
CREATE INDEX "bank_late_payments_reconciliation_id_line_number_idx" ON "bank_late_payments"("reconciliation_id", "line_number");

-- AddForeignKey
ALTER TABLE "bank_statement_salaries" ADD CONSTRAINT "bank_statement_salaries_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "hr_payroll_payments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_statement_salaries" ADD CONSTRAINT "bank_statement_salaries_line_fkey" FOREIGN KEY ("company_id", "reconciliation_id", "line_number") REFERENCES "bank_statement_lines"("company_id", "reconciliation_id", "line_number") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_statement_cash" ADD CONSTRAINT "bank_statement_cash_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "petty_cash_events"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_statement_cash" ADD CONSTRAINT "bank_statement_cash_line_fkey" FOREIGN KEY ("company_id", "reconciliation_id", "line_number") REFERENCES "bank_statement_lines"("company_id", "reconciliation_id", "line_number") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_late_payments" ADD CONSTRAINT "bank_late_payments_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_late_payments" ADD CONSTRAINT "bank_late_payments_line_fkey" FOREIGN KEY ("company_id", "reconciliation_id", "line_number") REFERENCES "bank_statement_lines"("company_id", "reconciliation_id", "line_number") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_late_payments" ADD CONSTRAINT "bank_late_payments_company_id_linked_by_user_id_fkey" FOREIGN KEY ("company_id", "linked_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "bank_statement_salaries" ADD CONSTRAINT "bank_statement_salaries_amount_check" CHECK ("amount" > 0);
ALTER TABLE "bank_late_payments" ADD CONSTRAINT "bank_late_payments_note_check" CHECK (btrim("note") <> '');

CREATE OR REPLACE FUNCTION public.bank_statement_child_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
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
    OR EXISTS(SELECT 1 FROM public.bank_late_payments x WHERE x.payment_id=NEW.payment_id)
  THEN RAISE EXCEPTION 'BANK_STATEMENT_MATCH_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;

-- Salary transfers and main-fund cash follow the same draft-only rule. Pay stays encrypted, so the service supplies the transfer total.
CREATE FUNCTION public.bank_statement_other_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE rid uuid; head record; line record; item record;
BEGIN
  IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN rid:=OLD.reconciliation_id; ELSE rid:=NEW.reconciliation_id; END IF;
  SELECT * INTO head FROM public.bank_reconciliations x WHERE x.id=rid FOR UPDATE;
  IF head.state IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  SELECT * INTO line FROM public.bank_statement_lines x WHERE x.reconciliation_id=NEW.reconciliation_id AND x.line_number=NEW.line_number;
  IF TG_TABLE_NAME='bank_statement_salaries' THEN
    SELECT p.company_id,p.paid_on AS moved_on,'OUTBOUND' AS direction INTO item FROM public.hr_payroll_payments p WHERE p.id=NEW.payment_id;
  ELSE
    SELECT e.company_id,r.settled_on AS moved_on,CASE r.kind WHEN 'RETURN' THEN 'INBOUND' ELSE 'OUTBOUND' END AS direction INTO item FROM public.petty_cash_events e
      JOIN public.petty_cash_funds f ON f.id=e.fund_id AND f.kind='MAIN' JOIN public.petty_cash_requests r ON r.id=e.request_id AND r.kind IN ('TOP_UP','RETURN') WHERE e.id=NEW.event_id AND e.action='RECEIVE';
  END IF;
  IF item.company_id IS DISTINCT FROM NEW.company_id OR line.direction IS DISTINCT FROM item.direction OR line.explanation IS NOT NULL OR item.moved_on>=(head.month+interval '1 month')
  THEN RAISE EXCEPTION 'BANK_STATEMENT_MATCH_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER bank_statement_salary_guard BEFORE INSERT OR UPDATE OR DELETE ON public.bank_statement_salaries FOR EACH ROW EXECUTE FUNCTION public.bank_statement_other_guard();
CREATE TRIGGER bank_statement_cash_guard BEFORE INSERT OR UPDATE OR DELETE ON public.bank_statement_cash FOR EACH ROW EXECUTE FUNCTION public.bank_statement_other_guard();
CREATE TRIGGER bank_statement_salary_no_truncate BEFORE TRUNCATE ON public.bank_statement_salaries FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();
CREATE TRIGGER bank_statement_cash_no_truncate BEFORE TRUNCATE ON public.bank_statement_cash FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();

CREATE OR REPLACE FUNCTION public.bank_reconciliation_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE net numeric;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.bank_reconciliation_events e WHERE e.reconciliation_id=NEW.id AND e.version=NEW.version AND e.state=NEW.state)
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state='CANCELLED' AND (EXISTS(SELECT 1 FROM public.bank_statement_matches m WHERE m.reconciliation_id=NEW.id)
    OR EXISTS(SELECT 1 FROM public.bank_statement_reimbursements m WHERE m.reconciliation_id=NEW.id)
    OR EXISTS(SELECT 1 FROM public.bank_statement_salaries m WHERE m.reconciliation_id=NEW.id) OR EXISTS(SELECT 1 FROM public.bank_statement_cash m WHERE m.reconciliation_id=NEW.id))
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
    ) x ON x.line_number=l.line_number
    WHERE l.reconciliation_id=NEW.id GROUP BY l.line_number,l.amount,l.explanation
    HAVING count(x.line_number)<>count(x.amount) OR (l.explanation IS NULL AND COALESCE(sum(x.amount),0)<>l.amount) OR (l.explanation IS NOT NULL AND count(x.line_number)>0))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state='CHECKED' AND EXISTS(SELECT 1 FROM public.bank_reconciliation_events e WHERE e.reconciliation_id=NEW.id
    AND e.actor_user_id=NEW.checked_by_user_id AND e.action IN ('START','SAVE','SUBMIT'))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_SELF_CHECK' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;

-- A late payment only explains a line of a checked month; the statement, its amounts and its checker stay as they were.
CREATE FUNCTION public.bank_late_payment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE head record; line record; pay record;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'BANK_RECONCILIATION_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO head FROM public.bank_reconciliations x WHERE x.id=NEW.reconciliation_id FOR UPDATE;
  SELECT * INTO line FROM public.bank_statement_lines x WHERE x.reconciliation_id=NEW.reconciliation_id AND x.line_number=NEW.line_number;
  SELECT * INTO pay FROM public.payments x WHERE x.id=NEW.payment_id FOR SHARE;
  IF head.state IS DISTINCT FROM 'CHECKED' OR line.explanation IS NULL OR pay.company_id IS DISTINCT FROM NEW.company_id OR pay.state<>'APPROVED' OR pay.currency_code<>'THB'
    OR pay.payment_direction<>line.direction OR pay.payment_date<(head.month+interval '1 month') OR EXISTS(SELECT 1 FROM public.bank_statement_matches m WHERE m.payment_id=NEW.payment_id)
    OR pay.amount+(SELECT COALESCE(sum(p.amount),0) FROM public.bank_late_payments x JOIN public.payments p ON p.id=x.payment_id AND p.state='APPROVED' WHERE x.reconciliation_id=NEW.reconciliation_id AND x.line_number=NEW.line_number)>line.amount
  THEN RAISE EXCEPTION 'BANK_LATE_PAYMENT_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER bank_late_payment_guard BEFORE INSERT OR UPDATE OR DELETE ON public.bank_late_payments FOR EACH ROW EXECUTE FUNCTION public.bank_late_payment_guard();
CREATE TRIGGER bank_late_payment_no_truncate BEFORE TRUNCATE ON public.bank_late_payments FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();

CREATE OR REPLACE FUNCTION public.petty_cash_request_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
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
      OR (NEW.kind='RETURN' AND NEW.amount>f.balance)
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
      OR (OLD.state='SUBMITTED' AND OLD.kind<>'RETURN' AND NEW.state=CASE WHEN OLD.needs_review THEN 'REVIEWED' ELSE 'APPROVED' END)
      OR (OLD.state='REVIEWED' AND NEW.state IN ('APPROVED','REJECTED','CANCELLED'))
      OR (OLD.state='APPROVED' AND OLD.kind='EXPENSE' AND NEW.state IN ('PAID','CANCELLED'))
      OR (OLD.state='APPROVED' AND OLD.kind='TOP_UP' AND NEW.state IN ('RECEIVED','CANCELLED'))
      -- The main fund's holder, never the person returning it, confirms returned cash. The main fund's own surplus goes into the bank.
      OR (OLD.state='SUBMITTED' AND OLD.kind='RETURN' AND NEW.state='RECEIVED' AND (NEW.approved_by_user_id<>NEW.requested_by_user_id OR f.kind='MAIN')
        AND EXISTS(SELECT 1 FROM public.petty_cash_funds m WHERE m.company_id=NEW.company_id AND m.kind='MAIN' AND m.custodian_user_id=NEW.approved_by_user_id)))
    -- Owner exception: only the main fund's own custodian approves their own request.
    OR (NEW.state='APPROVED' AND NEW.approved_by_user_id=NEW.requested_by_user_id AND NOT (f.kind='MAIN' AND f.custodian_user_id=NEW.approved_by_user_id))
  THEN RAISE EXCEPTION 'PETTY_CASH_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION public.hr_payroll_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  -- Later periods build on earlier ones: an earlier period closes when a later one is approved, and is approved first.
  IF (TG_OP='INSERT' OR (OLD.state='APPROVED' AND NEW.state='DRAFT')) AND EXISTS(SELECT 1 FROM public.hr_payroll_runs x WHERE x.company_id=NEW.company_id AND x.period_start>NEW.period_start AND x.state IN ('APPROVED','PAID'))
  THEN RAISE EXCEPTION 'PAYROLL_PERIOD_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.state='REVIEWED' AND NEW.state='APPROVED' AND EXISTS(SELECT 1 FROM public.hr_payroll_runs x WHERE x.company_id=NEW.company_id AND x.period_start<NEW.period_start AND x.state IN ('DRAFT','REVIEWED'))
    THEN RAISE EXCEPTION 'PAYROLL_PERIOD_LOCKED' USING ERRCODE='23514'; END IF;
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.state<>'DRAFT' THEN RAISE EXCEPTION 'PAYROLL_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.period_start,NEW.created_at) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.period_start,OLD.created_at) OR NEW.version<>OLD.version+1
    OR NOT ((OLD.state='DRAFT' AND NEW.state IN ('DRAFT','REVIEWED')) OR (OLD.state='REVIEWED' AND NEW.state IN ('DRAFT','APPROVED')) OR (OLD.state='APPROVED' AND NEW.state IN ('DRAFT','APPROVED','PAID')))
    OR (NEW.state='DRAFT' AND EXISTS(SELECT 1 FROM public.hr_payroll_payments p WHERE p.run_id=NEW.id))
  THEN RAISE EXCEPTION 'PAYROLL_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;

-- Approved payroll fixes the attendance it was built from.
CREATE FUNCTION public.hr_attendance_payroll_lock() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF EXISTS(SELECT 1 FROM public.hr_attendance_batches b JOIN public.hr_payroll_runs r ON r.company_id=b.company_id AND r.period_start=b.period_start WHERE b.id=NEW.batch_id AND r.state IN ('APPROVED','PAID'))
  THEN RAISE EXCEPTION 'PAYROLL_PERIOD_LOCKED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER hr_attendance_payroll_lock BEFORE INSERT ON public.hr_attendance_revisions FOR EACH ROW EXECUTE FUNCTION public.hr_attendance_payroll_lock();
