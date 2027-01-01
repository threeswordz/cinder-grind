-- ACC15.1 (Owner, 16 November 2026): income outside the construction contract. Scrap or surplus sales, rentals,
-- sales of old assets and other services. No tax rate, no account and no person is chosen here.
-- CreateTable
CREATE TABLE "other_incomes" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "payer_name" VARCHAR(200) NOT NULL,
    "payer_tax_id" VARCHAR(20),
    "payer_address" VARCHAR(500),
    "description" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "agreed_on" DATE NOT NULL,
    "due_on" DATE,
    "rental_from" DATE,
    "rental_through" DATE,
    "state" VARCHAR(20) NOT NULL DEFAULT 'SUBMITTED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "prepared_by_user_id" UUID NOT NULL,
    "approved_by_user_id" UUID,
    "received_method" VARCHAR(10),
    "received_on" DATE,
    "received_reference" VARCHAR(200),
    "withheld_amount" DECIMAL(18,2),
    "proof_checksum" VARCHAR(64),
    "close_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "other_incomes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "other_income_events" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "income_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "body_digest" VARCHAR(64) NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "note" TEXT,
    "evidence" JSONB NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "other_income_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_statement_incomes" (
    "event_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "line_number" INTEGER NOT NULL,

    CONSTRAINT "bank_statement_incomes_pkey" PRIMARY KEY ("event_id")
);

