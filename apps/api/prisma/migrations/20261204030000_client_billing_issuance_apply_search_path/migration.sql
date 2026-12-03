-- Forward-only correction: issuance's nested UPDATE invokes existing
-- invoice triggers, whose THB helper calls and relation names are unqualified.
-- Keep invoker rights and a deterministic path; resolve public application
-- objects after pg_catalog and before any temporary relations.
-- No historical migration rewrite, grants, trigger bypass or data updates.
BEGIN;
ALTER FUNCTION public.client_billing_issuance_apply()
  SET search_path TO pg_catalog, public, pg_temp;
COMMIT;
