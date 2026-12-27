-- CreateTable
CREATE TABLE "emergency_incidents" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "incident_type" VARCHAR(20) NOT NULL,
    "description" TEXT NOT NULL,
    "limit_amount" DECIMAL(18,2) NOT NULL,
    "authorised_by_user_id" UUID NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'OPEN',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "emergency_incidents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "emergency_spends" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "incident_id" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "spent_on" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "proof_checksum" VARCHAR(64) NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'RECORDED',
    "recorded_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "emergency_spends_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "emergency_events" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "incident_id" UUID NOT NULL,
    "spend_id" UUID,
    "spend_state" VARCHAR(20),
    "version" INTEGER NOT NULL,
    "actor_user_id" UUID NOT NULL,
    "request_key" UUID NOT NULL,
    "body_digest" VARCHAR(64) NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "state" VARCHAR(20) NOT NULL,
    "note" TEXT,
    "evidence" JSONB NOT NULL,
    "recorded_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "emergency_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "emergency_incidents_company_id_project_id_idx" ON "emergency_incidents"("company_id", "project_id");

-- CreateIndex
CREATE UNIQUE INDEX "emergency_incidents_company_id_id_key" ON "emergency_incidents"("company_id", "id");

-- CreateIndex
CREATE INDEX "emergency_spends_incident_id_idx" ON "emergency_spends"("incident_id");

-- CreateIndex
CREATE UNIQUE INDEX "emergency_events_company_id_actor_user_id_request_key_key" ON "emergency_events"("company_id", "actor_user_id", "request_key");

-- CreateIndex
CREATE UNIQUE INDEX "emergency_events_incident_id_version_key" ON "emergency_events"("incident_id", "version");

