-- Owner decisions on the #590 review findings (#414 register 8158678966): D5, D6, D7, D10, D12, D14 and D15.
-- Forward only. No row is rewritten or backfilled, and no role or person gains a permission.

-- D5 (F5-3): nobody records the payment of their own claim. Every step to PAID needs its event.
CREATE FUNCTION public.employee_reimbursement_payer_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF (NEW.state='PAID' OR NEW.action='PAY') AND (NEW.state<>'PAID' OR NEW.action<>'PAY'
    OR EXISTS(SELECT 1 FROM public.employee_reimbursements r WHERE r.id=NEW.reimbursement_id AND r.claimant_user_id=NEW.actor_user_id))
  THEN RAISE EXCEPTION 'REIMBURSEMENT_SELF_PAYMENT' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER employee_reimbursement_payer_guard BEFORE INSERT ON public.employee_reimbursement_events
  FOR EACH ROW EXECUTE FUNCTION public.employee_reimbursement_payer_guard();

-- D6 (F2-7): approval and acknowledgment are two people, neither of them the person whose pay it is.
-- Rows decided before this rule are kept as they are; only new decisions are checked.
CREATE FUNCTION public.hr_pay_profile_people_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NEW.state IN ('APPROVED','ACKNOWLEDGED') THEN
    IF EXISTS(SELECT 1 FROM public.users u WHERE u.employee_id=NEW.employee_id AND u.id IN (NEW.approved_by_user_id,NEW.acknowledged_by_user_id))
    THEN RAISE EXCEPTION 'PAY_RATES_OWN_PAY' USING ERRCODE='23514'; END IF;
    IF NEW.state='ACKNOWLEDGED' AND NEW.acknowledged_by_user_id IN (NEW.approved_by_user_id,NEW.maker_user_id)
    THEN RAISE EXCEPTION 'PAY_RATES_SAME_PERSON' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER hr_pay_profile_people_guard BEFORE INSERT OR UPDATE ON public.hr_pay_profiles
  FOR EACH ROW EXECUTE FUNCTION public.hr_pay_profile_people_guard();

-- D10 (F2-3): a payroll that was never approved can be cancelled. It stays in history and frees its period.
ALTER TABLE "hr_payroll_runs" DROP CONSTRAINT hr_payroll_run_facts;
ALTER TABLE "hr_payroll_runs" ADD CONSTRAINT hr_payroll_run_facts CHECK ("state" IN ('DRAFT','REVIEWED','APPROVED','PAID','CANCELLED') AND EXTRACT(DAY FROM "period_start") IN (1,16)
  AND "period_end" = CASE EXTRACT(DAY FROM "period_start") WHEN 1 THEN "period_start" + 14 ELSE (date_trunc('month',"period_start") + interval '1 month - 1 day')::date END
  AND "pay_date" = CASE EXTRACT(DAY FROM "period_start") WHEN 1 THEN "period_start" + 19 ELSE (date_trunc('month',"period_start") + interval '1 month 4 days')::date END);
DROP INDEX "hr_payroll_runs_company_id_period_start_key";
CREATE UNIQUE INDEX "hr_payroll_runs_company_id_period_start_key" ON "hr_payroll_runs"("company_id","period_start") WHERE "state" <> 'CANCELLED';

-- D7 (F2-5): a recorded transfer is reversed by a request with bank evidence and a second person's approval.
-- The original payment is never changed; an approved reversal stops counting it.
CREATE TABLE "hr_payroll_payment_reversals" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "state" VARCHAR(10) NOT NULL DEFAULT 'REQUESTED',
    "evidence_date" DATE NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "run_version" INTEGER NOT NULL,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_user_id" UUID,
    "decided_run_version" INTEGER,
    "decided_at" TIMESTAMPTZ(6),
    "decision_ciphertext" TEXT,

    CONSTRAINT "hr_payroll_payment_reversals_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "hr_payroll_payment_reversals_run_id_idx" ON "hr_payroll_payment_reversals"("run_id");
