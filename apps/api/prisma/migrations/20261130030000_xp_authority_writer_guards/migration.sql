-- XP-D01 restricted runtime writer fence. Do not deploy standalone:
-- requires separate non-owner runtime login, offline maintenance discipline,
-- all caller coverage, restore privilege reconstruction and native proof.
BEGIN;
ALTER TABLE public.xp_company_authority_epoch ADD COLUMN last_writer_tx text;

CREATE OR REPLACE FUNCTION public.xp_authority_epoch_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
  IF TG_OP IN ('DELETE','TRUNCATE') THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch cannot be removed';
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.epoch<>0 OR NEW.last_writer_tx IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch must start at zero';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.company_id IS DISTINCT FROM OLD.company_id OR NEW.epoch<>OLD.epoch+1
      OR NEW.last_writer_tx IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch advance invalid';
  END IF;
  RETURN NEW;
END;
$xp$;
CREATE OR REPLACE FUNCTION public.xp_authority_epoch_advance(cid uuid) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE n bigint;
BEGIN
  IF current_setting('transaction_isolation')<>'serializable' THEN
    RAISE EXCEPTION USING ERRCODE='25001', MESSAGE='XP authority writer requires serializable';
  END IF;
  UPDATE public.xp_company_authority_epoch
    SET epoch=epoch+1,last_writer_tx=pg_current_xact_id()::text
    WHERE company_id=cid RETURNING epoch INTO n;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch missing';
  END IF;
  RETURN n;
END;
$xp$;

