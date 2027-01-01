-- CreateTable
CREATE TABLE "employee_reimbursements" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "claimant_user_id" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "spent_on" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "advance_reason" TEXT NOT NULL,
    "receipt_checksum" VARCHAR(64) NOT NULL,
    "needs_review" BOOLEAN NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'SUBMITTED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "reviewed_by_user_id" UUID,
    "approved_by_user_id" UUID,
    "payment_method" VARCHAR(10),
    "paid_on" DATE,
    "payment_reference" VARCHAR(200),
    "close_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "employee_reimbursements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee_reimbursement_events" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "reimbursement_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "body_digest" VARCHAR(64) NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "note" TEXT,
    "evidence" JSONB NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employee_reimbursement_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_plans" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "supplier_invoice_id" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "conditions" TEXT NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'PREPARED',
    "version" INTEGER NOT NULL DEFAULT 1,
    "prepared_by_user_id" UUID NOT NULL,
    "confirmed_by_user_id" UUID,
    "recorded_by_user_id" UUID,
    "approved_by_user_id" UUID,
    "close_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payment_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_plan_instalments" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "due_date" DATE NOT NULL,
    "payment_id" UUID,

    CONSTRAINT "payment_plan_instalments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_plan_events" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "body_digest" VARCHAR(64) NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "note" TEXT,
    "evidence" JSONB NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_plan_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "employee_reimbursements_company_id_claimant_user_id_idx" ON "employee_reimbursements"("company_id", "claimant_user_id");

-- CreateIndex
CREATE INDEX "employee_reimbursements_company_id_receipt_checksum_idx" ON "employee_reimbursements"("company_id", "receipt_checksum");