-- CreateIndex
CREATE INDEX "other_incomes_company_id_state_idx" ON "other_incomes"("company_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "other_incomes_company_id_project_id_id_key" ON "other_incomes"("company_id", "project_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "other_income_events_company_id_actor_user_id_request_key_key" ON "other_income_events"("company_id", "actor_user_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "other_income_events_income_id_version_key" ON "other_income_events"("income_id", "version");

-- CreateIndex
CREATE INDEX "bank_statement_incomes_reconciliation_id_line_number_idx" ON "bank_statement_incomes"("reconciliation_id", "line_number");

-- AddForeignKey
ALTER TABLE "other_incomes" ADD CONSTRAINT "other_incomes_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "other_incomes" ADD CONSTRAINT "other_incomes_company_id_prepared_by_user_id_fkey" FOREIGN KEY ("company_id", "prepared_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "other_incomes" ADD CONSTRAINT "other_incomes_company_id_approved_by_user_id_fkey" FOREIGN KEY ("company_id", "approved_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "other_income_events" ADD CONSTRAINT "other_income_events_company_id_project_id_income_id_fkey" FOREIGN KEY ("company_id", "project_id", "income_id") REFERENCES "other_incomes"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "other_income_events" ADD CONSTRAINT "other_income_events_company_id_actor_user_id_fkey" FOREIGN KEY ("company_id", "actor_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_statement_incomes" ADD CONSTRAINT "bank_statement_incomes_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "other_income_events"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bank_statement_incomes" ADD CONSTRAINT "bank_statement_incomes_line_fkey" FOREIGN KEY ("company_id", "reconciliation_id", "line_number") REFERENCES "bank_statement_lines"("company_id", "reconciliation_id", "line_number") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "other_incomes"
  ADD CONSTRAINT "other_incomes_state_check" CHECK ("state" IN ('SUBMITTED','APPROVED','RECEIVED','REJECTED','CANCELLED') AND "kind" IN ('SCRAP','RENTAL','ASSET','SERVICE') AND "amount" > 0),
  ADD CONSTRAINT "other_incomes_people_check" CHECK ("approved_by_user_id" IS DISTINCT FROM "prepared_by_user_id" AND ("state" NOT IN ('APPROVED','RECEIVED') OR "approved_by_user_id" IS NOT NULL)),
  ADD CONSTRAINT "other_incomes_facts_check" CHECK (btrim("payer_name") <> '' AND btrim("description") <> ''
    AND ("kind" = 'RENTAL') = ("rental_from" IS NOT NULL) AND ("rental_from" IS NULL) = ("rental_through" IS NULL) AND ("rental_from" IS NULL OR "rental_through" >= "rental_from")
    AND ("state" = 'RECEIVED') = ("received_on" IS NOT NULL) AND ("received_on" IS NULL) = ("received_method" IS NULL) AND ("received_on" IS NULL) = ("withheld_amount" IS NULL) AND ("received_on" IS NULL) = ("proof_checksum" IS NULL)
    AND ("received_method" IS NULL OR "received_method" IN ('TRANSFER','CHEQUE','CASH')) AND ("received_method" IS NULL OR "received_method" = 'CASH' OR "received_reference" IS NOT NULL)
    AND ("received_on" IS NOT NULL OR "received_reference" IS NULL) AND ("withheld_amount" IS NULL OR ("withheld_amount" >= 0 AND "withheld_amount" < "amount"))
    AND ("state" IN ('REJECTED','CANCELLED')) = ("close_reason" IS NOT NULL));
-- One payment paper proves one receipt. Money that went back frees it.
CREATE UNIQUE INDEX "other_incomes_live_proof_key" ON "other_incomes"("company_id","proof_checksum") WHERE "proof_checksum" IS NOT NULL;
ALTER TABLE "other_income_events" ADD CONSTRAINT "other_income_events_evidence_check" CHECK (jsonb_typeof("evidence") = 'array');

CREATE FUNCTION public.other_income_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE changed text[]:=ARRAY['state','version','approved_by_user_id','received_method','received_on','received_reference','withheld_amount','proof_checksum','close_reason','updated_at'];
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'OTHER_INCOME_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.state<>'SUBMITTED' OR NEW.approved_by_user_id IS NOT NULL THEN RAISE EXCEPTION 'OTHER_INCOME_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-changed) IS DISTINCT FROM (to_jsonb(OLD)-changed) OR NEW.version<>OLD.version+1
    OR (OLD.approved_by_user_id IS NOT NULL AND NEW.approved_by_user_id IS DISTINCT FROM OLD.approved_by_user_id)
    OR (OLD.approved_by_user_id IS NULL AND NEW.approved_by_user_id IS NOT NULL AND NEW.state<>'APPROVED')
    OR (OLD.state,NEW.state) NOT IN (('SUBMITTED','APPROVED'),('SUBMITTED','REJECTED'),('SUBMITTED','CANCELLED'),('APPROVED','RECEIVED'),('APPROVED','CANCELLED'),('RECEIVED','APPROVED'),('RECEIVED','RECEIVED'))
    -- Later papers change no figure, and cash in hand cannot bounce.
    OR (OLD.state='RECEIVED' AND NEW.state='RECEIVED' AND (to_jsonb(NEW)-'version'-'updated_at') IS DISTINCT FROM (to_jsonb(OLD)-'version'-'updated_at'))
    OR (OLD.state='RECEIVED' AND NEW.state='APPROVED' AND OLD.received_method='CASH')
  THEN RAISE EXCEPTION 'OTHER_INCOME_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER other_income_guard BEFORE INSERT OR UPDATE OR DELETE ON public.other_incomes FOR EACH ROW EXECUTE FUNCTION public.other_income_guard();
CREATE FUNCTION public.other_income_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.other_income_events e WHERE e.income_id=NEW.id AND e.version=NEW.version AND e.state=NEW.state)
  THEN RAISE EXCEPTION 'OTHER_INCOME_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER other_income_commit_guard AFTER INSERT OR UPDATE ON public.other_incomes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.other_income_commit_guard();
CREATE TRIGGER other_income_no_truncate BEFORE TRUNCATE ON public.other_incomes FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER other_income_event_immutable BEFORE UPDATE OR DELETE ON public.other_income_events FOR EACH ROW EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER other_income_event_no_truncate BEFORE TRUNCATE ON public.other_income_events FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();

-- One receipt is its RECEIVE event. After the money went back it no longer counts; receiving it again is a new event.
CREATE FUNCTION public.other_income_receipt_live(event uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT EXISTS(SELECT 1 FROM public.other_income_events e JOIN public.other_incomes i ON i.id=e.income_id AND i.company_id=e.company_id
    WHERE e.id=event AND e.action='RECEIVE' AND i.state='RECEIVED'
      AND NOT EXISTS(SELECT 1 FROM public.other_income_events x WHERE x.income_id=i.id AND x.version>e.version AND x.action='RETURN'))
$fn$;
CREATE FUNCTION public.bank_statement_income_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE rid uuid; head record; line record; income record;
BEGIN
  IF TG_OP='UPDATE' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN rid:=OLD.reconciliation_id; ELSE rid:=NEW.reconciliation_id; END IF;
  SELECT * INTO head FROM public.bank_reconciliations x WHERE x.id=rid FOR UPDATE;
  IF head.state IS DISTINCT FROM 'DRAFT' THEN RAISE EXCEPTION 'BANK_STATEMENT_LOCKED' USING ERRCODE='23514'; END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  SELECT * INTO line FROM public.bank_statement_lines x WHERE x.reconciliation_id=NEW.reconciliation_id AND x.line_number=NEW.line_number;
  SELECT i.* INTO income FROM public.other_incomes i JOIN public.other_income_events e ON e.income_id=i.id AND e.company_id=i.company_id WHERE e.id=NEW.event_id FOR SHARE OF i;
  IF line.direction IS DISTINCT FROM 'INBOUND' OR line.explanation IS NOT NULL OR income.company_id IS DISTINCT FROM NEW.company_id OR income.received_method IS NOT DISTINCT FROM 'CASH'
    OR NOT public.other_income_receipt_live(NEW.event_id) OR income.received_on>=(head.month+interval '1 month')
  THEN RAISE EXCEPTION 'BANK_STATEMENT_MATCH_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER bank_statement_income_guard BEFORE INSERT OR UPDATE OR DELETE ON public.bank_statement_incomes FOR EACH ROW EXECUTE FUNCTION public.bank_statement_income_guard();
CREATE TRIGGER bank_statement_income_no_truncate BEFORE TRUNCATE ON public.bank_statement_incomes FOR EACH STATEMENT EXECUTE FUNCTION public.bank_reconciliation_history_guard();

-- Same commit rule as before, now also counting other income.
CREATE OR REPLACE FUNCTION public.bank_reconciliation_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE net numeric;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.bank_reconciliation_events e WHERE e.reconciliation_id=NEW.id AND e.version=NEW.version AND e.state=NEW.state)
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state='CANCELLED' AND (EXISTS(SELECT 1 FROM public.bank_statement_matches m WHERE m.reconciliation_id=NEW.id)
    OR EXISTS(SELECT 1 FROM public.bank_statement_reimbursements m WHERE m.reconciliation_id=NEW.id)
    OR EXISTS(SELECT 1 FROM public.bank_statement_salaries m WHERE m.reconciliation_id=NEW.id) OR EXISTS(SELECT 1 FROM public.bank_statement_cash m WHERE m.reconciliation_id=NEW.id)
    OR EXISTS(SELECT 1 FROM public.bank_statement_incomes m WHERE m.reconciliation_id=NEW.id))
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
    ) x ON x.line_number=l.line_number
    WHERE l.reconciliation_id=NEW.id GROUP BY l.line_number,l.amount,l.explanation
    HAVING count(x.line_number)<>count(x.amount) OR (l.explanation IS NULL AND COALESCE(sum(x.amount),0)<>l.amount) OR (l.explanation IS NOT NULL AND count(x.line_number)>0))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF NEW.state='CHECKED' AND EXISTS(SELECT 1 FROM public.bank_reconciliation_events e WHERE e.reconciliation_id=NEW.id
    AND e.actor_user_id=NEW.checked_by_user_id AND e.action IN ('START','SAVE','SUBMIT'))
  THEN RAISE EXCEPTION 'BANK_RECONCILIATION_SELF_CHECK' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;

