-- A returned summary is corrected and sent again, which replaces it on the departure. Keep every decided one.
CREATE TABLE "hr_departure_decisions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "company_id" UUID NOT NULL,
    "departure_id" UUID NOT NULL,
    "departure_version" INTEGER NOT NULL,
    "outcome" VARCHAR(10) NOT NULL,
    "summary" JSONB NOT NULL,
    "summary_by_user_id" UUID NOT NULL,
    "decided_by_user_id" UUID NOT NULL,
    "decided_at" TIMESTAMPTZ(6) NOT NULL,
    "note" VARCHAR(500),

    CONSTRAINT "hr_departure_decisions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "hr_departure_decisions_outcome_check" CHECK ("outcome" IN ('RETURNED','APPROVED','CANCELLED'))
);
CREATE UNIQUE INDEX "hr_departure_decisions_departure_id_departure_version_key" ON "hr_departure_decisions"("departure_id","departure_version");
ALTER TABLE "hr_departure_decisions" ADD CONSTRAINT "hr_departure_decisions_company_id_departure_id_fkey" FOREIGN KEY ("company_id","departure_id") REFERENCES "hr_departures"("company_id","id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "hr_departure_decisions" ADD CONSTRAINT "hr_departure_decisions_summary_by_user_id_fkey" FOREIGN KEY ("summary_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "hr_departure_decisions" ADD CONSTRAINT "hr_departure_decisions_decided_by_user_id_fkey" FOREIGN KEY ("decided_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- SECURITY DEFINER so the restricted application login never needs to write this history itself.
CREATE FUNCTION public.hr_departure_decision_record() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
 IF OLD.state='SENT' AND NEW.state IN ('OPEN','APPROVED','CANCELLED') THEN
  INSERT INTO public.hr_departure_decisions(company_id,departure_id,departure_version,outcome,summary,summary_by_user_id,decided_by_user_id,decided_at,note)
  VALUES (NEW.company_id,NEW.id,NEW.version,CASE NEW.state WHEN 'OPEN' THEN 'RETURNED' ELSE NEW.state END,OLD.summary,OLD.summary_by_user_id,NEW.decided_by_user_id,NEW.decided_at,NEW.note);
 END IF;
 RETURN NULL;
END $fn$;
CREATE TRIGGER hr_departure_decision_record AFTER UPDATE ON public.hr_departures FOR EACH ROW EXECUTE FUNCTION public.hr_departure_decision_record();

-- Only the recording trigger above adds rows; nothing changes or removes one.
CREATE FUNCTION public.hr_departure_decision_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
 IF TG_OP<>'INSERT' OR pg_trigger_depth()<2 THEN RAISE EXCEPTION 'HR_DEPARTURE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER hr_departure_decision_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_departure_decisions FOR EACH ROW EXECUTE FUNCTION public.hr_departure_decision_guard();
CREATE TRIGGER hr_departure_decision_no_truncate BEFORE TRUNCATE ON public.hr_departure_decisions FOR EACH STATEMENT EXECUTE FUNCTION public.hr_departure_decision_guard();
