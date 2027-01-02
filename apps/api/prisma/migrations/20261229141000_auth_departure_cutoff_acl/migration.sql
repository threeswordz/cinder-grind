-- F3-2 departure cutoff (#414 amendment 8190717281). One read-only answer for restricted logins:
-- until when may this exact session act? It returns the earlier of the stored session expiry and the
-- confirmed departure end, and nothing else about the person or the departure. NULL means the identity
-- is not a current one; callers deny NULL and any moment that has passed.
-- No login is granted here. The operator grants EXECUTE to each login that needs it.
BEGIN;
CREATE FUNCTION public.xp_session_effective_expiry(cid uuid, uid uuid, sid uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT LEAST(s.expires_at, (SELECT min(d.ends_at) FROM public.hr_departures d
      WHERE d.company_id=u.company_id AND d.employee_id=u.employee_id AND d.access_at IS NOT NULL AND d.state<>'CANCELLED'))
  FROM public.user_sessions s
  JOIN public.users u ON u.id=s.user_id
  JOIN public.companies c ON c.id=u.company_id
  WHERE s.id=sid AND u.id=uid AND u.company_id=cid AND s.revoked_at IS NULL AND u.is_active AND c.is_active
    AND (u.employee_id IS NULL OR EXISTS (SELECT 1 FROM public.employees e WHERE e.id=u.employee_id AND e.company_id=u.company_id))
$fn$;
REVOKE ALL ON FUNCTION public.xp_session_effective_expiry(uuid,uuid,uuid) FROM PUBLIC;
COMMIT;
