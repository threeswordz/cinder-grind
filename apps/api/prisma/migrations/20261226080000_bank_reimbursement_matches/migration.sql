-- CreateTable
CREATE TABLE "bank_statement_reimbursements" (
    "event_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,

    CONSTRAINT "bank_statement_reimbursements_pkey" PRIMARY KEY ("event_id")
);

-- CreateIndex
CREATE INDEX "bank_statement_reimbursements_reconciliation_id_line_number_idx" ON "bank_statement_reimbursements"("reconciliation_id", "line_number");

-- AddForeignKey
ALTER TABLE "bank_statement_reimbursements" ADD CONSTRAINT "bank_statement_reimbursements_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "employee_reimbursement_events"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_statement_reimbursements" ADD CONSTRAINT "bank_statement_reimbursements_line_fkey" FOREIGN KEY ("company_id", "reconciliation_id", "line_number") REFERENCES "bank_statement_lines"("company_id", "reconciliation_id", "line_number") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- One bank transfer of a reimbursement is its PAY event. A failed transfer no longer counts; paying again is a new event.
CREATE FUNCTION public.reimbursement_transfer_live(event uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT EXISTS(SELECT 1 FROM public.employee_reimbursement_events e JOIN public.employee_reimbursements r ON r.id=e.reimbursement_id AND r.company_id=e.company_id
    WHERE e.id=event AND e.action='PAY' AND r.state IN ('PAID','RECEIVED') AND r.payment_method='TRANSFER'
      AND NOT EXISTS(SELECT 1 FROM public.employee_reimbursement_events f WHERE f.reimbursement_id=r.id AND f.version>e.version AND f.action='FAIL'))
$fn$;
CREATE FUNCTION public.bank_statement_reimbursement_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE rid uuid; head record; line record; claim record;
BEGIN
  IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN rid:=OLD.reconciliation_id; ELSE rid:=NEW.reconciliation_id; END IF;
  SELECT * INTO head FROM public.bank_reconciliations x WHERE x.id=rid FOR UPDATE;
  IF head.state IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  SELECT * INTO line FROM public.bank_statement_lines x WHERE x.reconciliation_id=NEW.reconciliation_id AND x.line_number=NEW.line_number;
  SELECT r.* INTO claim FROM public.employee_reimbursements r JOIN public.employee_reimbursement_events e ON e.reimbursement_id=r.id AND e.company_id=r.company_id WHERE e.id=NEW.event_id FOR SHARE OF r;
  IF line.direction IS DISTINCT FROM 'OUTBOUND' OR line.explanation IS NOT NULL OR claim.company_id IS DISTINCT FROM NEW.company_id
    OR NOT public.reimbursement_transfer_live(NEW.event_id) OR claim.paid_on>=(head.month+interval '1 month')
  THEN RAISE EXCEPTION 'BANK_STATEMENT_MATCH_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER bank_statement_reimbursement_guard BEFORE INSERT OR UPDATE OR DELETE ON public.bank_statement_reimbursements
  FOR EACH ROW EXECUTE FUNCTION public.bank_statement_reimbursement_guard();
CREATE TRIGGER bank_statement_reimbursement_no_truncate BEFORE TRUNCATE ON public.bank_statement_reimbursements
  FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();

-- Same commit rule as before, now counting payments and reimbursement transfers together.
CREATE OR REPLACE FUNCTION public.bank_reconciliation_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE net numeric;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.bank_reconciliation_events e WHERE e.reconciliation_id=NEW.id AND e.version=NEW.version AND e.state=NEW.state)
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state='CANCELLED' AND (EXISTS(SELECT 1 FROM public.bank_statement_matches m WHERE m.reconciliation_id=NEW.id)
    OR EXISTS(SELECT 1 FROM public.bank_statement_reimbursements m WHERE m.reconciliation_id=NEW.id))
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
    ) x ON x.line_number=l.line_number
    WHERE l.reconciliation_id=NEW.id GROUP BY l.line_number,l.amount,l.explanation
    HAVING count(x.line_number)<>count(x.amount) OR (l.explanation IS NULL AND COALESCE(sum(x.amount),0)<>l.amount) OR (l.explanation IS NOT NULL AND count(x.line_number)>0))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state='CHECKED' AND EXISTS(SELECT 1 FROM public.bank_reconciliation_events e WHERE e.reconciliation_id=NEW.id
    AND e.actor_user_id=NEW.checked_by_user_id AND e.action IN ('START','SAVE','SUBMIT'))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_SELF_CHECK' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
