-- F3-2 departure cutoff commit binding (#414 assignment 8209521698). DEC-047 clarification: an ordinary
-- authenticated change that has not committed by the confirmed departure cutoff rolls back, and a
-- confirmation waits for that person's commit in progress.
-- No login is granted here. The operator grants EXECUTE on xp_access_cutoff_bind to each login that serves
-- requests. A login without it may only read in a request transaction.
BEGIN;

-- The application calls this as the last statement of each request transaction. Lock order is the ACCESS
-- step's: departure rows, then the session row. It returns the milliseconds left before a confirmed cutoff,
-- NULL when there is none, and raises once the cutoff has passed or the identity cannot be found.
CREATE FUNCTION public.xp_access_cutoff_bind(cid uuid, uid uuid, sid uuid) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE emp uuid; expiry timestamptz; cutoff timestamptz; left_ms bigint; armed bigint; wanted bigint;
  locking boolean := current_setting('transaction_read_only')='off';
BEGIN
  SELECT u.employee_id INTO emp FROM public.users u WHERE u.id=uid AND u.company_id=cid;
  IF NOT FOUND THEN RAISE EXCEPTION 'HR_ACCESS_ENDED' USING ERRCODE='42501'; END IF;
  -- A read-only transaction cannot lock rows and has nothing to commit.
  IF locking THEN
    PERFORM 1 FROM public.hr_departures d WHERE d.company_id=cid AND d.employee_id=emp AND d.state<>'CANCELLED' FOR SHARE;
    SELECT s.expires_at INTO expiry FROM public.user_sessions s WHERE s.id=sid AND s.user_id=uid FOR SHARE;
  ELSE
    SELECT s.expires_at INTO expiry FROM public.user_sessions s WHERE s.id=sid AND s.user_id=uid;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'HR_ACCESS_ENDED' USING ERRCODE='42501'; END IF;
  -- Read again: a relink this transaction waited for has now committed. A session whose stored expiry is a
  -- confirmed departure end was capped by it, and stays cut off if the login is unlinked afterwards.
  SELECT u.employee_id INTO emp FROM public.users u WHERE u.id=uid AND u.company_id=cid;
  SELECT min(d.ends_at) INTO cutoff FROM public.hr_departures d
    WHERE d.company_id=cid AND d.access_at IS NOT NULL AND d.state<>'CANCELLED' AND (d.employee_id=emp OR d.ends_at=expiry);
  IF cutoff IS NULL THEN RETURN NULL; END IF;
  left_ms := floor(extract(epoch FROM cutoff-clock_timestamp())*1000);
  IF left_ms<1 THEN RAISE EXCEPTION 'HR_ACCESS_ENDED' USING ERRCODE='42501'; END IF;
  IF locking THEN
    -- PostgreSQL itself aborts a transaction that has not committed by the cutoff. A shorter limit already
    -- in force is kept: the timer is re-armed for no longer than what that limit has left.
    SELECT s.setting::bigint INTO armed FROM pg_catalog.pg_settings s WHERE s.name='transaction_timeout';
    wanted := least(left_ms, 2147483647);
    IF armed>0 THEN
      wanted := greatest(1, least(wanted, armed-floor(extract(epoch FROM clock_timestamp()-transaction_timestamp())*1000)::bigint));
    END IF;
    PERFORM set_config('transaction_timeout','0',true);
    PERFORM set_config('transaction_timeout',wanted::text,true);
  END IF;
  RETURN left_ms;
END $fn$;
REVOKE ALL ON FUNCTION public.xp_access_cutoff_bind(uuid,uuid,uuid) FROM PUBLIC;

-- A write that changes nothing only marks the session row as written, so that a transaction holding an older
-- snapshot cannot commit past it. The stored facts stay as they were.
CREATE OR REPLACE FUNCTION public.hr_departure_session_cap() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE cutoff timestamptz;
BEGIN
 IF TG_OP='UPDATE' THEN
  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
 END IF;
 SELECT min(d.ends_at) INTO cutoff FROM public.hr_departures d JOIN public.users u ON u.employee_id=d.employee_id AND u.company_id=d.company_id
  WHERE u.id=NEW.user_id AND d.access_at IS NOT NULL AND d.state<>'CANCELLED';
 IF cutoff IS NOT NULL AND NEW.expires_at>cutoff THEN NEW.expires_at:=cutoff; END IF;
 RETURN NEW;
END $fn$;

-- Linking or unlinking a login writes its sessions: the change waits for that login's commits in progress.
-- A confirmed end of the person it was linked to, or is now linked to, is stored on its live sessions; a
-- logged-out session keeps its stored facts. Invoker rights: a writer that cannot do this cannot relink.
CREATE FUNCTION public.hr_departure_relink_cap() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE cutoff timestamptz;
BEGIN
  SELECT min(d.ends_at) INTO cutoff FROM public.hr_departures d
    WHERE d.company_id=NEW.company_id AND d.employee_id IN (OLD.employee_id,NEW.employee_id) AND d.access_at IS NOT NULL AND d.state<>'CANCELLED';
  UPDATE public.user_sessions SET expires_at=CASE WHEN revoked_at IS NULL THEN least(expires_at,cutoff) ELSE expires_at END WHERE user_id=NEW.id;
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION public.hr_departure_relink_cap() FROM PUBLIC;
CREATE TRIGGER hr_departure_relink_cap AFTER UPDATE OF employee_id ON public.users FOR EACH ROW
  WHEN (OLD.employee_id IS DISTINCT FROM NEW.employee_id) EXECUTE FUNCTION public.hr_departure_relink_cap();

-- Confirming access writes every session of the employee's logins, so it waits for their commits in progress.
CREATE FUNCTION public.hr_departure_confirm_hold() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  UPDATE public.user_sessions s SET revoked_at=s.revoked_at FROM public.users u
    WHERE u.id=s.user_id AND u.company_id=NEW.company_id AND u.employee_id=NEW.employee_id;
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION public.hr_departure_confirm_hold() FROM PUBLIC;
CREATE TRIGGER hr_departure_confirm_hold AFTER UPDATE OF access_at ON public.hr_departures FOR EACH ROW
  WHEN (OLD.access_at IS NULL AND NEW.access_at IS NOT NULL) EXECUTE FUNCTION public.hr_departure_confirm_hold();

COMMIT;
