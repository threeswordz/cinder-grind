-- XP-D01 CHECK-01. Dormant until root-check binding, all security writers,
-- nonowner runtime privileges and restore proof have passed admission.
-- No legacy backfill; no session FK (session cleanup must not erase proof).
BEGIN;
CREATE TYPE public.xp_check_security_scope AS ENUM ('SESSION', 'USER');
CREATE TABLE public.xp_receiving_check_origins (
  check_id uuid PRIMARY KEY,
  revision_id uuid NOT NULL,
  company_id uuid NOT NULL,
  checker_user_id uuid NOT NULL,
  origin_session_id uuid NOT NULL,
  role_codes text[] NOT NULL,
  permission_codes text[] NOT NULL,
  project_ids uuid[] NOT NULL,
  issued_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  authority_epoch bigint NOT NULL,
  CONSTRAINT xp_receiving_check_origins_company_id_checker_user_id_fkey
    FOREIGN KEY (company_id,checker_user_id) REFERENCES public.users(company_id,id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_check_origin_nonnegative CHECK (authority_epoch >= 0),
  CONSTRAINT xp_check_origin_nonempty CHECK (
    cardinality(role_codes)>0 AND array_position(role_codes,NULL) IS NULL
    AND cardinality(permission_codes)>0 AND array_position(permission_codes,NULL) IS NULL
    AND cardinality(project_ids)>0 AND array_position(project_ids,NULL) IS NULL
  )
);
CREATE INDEX xp_check_origin_subject_idx
ON public.xp_receiving_check_origins(company_id,checker_user_id,origin_session_id);
CREATE TABLE public.xp_receiving_check_invalidations (
  check_id uuid PRIMARY KEY,
  security_event_id uuid NOT NULL,
  scope public.xp_check_security_scope NOT NULL,
  invalidated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  authority_epoch bigint NOT NULL,
  CONSTRAINT xp_receiving_check_invalidations_check_id_fkey
    FOREIGN KEY(check_id) REFERENCES public.xp_receiving_check_origins(check_id)
    ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_check_invalidation_nonnegative CHECK(authority_epoch>=0)
);

CREATE FUNCTION public.xp_check_proof_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
  RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP check proof is immutable';
END;
$xp$;
CREATE TRIGGER xp_check_origin_immutable BEFORE UPDATE OR DELETE
ON public.xp_receiving_check_origins FOR EACH ROW EXECUTE FUNCTION public.xp_check_proof_immutable();
CREATE TRIGGER xp_check_origin_no_truncate BEFORE TRUNCATE
ON public.xp_receiving_check_origins FOR EACH STATEMENT EXECUTE FUNCTION public.xp_check_proof_immutable();
CREATE TRIGGER xp_check_invalidation_immutable BEFORE UPDATE OR DELETE
ON public.xp_receiving_check_invalidations FOR EACH ROW EXECUTE FUNCTION public.xp_check_proof_immutable();
CREATE TRIGGER xp_check_invalidation_no_truncate BEFORE TRUNCATE
ON public.xp_receiving_check_invalidations FOR EACH STATEMENT EXECUTE FUNCTION public.xp_check_proof_immutable();

-- Restricted insertion primitive, not a business authorization entry point.
-- Caller must already hold Company shared fence as first SQL, validate
-- effective role/permission intersection, exact root revision/Project set
-- and independent maker/checker in SAME transaction. NOWAIT prevents late
-- blocking here but does NOT prove caller took its fence first.
CREATE FUNCTION public.xp_check_origin_record(
  cid uuid, uid uuid, sid uuid, check_key uuid, revision_key uuid,
  roles text[], permissions text[], projects uuid[]
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE n bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'serializable' THEN
    RAISE EXCEPTION USING ERRCODE='25001', MESSAGE='XP check proof requires serializable';
  END IF;
  BEGIN
    SELECT epoch INTO n FROM public.xp_company_authority_epoch WHERE company_id=cid FOR SHARE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='XP retry from Company authority fence';
  END;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_sessions s
    JOIN public.users u ON u.id=s.user_id
    JOIN public.companies c ON c.id=u.company_id
    JOIN public.employees e ON e.id=u.employee_id AND e.company_id=u.company_id
    WHERE s.id=sid AND u.id=uid AND u.company_id=cid AND u.is_active
      AND c.is_active AND e.is_active AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
  ) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP check origin not authorized';
  END IF;
  -- No fabricated scope or cross-Company Project IDs. Full current membership,
  -- action, configured checker and exact revision authorization are caller gates.
  IF EXISTS (
    SELECT 1 FROM unnest(projects) AS p(id)
    WHERE NOT EXISTS (SELECT 1 FROM public.projects pr WHERE pr.id=p.id AND pr.company_id=cid)
  ) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP check origin not authorized';
  END IF;
  INSERT INTO public.xp_receiving_check_origins(
    check_id,revision_id,company_id,checker_user_id,origin_session_id,
    role_codes,permission_codes,project_ids,authority_epoch
  ) VALUES (check_key,revision_key,cid,uid,sid,roles,permissions,projects,n);
END;
$xp$;

-- Security writers only: pass the exact affected user, and session if the
-- security event is session-specific. NULL sid means an explicitly classified
-- user-wide security revocation, never ordinary logout/expiry. Do not infer
-- scope from revoked_at. The authority mutation and its audit/event record
-- must be atomic with this call under an already advanced exclusive fence.
-- No join to current sessions: expired/logged-out/cleaned origins still match.
CREATE FUNCTION public.xp_check_security_invalidate(
  cid uuid, uid uuid, sid uuid, event_key uuid, event_scope public.xp_check_security_scope
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE n bigint; inserted bigint;
BEGIN
  IF current_setting('transaction_isolation') <> 'serializable' THEN
    RAISE EXCEPTION USING ERRCODE='25001', MESSAGE='XP security invalidation requires serializable';
  END IF;
  IF cid IS NULL OR uid IS NULL OR event_key IS NULL OR event_scope IS NULL OR
     (event_scope='SESSION' AND sid IS NULL) OR (event_scope='USER' AND sid IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='XP security invalidation scope missing or ambiguous';
  END IF;
  BEGIN
    SELECT epoch INTO n FROM public.xp_company_authority_epoch WHERE company_id=cid FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='XP retry from Company authority fence';
  END;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch missing';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=uid AND company_id=cid) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP security invalidation target not authorized';
  END IF;
  INSERT INTO public.xp_receiving_check_invalidations(check_id,security_event_id,scope,authority_epoch)
  SELECT o.check_id,event_key,event_scope,n
  FROM public.xp_receiving_check_origins o
  WHERE o.company_id=cid AND o.checker_user_id=uid
    AND (event_scope='USER' OR o.origin_session_id=sid)
  ORDER BY o.check_id
  ON CONFLICT(check_id) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted;
END;
$xp$;
REVOKE ALL ON TABLE public.xp_receiving_check_origins, public.xp_receiving_check_invalidations FROM PUBLIC;
REVOKE ALL ON FUNCTION public.xp_check_proof_immutable(),
  public.xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[]),
  public.xp_check_security_invalidate(uuid,uuid,uuid,uuid,public.xp_check_security_scope) FROM PUBLIC;
COMMIT;
