-- Unused cash goes back to the main fund, and an empty fund can change holder.
ALTER TABLE "petty_cash_requests" DROP CONSTRAINT "petty_cash_requests_kind_check", DROP CONSTRAINT "petty_cash_requests_state_check";
ALTER TABLE "petty_cash_requests"
  ADD CONSTRAINT "petty_cash_requests_kind_check" CHECK ("kind" IN ('LIMIT','EXPENSE','TOP_UP','RETURN') AND "amount" > 0
    AND ("kind" = 'EXPENSE' OR "project_id" IS NULL) AND ("needs_review" = false OR "kind" = 'EXPENSE')),
  ADD CONSTRAINT "petty_cash_requests_state_check" CHECK (("kind" <> 'RETURN' OR "state" <> 'APPROVED') AND ("state" IN ('SUBMITTED','APPROVED','REJECTED','CANCELLED')
    OR ("kind" = 'EXPENSE' AND "state" IN ('REVIEWED','PAID')) OR ("kind" IN ('TOP_UP','RETURN') AND "state" = 'RECEIVED')));
ALTER TABLE "petty_cash_events" DROP CONSTRAINT "petty_cash_events_request_check";
ALTER TABLE "petty_cash_events" ADD CONSTRAINT "petty_cash_events_request_check" CHECK (("request_id" IS NULL) = ("request_version" IS NULL)
    AND (("request_id" IS NULL) = ("action" IN ('OPEN','TRANSFER','HANDOVER'))) AND (("transfer_request_id" IS NOT NULL) = ("action" = 'TRANSFER')) AND "balance_after" >= 0);