CREATE INDEX "hr_payroll_payment_reversals_payment_id_idx" ON "hr_payroll_payment_reversals"("payment_id");
CREATE UNIQUE INDEX "hr_payroll_payment_reversals_live_key" ON "hr_payroll_payment_reversals"("payment_id") WHERE "state" <> 'REJECTED';
ALTER TABLE "hr_payroll_payment_reversals" ADD CONSTRAINT "hr_payroll_payment_reversals_company_id_run_id_fkey" FOREIGN KEY ("company_id", "run_id") REFERENCES "hr_payroll_runs"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "hr_payroll_payment_reversals" ADD CONSTRAINT "hr_payroll_payment_reversals_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "hr_payroll_payments"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "hr_payroll_payment_reversals" ADD CONSTRAINT "hr_payroll_payment_reversals_requested_by_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "hr_payroll_payment_reversals" ADD CONSTRAINT "hr_payroll_payment_reversals_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "hr_payroll_payment_reversals" ADD CONSTRAINT "hr_payroll_payment_reversals_facts_check" CHECK ("state" IN ('REQUESTED','APPROVED','REJECTED')
  AND ("state"='REQUESTED')=("decided_by_user_id" IS NULL) AND ("state"='REQUESTED')=("decided_run_version" IS NULL) AND ("state"='REQUESTED')=("decided_at" IS NULL)
  AND ("state"='REJECTED')=("decision_ciphertext" IS NOT NULL) AND "decided_by_user_id" IS DISTINCT FROM "requested_by_user_id");

CREATE FUNCTION public.hr_payroll_reversal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE r record; p record; actor uuid;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PAYROLL_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO r FROM public.hr_payroll_runs x WHERE x.id=NEW.run_id FOR UPDATE;
  SELECT * INTO p FROM public.hr_payroll_payments x WHERE x.id=NEW.payment_id;
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'REQUESTED' OR p.run_id IS DISTINCT FROM NEW.run_id OR p.company_id IS DISTINCT FROM NEW.company_id
      OR r.state NOT IN ('APPROVED','PAID') OR NEW.run_version<>r.version+1
    THEN RAISE EXCEPTION 'PAYROLL_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
    actor:=NEW.requested_by_user_id;
  ELSE
    IF OLD.state<>'REQUESTED' OR NEW.state NOT IN ('APPROVED','REJECTED')
      OR (to_jsonb(OLD)-ARRAY['state','decided_by_user_id','decided_run_version','decided_at','decision_ciphertext'])
        IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['state','decided_by_user_id','decided_run_version','decided_at','decision_ciphertext'])
    THEN RAISE EXCEPTION 'PAYROLL_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
    actor:=NEW.decided_by_user_id;
    -- Neither the requester nor whoever recorded the transfer is its second person.
    IF actor=NEW.requested_by_user_id OR EXISTS(SELECT 1 FROM public.hr_payroll_events e WHERE e.run_id=p.run_id AND e.version=p.run_version AND e.actor_user_id=actor)
    THEN RAISE EXCEPTION 'PAYROLL_REVERSAL_SELF_APPROVAL' USING ERRCODE='23514'; END IF;
    IF r.state NOT IN ('APPROVED','PAID') OR NEW.decided_run_version<>r.version+1 THEN RAISE EXCEPTION 'PAYROLL_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM public.users u WHERE u.id=actor AND u.employee_id=p.employee_id)
  THEN RAISE EXCEPTION 'PAYROLL_REVERSAL_OWN_PAY' USING ERRCODE='23514'; END IF;
  -- A transfer on a prepared or posted accounting sheet stays: no rule for undoing it has been approved.
  IF NEW.state<>'REJECTED' AND EXISTS(SELECT 1 FROM public.ledger_entries l WHERE l.company_id=NEW.company_id AND l.kind='SALARY_PAID' AND l.source_id=p.transfer_id AND l.live)
  THEN RAISE EXCEPTION 'PAYROLL_REVERSAL_IN_LEDGER' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER hr_payroll_reversal_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_payroll_payment_reversals
  FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_reversal_guard();
CREATE TRIGGER hr_payroll_no_truncate BEFORE TRUNCATE ON public.hr_payroll_payment_reversals
  FOR EACH STATEMENT EXECUTE FUNCTION public.hr_payroll_history_guard();