-- AddForeignKey
ALTER TABLE "emergency_incidents" ADD CONSTRAINT "emergency_incidents_company_id_project_id_fkey" FOREIGN KEY ("company_id", "project_id") REFERENCES "projects"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "emergency_incidents" ADD CONSTRAINT "emergency_incidents_company_id_authorised_by_user_id_fkey" FOREIGN KEY ("company_id", "authorised_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "emergency_spends" ADD CONSTRAINT "emergency_spends_company_id_incident_id_fkey" FOREIGN KEY ("company_id", "incident_id") REFERENCES "emergency_incidents"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "emergency_spends" ADD CONSTRAINT "emergency_spends_company_id_recorded_by_user_id_fkey" FOREIGN KEY ("company_id", "recorded_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "emergency_events" ADD CONSTRAINT "emergency_events_company_id_incident_id_fkey" FOREIGN KEY ("company_id", "incident_id") REFERENCES "emergency_incidents"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "emergency_events" ADD CONSTRAINT "emergency_events_company_id_actor_user_id_fkey" FOREIGN KEY ("company_id", "actor_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE "emergency_incidents"
  ADD CONSTRAINT "emergency_incidents_facts_check" CHECK ("incident_type" IN ('SAFETY','PROPERTY_PROTECTION','SITE_STOPPAGE') AND "limit_amount" > 0 AND btrim("description") <> '' AND "state" IN ('OPEN','CLOSED','WORK_CHECKED','FINANCE_CHECKED'));
ALTER TABLE "emergency_spends"
  ADD CONSTRAINT "emergency_spends_facts_check" CHECK ("amount" > 0 AND btrim("description") <> '' AND btrim("reason") <> '' AND "state" IN ('RECORDED','WITHDRAWN'));
CREATE UNIQUE INDEX "emergency_spends_live_proof_key" ON "emergency_spends"("company_id","proof_checksum") WHERE "state" = 'RECORDED';
-- Each action leaves one state, so a checked state can only come from its check.
ALTER TABLE "emergency_events"
  ADD CONSTRAINT "emergency_events_facts_check" CHECK (jsonb_typeof("evidence") = 'array' AND ("spend_id" IS NULL) = ("spend_state" IS NULL)
    AND (("action" IN ('AUTHORISE','RECORD','WITHDRAW','RETURN') AND "state" = 'OPEN') OR ("action" = 'CLOSE' AND "state" = 'CLOSED')
      OR ("action" = 'CHECK_WORK' AND "state" = 'WORK_CHECKED') OR ("action" = 'CHECK_FINANCE' AND "state" = 'FINANCE_CHECKED')));

CREATE FUNCTION public.emergency_incident_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'EMERGENCY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.state<>'OPEN' THEN RAISE EXCEPTION 'EMERGENCY_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  -- The limit and the facts of the incident never change.
  IF (to_jsonb(NEW)-ARRAY['state','version','updated_at']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','version','updated_at']) OR NEW.version<>OLD.version+1
    OR (OLD.state,NEW.state) NOT IN (('OPEN','OPEN'),('OPEN','CLOSED'),('CLOSED','OPEN'),('CLOSED','WORK_CHECKED'),('WORK_CHECKED','OPEN'),('WORK_CHECKED','FINANCE_CHECKED'))
  THEN RAISE EXCEPTION 'EMERGENCY_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER emergency_incident_guard BEFORE INSERT OR UPDATE OR DELETE ON public.emergency_incidents FOR EACH ROW EXECUTE FUNCTION public.emergency_incident_guard();

CREATE FUNCTION public.emergency_spend_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE incident record; counted numeric;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'EMERGENCY_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  -- The row lock makes two spends arriving together count each other.
  SELECT * INTO incident FROM public.emergency_incidents i WHERE i.id=NEW.incident_id AND i.company_id=NEW.company_id FOR UPDATE;
  IF incident.state IS DISTINCT FROM 'OPEN' THEN RAISE EXCEPTION 'EMERGENCY_SPEND_INVALID' USING ERRCODE='23514'; END IF;
  IF TG_OP='UPDATE' THEN
    IF (to_jsonb(NEW)-'state') IS DISTINCT FROM (to_jsonb(OLD)-'state') OR NOT (OLD.state='RECORDED' AND NEW.state='WITHDRAWN')
    THEN RAISE EXCEPTION 'EMERGENCY_SPEND_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  SELECT coalesce(sum(s.amount),0) INTO counted FROM public.emergency_spends s WHERE s.incident_id=NEW.incident_id AND s.state='RECORDED';
  IF NEW.state<>'RECORDED' OR NEW.recorded_by_user_id=incident.authorised_by_user_id OR counted+NEW.amount>incident.limit_amount
    OR NEW.spent_on<(incident.created_at AT TIME ZONE 'Asia/Bangkok')::date
  THEN RAISE EXCEPTION 'EMERGENCY_SPEND_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER emergency_spend_guard BEFORE INSERT OR UPDATE OR DELETE ON public.emergency_spends FOR EACH ROW EXECUTE FUNCTION public.emergency_spend_guard();

-- Nobody checks an incident they spent on, and the money check is a third person.
CREATE FUNCTION public.emergency_check_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE finance boolean;
BEGIN
  IF NEW.action NOT IN ('CHECK_WORK','CHECK_FINANCE','RETURN') THEN RETURN NEW; END IF;
  finance:=NEW.action='CHECK_FINANCE' OR (NEW.action='RETURN' AND EXISTS(SELECT 1 FROM public.emergency_events e WHERE e.incident_id=NEW.incident_id AND e.version=NEW.version-1 AND e.state='WORK_CHECKED'));
  IF EXISTS(SELECT 1 FROM public.emergency_spends s WHERE s.incident_id=NEW.incident_id AND s.recorded_by_user_id=NEW.actor_user_id)
    OR (finance AND (EXISTS(SELECT 1 FROM public.emergency_incidents i WHERE i.id=NEW.incident_id AND i.authorised_by_user_id=NEW.actor_user_id)
      OR NEW.actor_user_id=(SELECT e.actor_user_id FROM public.emergency_events e WHERE e.incident_id=NEW.incident_id AND e.action='CHECK_WORK' ORDER BY e.version DESC LIMIT 1)))
  THEN RAISE EXCEPTION 'EMERGENCY_SELF_REVIEW' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER emergency_check_guard BEFORE INSERT ON public.emergency_events FOR EACH ROW EXECUTE FUNCTION public.emergency_check_guard();

CREATE FUNCTION public.emergency_incident_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.emergency_events e WHERE e.incident_id=NEW.id AND e.version=NEW.version AND e.state=NEW.state)
  THEN RAISE EXCEPTION 'EMERGENCY_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER emergency_incident_commit_guard AFTER INSERT OR UPDATE ON public.emergency_incidents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.emergency_incident_commit_guard();
CREATE FUNCTION public.emergency_spend_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.emergency_events e WHERE e.spend_id=NEW.id AND e.spend_state=NEW.state)
  THEN RAISE EXCEPTION 'EMERGENCY_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
CREATE CONSTRAINT TRIGGER emergency_spend_commit_guard AFTER INSERT OR UPDATE ON public.emergency_spends DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.emergency_spend_commit_guard();

CREATE TRIGGER emergency_incident_no_truncate BEFORE TRUNCATE ON public.emergency_incidents FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER emergency_spend_no_truncate BEFORE TRUNCATE ON public.emergency_spends FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER emergency_event_immutable BEFORE UPDATE OR DELETE ON public.emergency_events FOR EACH ROW EXECUTE FUNCTION public.finance_claim_plan_history_guard();
CREATE TRIGGER emergency_event_no_truncate BEFORE TRUNCATE ON public.emergency_events FOR EACH STATEMENT EXECUTE FUNCTION public.finance_claim_plan_history_guard();

-- Permission definitions only. No role receives them here.
INSERT INTO "permissions" ("id","permission_code","module_code","description") VALUES
  (gen_random_uuid(),'finance.emergency.view','FINANCE','View emergency incidents and their spending'),
  (gen_random_uuid(),'finance.emergency.authorize','FINANCE','Set the spending limit for an emergency incident'),
  (gen_random_uuid(),'finance.emergency.spend','FINANCE','Record emergency spending inside a limit set by someone else'),
  (gen_random_uuid(),'finance.emergency.review_work','FINANCE','Check emergency work after the spending'),
  (gen_random_uuid(),'finance.emergency.review_finance','FINANCE','Check emergency money after the work check')
ON CONFLICT ("permission_code") DO NOTHING;