CREATE OR REPLACE FUNCTION public.petty_cash_fund_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PETTY_CASH_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  -- A new fund is empty and has no limit: both come from approved requests.
  IF TG_OP='INSERT' THEN
    IF NEW.version<>1 OR NEW.balance<>0 OR NEW.limit_amount IS NOT NULL THEN RAISE EXCEPTION 'PETTY_CASH_FUND_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.kind,NEW.project_id,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.kind,OLD.project_id,OLD.created_at) OR NEW.version<>OLD.version+1
  THEN RAISE EXCEPTION 'PETTY_CASH_FUND_INVALID' USING ERRCODE='23514'; END IF;
  -- Only an empty fund with nothing open changes hands.
  IF NEW.custodian_user_id<>OLD.custodian_user_id AND (OLD.balance<>0 OR NEW.balance<>0 OR NEW.limit_amount IS DISTINCT FROM OLD.limit_amount
    OR EXISTS(SELECT 1 FROM public.petty_cash_requests r WHERE r.fund_id=NEW.id AND r.state IN ('SUBMITTED','REVIEWED','APPROVED') AND NOT (r.kind='LIMIT' AND r.state='APPROVED')))
  THEN RAISE EXCEPTION 'PETTY_CASH_HANDOVER_INVALID' USING ERRCODE='23514'; END IF;
  IF NEW.balance>OLD.balance AND NEW.balance>COALESCE(NEW.limit_amount,0) THEN RAISE EXCEPTION 'PETTY_CASH_LIMIT_EXCEEDED' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION public.petty_cash_request_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE f record;
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PETTY_CASH_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
  SELECT * INTO f FROM public.petty_cash_funds WHERE id=NEW.fund_id AND company_id=NEW.company_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PETTY_CASH_REQUEST_INVALID' USING ERRCODE='23514'; END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'SUBMITTED' OR NEW.version<>1 OR NEW.reviewed_by_user_id IS NOT NULL
      OR (NEW.kind='EXPENSE' AND f.kind='SITE' AND NEW.project_id IS DISTINCT FROM f.project_id)
      OR (NEW.kind='EXPENSE' AND f.kind='FIELD' AND NEW.project_id IS NULL)
      OR ((NEW.kind<>'LIMIT' OR f.kind<>'SITE') AND NEW.requested_by_user_id<>f.custodian_user_id)
      OR (NEW.kind<>'LIMIT' AND f.limit_amount IS NULL)
      OR (NEW.kind='RETURN' AND (f.kind='MAIN' OR NEW.amount>f.balance))
    THEN RAISE EXCEPTION 'PETTY_CASH_REQUEST_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id,NEW.company_id,NEW.fund_id,NEW.kind,NEW.project_id,NEW.amount,NEW.description,NEW.needs_review,NEW.requested_by_user_id,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.company_id,OLD.fund_id,OLD.kind,OLD.project_id,OLD.amount,OLD.description,OLD.needs_review,OLD.requested_by_user_id,OLD.created_at)
    OR (OLD.reviewed_by_user_id IS NOT NULL AND NEW.reviewed_by_user_id IS DISTINCT FROM OLD.reviewed_by_user_id)
    OR (OLD.approved_by_user_id IS NOT NULL AND (NEW.approved_by_user_id,NEW.approved_at) IS DISTINCT FROM (OLD.approved_by_user_id,OLD.approved_at))
  THEN RAISE EXCEPTION 'PETTY_CASH_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  -- A paid expense only gains or releases the top-up that uses its receipts.
  IF NEW.version=OLD.version THEN
    IF OLD.state<>'PAID' OR (pg_catalog.to_jsonb(NEW)-'top_up_id'-'updated_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD)-'top_up_id'-'updated_at')
      OR (OLD.top_up_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.petty_cash_requests t WHERE t.id=OLD.top_up_id AND t.state IN ('SUBMITTED','APPROVED','RECEIVED')))
      OR (NEW.top_up_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.petty_cash_requests t WHERE t.id=NEW.top_up_id AND t.fund_id=NEW.fund_id AND t.kind='TOP_UP' AND t.state='SUBMITTED'))
    THEN RAISE EXCEPTION 'PETTY_CASH_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW.version<>OLD.version+1 OR NEW.top_up_id IS DISTINCT FROM OLD.top_up_id
    OR NOT ((OLD.state='SUBMITTED' AND NEW.state IN ('REJECTED','CANCELLED'))
      OR (OLD.state='SUBMITTED' AND OLD.kind<>'RETURN' AND NEW.state=CASE WHEN OLD.needs_review THEN 'REVIEWED' ELSE 'APPROVED' END)
      OR (OLD.state='REVIEWED' AND NEW.state IN ('APPROVED','REJECTED','CANCELLED'))
      OR (OLD.state='APPROVED' AND OLD.kind='EXPENSE' AND NEW.state IN ('PAID','CANCELLED'))
      OR (OLD.state='APPROVED' AND OLD.kind='TOP_UP' AND NEW.state IN ('RECEIVED','CANCELLED'))
      -- The main fund's holder, never the person returning it, confirms returned cash.
      OR (OLD.state='SUBMITTED' AND OLD.kind='RETURN' AND NEW.state='RECEIVED' AND NEW.approved_by_user_id<>NEW.requested_by_user_id
        AND EXISTS(SELECT 1 FROM public.petty_cash_funds m WHERE m.company_id=NEW.company_id AND m.kind='MAIN' AND m.custodian_user_id=NEW.approved_by_user_id)))
    -- Owner exception: only the main fund's own custodian approves their own request.
    OR (NEW.state='APPROVED' AND NEW.approved_by_user_id=NEW.requested_by_user_id AND NOT (f.kind='MAIN' AND f.custodian_user_id=NEW.approved_by_user_id))
  THEN RAISE EXCEPTION 'PETTY_CASH_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION public.petty_cash_fund_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE e record; moved numeric:=NEW.balance; changed boolean:=false; handed boolean:=false;
