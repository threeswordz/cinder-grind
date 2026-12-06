-- XP-D01: writer proof must never survive commit or logical restore.
-- No existing migration modified. Apply only as part of integrated candidate.
BEGIN;
DO $xp$
BEGIN
  IF EXISTS (SELECT 1 FROM public.xp_company_authority_epoch WHERE last_writer_tx IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP unexpected historical writer marker; controlled recovery required';
  END IF;
END;
$xp$;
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
  IF NEW.company_id IS DISTINCT FROM OLD.company_id THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority Company immutable';
  END IF;
  -- Only the current transaction may clear its own marker, without
  -- changing the epoch. Runtime has no direct write privileges here.
  IF NEW.epoch=OLD.epoch AND NEW.last_writer_tx IS NULL
    AND OLD.last_writer_tx=pg_current_xact_id()::text THEN
    RETURN NEW;
  END IF;
  IF NEW.epoch<>OLD.epoch+1 OR NEW.last_writer_tx IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch advance invalid';
  END IF;
  RETURN NEW;
END;
$xp$;
CREATE FUNCTION public.xp_authority_clear_writer_marker() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
BEGIN
  UPDATE public.xp_company_authority_epoch SET last_writer_tx=NULL
    WHERE company_id=NEW.company_id AND last_writer_tx=pg_current_xact_id()::text;
  RETURN NULL;
END;
$xp$;
CREATE CONSTRAINT TRIGGER xp_authority_clear_writer_marker
AFTER UPDATE ON public.xp_company_authority_epoch
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
WHEN (NEW.last_writer_tx IS NOT NULL)
EXECUTE FUNCTION public.xp_authority_clear_writer_marker();
REVOKE ALL ON FUNCTION public.xp_authority_clear_writer_marker() FROM PUBLIC;

-- An invalidation references the actual immutable audit record, not an
-- arbitrary UUID. Existing candidate has never been activated: no invented
-- historical audit IDs or backfill.
ALTER TABLE public.xp_receiving_check_invalidations
  ADD CONSTRAINT xp_receiving_check_invalidations_security_event_id_fkey
    FOREIGN KEY(security_event_id) REFERENCES public.audit_logs(id)
    ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX xp_check_invalidation_event_idx ON public.xp_receiving_check_invalidations(security_event_id);

CREATE FUNCTION public.xp_security_audit_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
  IF OLD.action='XP_SECURITY_REVOCATION' THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP security audit evidence is immutable';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF NEW.action='XP_SECURITY_REVOCATION' THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP security audit evidence cannot be reclassified';
  END IF;
  RETURN NEW;
END;
$xp$;
CREATE TRIGGER xp_security_audit_immutable BEFORE UPDATE OR DELETE ON public.audit_logs
FOR EACH ROW EXECUTE FUNCTION public.xp_security_audit_immutable();
REVOKE ALL ON FUNCTION public.xp_security_audit_immutable() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.xp_check_security_invalidate(
  cid uuid, uid uuid, sid uuid, event_key uuid, event_scope public.xp_check_security_scope
) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE n bigint; inserted bigint;
BEGIN
  IF cid IS NULL OR uid IS NULL OR event_key IS NULL OR event_scope IS NULL OR
     (event_scope='SESSION' AND sid IS NULL) OR (event_scope='USER' AND sid IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='XP security invalidation scope missing or ambiguous';
  END IF;
  PERFORM public.xp_require_writer_fence(cid);
  SELECT epoch INTO n FROM public.xp_company_authority_epoch WHERE company_id=cid;
  IF NOT EXISTS (SELECT 1 FROM public.users WHERE id=uid AND company_id=cid) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP security invalidation target not authorized';
  END IF;
  -- No existing session-specific security writer has been admitted.
  -- Ordinary logout/expiry must never be used as a security event.
  IF event_scope<>'USER' THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP security event scope not admitted';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.audit_logs a
    JOIN public.users actor ON actor.id=a.actor_user_id AND actor.company_id=cid
    WHERE a.id=event_key AND a.company_id=cid AND a.entity_type='USER'
      AND a.entity_id=uid AND a.action='XP_SECURITY_REVOCATION'
      AND a.new_values->>'scope'='USER'
      AND a.new_values->>'reason' IN ('USER_DEACTIVATED','PASSWORD_RESET','USER_ROLES_REPLACED','ROLE_DEACTIVATED','ROLE_PERMISSIONS_REPLACED')
      AND a.xmin=pg_current_xact_id()::xid AND a.occurred_at=transaction_timestamp()
  ) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP security event evidence not authorized';
  END IF;
  INSERT INTO public.xp_receiving_check_invalidations(check_id,security_event_id,scope,authority_epoch)
  SELECT o.check_id,event_key,event_scope,n
  FROM public.xp_receiving_check_origins o
  WHERE o.company_id=cid AND o.checker_user_id=uid
  ORDER BY o.check_id ON CONFLICT(check_id) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted;
END;
$xp$;
-- This verifies provenance of the audit row, not the underlying mutation's
-- semantic authenticity. Runtime privileges / restricted writer entry and
-- atomic mutation coverage must still be independently verified.
COMMIT;