-- Same movements as before, with other income added. The account rules stay empty until two people agree them.
ALTER TABLE "ledger_entry_rules" DROP CONSTRAINT "ledger_entry_rules_facts_check";
ALTER TABLE "ledger_entry_rules" ADD CONSTRAINT "ledger_entry_rules_facts_check" CHECK ("state" IN ('PREPARED','APPROVED','REJECTED') AND "debit_account_id"<>"credit_account_id" AND btrim("reference")<>''
  AND ("state"='PREPARED')=("decided_by_user_id" IS NULL) AND ("state"='PREPARED')=("decided_at" IS NULL) AND "decided_by_user_id" IS DISTINCT FROM "prepared_by_user_id" AND ("state"='REJECTED')=("reason" IS NOT NULL)
  AND "kind" IN ('PETTY_CASH_DRAWN','PETTY_CASH_BANKED','PETTY_CASH_SUPPLIED','PETTY_CASH_RETURNED','PETTY_CASH_EXPENSE','REIMBURSEMENT_TRANSFER','REIMBURSEMENT_CASH','REIMBURSEMENT_FAILED',
    'DEPOSIT_PAID','DEPOSIT_DEDUCTED','DEPOSIT_REFUNDED','SUBCONTRACTOR_PAID','SALARY_PAID',
    'INCOME_SCRAP_BANK','INCOME_SCRAP_CASH','INCOME_SCRAP_TAX','INCOME_SCRAP_BANK_BACK','INCOME_SCRAP_TAX_BACK',
    'INCOME_RENTAL_BANK','INCOME_RENTAL_CASH','INCOME_RENTAL_TAX','INCOME_RENTAL_BANK_BACK','INCOME_RENTAL_TAX_BACK',
    'INCOME_ASSET_BANK','INCOME_ASSET_CASH','INCOME_ASSET_TAX','INCOME_ASSET_BANK_BACK','INCOME_ASSET_TAX_BACK',
    'INCOME_SERVICE_BANK','INCOME_SERVICE_CASH','INCOME_SERVICE_TAX','INCOME_SERVICE_BANK_BACK','INCOME_SERVICE_TAX_BACK'));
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
  FROM public.supplier_advance_events e JOIN public.supplier_advances a ON a.id=e.advance_id JOIN public.suppliers s ON s.id=a.supplier_id WHERE e.company_id=cid AND e.action IN ('APPLY','REFUND') AND a.currency_code='THB'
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
  WHERE e.company_id=cid AND e.action='RETURN')
 SELECT m.kind,m.source_id,m.occurred_on,m.amount,m.project_id,left(m.detail,300) FROM m WHERE m.occurred_on BETWEEN from_date AND to_date
$fn$;

-- Permission definitions only. No role receives them here.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'finance.other_income.view','FINANCE','View income outside the construction contract in authorized Projects'),
  (gen_random_uuid(),'finance.other_income.prepare','FINANCE','Record and withdraw income outside the construction contract'),
  (gen_random_uuid(),'finance.other_income.approve','FINANCE','Approve other income recorded by someone else'),
  (gen_random_uuid(),'finance.other_income.receive','FINANCE','Record other income received, or money that went back')
ON CONFLICT ("permission_code") DO NOTHING;