-- Persisted, owner-controlled transaction identity, never an application GUC.
-- It is evidence of an epoch advance in this transaction, not proof of user
-- permission, first-statement order or a valid security event.
CREATE FUNCTION public.xp_require_writer_fence(cid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE writer_tx text;
BEGIN
  IF cid IS NULL OR current_setting('transaction_isolation')<>'serializable' THEN
    RAISE EXCEPTION USING ERRCODE='25001', MESSAGE='XP authority writer requires serializable and Company';
  END IF;
  BEGIN
    SELECT last_writer_tx INTO writer_tx FROM public.xp_company_authority_epoch
      WHERE company_id=cid FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='XP retry from Company authority fence';
  END;
  IF NOT FOUND OR writer_tx IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='XP Company writer fence not advanced';
  END IF;
END;
$xp$;

CREATE FUNCTION public.xp_authority_row_company(tab text, row_data jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE cid uuid; related uuid;
BEGIN
  CASE tab
    WHEN 'companies' THEN cid := (row_data->>'id')::uuid;
    WHEN 'user_sessions' THEN
      SELECT company_id INTO cid FROM public.users WHERE id=(row_data->>'user_id')::uuid;
    WHEN 'role_permissions' THEN
      SELECT company_id INTO cid FROM public.roles WHERE id=(row_data->>'role_id')::uuid;
    WHEN 'project_members' THEN
      SELECT company_id INTO cid FROM public.projects WHERE id=(row_data->>'project_id')::uuid;
      SELECT company_id INTO related FROM public.employees WHERE id=(row_data->>'employee_id')::uuid;
      IF related IS DISTINCT FROM cid THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP authority Company mismatch'; END IF;
    WHEN 'approval_steps' THEN
      SELECT company_id INTO cid FROM public.approval_workflows WHERE id=(row_data->>'approval_workflow_id')::uuid;
    WHEN 'approval_step_roles' THEN
      SELECT w.company_id INTO cid FROM public.approval_steps s JOIN public.approval_workflows w
        ON w.id=s.approval_workflow_id WHERE s.id=(row_data->>'approval_step_id')::uuid;
      SELECT company_id INTO related FROM public.roles WHERE id=(row_data->>'role_id')::uuid;
      IF related IS DISTINCT FROM cid THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP authority Company mismatch'; END IF;
    WHEN 'user_roles' THEN
      cid := (row_data->>'company_id')::uuid;
      SELECT company_id INTO related FROM public.users WHERE id=(row_data->>'user_id')::uuid;
      IF related IS DISTINCT FROM cid THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP authority Company mismatch'; END IF;
      SELECT company_id INTO related FROM public.roles WHERE id=(row_data->>'role_id')::uuid;
      IF related IS DISTINCT FROM cid THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP authority Company mismatch'; END IF;
    WHEN 'users' THEN
      cid := (row_data->>'company_id')::uuid;
      IF row_data->>'employee_id' IS NOT NULL THEN
        SELECT company_id INTO related FROM public.employees WHERE id=(row_data->>'employee_id')::uuid;
        IF related IS DISTINCT FROM cid THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP authority Company mismatch'; END IF;
      END IF;
    WHEN 'roles','employees','projects','approval_workflows' THEN
      cid := (row_data->>'company_id')::uuid;
    ELSE RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority table unmapped';
  END CASE;
  IF cid IS NULL THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority Company unresolved'; END IF;
  RETURN cid;
END;
$xp$;

CREATE FUNCTION public.xp_authority_runtime_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE prior uuid; next_company uuid; owner_oid oid;
BEGIN
  -- Explicit offline owner boundary. The application login MUST NOT be the
  -- owner, a superuser, or a member of an owning role. Admission must prove
  -- this and prohibit online maintenance using the owner connection.
  SELECT relowner INTO owner_oid FROM pg_class WHERE oid=TG_RELID;
  IF pg_has_role(session_user, owner_oid, 'MEMBER') THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    IF TG_OP='TRUNCATE' THEN RETURN NULL; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP='TRUNCATE' OR TG_TABLE_NAME='permissions' THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP global authority maintenance is offline only';
  END IF;
  IF TG_OP<>'INSERT' THEN prior := public.xp_authority_row_company(TG_TABLE_NAME,to_jsonb(OLD)); END IF;
  IF TG_OP<>'DELETE' THEN next_company := public.xp_authority_row_company(TG_TABLE_NAME,to_jsonb(NEW)); END IF;
  IF TG_OP='UPDATE' AND prior IS DISTINCT FROM next_company THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP authority Company binding immutable online';
  END IF;
  PERFORM public.xp_require_writer_fence(coalesce(prior,next_company));
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$xp$;

-- Explicit authority columns; routine last-login/last-seen and unrelated
-- descriptive edits need not be fenced by direct SQL. The existing service
-- wrappers still fence their complete mutation.
DO $xp$
DECLARE spec text[]; tab text; cols text;
BEGIN
  FOREACH spec SLICE 1 IN ARRAY ARRAY[
    ARRAY['companies','id,is_active'],
    ARRAY['users','id,company_id,employee_id,email,password_hash,is_active'],
    ARRAY['user_sessions','id,user_id,token_hash,csrf_token_hash,expires_at,revoked_at'],
    ARRAY['roles','id,company_id,role_code,is_active'],
    ARRAY['user_roles','id,company_id,user_id,role_id'],
    ARRAY['role_permissions','id,role_id,permission_id'],
    ARRAY['employees','id,company_id,is_active'],
    ARRAY['projects','id,company_id,is_active'],
    ARRAY['project_members','id,project_id,employee_id,project_role,start_date,end_date,is_active'],
    ARRAY['approval_workflows','id,company_id,entity_type,workflow_code,is_active'],
    ARRAY['approval_steps','id,approval_workflow_id,step_no,required_approvals'],
    ARRAY['approval_step_roles','id,approval_step_id,role_id'],
    ARRAY['permissions','id,permission_code,module_code']
  ] LOOP
    tab:=spec[1]; cols:=spec[2];
    -- All names are fixed literals above, not user input.
    EXECUTE format('CREATE TRIGGER xp_authority_runtime_guard BEFORE INSERT OR DELETE OR UPDATE OF %s ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_authority_runtime_guard()',cols,tab);
    EXECUTE format('CREATE TRIGGER xp_authority_runtime_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.xp_authority_runtime_guard()',tab);
  END LOOP;
END;
$xp$;
REVOKE ALL ON FUNCTION public.xp_require_writer_fence(uuid), public.xp_authority_row_company(text,jsonb), public.xp_authority_runtime_guard() FROM PUBLIC;
COMMIT;