-- Each reversal step is one payroll version with its own event by the same person.
CREATE FUNCTION public.hr_payroll_reversal_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.hr_payroll_events e WHERE e.run_id=NEW.run_id AND
      e.version=CASE TG_OP WHEN 'INSERT' THEN NEW.run_version ELSE NEW.decided_run_version END AND
      e.actor_user_id=CASE TG_OP WHEN 'INSERT' THEN NEW.requested_by_user_id ELSE NEW.decided_by_user_id END AND
      e.action=CASE WHEN TG_OP='INSERT' THEN 'REVERSE' WHEN NEW.state='APPROVED' THEN 'REVERSAL_APPROVE' ELSE 'REVERSAL_REJECT' END AND
      (TG_OP='INSERT' OR NEW.state<>'APPROVED' OR e.state='APPROVED'))
  THEN RAISE EXCEPTION 'PAYROLL_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER hr_payroll_commit_guard AFTER INSERT OR UPDATE ON public.hr_payroll_payment_reversals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_reversal_commit_guard();

-- A cancellation records who and why.
CREATE FUNCTION public.hr_payroll_cancel_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.hr_payroll_events e WHERE e.run_id=NEW.id AND e.version=NEW.version AND e.action='CANCEL' AND e.state='CANCELLED' AND btrim(COALESCE(e.note,''))<>'')
  THEN RAISE EXCEPTION 'PAYROLL_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER hr_payroll_cancel_guard AFTER UPDATE ON public.hr_payroll_runs
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state='CANCELLED') EXECUTE FUNCTION public.hr_payroll_cancel_guard();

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
    OR NOT ((OLD.state='DRAFT' AND NEW.state IN ('DRAFT','REVIEWED','CANCELLED')) OR (OLD.state='REVIEWED' AND NEW.state IN ('DRAFT','APPROVED')) OR (OLD.state='APPROVED' AND NEW.state IN ('DRAFT','APPROVED','PAID'))
      OR (OLD.state='PAID' AND NEW.state IN ('PAID','APPROVED')))
    OR (NEW.state='DRAFT' AND EXISTS(SELECT 1 FROM public.hr_payroll_payments p WHERE p.run_id=NEW.id))
    OR (NEW.state='CANCELLED' AND (EXISTS(SELECT 1 FROM public.hr_payroll_events e WHERE e.run_id=NEW.id AND e.action='APPROVE') OR EXISTS(SELECT 1 FROM public.hr_payroll_payments p WHERE p.run_id=NEW.id)))
    -- A paid payroll moves only through a reversal step of the same version.
    OR (OLD.state='PAID' AND NEW.state='APPROVED' AND NOT EXISTS(SELECT 1 FROM public.hr_payroll_payment_reversals v WHERE v.run_id=NEW.id AND v.state='APPROVED' AND v.decided_run_version=NEW.version))
    OR (OLD.state='PAID' AND NEW.state='PAID' AND NOT EXISTS(SELECT 1 FROM public.hr_payroll_payment_reversals v WHERE v.run_id=NEW.id
      AND ((v.state='REQUESTED' AND v.run_version=NEW.version) OR (v.state='REJECTED' AND v.decided_run_version=NEW.version))))
  THEN RAISE EXCEPTION 'PAYROLL_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;