-- CreateIndex
CREATE UNIQUE INDEX "employee_reimbursements_company_id_project_id_id_key" ON "employee_reimbursements"("company_id", "project_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "employee_reimbursement_events_company_id_actor_user_id_requ_key" ON "employee_reimbursement_events"("company_id", "actor_user_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "employee_reimbursement_events_reimbursement_id_version_key" ON "employee_reimbursement_events"("reimbursement_id", "version");

-- CreateIndex
CREATE INDEX "payment_plans_supplier_invoice_id_idx" ON "payment_plans"("supplier_invoice_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_plans_company_id_project_id_id_key" ON "payment_plans"("company_id", "project_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_plan_instalments_payment_id_key" ON "payment_plan_instalments"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_plan_instalments_plan_id_number_key" ON "payment_plan_instalments"("plan_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "payment_plan_instalments_company_id_project_id_payment_id_key" ON "payment_plan_instalments"("company_id", "project_id", "payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_plan_events_company_id_actor_user_id_request_key_key" ON "payment_plan_events"("company_id", "actor_user_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "payment_plan_events_plan_id_version_key" ON "payment_plan_events"("plan_id", "version");

-- AddForeignKey
ALTER TABLE "employee_reimbursements" ADD CONSTRAINT "employee_reimbursements_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "employee_reimbursements" ADD CONSTRAINT "employee_reimbursements_company_id_claimant_user_id_fkey" FOREIGN KEY ("company_id", "claimant_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "employee_reimbursements" ADD CONSTRAINT "employee_reimbursements_company_id_reviewed_by_user_id_fkey" FOREIGN KEY ("company_id", "reviewed_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "employee_reimbursements" ADD CONSTRAINT "employee_reimbursements_company_id_approved_by_user_id_fkey" FOREIGN KEY ("company_id", "approved_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "employee_reimbursement_events" ADD CONSTRAINT "employee_reimbursement_events_company_id_project_id_reimbu_fkey" FOREIGN KEY ("company_id", "project_id", "reimbursement_id") REFERENCES "employee_reimbursements"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "employee_reimbursement_events" ADD CONSTRAINT "employee_reimbursement_events_company_id_actor_user_id_fkey" FOREIGN KEY ("company_id", "actor_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_company_id_project_id_supplier_invoice_id_fkey" FOREIGN KEY ("company_id", "project_id", "supplier_invoice_id") REFERENCES "supplier_invoices"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_company_id_prepared_by_user_id_fkey" FOREIGN KEY ("company_id", "prepared_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_company_id_confirmed_by_user_id_fkey" FOREIGN KEY ("company_id", "confirmed_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_company_id_recorded_by_user_id_fkey" FOREIGN KEY ("company_id", "recorded_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_company_id_approved_by_user_id_fkey" FOREIGN KEY ("company_id", "approved_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plan_instalments" ADD CONSTRAINT "payment_plan_instalments_company_id_project_id_plan_id_fkey" FOREIGN KEY ("company_id", "project_id", "plan_id") REFERENCES "payment_plans"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plan_instalments" ADD CONSTRAINT "payment_plan_instalments_company_id_project_id_payment_id_fkey" FOREIGN KEY ("company_id", "project_id", "payment_id") REFERENCES "payments"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plan_events" ADD CONSTRAINT "payment_plan_events_company_id_project_id_plan_id_fkey" FOREIGN KEY ("company_id", "project_id", "plan_id") REFERENCES "payment_plans"("company_id", "project_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_plan_events" ADD CONSTRAINT "payment_plan_events_company_id_actor_user_id_fkey" FOREIGN KEY ("company_id", "actor_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE "employee_reimbursements"
  ADD CONSTRAINT "employee_reimbursements_state_check" CHECK ("state" IN ('SUBMITTED','REVIEWED','APPROVED','PAID','RECEIVED','REJECTED','CANCELLED') AND "amount" > 0),
  ADD CONSTRAINT "employee_reimbursements_people_check" CHECK ("claimant_user_id" IS DISTINCT FROM "reviewed_by_user_id" AND "claimant_user_id" IS DISTINCT FROM "approved_by_user_id"
    AND ("reviewed_by_user_id" IS NULL OR "reviewed_by_user_id" IS DISTINCT FROM "approved_by_user_id")),
  ADD CONSTRAINT "employee_reimbursements_facts_check" CHECK (("state" <> 'REVIEWED' OR "reviewed_by_user_id" IS NOT NULL)
    AND ("state" NOT IN ('APPROVED','PAID','RECEIVED') OR ("approved_by_user_id" IS NOT NULL AND (NOT "needs_review" OR "reviewed_by_user_id" IS NOT NULL)))
    AND (("state" IN ('PAID','RECEIVED')) = ("paid_on" IS NOT NULL)) AND (("paid_on" IS NULL) = ("payment_method" IS NULL))
    AND ("payment_method" IS NULL OR "payment_method" IN ('TRANSFER','CASH')) AND ("payment_method" IS DISTINCT FROM 'TRANSFER' OR "payment_reference" IS NOT NULL)
    AND ("state" <> 'RECEIVED' OR "payment_method" = 'TRANSFER') AND ("paid_on" IS NULL OR "paid_on" >= "spent_on")
    AND (("state" IN ('REJECTED','CANCELLED')) = ("close_reason" IS NOT NULL)));
-- One receipt can be claimed once. A rejected or cancelled claim frees it.
CREATE UNIQUE INDEX "employee_reimbursements_live_receipt_key" ON "employee_reimbursements"("company_id","receipt_checksum") WHERE "state" NOT IN ('REJECTED','CANCELLED');
ALTER TABLE "employee_reimbursement_events" ADD CONSTRAINT "employee_reimbursement_events_evidence_check" CHECK (jsonb_typeof("evidence") = 'array');

CREATE FUNCTION public.employee_reimbursement_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'REIMBURSEMENT_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.state<>'SUBMITTED' OR NEW.reviewed_by_user_id IS NOT NULL OR NEW.approved_by_user_id IS NOT NULL
    THEN RAISE EXCEPTION 'REIMBURSEMENT_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.project_id,NEW.claimant_user_id,NEW.amount,NEW.spent_on,NEW.description,NEW.advance_reason,NEW.receipt_checksum,NEW.needs_review,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.project_id,OLD.claimant_user_id,OLD.amount,OLD.spent_on,OLD.description,OLD.advance_reason,OLD.receipt_checksum,OLD.needs_review,OLD.created_at)
    OR NEW.version<>OLD.version+1
    OR (OLD.reviewed_by_user_id IS NOT NULL AND NEW.reviewed_by_user_id IS DISTINCT FROM OLD.reviewed_by_user_id)
    OR (OLD.approved_by_user_id IS NOT NULL AND NEW.approved_by_user_id IS DISTINCT FROM OLD.approved_by_user_id)
    OR (OLD.state,NEW.state) NOT IN (('SUBMITTED','REVIEWED'),('SUBMITTED','APPROVED'),('REVIEWED','APPROVED'),('APPROVED','PAID'),('PAID','RECEIVED'),('PAID','APPROVED'),
      ('SUBMITTED','REJECTED'),('REVIEWED','REJECTED'),('SUBMITTED','CANCELLED'),('REVIEWED','CANCELLED'),('APPROVED','CANCELLED'))
    OR (OLD.state='PAID' AND NEW.state='APPROVED' AND OLD.payment_method<>'TRANSFER')
    OR (NEW.state='RECEIVED' AND (NEW.paid_on,NEW.payment_method,NEW.payment_reference) IS DISTINCT FROM (OLD.paid_on,OLD.payment_method,OLD.payment_reference))
  THEN RAISE EXCEPTION 'REIMBURSEMENT_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER employee_reimbursement_guard BEFORE INSERT OR UPDATE OR DELETE ON public.employee_reimbursements
  FOR EACH ROW EXECUTE FUNCTION public.employee_reimbursement_guard();

CREATE FUNCTION public.employee_reimbursement_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.employee_reimbursement_events e WHERE e.reimbursement_id=NEW.id AND e.version=NEW.version AND e.state=NEW.state)
  THEN RAISE EXCEPTION 'REIMBURSEMENT_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER employee_reimbursement_commit_guard AFTER INSERT OR UPDATE ON public.employee_reimbursements
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.employee_reimbursement_commit_guard();

ALTER TABLE "payment_plans"
  ADD CONSTRAINT "payment_plans_state_check" CHECK ("state" IN ('PREPARED','CONFIRMED','RECORDED','APPROVED','CANCELLED') AND "amount" > 0),
  ADD CONSTRAINT "payment_plans_people_check" CHECK ("confirmed_by_user_id" IS DISTINCT FROM "prepared_by_user_id" AND "approved_by_user_id" IS DISTINCT FROM "prepared_by_user_id"
    AND ("recorded_by_user_id" IS NULL OR "recorded_by_user_id" IS DISTINCT FROM "confirmed_by_user_id")
    AND ("approved_by_user_id" IS NULL OR ("approved_by_user_id" IS DISTINCT FROM "confirmed_by_user_id" AND "approved_by_user_id" IS DISTINCT FROM "recorded_by_user_id"))),
  ADD CONSTRAINT "payment_plans_facts_check" CHECK (("state" <> 'CONFIRMED' OR "confirmed_by_user_id" IS NOT NULL) AND ("state" <> 'RECORDED' OR ("confirmed_by_user_id" IS NOT NULL AND "recorded_by_user_id" IS NOT NULL))
    AND ("state" <> 'APPROVED' OR ("confirmed_by_user_id" IS NOT NULL AND "recorded_by_user_id" IS NOT NULL AND "approved_by_user_id" IS NOT NULL))
    AND (("state" = 'CANCELLED') = ("close_reason" IS NOT NULL)));
CREATE UNIQUE INDEX "payment_plans_live_bill_key" ON "payment_plans"("supplier_invoice_id") WHERE "state" <> 'CANCELLED';
ALTER TABLE "payment_plan_instalments" ADD CONSTRAINT "payment_plan_instalments_facts_check" CHECK ("amount" > 0 AND "number" BETWEEN 1 AND 60);
ALTER TABLE "payment_plan_events" ADD CONSTRAINT "payment_plan_events_evidence_check" CHECK (jsonb_typeof("evidence") = 'array');

CREATE FUNCTION public.payment_plan_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PAYMENT_PLAN_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.state<>'PREPARED' OR NEW.confirmed_by_user_id IS NOT NULL OR NEW.recorded_by_user_id IS NOT NULL OR NEW.approved_by_user_id IS NOT NULL
      OR NOT EXISTS(SELECT 1 FROM public.supplier_invoices i WHERE i.id=NEW.supplier_invoice_id AND i.state='APPROVED' AND i.total_amount>=NEW.amount)
    THEN RAISE EXCEPTION 'PAYMENT_PLAN_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.project_id,NEW.supplier_invoice_id,NEW.amount,NEW.conditions,NEW.prepared_by_user_id,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.project_id,OLD.supplier_invoice_id,OLD.amount,OLD.conditions,OLD.prepared_by_user_id,OLD.created_at)
    OR NEW.version<>OLD.version+1
    OR (OLD.confirmed_by_user_id IS NOT NULL AND NEW.confirmed_by_user_id IS DISTINCT FROM OLD.confirmed_by_user_id)
    OR (OLD.recorded_by_user_id IS NOT NULL AND NEW.recorded_by_user_id IS DISTINCT FROM OLD.recorded_by_user_id)
    OR (OLD.approved_by_user_id IS NOT NULL AND NEW.approved_by_user_id IS DISTINCT FROM OLD.approved_by_user_id)
    OR (OLD.state,NEW.state) NOT IN (('PREPARED','CONFIRMED'),('CONFIRMED','RECORDED'),('RECORDED','APPROVED'),('APPROVED','APPROVED'),
      ('PREPARED','CANCELLED'),('CONFIRMED','CANCELLED'),('RECORDED','CANCELLED'),('APPROVED','CANCELLED'))
    OR (NEW.state='CANCELLED' AND EXISTS(SELECT 1 FROM public.payment_plan_instalments n JOIN public.payments p ON p.id=n.payment_id WHERE n.plan_id=NEW.id AND p.state IN ('DRAFT','SUBMITTED')))
  THEN RAISE EXCEPTION 'PAYMENT_PLAN_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER payment_plan_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payment_plans
  FOR EACH ROW EXECUTE FUNCTION public.payment_plan_guard();

CREATE FUNCTION public.payment_plan_instalment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE plan record; bill record; p record; prior text;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PAYMENT_PLAN_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO plan FROM public.payment_plans x WHERE x.id=NEW.plan_id FOR UPDATE;
  IF TG_OP='INSERT' THEN
    IF plan.version<>1 OR NEW.payment_id IS NOT NULL THEN RAISE EXCEPTION 'PAYMENT_PLAN_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO bill FROM public.supplier_invoices x WHERE x.id=plan.supplier_invoice_id;
  -- A replacement needs the earlier payment to have failed first.
  IF OLD.payment_id IS NOT NULL THEN SELECT x.state INTO prior FROM public.payments x WHERE x.id=OLD.payment_id FOR UPDATE; END IF;
  SELECT * INTO p FROM public.payments x WHERE x.id=NEW.payment_id FOR UPDATE;
  IF (NEW.id,NEW.company_id,NEW.project_id,NEW.plan_id,NEW.number,NEW.amount,NEW.due_date) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.project_id,OLD.plan_id,OLD.number,OLD.amount,OLD.due_date)
    OR NEW.payment_id IS NOT DISTINCT FROM OLD.payment_id OR plan.state<>'APPROVED' OR prior IN ('DRAFT','SUBMITTED','APPROVED')
    OR p.state IS DISTINCT FROM 'DRAFT' OR p.payment_direction<>'OUTBOUND' OR p.amount<>NEW.amount OR p.supplier_id IS DISTINCT FROM bill.supplier_id OR p.currency_code<>bill.currency_code
  THEN RAISE EXCEPTION 'PAYMENT_PLAN_PAYMENT_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER payment_plan_instalment_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payment_plan_instalments
  FOR EACH ROW EXECUTE FUNCTION public.payment_plan_instalment_guard();

-- At commit each version has one event and the instalments add up to the plan.
CREATE FUNCTION public.payment_plan_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE pid uuid; plan record;
BEGIN
  IF TG_TABLE_NAME='payment_plans' THEN pid:=NEW.id; ELSE pid:=NEW.plan_id; END IF;
  SELECT * INTO plan FROM public.payment_plans x WHERE x.id=pid;
  IF NOT EXISTS(SELECT 1 FROM public.payment_plan_events e WHERE e.plan_id=pid AND e.version=plan.version AND e.state=plan.state)
    OR plan.amount IS DISTINCT FROM (SELECT sum(n.amount) FROM public.payment_plan_instalments n WHERE n.plan_id=pid)
    OR (SELECT count(*) FROM public.payment_plan_instalments n WHERE n.plan_id=pid)<2
  THEN RAISE EXCEPTION 'PAYMENT_PLAN_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER payment_plan_commit_guard AFTER INSERT OR UPDATE ON public.payment_plans
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.payment_plan_commit_guard();
CREATE CONSTRAINT TRIGGER payment_plan_instalment_commit_guard AFTER INSERT OR UPDATE ON public.payment_plan_instalments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.payment_plan_commit_guard();

-- An instalment keeps its agreed amount and bill. While an approved plan is
-- live, its bill is paid only through its instalments.
CREATE FUNCTION public.payment_plan_payment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE part record; sending boolean:=NEW.state IN ('SUBMITTED','APPROVED') AND NEW.state IS DISTINCT FROM OLD.state;
BEGIN
  SELECT n.amount,n.project_id,x.state,x.supplier_invoice_id,i.supplier_id INTO part FROM public.payment_plan_instalments n JOIN public.payment_plans x ON x.id=n.plan_id
    JOIN public.supplier_invoices i ON i.id=x.supplier_invoice_id WHERE n.payment_id=NEW.id;
  IF FOUND THEN
    IF NEW.amount<>part.amount OR NEW.supplier_id IS DISTINCT FROM part.supplier_id OR NEW.project_id<>part.project_id
      OR (sending AND (part.state<>'APPROVED' OR (SELECT count(*) FROM public.supplier_payment_allocations a WHERE a.payment_id=NEW.id)<>1
        OR NOT EXISTS(SELECT 1 FROM public.supplier_payment_allocations a WHERE a.payment_id=NEW.id AND a.supplier_invoice_id=part.supplier_invoice_id AND a.allocated_amount=part.amount)))
    THEN RAISE EXCEPTION 'PAYMENT_PLAN_PAYMENT_INVALID' USING ERRCODE='23514'; END IF;
  ELSIF sending AND EXISTS(SELECT 1 FROM public.supplier_payment_allocations a JOIN public.payment_plans x ON x.supplier_invoice_id=a.supplier_invoice_id AND x.state='APPROVED' WHERE a.payment_id=NEW.id)
  THEN RAISE EXCEPTION 'PAYMENT_PLAN_APPLIES' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER payment_plan_payment_guard BEFORE UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.payment_plan_payment_guard();

CREATE FUNCTION public.finance_claim_plan_history_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN RAISE EXCEPTION 'FINANCE_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END $fn$;
CREATE TRIGGER employee_reimbursement_event_immutable BEFORE UPDATE OR DELETE ON public.employee_reimbursement_events FOR EACH ROW EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER payment_plan_event_immutable BEFORE UPDATE OR DELETE ON public.payment_plan_events FOR EACH ROW EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER employee_reimbursement_no_truncate BEFORE TRUNCATE ON public.employee_reimbursements FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER employee_reimbursement_event_no_truncate BEFORE TRUNCATE ON public.employee_reimbursement_events FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER payment_plan_no_truncate BEFORE TRUNCATE ON public.payment_plans FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER payment_plan_instalment_no_truncate BEFORE TRUNCATE ON public.payment_plan_instalments FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER payment_plan_event_no_truncate BEFORE TRUNCATE ON public.payment_plan_events FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();

-- Permission definitions only. No role receives them here.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'finance.reimbursement.view','FINANCE','Send and follow own reimbursement claims in authorized Projects'),
  (gen_random_uuid(),'finance.reimbursement.direct','FINANCE','Own reimbursement claims go straight to approval, for directors and office employees'),
  (gen_random_uuid(),'finance.reimbursement.review','FINANCE','Check site employees'' reimbursement claims before approval'),
  (gen_random_uuid(),'finance.reimbursement.approve','FINANCE','Approve reimbursement claims made by others'),
  (gen_random_uuid(),'finance.reimbursement.pay','FINANCE','Record reimbursement payments and failed transfers'),
  (gen_random_uuid(),'finance.payment_plan.view','FINANCE','View agreed instalment plans in authorized Projects'),
  (gen_random_uuid(),'finance.payment_plan.manage','FINANCE','Prepare and record instalment plans and draft their payments'),
  (gen_random_uuid(),'finance.payment_plan.confirm','FINANCE','Confirm the agreement behind an instalment plan'),
  (gen_random_uuid(),'finance.payment_plan.approve','FINANCE','Approve a recorded instalment plan')
ON CONFLICT ("permission_code") DO NOTHING;
