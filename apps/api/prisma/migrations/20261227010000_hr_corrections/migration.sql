-- CreateTable
CREATE TABLE "hr_correction_requests" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "maker_user_id" UUID NOT NULL,
    "subject" VARCHAR(12) NOT NULL,
    "work_date" DATE,
    "detail" VARCHAR(500) NOT NULL,
    "state" VARCHAR(10) NOT NULL DEFAULT 'OPEN',
    "closed_by_user_id" UUID,
    "closed_at" TIMESTAMPTZ(6),
    "note" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hr_correction_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "hr_correction_requests_company_id_state_idx" ON "hr_correction_requests"("company_id", "state");

-- CreateIndex
CREATE INDEX "hr_correction_requests_employee_id_state_idx" ON "hr_correction_requests"("employee_id", "state");

-- AddForeignKey
ALTER TABLE "hr_correction_requests" ADD CONSTRAINT "hr_correction_requests_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_correction_requests" ADD CONSTRAINT "hr_correction_requests_company_id_employee_id_fkey" FOREIGN KEY ("company_id", "employee_id") REFERENCES "employees"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_correction_requests" ADD CONSTRAINT "hr_correction_requests_company_id_maker_user_id_fkey" FOREIGN KEY ("company_id", "maker_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "hr_correction_requests" ADD CONSTRAINT "hr_correction_requests_company_id_closed_by_user_id_fkey" FOREIGN KEY ("company_id", "closed_by_user_id") REFERENCES "users"("company_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


ALTER TABLE "hr_correction_requests" ADD CONSTRAINT "hr_correction_requests_facts_check" CHECK ("subject" IN ('ATTENDANCE','NAME','ADDRESS','PHONE','EMAIL','BANK','IDENTITY','FAMILY','OTHER')
  AND ("subject"='ATTENDANCE')=("work_date" IS NOT NULL) AND btrim("detail")<>'' AND "state" IN ('OPEN','DONE','DECLINED','CANCELLED')
  AND ("state"='OPEN')=("closed_at" IS NULL) AND ("state"='OPEN')=("closed_by_user_id" IS NULL)
  AND ("state"='CANCELLED')=("closed_by_user_id" IS NOT NULL AND "closed_by_user_id"="maker_user_id")
  AND ("state"<>'DECLINED' OR btrim(coalesce("note",''))<>''));

-- The person asks for their own record, and someone else answers once. Nothing is rewritten or removed.
CREATE FUNCTION public.hr_correction_request_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE changed text[]:=ARRAY['state','closed_by_user_id','closed_at','note'];
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN RAISE EXCEPTION 'HR_CORRECTION_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.state<>'OPEN' OR NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id=NEW.maker_user_id AND u.company_id=NEW.company_id AND u.employee_id=NEW.employee_id)
  THEN RAISE EXCEPTION 'HR_CORRECTION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.state<>'OPEN' OR NEW.state='OPEN' OR (to_jsonb(NEW)-changed) IS DISTINCT FROM (to_jsonb(OLD)-changed)
  OR (NEW.state<>'CANCELLED' AND EXISTS (SELECT 1 FROM public.users u WHERE u.id=NEW.closed_by_user_id AND u.employee_id=NEW.employee_id))
 THEN RAISE EXCEPTION 'HR_CORRECTION_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER hr_correction_request_guard BEFORE INSERT OR UPDATE OR DELETE ON public.hr_correction_requests FOR EACH ROW EXECUTE FUNCTION public.hr_correction_request_guard();
CREATE TRIGGER hr_correction_request_no_truncate BEFORE TRUNCATE ON public.hr_correction_requests FOR EACH STATEMENT EXECUTE FUNCTION public.hr_correction_request_guard();