-- Bank matching, late links and accounting count only transfers that still stand.
CREATE OR REPLACE FUNCTION public.bank_source_live(source_kind text,source uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT CASE source_kind
    WHEN 'REIMBURSEMENT' THEN public.reimbursement_transfer_live(source)
    WHEN 'INCOME' THEN public.other_income_receipt_live(source)
    WHEN 'BORROWING' THEN EXISTS(SELECT 1 FROM public.borrowing_receipts r WHERE r.id=source AND r.state='CONFIRMED')
    WHEN 'SALARY' THEN EXISTS(SELECT 1 FROM public.hr_payroll_payments p WHERE p.transfer_id=source
      AND NOT EXISTS(SELECT 1 FROM public.hr_payroll_payment_reversals v WHERE v.payment_id=p.id AND v.state='APPROVED'))
    ELSE EXISTS(SELECT 1 FROM public.petty_cash_events e WHERE e.id=source AND e.action='RECEIVE') END
$fn$;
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
    SELECT p.company_id,p.paid_on AS moved_on,'OUTBOUND' AS direction INTO item FROM public.hr_payroll_payments p WHERE p.transfer_id=NEW.transfer_id
      AND NOT EXISTS(SELECT 1 FROM public.hr_payroll_payment_reversals v WHERE v.payment_id=p.id AND v.state='APPROVED') LIMIT 1;
  ELSE
    SELECT e.company_id,r.settled_on AS moved_on,CASE r.kind WHEN 'RETURN' THEN 'INBOUND' ELSE 'OUTBOUND' END AS direction INTO item FROM public.petty_cash_events e
      JOIN public.petty_cash_funds f ON f.id=e.fund_id AND f.kind='MAIN' JOIN public.petty_cash_requests r ON r.id=e.request_id AND r.kind IN ('TOP_UP','RETURN') WHERE e.id=NEW.event_id AND e.action='RECEIVE';
  END IF;
  IF item.company_id IS DISTINCT FROM NEW.company_id OR line.direction IS DISTINCT FROM item.direction OR line.explanation IS NOT NULL OR item.moved_on>=(head.month+interval '1 month')
  THEN RAISE EXCEPTION 'BANK_STATEMENT_MATCH_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE OR REPLACE FUNCTION public.bank_late_item_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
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
      AND NOT EXISTS(SELECT 1 FROM public.hr_payroll_payment_reversals v WHERE v.payment_id=p.id AND v.state='APPROVED')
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
  IF NOT EXISTS(SELECT 1 FROM public.hr_payroll_payments p WHERE p.transfer_id=e.source_id AND p.company_id=e.company_id AND p.paid_on=e.occurred_on
    AND NOT EXISTS(SELECT 1 FROM public.hr_payroll_payment_reversals v WHERE v.payment_id=p.id AND v.state='APPROVED')) THEN RAISE EXCEPTION 'LEDGER_ENTRY_SOURCE_CHANGED' USING ERRCODE='23514'; END IF;
 ELSIF NOT EXISTS(SELECT 1 FROM public.ledger_movements(e.company_id,e.occurred_on,e.occurred_on) m WHERE m.kind=e.kind AND m.source_id=e.source_id AND m.amount=e.amount AND m.project_id IS NOT DISTINCT FROM e.project_id)
 THEN RAISE EXCEPTION 'LEDGER_ENTRY_SOURCE_CHANGED' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $fn$;

-- D12 (F8-1): a live payment plan is cancelled before its certificate is reversed, on every write path.
-- It reads as its owner, so the restricted release logins need no new right to payment plans.
CREATE FUNCTION public.subcontract_certification_plan_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF EXISTS(SELECT 1 FROM public.payment_plans p WHERE p.certification_id=NEW.id AND p.state<>'CANCELLED')
  THEN RAISE EXCEPTION 'SUBCONTRACT_CERTIFICATION_LIVE_PAYMENT_PLAN' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.subcontract_certification_plan_guard() FROM PUBLIC;
CREATE TRIGGER subcontract_certification_plan_guard BEFORE UPDATE ON public.subcontract_certifications
  FOR EACH ROW WHEN ((OLD.reversed_at IS NULL AND NEW.reversed_at IS NOT NULL) OR (OLD.state<>'REVERSED' AND NEW.state='REVERSED'))
  EXECUTE FUNCTION public.subcontract_certification_plan_guard();

-- A new plan waits for a reversal in progress, and a plan left on a reversed certificate can only be cancelled.
CREATE OR REPLACE FUNCTION public.payment_plan_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PAYMENT_PLAN_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.certification_id IS NOT NULL THEN PERFORM 1 FROM public.subcontract_certifications c WHERE c.id=NEW.certification_id FOR SHARE; END IF;
    IF NEW.version<>1 OR NEW.state<>'PREPARED' OR NEW.confirmed_by_user_id IS NOT NULL OR NEW.recorded_by_user_id IS NOT NULL OR NEW.approved_by_user_id IS NOT NULL
      OR NOT (EXISTS(SELECT 1 FROM public.supplier_invoices i WHERE i.id=NEW.supplier_invoice_id AND i.state='APPROVED' AND i.total_amount>=NEW.amount)
        OR EXISTS(SELECT 1 FROM public.subcontract_certifications c WHERE c.id=NEW.certification_id AND c.company_id=NEW.company_id AND c.project_id=NEW.project_id
          AND c.state='APPROVED' AND c.reversed_at IS NULL AND c.net_certified_amount>=NEW.amount))
    THEN RAISE EXCEPTION 'PAYMENT_PLAN_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.project_id,NEW.supplier_invoice_id,NEW.certification_id,NEW.amount,NEW.conditions,NEW.prepared_by_user_id,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.project_id,OLD.supplier_invoice_id,OLD.certification_id,OLD.amount,OLD.conditions,OLD.prepared_by_user_id,OLD.created_at)
    OR NEW.version<>OLD.version+1
    OR (OLD.confirmed_by_user_id IS NOT NULL AND NEW.confirmed_by_user_id IS DISTINCT FROM OLD.confirmed_by_user_id)
    OR (OLD.recorded_by_user_id IS NOT NULL AND NEW.recorded_by_user_id IS DISTINCT FROM OLD.recorded_by_user_id)
    OR (OLD.approved_by_user_id IS NOT NULL AND NEW.approved_by_user_id IS DISTINCT FROM OLD.approved_by_user_id)
    OR (OLD.state,NEW.state) NOT IN (('PREPARED','CONFIRMED'),('CONFIRMED','RECORDED'),('RECORDED','APPROVED'),('APPROVED','APPROVED'),
      ('PREPARED','CANCELLED'),('CONFIRMED','CANCELLED'),('RECORDED','CANCELLED'),('APPROVED','CANCELLED'))
    OR (NEW.state='CANCELLED' AND EXISTS(SELECT 1 FROM public.payment_plan_instalments n JOIN public.payments p ON p.id=n.payment_id WHERE n.plan_id=NEW.id AND p.state IN ('DRAFT','SUBMITTED')))
  THEN RAISE EXCEPTION 'PAYMENT_PLAN_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.state<>'CANCELLED' AND NEW.certification_id IS NOT NULL
    AND EXISTS(SELECT 1 FROM public.subcontract_certifications c WHERE c.id=NEW.certification_id AND c.reversed_at IS NOT NULL)
  THEN RAISE EXCEPTION 'PAYMENT_PLAN_CERTIFICATE_REVERSED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;

-- D14 (R3-1): the Storekeeper records a posted delivery for a recipient who has left. A marker beside the receipt,
-- so earlier receipts keep their exact shape.
CREATE TABLE "material_request_receipt_behalves" (
    "receipt_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "recipient_employee_id" UUID NOT NULL,
    "recorded_by_user_id" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "material_request_receipt_behalves_pkey" PRIMARY KEY ("receipt_id")
);
ALTER TABLE "material_request_receipt_behalves" ADD CONSTRAINT "material_request_receipt_behalves_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "material_request_receipts"("id") ON DELETE RESTRICT ON UPDATE RESTRICT DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "material_request_receipt_behalves" ADD CONSTRAINT "material_request_receipt_behalves_recipient_employee_id_fkey" FOREIGN KEY ("recipient_employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "material_request_receipt_behalves" ADD CONSTRAINT "material_request_receipt_behalves_recorded_by_user_id_fkey" FOREIGN KEY ("recorded_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION public.material_request_receipt_behalf_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  -- Written only before its receipt, never added to or taken from one that exists.
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'MATERIAL_REQUEST_BEHALF_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM public.material_request_receipts x WHERE x.id=NEW.receipt_id) THEN RAISE EXCEPTION 'MATERIAL_REQUEST_BEHALF_IMMUTABLE' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER material_request_behalf_guard BEFORE INSERT OR UPDATE OR DELETE ON public.material_request_receipt_behalves
  FOR EACH ROW EXECUTE FUNCTION public.material_request_receipt_behalf_guard();
CREATE TRIGGER material_request_behalf_no_truncate BEFORE TRUNCATE ON public.material_request_receipt_behalves
  FOR EACH STATEMENT EXECUTE FUNCTION public.material_request_receipt_behalf_guard();

CREATE OR REPLACE FUNCTION public.erp_material_request_scope()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE r RECORD; l RECORD; src RECORD; d RECORD; behalf BOOLEAN; past RECORD;
BEGIN
 IF TG_TABLE_NAME='material_requests' THEN
  IF NOT EXISTS (SELECT 1 FROM projects WHERE id=NEW.project_id AND company_id=NEW.company_id AND is_active)
   OR NOT EXISTS (SELECT 1 FROM warehouses WHERE id=NEW.warehouse_id AND company_id=NEW.company_id
    AND is_active AND (project_id IS NULL OR project_id=NEW.project_id))
   OR (TG_OP='INSERT' AND NOT EXISTS (SELECT 1 FROM employees e JOIN project_members m ON m.employee_id=e.id
    WHERE e.id=NEW.requester_employee_id AND e.company_id=NEW.company_id AND e.is_active
     AND m.project_id=NEW.project_id AND (m.is_active AND (m.end_date IS NULL OR m.end_date >= (clock_timestamp() AT TIME ZONE 'Asia/Bangkok')::date))))
   OR NOT EXISTS (SELECT 1 FROM users WHERE id=NEW.created_by_user_id AND company_id=NEW.company_id)
   OR NOT EXISTS (SELECT 1 FROM users WHERE id=NEW.updated_by_user_id AND company_id=NEW.company_id AND is_active)
  THEN RAISE EXCEPTION 'Material request ownership invalid'; END IF;
  RETURN NEW;
 END IF;
 SELECT * INTO STRICT r FROM material_requests WHERE id=NEW.request_id;
 IF TG_TABLE_NAME='material_request_lines' THEN
  IF NOT EXISTS (SELECT 1 FROM materials WHERE id=NEW.material_id AND company_id=r.company_id AND is_active)
   OR NOT EXISTS (SELECT 1 FROM units_of_measure WHERE id=NEW.uom_id AND company_id=r.company_id AND is_active)
   OR NOT EXISTS (SELECT 1 FROM materials WHERE id=NEW.material_id AND default_uom_id=NEW.uom_id
    UNION ALL SELECT 1 FROM stock_transactions WHERE company_id=r.company_id AND project_id=r.project_id
     AND warehouse_id=r.warehouse_id AND material_id=NEW.material_id AND uom_id=NEW.uom_id
    UNION ALL SELECT 1 FROM material_uom_activations a
      JOIN material_uom_bases basis ON basis.company_id=a.company_id AND basis.material_id=a.material_id
    WHERE a.company_id=r.company_id AND a.material_id=NEW.material_id
      AND (NEW.uom_id=basis.stock_uom_id OR EXISTS(
        SELECT 1 FROM material_uom_revisions rev
        WHERE rev.company_id=r.company_id AND rev.material_id=NEW.material_id
         AND rev.source_uom_id=NEW.uom_id AND rev.effective_from<=r.request_date)))
   OR (NEW.wbs_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM wbs_elements WHERE id=NEW.wbs_id AND project_id=r.project_id AND is_active))
   OR (NEW.cost_code_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cost_codes WHERE id=NEW.cost_code_id AND company_id=r.company_id AND is_active))
   OR (NEW.activity_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM activities WHERE id=NEW.activity_id AND company_id=r.company_id
     AND project_id=r.project_id AND is_active AND (NEW.wbs_id IS NULL OR wbs_id=NEW.wbs_id)))
  THEN RAISE EXCEPTION 'Material request line scope invalid'; END IF;
 ELSIF TG_TABLE_NAME='material_request_issue_links' THEN
  SELECT * INTO STRICT l FROM material_request_lines WHERE id=NEW.request_line_id;
  SELECT i.*, x.company_id,x.project_id,x.warehouse_id,x.posted_at,x.reversed_at INTO src
    FROM material_issue_items i JOIN material_issues x ON x.id=i.material_issue_id WHERE i.id=NEW.material_issue_item_id FOR SHARE OF i,x;
  IF NOT FOUND OR l.request_id<>r.id OR src.company_id<>r.company_id OR src.project_id<>r.project_id
   OR src.warehouse_id<>r.warehouse_id OR src.material_id<>l.material_id
   OR (src.uom_id<>l.uom_id AND NOT EXISTS(
      SELECT 1 FROM material_uom_activations a
      JOIN material_uom_request_line_pins pin ON pin.company_id=a.company_id AND pin.material_id=a.material_id
      WHERE a.company_id=r.company_id AND a.material_id=l.material_id
       AND pin.request_line_id=l.id AND pin.request_version=(
         SELECT MAX(p2.request_version) FROM material_uom_request_line_pins p2
         WHERE p2.request_line_id=l.id AND p2.request_version<=r.version)
       AND pin.source_quantity=l.requested_quantity AND pin.source_uom_id=l.uom_id
       AND pin.stock_uom_id IN (
         SELECT effect.stock_uom_id FROM stock_transactions txn
         JOIN material_uom_effect_pins effect ON effect.stock_transaction_id=txn.id
          AND effect.company_id=txn.company_id AND effect.material_id=txn.material_id
         WHERE txn.material_issue_item_id=NEW.material_issue_item_id
          AND txn.company_id=r.company_id AND txn.project_id=r.project_id
          AND txn.warehouse_id=r.warehouse_id AND txn.material_id=l.material_id
          AND txn.movement_type='MATERIAL_ISSUE' AND txn.quantity=-effect.stock_quantity
          AND effect.effect_sign=-1)))
   OR src.wbs_id IS DISTINCT FROM l.wbs_id OR src.cost_code_id IS DISTINCT FROM l.cost_code_id
   OR src.activity_id IS DISTINCT FROM l.activity_id OR src.posted_at IS NULL OR src.reversed_at IS NOT NULL
   OR NOT EXISTS (SELECT 1 FROM users WHERE id=NEW.linked_by_user_id AND company_id=r.company_id AND is_active)
  THEN RAISE EXCEPTION 'Material request issue link invalid'; END IF;
 ELSIF TG_TABLE_NAME='material_request_receipts' THEN
  SELECT k.*,x.issued_to_employee_id,x.posted_at,x.reversed_at INTO l FROM material_request_issue_links k
   JOIN material_issue_items i ON i.id=k.material_issue_item_id JOIN material_issues x ON x.id=i.material_issue_id
   WHERE k.id=NEW.issue_link_id FOR SHARE OF x;
  behalf := EXISTS (SELECT 1 FROM material_request_receipt_behalves b WHERE b.receipt_id=NEW.id);
  IF NOT FOUND OR l.request_id<>r.id OR l.posted_at IS NULL OR l.reversed_at IS NOT NULL
   OR (l.issued_to_employee_id IS NOT NULL AND l.issued_to_employee_id<>NEW.recipient_employee_id)
   OR NOT EXISTS (SELECT 1 FROM users WHERE id=NEW.recorded_by_user_id AND company_id=r.company_id AND is_active)
   OR EXISTS (SELECT e.id FROM (VALUES (NEW.recipient_employee_id,true),(NEW.issuer_employee_id,false)) v(id,receiving)
    LEFT JOIN employees e ON e.id=v.id AND e.company_id=r.company_id AND e.is_active
    WHERE NOT (behalf AND v.receiving) AND (e.id IS NULL OR NOT EXISTS (SELECT 1 FROM project_members m WHERE m.employee_id=e.id AND m.project_id=r.project_id AND (m.is_active AND (m.end_date IS NULL OR m.end_date >= (clock_timestamp() AT TIME ZONE 'Asia/Bangkok')::date)))))
  THEN RAISE EXCEPTION 'Material request receipt actor/source invalid'; END IF;
  -- On behalf: the addressed recipient was on this Project and no longer is, a Storekeeper records it,
  -- and the delivery is not dated after that person's last day.
  IF behalf THEN
   SELECT count(*) AS held,
     bool_or(e.is_active AND (m.is_active AND (m.end_date IS NULL OR m.end_date >= (clock_timestamp() AT TIME ZONE 'Asia/Bangkok')::date))) AS still_on,
     CASE WHEN bool_or(m.end_date IS NULL) THEN NULL ELSE max(m.end_date) END AS last_day
    INTO past FROM employees e JOIN project_members m ON m.employee_id=e.id
    WHERE e.id=NEW.recipient_employee_id AND e.company_id=r.company_id AND m.project_id=r.project_id;
   IF past.held=0 OR past.still_on OR COALESCE((NEW.received_at AT TIME ZONE 'Asia/Bangkok')::date > past.last_day,false)
    OR l.issued_to_employee_id IS DISTINCT FROM NEW.recipient_employee_id
    OR NOT EXISTS (SELECT 1 FROM material_request_receipt_behalves b WHERE b.receipt_id=NEW.id AND b.company_id=r.company_id
       AND b.recipient_employee_id=NEW.recipient_employee_id AND b.recorded_by_user_id=NEW.recorded_by_user_id)
    OR NOT EXISTS (SELECT 1 FROM user_roles g JOIN roles o ON o.id=g.role_id WHERE g.user_id=NEW.recorded_by_user_id AND g.company_id=r.company_id
       AND o.company_id=r.company_id AND o.is_active AND o.role_code='STOREKEEPER')
   THEN RAISE EXCEPTION 'Material request receipt actor/source invalid'; END IF;
  END IF;
  SELECT * INTO d FROM documents WHERE id=NEW.document_id FOR SHARE;
  IF NOT FOUND OR d.company_id<>r.company_id OR NOT d.is_active OR d.checksum IS DISTINCT FROM NEW.evidence_checksum
   OR d.mime_type NOT IN ('application/pdf','image/jpeg','image/png')
   OR NOT EXISTS (SELECT 1 FROM document_links WHERE document_id=d.id AND entity_type='MATERIAL_REQUEST' AND entity_id=r.id)
   OR NOT EXISTS (SELECT 1 FROM document_links WHERE document_id=d.id AND entity_type='PROJECT' AND entity_id=r.project_id)
   OR EXISTS (SELECT 1 FROM document_links WHERE document_id=d.id AND upper(entity_type) LIKE 'HR\_%' ESCAPE '\')
  THEN RAISE EXCEPTION 'Material request signed evidence invalid'; END IF;
  IF NEW.supersedes_receipt_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM material_request_receipts prior_receipt
    WHERE prior_receipt.id=NEW.supersedes_receipt_id AND prior_receipt.request_id=r.id AND prior_receipt.issue_link_id=NEW.issue_link_id
     AND NOT EXISTS (SELECT 1 FROM material_request_receipts later WHERE later.supersedes_receipt_id=prior_receipt.id))
  THEN RAISE EXCEPTION 'Material request receipt correction is stale'; END IF;
 ELSIF TG_TABLE_NAME='material_request_revisions' THEN
  IF NEW.version<>r.version OR NEW.actor_user_id<>r.updated_by_user_id
   OR (NEW.version=1) IS DISTINCT FROM (NEW.action='CAPTURE')
   OR NOT EXISTS (SELECT 1 FROM users WHERE id=NEW.actor_user_id AND company_id=r.company_id AND is_active)
  THEN RAISE EXCEPTION 'Material request revision scope invalid'; END IF;
 ELSIF TG_TABLE_NAME='material_request_operations' THEN
  IF NEW.company_id<>r.company_id OR NOT EXISTS (SELECT 1 FROM material_request_revisions v
   WHERE v.id=NEW.revision_id AND v.request_id=r.id AND v.actor_user_id=NEW.actor_user_id AND v.action=NEW.action)
  THEN RAISE EXCEPTION 'Material request replay ownership invalid'; END IF;
 END IF;
 RETURN NEW;
END $function$;

-- D15 (R3-3): assigning and ending temporary Store cover is an action of its own. Definition only; no role receives it.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'projects.team.store_cover','PROJECTS','Assign and end temporary Store cover as the Project Manager')
ON CONFLICT ("permission_code") DO NOTHING;
