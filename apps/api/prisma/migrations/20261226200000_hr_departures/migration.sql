-- CreateTable
CREATE TABLE "hr_departures" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "state" VARCHAR(10) NOT NULL DEFAULT 'OPEN',
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "maker_user_id" UUID NOT NULL,
    "access_by_user_id" UUID,
    "access_at" TIMESTAMPTZ(6),
    "summary" JSONB,
    "summary_by_user_id" UUID,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(6),
    "note" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_departures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hr_departure_checks" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "departure_id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "detail" VARCHAR(300) NOT NULL,
    "checker_user_id" UUID NOT NULL,
    "state" VARCHAR(10) NOT NULL DEFAULT 'OPEN',
    "note" VARCHAR(500),
    "checked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_departure_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hr_departures_employee_id_state_idx" ON "hr_departures"("employee_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "hr_departures_company_id_id_key" ON "hr_departures"("company_id", "id");

-- CreateIndex
CREATE INDEX "hr_departure_checks_checker_user_id_state_idx" ON "hr_departure_checks"("checker_user_id", "state");

-- AddForeignKey
ALTER TABLE "hr_departures" ADD CONSTRAINT "hr_departures_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_departures" ADD CONSTRAINT "hr_departures_company_id_employee_id_fkey" FOREIGN KEY ("company_id", "employee_id") REFERENCES "employees"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_departures" ADD CONSTRAINT "hr_departures_maker_user_id_fkey" FOREIGN KEY ("maker_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_departures" ADD CONSTRAINT "hr_departures_access_by_user_id_fkey" FOREIGN KEY ("access_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_departures" ADD CONSTRAINT "hr_departures_summary_by_user_id_fkey" FOREIGN KEY ("summary_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_departures" ADD CONSTRAINT "hr_departures_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_departure_checks" ADD CONSTRAINT "hr_departure_checks_company_id_departure_id_fkey" FOREIGN KEY ("company_id", "departure_id") REFERENCES "hr_departures"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_departure_checks" ADD CONSTRAINT "hr_departure_checks_company_id_checker_user_id_fkey" FOREIGN KEY ("company_id", "checker_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE "hr_departures" ADD CONSTRAINT "hr_departures_facts_check" CHECK ("version">0 AND "state" IN ('OPEN','SENT','APPROVED','CANCELLED') AND btrim("reason")<>''
  AND ("access_by_user_id" IS NULL)=("access_at" IS NULL) AND "access_by_user_id" IS DISTINCT FROM "maker_user_id"
  AND ("state" NOT IN ('SENT','APPROVED') OR ("summary" IS NOT NULL AND "summary_by_user_id" IS NOT NULL))
  AND ("state"<>'APPROVED' OR ("decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL AND "decided_by_user_id" IS DISTINCT FROM "summary_by_user_id" AND "decided_by_user_id" IS DISTINCT FROM "maker_user_id"))
  AND ("state"<>'CANCELLED' OR ("decided_by_user_id" IS NOT NULL AND btrim(coalesce("note",''))<>'')));
ALTER TABLE "hr_departure_checks" ADD CONSTRAINT "hr_departure_checks_facts_check" CHECK ("kind" IN ('ASSET','HANDOVER','DOCUMENT') AND "state" IN ('OPEN','PROBLEM','CONFIRMED','REMOVED') AND btrim("detail")<>''
  AND ("state"='OPEN')=("checked_at" IS NULL) AND ("state" NOT IN ('PROBLEM','REMOVED') OR btrim(coalesce("note",''))<>''));
CREATE UNIQUE INDEX "hr_departures_live_key" ON "hr_departures"("company_id","employee_id") WHERE "state"<>'CANCELLED';

CREATE FUNCTION public.hr_departure_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE changed text[]:=ARRAY['state','version','access_by_user_id','access_at','summary','summary_by_user_id','decided_by_user_id','decided_at','note'];
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'HR_DEPARTURE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.state<>'OPEN' OR NEW.version<>1 OR NEW.access_at IS NOT NULL OR NEW.summary IS NOT NULL THEN RAISE EXCEPTION 'HR_DEPARTURE_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.version<>OLD.version+1 OR (to_jsonb(NEW)-changed) IS DISTINCT FROM (to_jsonb(OLD)-changed) OR OLD.state='CANCELLED'
  OR NOT (NEW.state=OLD.state OR (OLD.state='OPEN' AND NEW.state IN ('SENT','CANCELLED')) OR (OLD.state='SENT' AND NEW.state IN ('OPEN','APPROVED','CANCELLED')))
  OR (OLD.access_at IS NOT NULL AND (NEW.access_at IS DISTINCT FROM OLD.access_at OR NEW.access_by_user_id IS DISTINCT FROM OLD.access_by_user_id))
  OR (OLD.state='APPROVED' AND (NEW.summary,NEW.summary_by_user_id,NEW.decided_by_user_id,NEW.decided_at,NEW.note) IS DISTINCT FROM (OLD.summary,OLD.summary_by_user_id,OLD.decided_by_user_id,OLD.decided_at,OLD.note))
 THEN RAISE EXCEPTION 'HR_DEPARTURE_INVALID' USING ERRCODE='23514'; END IF;
 IF NEW.state IN ('SENT','APPROVED') AND NEW.state<>OLD.state AND EXISTS (SELECT 1 FROM public.hr_departure_checks c WHERE c.departure_id=NEW.id AND c.state='OPEN')
 THEN RAISE EXCEPTION 'HR_DEPARTURE_UNCHECKED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER hr_departure_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_departures FOR EACH ROW EXECUTE FUNCTION public.hr_departure_guard();
CREATE TRIGGER hr_departure_no_truncate BEFORE TRUNCATE ON public.hr_departures FOR EACH STATEMENT EXECUTE FUNCTION public.hr_departure_guard();

CREATE FUNCTION public.hr_departure_check_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE changed text[]:=ARRAY['state','note','checked_at']; parent text; leaver uuid;
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'HR_DEPARTURE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 SELECT d.state,d.employee_id INTO parent,leaver FROM public.hr_departures d WHERE d.id=NEW.departure_id FOR UPDATE;
 IF parent IS DISTINCT FROM 'OPEN' OR (TG_OP='INSERT' AND NEW.state<>'OPEN')
  OR EXISTS (SELECT 1 FROM public.users u WHERE u.id=NEW.checker_user_id AND u.employee_id=leaver)
  OR (TG_OP='UPDATE' AND ((to_jsonb(NEW)-changed) IS DISTINCT FROM (to_jsonb(OLD)-changed) OR OLD.state IN ('CONFIRMED','REMOVED') OR NEW.state='OPEN'))
 THEN RAISE EXCEPTION 'HR_DEPARTURE_CHECK_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER hr_departure_check_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_departure_checks FOR EACH ROW EXECUTE FUNCTION public.hr_departure_check_guard();
CREATE TRIGGER hr_departure_check_no_truncate BEFORE TRUNCATE ON public.hr_departure_checks FOR EACH STATEMENT EXECUTE FUNCTION public.hr_departure_check_guard();

-- Once closure is confirmed no session of that person can outlast the cutoff, whoever creates or extends it.
-- Every request already checks the session's own expiry, so access stops at that minute without a scheduled job.
CREATE FUNCTION public.hr_departure_session_cap() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE cutoff timestamptz;
BEGIN
 SELECT min(d.ends_at) INTO cutoff FROM public.hr_departures d JOIN public.users u ON u.employee_id=d.employee_id AND u.company_id=d.company_id
  WHERE u.id=NEW.user_id AND d.access_at IS NOT NULL AND d.state<>'CANCELLED';
 IF cutoff IS NOT NULL AND NEW.expires_at>cutoff THEN NEW.expires_at:=cutoff; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER hr_departure_session_cap BEFORE INSERT OR UPDATE ON public.user_sessions FOR EACH ROW EXECUTE FUNCTION public.hr_departure_session_cap();

INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'hr.departure.access','HR','Confirm when a leaving employee''s ERP access ends'),
  (gen_random_uuid(),'hr.departure.approve','HR','Approve the final summary of a leaving employee')
ON CONFLICT ("permission_code") DO NOTHING;
