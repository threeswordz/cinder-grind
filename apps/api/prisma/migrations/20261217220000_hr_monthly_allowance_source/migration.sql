-- DEC-049: forward-only, encrypted employee/month source and immutable approval
-- ancestry. No seeded employee data, payroll route, role grants or posting.
CREATE TABLE public.hr_payroll_allowance_sources (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  employment_revision_id uuid NOT NULL,
  approval_instance_id uuid NOT NULL,
  maker_user_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  earned_month date NOT NULL CHECK (extract(day from earned_month) = 1),
  scheduled_pay_date date NOT NULL CHECK (extract(day from scheduled_pay_date) = 5),
  effective_from date NOT NULL,
  effective_through date CHECK (effective_through IS NULL OR effective_through >= effective_from),
  ciphertext text NOT NULL CHECK (length(ciphertext) BETWEEN 1 AND 65536),
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT hr_allowance_company_fkey FOREIGN KEY(company_id) REFERENCES public.companies(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT hr_allowance_employee_fkey FOREIGN KEY(company_id,employee_id) REFERENCES public.employees(company_id,id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT hr_allowance_employment_fkey FOREIGN KEY(employment_revision_id) REFERENCES public.hr_employment_revisions(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT hr_allowance_approval_fkey FOREIGN KEY(approval_instance_id) REFERENCES public.approval_instances(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT hr_allowance_maker_fkey FOREIGN KEY(company_id,maker_user_id) REFERENCES public.users(company_id,id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX hr_allowance_approval_key ON public.hr_payroll_allowance_sources(approval_instance_id);
CREATE UNIQUE INDEX hr_allowance_month_version_key ON public.hr_payroll_allowance_sources(company_id,employee_id,earned_month,version);
CREATE INDEX hr_allowance_pay_date_idx ON public.hr_payroll_allowance_sources(company_id,employee_id,scheduled_pay_date);
REVOKE ALL ON TABLE public.hr_payroll_allowance_sources FROM PUBLIC;
CREATE FUNCTION public.hr_allowance_source_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
  -- Retain the approved entity's exact immutable content BEFORE a decision.
  IF NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.approval_workflows w ON w.id=a.approval_workflow_id
    WHERE a.id=NEW.approval_instance_id AND a.company_id=NEW.company_id AND a.entity_id=NEW.id
    AND a.entity_type='HR_PAYROLL_ALLOWANCE_SOURCE' AND a.approval_state='SUBMITTED' AND a.completed_at IS NULL
    AND w.company_id=NEW.company_id AND w.entity_type=a.entity_type AND w.is_active)
  OR NOT EXISTS(SELECT 1 FROM public.hr_employment_revisions r JOIN public.hr_employments h ON h.id=r.employment_id
    WHERE r.id=NEW.employment_revision_id AND r.company_id=NEW.company_id AND h.company_id=NEW.company_id
    AND h.employee_id=NEW.employee_id AND h.current_version=r.version)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='HR_ALLOWANCE_SOURCE_ANCESTRY_HOLD'; END IF;
  RETURN NEW;
END;
$guard$;
CREATE TRIGGER hr_allowance_source_insert BEFORE INSERT ON public.hr_payroll_allowance_sources
FOR EACH ROW EXECUTE FUNCTION public.hr_allowance_source_insert_guard();
CREATE FUNCTION public.hr_allowance_source_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $guard$
BEGIN
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='HR_ALLOWANCE_SOURCE_IMMUTABLE';
END;
$guard$;
CREATE TRIGGER hr_allowance_source_immutable BEFORE UPDATE OR DELETE ON public.hr_payroll_allowance_sources
FOR EACH ROW EXECUTE FUNCTION public.hr_allowance_source_immutable();
CREATE TRIGGER hr_allowance_source_no_truncate BEFORE TRUNCATE ON public.hr_payroll_allowance_sources
FOR EACH STATEMENT EXECUTE FUNCTION public.hr_allowance_source_immutable();
REVOKE ALL ON FUNCTION public.hr_allowance_source_insert_guard(),public.hr_allowance_source_immutable() FROM PUBLIC;
