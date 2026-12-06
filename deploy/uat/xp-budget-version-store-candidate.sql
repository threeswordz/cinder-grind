-- HELD XP budget writer version-store candidate. NOT a Prisma migration.
-- Only for an explicitly owned disposable fixture; never retained/production.
-- Invoke via psql -X -v ON_ERROR_STOP=1 -v fixture_identity=<owned 32 lowercase hex token>.
-- The disposable database must be named erp_xp_budget_<token> and have the
-- independently set database fixture marker xp_budget_fixture.identity.
-- No grants, budget policy, writer admission, or durable effects.
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT set_config('xp_budget_fixture.expected_identity', :'fixture_identity', true);
DO $guard$
DECLARE token text:=current_setting('xp_budget_fixture.expected_identity',true);
BEGIN
 IF token IS NULL OR token !~ '^[a-f0-9]{32}$'
 OR current_database() <> 'erp_xp_budget_'||token
 OR current_setting('xp_budget_fixture.identity',true) IS DISTINCT FROM token
 OR current_setting('server_version_num')::integer <> 170011
 THEN RAISE EXCEPTION 'XP_BUDGET_FIXTURE_IDENTITY_HOLD'; END IF;
END;
$guard$;

-- Same stable-row provisioning pattern as Company authority epoch; not
-- lazy initialization from a caller-controlled Project identifier.
LOCK TABLE public.projects IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE public.xp_project_budget_versions (
 company_id uuid NOT NULL,
 project_id uuid NOT NULL,
 version bigint NOT NULL DEFAULT 0 CHECK (version>=0),
 PRIMARY KEY (company_id,project_id),
 FOREIGN KEY(company_id,project_id) REFERENCES public.projects(company_id,id)
   ON DELETE RESTRICT ON UPDATE RESTRICT
);
INSERT INTO public.xp_project_budget_versions(company_id,project_id)
SELECT company_id,id FROM public.projects;

CREATE FUNCTION public.xp_project_budget_version_provision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
BEGIN
 INSERT INTO public.xp_project_budget_versions(company_id,project_id)
 VALUES(NEW.company_id,NEW.id);
 RETURN NEW;
END;
$xp$;
CREATE TRIGGER xp_project_budget_version_provision
AFTER INSERT ON public.projects FOR EACH ROW
EXECUTE FUNCTION public.xp_project_budget_version_provision();

CREATE FUNCTION public.xp_project_budget_version_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_VERSION_IMMUTABLE';
 ELSIF TG_OP='INSERT' THEN
   IF NEW.version<>0 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_VERSION_INITIAL_INVALID'; END IF;
 ELSIF NEW.company_id IS DISTINCT FROM OLD.company_id
   OR NEW.project_id IS DISTINCT FROM OLD.project_id
   OR OLD.version=9223372036854775807
   OR NEW.version<>OLD.version+1 THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_VERSION_ADVANCE_INVALID';
 END IF;
 RETURN NEW;
END;
$xp$;
CREATE TRIGGER xp_project_budget_version_guard
BEFORE INSERT OR UPDATE OR DELETE ON public.xp_project_budget_versions
FOR EACH ROW EXECUTE FUNCTION public.xp_project_budget_version_guard();
CREATE TRIGGER xp_project_budget_version_no_truncate
BEFORE TRUNCATE ON public.xp_project_budget_versions
FOR EACH STATEMENT EXECUTE FUNCTION public.xp_project_budget_version_guard();

-- Internal primitives only; authorization, first Company authority fence,
-- full sorted Project lock union, all-writer participation and direct SQL
-- denial still require independent integration/native review.
CREATE FUNCTION public.xp_project_budget_version_read(cid uuid,pid uuid)
RETURNS TABLE("companyId" uuid,"projectId" uuid,version bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
BEGIN
 IF current_setting('transaction_isolation')<>'serializable' THEN
   RAISE EXCEPTION USING ERRCODE='25001',MESSAGE='XP_BUDGET_SERIALIZABLE_REQUIRED';
 END IF;
 RETURN QUERY SELECT v.company_id,v.project_id,v.version
 FROM public.xp_project_budget_versions v
 WHERE v.company_id=cid AND v.project_id=pid;
END;
$xp$;
CREATE FUNCTION public.xp_project_budget_version_advance(cid uuid,pid uuid,expected bigint)
RETURNS TABLE("companyId" uuid,"projectId" uuid,version bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
BEGIN
 IF current_setting('transaction_isolation')<>'serializable' THEN
   RAISE EXCEPTION USING ERRCODE='25001',MESSAGE='XP_BUDGET_SERIALIZABLE_REQUIRED';
 END IF;
 IF expected IS NULL OR expected<0 OR expected>=9223372036854775807 THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_BUDGET_VERSION_EXPECTATION_INVALID';
 END IF;
 RETURN QUERY UPDATE public.xp_project_budget_versions v
 SET version=v.version+1
 WHERE v.company_id=cid AND v.project_id=pid AND v.version=expected
 RETURNING v.company_id,v.project_id,v.version;
END;
$xp$;

REVOKE ALL ON TABLE public.xp_project_budget_versions FROM PUBLIC;
REVOKE ALL ON FUNCTION public.xp_project_budget_version_provision(),
 public.xp_project_budget_version_guard(),
 public.xp_project_budget_version_read(uuid,uuid),
 public.xp_project_budget_version_advance(uuid,uuid,bigint) FROM PUBLIC;

-- Owner-role smoke only. A missing synthetic Project fails closed.
-- Actual restricted role, SSI concurrent transactions and all-writer
-- bypass tests require a separate owned native fixture.
DO $smoke$
DECLARE c uuid; p uuid; v bigint; n bigint; got bigint;
BEGIN
 SELECT company_id,id INTO c,p FROM public.projects ORDER BY company_id,id LIMIT 1;
 IF p IS NULL THEN RAISE EXCEPTION 'XP_BUDGET_FIXTURE_PROJECT_REQUIRED'; END IF;
 SELECT count(*),min(r.version) INTO n,v FROM public.xp_project_budget_version_read(c,p) r;
 IF n<>1 OR v<>0 THEN RAISE EXCEPTION 'XP_BUDGET_INITIAL_READ_FAILED'; END IF;
 SELECT count(*),min(r.version) INTO n,got FROM public.xp_project_budget_version_advance(c,p,v) r;
 IF n<>1 OR got<>1 THEN RAISE EXCEPTION 'XP_BUDGET_CAS_FAILED'; END IF;
 SELECT count(*) INTO n FROM public.xp_project_budget_version_advance(c,p,v);
 IF n<>0 THEN RAISE EXCEPTION 'XP_BUDGET_STALE_CAS_ACCEPTED'; END IF;
 SELECT count(*),min(r.version) INTO n,got FROM public.xp_project_budget_version_read(c,p) r;
 IF n<>1 OR got<>1 THEN RAISE EXCEPTION 'XP_BUDGET_READBACK_FAILED'; END IF;
END;
$smoke$;
ROLLBACK;
