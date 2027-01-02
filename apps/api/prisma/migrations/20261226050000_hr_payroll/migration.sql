-- CreateTable
CREATE TABLE "hr_pay_profiles" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "effective_from" DATE NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'SUBMITTED',
    "ciphertext" TEXT NOT NULL,
    "maker_user_id" UUID NOT NULL,
    "approved_by_user_id" UUID,
    "acknowledged_by_user_id" UUID,
    "close_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "hr_pay_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_payroll_settings" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "effective_from" DATE NOT NULL,
    "accountant_reference" VARCHAR(500) NOT NULL,
    "values" JSONB NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'SUBMITTED',
    "maker_user_id" UUID NOT NULL,
    "approved_by_user_id" UUID,
    "close_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "hr_payroll_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_payroll_runs" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "pay_date" DATE NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "hr_payroll_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_payroll_lines" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "run_version" INTEGER NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_payroll_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_payroll_payments" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "run_version" INTEGER NOT NULL,
    "paid_on" DATE NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_payroll_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_payroll_events" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "note" TEXT,
    "substitute_from" DATE,
    "substitute_through" DATE,
    "line_ids" JSONB,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_payroll_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hr_pay_profiles_company_id_state_idx" ON "hr_pay_profiles"("company_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "hr_pay_profiles_employee_id_version_key" ON "hr_pay_profiles"("employee_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "hr_payroll_settings_company_id_version_key" ON "hr_payroll_settings"("company_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "hr_payroll_runs_company_id_id_key" ON "hr_payroll_runs"("company_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "hr_payroll_runs_company_id_period_start_key" ON "hr_payroll_runs"("company_id", "period_start");

-- CreateIndex
CREATE UNIQUE INDEX "hr_payroll_lines_run_id_employee_id_version_key" ON "hr_payroll_lines"("run_id", "employee_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "hr_payroll_payments_run_id_employee_id_version_key" ON "hr_payroll_payments"("run_id", "employee_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "hr_payroll_events_run_id_version_key" ON "hr_payroll_events"("run_id", "version");

-- AddForeignKey
ALTER TABLE "hr_pay_profiles" ADD CONSTRAINT "hr_pay_profiles_company_id_employee_id_fkey" FOREIGN KEY ("company_id", "employee_id") REFERENCES "employees"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_pay_profiles" ADD CONSTRAINT "hr_pay_profiles_maker_user_id_fkey" FOREIGN KEY ("maker_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_pay_profiles" ADD CONSTRAINT "hr_pay_profiles_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_pay_profiles" ADD CONSTRAINT "hr_pay_profiles_acknowledged_by_user_id_fkey" FOREIGN KEY ("acknowledged_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_payroll_settings" ADD CONSTRAINT "hr_payroll_settings_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_payroll_settings" ADD CONSTRAINT "hr_payroll_settings_maker_user_id_fkey" FOREIGN KEY ("maker_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_payroll_settings" ADD CONSTRAINT "hr_payroll_settings_approved_by_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_payroll_runs" ADD CONSTRAINT "hr_payroll_runs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_payroll_lines" ADD CONSTRAINT "hr_payroll_lines_company_id_run_id_fkey" FOREIGN KEY ("company_id", "run_id") REFERENCES "hr_payroll_runs"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_payroll_lines" ADD CONSTRAINT "hr_payroll_lines_company_id_employee_id_fkey" FOREIGN KEY ("company_id", "employee_id") REFERENCES "employees"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_payroll_payments" ADD CONSTRAINT "hr_payroll_payments_company_id_run_id_fkey" FOREIGN KEY ("company_id", "run_id") REFERENCES "hr_payroll_runs"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_payroll_payments" ADD CONSTRAINT "hr_payroll_payments_company_id_employee_id_fkey" FOREIGN KEY ("company_id", "employee_id") REFERENCES "employees"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_payroll_events" ADD CONSTRAINT "hr_payroll_events_company_id_run_id_fkey" FOREIGN KEY ("company_id", "run_id") REFERENCES "hr_payroll_runs"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_payroll_events" ADD CONSTRAINT "hr_payroll_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "hr_company_access" DROP CONSTRAINT hr_access_values;
ALTER TABLE "hr_company_access" ADD CONSTRAINT hr_access_values CHECK (
 category IN ('employment','identity','bank','documents','payroll') AND version > 0 AND user_id <> updated_by_user_id AND
 reason_code IN ('OWNER_APPROVED_SCOPE','SCOPE_CORRECTION','ACCESS_REVOKED'));
ALTER TABLE "hr_pay_profiles" ADD CONSTRAINT hr_pay_profile_facts CHECK ("version" > 0 AND "state" IN ('SUBMITTED','APPROVED','ACKNOWLEDGED','REJECTED')
  AND (("state" = 'SUBMITTED') <= ("approved_by_user_id" IS NULL)) AND ("state" NOT IN ('APPROVED','ACKNOWLEDGED') OR "approved_by_user_id" IS NOT NULL)
  AND (("state" = 'ACKNOWLEDGED') = ("acknowledged_by_user_id" IS NOT NULL)) AND (("state" = 'REJECTED') = ("close_reason" IS NOT NULL))
  AND "approved_by_user_id" IS DISTINCT FROM "maker_user_id");
ALTER TABLE "hr_payroll_settings" ADD CONSTRAINT hr_payroll_setting_facts CHECK ("version" > 0 AND "state" IN ('SUBMITTED','APPROVED','REJECTED') AND btrim("accountant_reference") <> ''
  AND (("state" = 'APPROVED') = ("approved_by_user_id" IS NOT NULL)) AND (("state" = 'REJECTED') = ("close_reason" IS NOT NULL)) AND "approved_by_user_id" IS DISTINCT FROM "maker_user_id");
ALTER TABLE "hr_payroll_runs" ADD CONSTRAINT hr_payroll_run_facts CHECK ("state" IN ('DRAFT','REVIEWED','APPROVED','PAID') AND EXTRACT(DAY FROM "period_start") IN (1,16)
  AND "period_end" = CASE EXTRACT(DAY FROM "period_start") WHEN 1 THEN "period_start" + 14 ELSE (date_trunc('month',"period_start") + interval '1 month - 1 day')::date END
  AND "pay_date" = CASE EXTRACT(DAY FROM "period_start") WHEN 1 THEN "period_start" + 19 ELSE (date_trunc('month',"period_start") + interval '1 month 4 days')::date END);

CREATE FUNCTION public.hr_payroll_history_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN RAISE EXCEPTION 'PAYROLL_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END $fn$;
DO $guards$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['hr_payroll_lines','hr_payroll_payments','hr_payroll_events'] LOOP
    EXECUTE format('CREATE TRIGGER hr_payroll_immutable BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_history_guard()',t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hr_pay_profiles','hr_payroll_settings','hr_payroll_runs'] LOOP
    EXECUTE format('CREATE TRIGGER hr_payroll_no_delete BEFORE DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_history_guard()',t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['hr_pay_profiles','hr_payroll_settings','hr_payroll_runs','hr_payroll_lines','hr_payroll_payments','hr_payroll_events'] LOOP
    EXECUTE format('CREATE TRIGGER hr_payroll_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.hr_payroll_history_guard()',t);
  END LOOP;
END $guards$;

-- Approved rates and settings never change; a new version replaces them from its own date.
CREATE FUNCTION public.hr_payroll_config_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE o jsonb:=to_jsonb(OLD)-ARRAY['state','approved_by_user_id','acknowledged_by_user_id','close_reason','updated_at']; n jsonb:=to_jsonb(NEW)-ARRAY['state','approved_by_user_id','acknowledged_by_user_id','close_reason','updated_at'];
BEGIN
  IF o<>n OR NOT ((OLD.state='SUBMITTED' AND NEW.state IN ('APPROVED','REJECTED')) OR (TG_TABLE_NAME='hr_pay_profiles' AND OLD.state='APPROVED' AND NEW.state IN ('ACKNOWLEDGED','REJECTED') AND NEW.approved_by_user_id=OLD.approved_by_user_id))
  THEN RAISE EXCEPTION 'PAYROLL_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER hr_pay_profile_guard BEFORE UPDATE ON public.hr_pay_profiles FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_config_guard();
CREATE TRIGGER hr_payroll_setting_guard BEFORE UPDATE ON public.hr_payroll_settings FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_config_guard();

CREATE FUNCTION public.hr_payroll_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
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
CREATE TRIGGER hr_payroll_run_guard BEFORE INSERT OR UPDATE ON public.hr_payroll_runs FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_run_guard();

-- Lines are added only to a draft, payments only to an approved payroll.
CREATE FUNCTION public.hr_payroll_child_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE r record;
BEGIN
  SELECT * INTO r FROM public.hr_payroll_runs x WHERE x.id=NEW.run_id FOR UPDATE;
  IF r.state IS DISTINCT FROM (CASE TG_TABLE_NAME WHEN 'hr_payroll_lines' THEN 'DRAFT' ELSE 'APPROVED' END) OR NEW.run_version<>r.version+1
  THEN RAISE EXCEPTION 'PAYROLL_LOCKED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER hr_payroll_line_guard BEFORE INSERT ON public.hr_payroll_lines FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_child_guard();
CREATE TRIGGER hr_payroll_payment_guard BEFORE INSERT ON public.hr_payroll_payments FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_child_guard();

-- Each version has one event. Someone who prepared the payroll approves it only
-- under a recorded substitution, and approval covers exactly the reviewed lines.
CREATE FUNCTION public.hr_payroll_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE e record; reviewed jsonb; latest jsonb;
BEGIN
  IF TG_TABLE_NAME<>'hr_payroll_runs' THEN
    IF NOT EXISTS(SELECT 1 FROM public.hr_payroll_events x WHERE x.run_id=NEW.run_id AND x.version=NEW.run_version) THEN RAISE EXCEPTION 'PAYROLL_INCOMPLETE' USING ERRCODE='23514'; END IF;
    RETURN NULL;
  END IF;
  SELECT * INTO e FROM public.hr_payroll_events x WHERE x.run_id=NEW.id AND x.version=NEW.version AND x.state=NEW.state;
  IF NOT FOUND THEN RAISE EXCEPTION 'PAYROLL_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF e.action NOT IN ('REVIEW','APPROVE') THEN RETURN NULL; END IF;
  SELECT x.line_ids INTO reviewed FROM public.hr_payroll_events x WHERE x.run_id=NEW.id AND x.action='REVIEW' AND x.version<=NEW.version ORDER BY x.version DESC LIMIT 1;
  SELECT COALESCE(jsonb_agg(l.id::text ORDER BY l.id::text),'[]'::jsonb) INTO latest FROM (SELECT DISTINCT ON (x.employee_id) x.id FROM public.hr_payroll_lines x WHERE x.run_id=NEW.id ORDER BY x.employee_id,x.version DESC) l;
  IF reviewed IS DISTINCT FROM latest OR latest='[]'::jsonb THEN RAISE EXCEPTION 'PAYROLL_INCOMPLETE' USING ERRCODE='23514'; END IF;
  IF e.action='APPROVE' AND (e.substitute_from IS NULL OR e.substitute_through IS NULL OR e.note IS NULL) AND EXISTS(SELECT 1 FROM public.hr_payroll_events x
    WHERE x.run_id=NEW.id AND x.actor_user_id=e.actor_user_id AND x.action IN ('START','SAVE','REVIEW'))
  THEN RAISE EXCEPTION 'PAYROLL_SELF_APPROVAL' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER hr_payroll_commit_guard AFTER INSERT OR UPDATE ON public.hr_payroll_runs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_commit_guard();
CREATE CONSTRAINT TRIGGER hr_payroll_commit_guard AFTER INSERT ON public.hr_payroll_lines DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_commit_guard();
CREATE CONSTRAINT TRIGGER hr_payroll_commit_guard AFTER INSERT ON public.hr_payroll_payments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.hr_payroll_commit_guard();

-- Permission definitions only. No role or person receives them here.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'hr.payroll.view','HR','View individual pay and payroll of assigned Companies'),
  (gen_random_uuid(),'hr.payroll.prepare','HR','Record pay rates and settings, and prepare a payroll'),
  (gen_random_uuid(),'hr.payroll.rates','HR','Approve pay rates and allowances recorded by someone else'),
  (gen_random_uuid(),'hr.payroll.approve','HR','Acknowledge rates, approve settings and payroll, and record salary transfers'),
  (gen_random_uuid(),'hr.payroll.transfer','HR','Prepare the salary transfer list of an approved payroll')
ON CONFLICT ("permission_code") DO NOTHING;
