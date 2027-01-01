-- CreateTable
CREATE TABLE "hr_deadlines" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "due_on" DATE NOT NULL,
    "detail" VARCHAR(200) NOT NULL,
    "state" VARCHAR(10) NOT NULL DEFAULT 'OPEN',
    "maker_user_id" UUID NOT NULL,
    "closed_by_user_id" UUID,
    "closed_at" TIMESTAMPTZ(6),
    "outcome" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_deadlines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hr_deadlines_company_id_state_due_on_idx" ON "hr_deadlines"("company_id", "state", "due_on");

-- AddForeignKey
ALTER TABLE "hr_deadlines" ADD CONSTRAINT "hr_deadlines_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_deadlines" ADD CONSTRAINT "hr_deadlines_company_id_employee_id_fkey" FOREIGN KEY ("company_id", "employee_id") REFERENCES "employees"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_deadlines" ADD CONSTRAINT "hr_deadlines_maker_user_id_fkey" FOREIGN KEY ("maker_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_deadlines" ADD CONSTRAINT "hr_deadlines_closed_by_user_id_fkey" FOREIGN KEY ("closed_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE "hr_deadlines" ADD CONSTRAINT "hr_deadlines_facts_check" CHECK ("kind" IN ('PROBATION','CONTRACT','DOCUMENT','INSURANCE') AND "state" IN ('OPEN','DONE','CANCELLED') AND btrim("detail")<>''
  AND ("state"='OPEN')=("closed_by_user_id" IS NULL) AND ("state"='OPEN')=("closed_at" IS NULL) AND ("state"='OPEN')=("outcome" IS NULL) AND ("outcome" IS NULL OR btrim("outcome")<>''));
CREATE UNIQUE INDEX "hr_deadlines_open_key" ON "hr_deadlines"("company_id","employee_id","kind","due_on","detail") WHERE "state"='OPEN';

-- A recorded date is never edited: it is closed with its outcome, and a renewal is a new date.
CREATE FUNCTION public.hr_deadline_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE changed text[]:=ARRAY['state','closed_by_user_id','closed_at','outcome'];
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'HR_DEADLINE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF (TG_OP='INSERT' AND NEW.state<>'OPEN') OR (TG_OP='UPDATE' AND (OLD.state<>'OPEN' OR NEW.state='OPEN' OR (to_jsonb(NEW)-changed) IS DISTINCT FROM (to_jsonb(OLD)-changed)))
 THEN RAISE EXCEPTION 'HR_DEADLINE_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER hr_deadline_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_deadlines FOR EACH ROW EXECUTE FUNCTION public.hr_deadline_guard();
CREATE TRIGGER hr_deadline_no_truncate BEFORE TRUNCATE ON public.hr_deadlines FOR EACH STATEMENT EXECUTE FUNCTION public.hr_deadline_guard();
