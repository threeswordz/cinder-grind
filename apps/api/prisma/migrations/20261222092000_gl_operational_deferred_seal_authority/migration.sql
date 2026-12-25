-- The protected writer executes as owner, but deferred triggers at COMMIT
-- execute under the restricted transaction caller. Preserve the exact seal
-- predicate without granting the caller SELECT or mutation on ledger tables.
BEGIN;
DO $preflight$
BEGIN
 IF NOT EXISTS(
  SELECT 1 FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
  JOIN pg_catalog.pg_class c ON c.oid='public.gl_journals'::regclass
  WHERE n.nspname='public' AND p.proname='gl_require_sealed' AND p.pronargs=0
  AND NOT p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
  AND p.proowner=c.relowner AND p.prorettype='pg_catalog.trigger'::regtype
  AND btrim(p.prosrc)=btrim($prior$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.gl_journals WHERE id=NEW.id AND sealed_at IS NOT NULL)
 THEN RAISE EXCEPTION 'GL_JOURNAL_INCOMPLETE' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $prior$)
 ) THEN RAISE EXCEPTION 'GL_OPERATIONAL_DEFERRED_SEAL_PREDECESSOR_DRIFT'; END IF;
END $preflight$;
ALTER FUNCTION public.gl_require_sealed() SECURITY DEFINER;
REVOKE ALL ON FUNCTION public.gl_require_sealed() FROM PUBLIC;
COMMIT;
