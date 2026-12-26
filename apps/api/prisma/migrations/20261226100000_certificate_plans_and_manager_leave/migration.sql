-- Instalment plans also cover subcontractor certificates.
-- AlterTable
ALTER TABLE "payment_plans" ADD COLUMN     "certification_id" UUID,
ALTER COLUMN "supplier_invoice_id" DROP NOT NULL;

-- CreateIndex
CREATE INDEX "payment_plans_certification_id_idx" ON "payment_plans"("certification_id");

-- AddForeignKey
ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_certification_id_fkey" FOREIGN KEY ("certification_id") REFERENCES "subcontract_certifications"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE "payment_plans" ADD CONSTRAINT "payment_plans_target_check" CHECK (("supplier_invoice_id" IS NULL) <> ("certification_id" IS NULL));
CREATE UNIQUE INDEX "payment_plans_live_certificate_key" ON "payment_plans"("certification_id") WHERE "state" <> 'CANCELLED';

CREATE OR REPLACE FUNCTION public.payment_plan_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PAYMENT_PLAN_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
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
  RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION public.payment_plan_instalment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE plan record; bill record; p record; prior text;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PAYMENT_PLAN_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO plan FROM public.payment_plans x WHERE x.id=NEW.plan_id FOR UPDATE;
  IF TG_OP='INSERT' THEN
    IF plan.version<>1 OR NEW.payment_id IS NOT NULL THEN RAISE EXCEPTION 'PAYMENT_PLAN_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF plan.certification_id IS NULL THEN SELECT x.supplier_id,NULL::uuid AS subcontractor_id,x.currency_code INTO bill FROM public.supplier_invoices x WHERE x.id=plan.supplier_invoice_id;
  ELSE SELECT NULL::uuid AS supplier_id,a.subcontractor_id,x.currency_code INTO bill FROM public.subcontract_certifications x JOIN public.subcontract_agreements a ON a.id=x.agreement_id WHERE x.id=plan.certification_id; END IF;
  -- A replacement needs the earlier payment to have failed first.
  IF OLD.payment_id IS NOT NULL THEN SELECT x.state INTO prior FROM public.payments x WHERE x.id=OLD.payment_id FOR UPDATE; END IF;
  SELECT * INTO p FROM public.payments x WHERE x.id=NEW.payment_id FOR UPDATE;
  IF (NEW.id,NEW.company_id,NEW.project_id,NEW.plan_id,NEW.number,NEW.amount,NEW.due_date) IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.project_id,OLD.plan_id,OLD.number,OLD.amount,OLD.due_date)
    OR NEW.payment_id IS NOT DISTINCT FROM OLD.payment_id OR plan.state<>'APPROVED' OR prior IN ('DRAFT','SUBMITTED','APPROVED')
    OR p.state IS DISTINCT FROM 'DRAFT' OR p.payment_direction<>'OUTBOUND' OR p.amount<>NEW.amount OR p.supplier_id IS DISTINCT FROM bill.supplier_id OR p.subcontractor_id IS DISTINCT FROM bill.subcontractor_id OR p.currency_code<>bill.currency_code
  THEN RAISE EXCEPTION 'PAYMENT_PLAN_PAYMENT_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION public.payment_plan_payment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE part record; sending boolean:=NEW.state IN ('SUBMITTED','APPROVED') AND NEW.state IS DISTINCT FROM OLD.state;
BEGIN
  SELECT n.amount,n.project_id,x.state,x.supplier_invoice_id,x.certification_id,i.supplier_id,g.subcontractor_id INTO part FROM public.payment_plan_instalments n JOIN public.payment_plans x ON x.id=n.plan_id
    LEFT JOIN public.supplier_invoices i ON i.id=x.supplier_invoice_id
    LEFT JOIN public.subcontract_certifications c ON c.id=x.certification_id LEFT JOIN public.subcontract_agreements g ON g.id=c.agreement_id WHERE n.payment_id=NEW.id;
  IF FOUND THEN
    IF NEW.amount<>part.amount OR NEW.supplier_id IS DISTINCT FROM part.supplier_id OR NEW.subcontractor_id IS DISTINCT FROM part.subcontractor_id OR NEW.project_id<>part.project_id
      OR (sending AND (part.state<>'APPROVED' OR (SELECT count(*) FROM public.supplier_payment_allocations a WHERE a.payment_id=NEW.id)+(SELECT count(*) FROM public.subcontract_payment_allocations a WHERE a.payment_id=NEW.id)<>1
        OR NOT (EXISTS(SELECT 1 FROM public.supplier_payment_allocations a WHERE a.payment_id=NEW.id AND a.supplier_invoice_id=part.supplier_invoice_id AND a.allocated_amount=part.amount)
          OR EXISTS(SELECT 1 FROM public.subcontract_payment_allocations a WHERE a.payment_id=NEW.id AND a.subcontract_certification_id=part.certification_id AND a.allocated_amount=part.amount))))
    THEN RAISE EXCEPTION 'PAYMENT_PLAN_PAYMENT_INVALID' USING ERRCODE='23514'; END IF;
  ELSIF sending AND (EXISTS(SELECT 1 FROM public.supplier_payment_allocations a JOIN public.payment_plans x ON x.supplier_invoice_id=a.supplier_invoice_id AND x.state='APPROVED' WHERE a.payment_id=NEW.id)
    OR EXISTS(SELECT 1 FROM public.subcontract_payment_allocations a JOIN public.payment_plans x ON x.certification_id=a.subcontract_certification_id AND x.state='APPROVED' WHERE a.payment_id=NEW.id))
  THEN RAISE EXCEPTION 'PAYMENT_PLAN_APPLIES' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;

-- Owner decision, 26 December 2026: the finance approver decides the General Manager's own leave. Definition only; no role receives it.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'hr.request.manager_leave','HR','Decide the General Manager''s own leave')
ON CONFLICT ("permission_code") DO NOTHING;