BEGIN
  IF TG_OP='UPDATE' THEN moved:=NEW.balance-OLD.balance; changed:=NEW.limit_amount IS DISTINCT FROM OLD.limit_amount; handed:=NEW.custodian_user_id<>OLD.custodian_user_id; END IF;
  SELECT x.action,x.evidence,x.cash_delta,x.balance_after,r.kind,r.amount INTO e FROM public.petty_cash_events x
    LEFT JOIN public.petty_cash_requests r ON r.id=x.request_id WHERE x.fund_id=NEW.id AND x.fund_version=NEW.version;
  IF NOT FOUND OR e.cash_delta<>moved OR e.balance_after<>NEW.balance
    OR changed IS DISTINCT FROM COALESCE(e.action='APPROVE' AND e.kind='LIMIT' AND e.amount=NEW.limit_amount AND changed,false)
    OR handed IS DISTINCT FROM (e.action='HANDOVER')
    OR (handed AND (e.evidence->0->>'fromUserId',e.evidence->0->>'toUserId') IS DISTINCT FROM (OLD.custodian_user_id::text,NEW.custodian_user_id::text))
    OR (e.action='APPROVE' AND e.kind='LIMIT' AND NEW.limit_amount IS DISTINCT FROM e.amount)
  THEN RAISE EXCEPTION 'PETTY_CASH_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;

CREATE OR REPLACE FUNCTION public.petty_cash_request_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.petty_cash_events e WHERE e.request_id=NEW.id AND e.request_version=NEW.version AND e.state=NEW.state)
    OR (NEW.kind='TOP_UP' AND NEW.state IN ('REJECTED','CANCELLED') AND EXISTS(SELECT 1 FROM public.petty_cash_requests c WHERE c.top_up_id=NEW.id))
    -- Owner decision: the main fund supplies every other fund's top-up, and takes back returned cash.
    OR (NEW.kind IN ('TOP_UP','RETURN') AND NEW.state='RECEIVED' AND EXISTS(SELECT 1 FROM public.petty_cash_funds f WHERE f.id=NEW.fund_id AND f.kind<>'MAIN')
      AND NOT EXISTS(SELECT 1 FROM public.petty_cash_events t WHERE t.company_id=NEW.company_id AND t.transfer_request_id=NEW.id))
  THEN RAISE EXCEPTION 'PETTY_CASH_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;

CREATE OR REPLACE FUNCTION public.petty_cash_event_commit_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE r record; expected numeric:=0;
BEGIN
  IF NEW.request_id IS NOT NULL THEN
    SELECT * INTO r FROM public.petty_cash_requests WHERE id=NEW.request_id AND fund_id=NEW.fund_id;
    IF NOT FOUND OR r.version<NEW.request_version OR (NEW.action IN ('PAY','RECEIVE') AND r.version<>NEW.request_version)
      OR (NEW.action='PAY') IS DISTINCT FROM (NEW.state='PAID') OR (NEW.action='RECEIVE') IS DISTINCT FROM (NEW.state='RECEIVED')
    THEN RAISE EXCEPTION 'PETTY_CASH_INCOMPLETE' USING ERRCODE='23514'; END IF;
    expected:=CASE NEW.action WHEN 'PAY' THEN -r.settled_amount WHEN 'RECEIVE' THEN CASE WHEN r.kind='RETURN' THEN -r.settled_amount ELSE r.settled_amount END ELSE 0 END;
  END IF;
  IF NEW.transfer_request_id IS NOT NULL THEN
    SELECT CASE WHEN q.kind='RETURN' THEN q.settled_amount ELSE -q.settled_amount END INTO expected FROM public.petty_cash_requests q JOIN public.petty_cash_funds o ON o.id=q.fund_id AND o.kind<>'MAIN'
      JOIN public.petty_cash_funds m ON m.id=NEW.fund_id AND m.kind='MAIN' AND m.company_id=q.company_id
      WHERE q.id=NEW.transfer_request_id AND q.company_id=NEW.company_id AND q.kind IN ('TOP_UP','RETURN') AND q.state='RECEIVED';
    IF NOT FOUND THEN RAISE EXCEPTION 'PETTY_CASH_INCOMPLETE' USING ERRCODE='23514'; END IF;
  END IF;
  IF NEW.cash_delta IS DISTINCT FROM expected
    OR NOT EXISTS(SELECT 1 FROM public.petty_cash_funds f WHERE f.id=NEW.fund_id AND f.version>=NEW.fund_version)
  THEN RAISE EXCEPTION 'PETTY_CASH_INCOMPLETE' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
