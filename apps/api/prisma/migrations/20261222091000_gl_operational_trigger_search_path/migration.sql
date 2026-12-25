-- Forward correction for the credential-bound GL writer. The predecessor
-- trigger bodies are unchanged except schema qualification. No grant or
-- search-path relaxation, no row update or guard removal.
BEGIN;
DO $preflight$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='gl_journal_insert_guard' AND p.pronargs=0 AND NOT p.prosecdef AND p.proconfig IS NULL AND btrim(p.prosrc)=btrim($prior$
BEGIN
 IF NEW.sealed_at IS NOT NULL OR NOT EXISTS(
  SELECT 1 FROM gl_periods WHERE id=NEW.period_id AND company_id=NEW.company_id
   AND closed_at IS NULL AND NEW.posting_date BETWEEN start_date AND end_date FOR UPDATE
 ) OR NOT EXISTS(SELECT 1 FROM gl_rule_revisions WHERE id=NEW.rule_revision_id AND company_id=NEW.company_id AND source_type=NEW.source_type)
 THEN RAISE EXCEPTION 'GL_JOURNAL_SCOPE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $prior$)) THEN
  RAISE EXCEPTION 'GL_OPERATIONAL_TRIGGER_PREDECESSOR_DRIFT:gl_journal_insert_guard'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='gl_line_insert_guard' AND p.pronargs=0 AND NOT p.prosecdef AND p.proconfig IS NULL AND btrim(p.prosrc)=btrim($prior$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM gl_journals WHERE id=NEW.journal_id AND company_id=NEW.company_id AND sealed_at IS NULL FOR UPDATE)
 THEN RAISE EXCEPTION 'GL_JOURNAL_SEALED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $prior$)) THEN
  RAISE EXCEPTION 'GL_OPERATIONAL_TRIGGER_PREDECESSOR_DRIFT:gl_line_insert_guard'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='gl_journal_seal_guard' AND p.pronargs=0 AND NOT p.prosecdef AND p.proconfig IS NULL AND btrim(p.prosrc)=btrim($prior$
DECLARE d numeric; c numeric; n bigint;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'GL_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.sealed_at IS NOT NULL OR NEW.sealed_at IS NULL
 OR (to_jsonb(NEW)-'sealed_at') IS DISTINCT FROM (to_jsonb(OLD)-'sealed_at')
 THEN RAISE EXCEPTION 'GL_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM gl_periods WHERE id=NEW.period_id AND company_id=NEW.company_id AND closed_at IS NULL FOR UPDATE)
 THEN RAISE EXCEPTION 'GL_PERIOD_CLOSED' USING ERRCODE='23514'; END IF;
 SELECT coalesce(sum(amount_satang) FILTER(WHERE side='DEBIT'),0),
 coalesce(sum(amount_satang) FILTER(WHERE side='CREDIT'),0),count(*) INTO d,c,n
 FROM gl_journal_lines WHERE journal_id=NEW.id;
 IF n<2 OR d<=0 OR d<>c OR d>999999999999999999 THEN RAISE EXCEPTION 'GL_UNBALANCED' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM gl_journal_lines l JOIN gl_accounts a ON a.id=l.account_id AND a.company_id=l.company_id
 WHERE l.journal_id=NEW.id AND NOT a.is_active) THEN RAISE EXCEPTION 'GL_ACCOUNT_INACTIVE' USING ERRCODE='23514'; END IF;
 IF NEW.reverses_journal_id IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM gl_journals WHERE id=NEW.reverses_journal_id AND company_id=NEW.company_id AND sealed_at IS NOT NULL)
  OR EXISTS(
   (SELECT account_id,project_id,side,amount_satang FROM gl_journal_lines WHERE journal_id=NEW.id
    EXCEPT ALL SELECT account_id,project_id,CASE WHEN side='DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,amount_satang FROM gl_journal_lines WHERE journal_id=NEW.reverses_journal_id)
   UNION ALL
   (SELECT account_id,project_id,CASE WHEN side='DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,amount_satang FROM gl_journal_lines WHERE journal_id=NEW.reverses_journal_id
    EXCEPT ALL SELECT account_id,project_id,side,amount_satang FROM gl_journal_lines WHERE journal_id=NEW.id)
  ) THEN RAISE EXCEPTION 'GL_REVERSAL_MISMATCH' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $prior$)) THEN
  RAISE EXCEPTION 'GL_OPERATIONAL_TRIGGER_PREDECESSOR_DRIFT:gl_journal_seal_guard'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='gl_require_sealed' AND p.pronargs=0 AND NOT p.prosecdef AND p.proconfig IS NULL AND btrim(p.prosrc)=btrim($prior$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM gl_journals WHERE id=NEW.id AND sealed_at IS NOT NULL)
 THEN RAISE EXCEPTION 'GL_JOURNAL_INCOMPLETE' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $prior$)) THEN
  RAISE EXCEPTION 'GL_OPERATIONAL_TRIGGER_PREDECESSOR_DRIFT:gl_require_sealed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='gl_draft_post_guard' AND p.pronargs=0 AND NOT p.prosecdef AND p.proconfig IS NULL AND btrim(p.prosrc)=btrim($prior$
DECLARE latest gl_journal_drafts%ROWTYPE;
BEGIN
 PERFORM 1 FROM companies WHERE id=NEW.company_id FOR UPDATE;
 SELECT * INTO latest FROM gl_journal_drafts WHERE company_id=NEW.company_id AND source_event_key=NEW.source_event_key ORDER BY version DESC LIMIT 1;
 IF FOUND THEN
  IF NEW.draft_revision_id IS DISTINCT FROM latest.id OR NEW.period_id<>latest.period_id OR NEW.rule_revision_id<>latest.rule_revision_id OR NEW.posting_date<>latest.posting_date
   OR NEW.source_type<>'SYNTHETIC_GENERAL' OR NEW.reverses_journal_id IS NOT NULL
  THEN RAISE EXCEPTION 'GL_DRAFT_POST_SCOPE' USING ERRCODE='23514'; END IF;
 ELSIF NEW.draft_revision_id IS NOT NULL THEN RAISE EXCEPTION 'GL_DRAFT_POST_SCOPE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $prior$)) THEN
  RAISE EXCEPTION 'GL_OPERATIONAL_TRIGGER_PREDECESSOR_DRIFT:gl_draft_post_guard'; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='gl_draft_seal_guard' AND p.pronargs=0 AND NOT p.prosecdef AND p.proconfig IS NULL AND btrim(p.prosrc)=btrim($prior$
DECLARE expected jsonb; actual jsonb;
BEGIN
 IF NEW.draft_revision_id IS NULL THEN RETURN NEW; END IF;
 SELECT lines INTO expected FROM gl_journal_drafts WHERE id=NEW.draft_revision_id AND company_id=NEW.company_id;
 SELECT jsonb_agg(jsonb_build_object('accountId',account_id::text,'projectId',project_id::text,'side',side,'amount',(amount_satang::numeric/100)::numeric(18,2)::text) ORDER BY line_no)
 INTO actual FROM gl_journal_lines WHERE journal_id=NEW.id;
 IF expected IS DISTINCT FROM actual THEN RAISE EXCEPTION 'GL_DRAFT_LINE_MISMATCH' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $prior$)) THEN
  RAISE EXCEPTION 'GL_OPERATIONAL_TRIGGER_PREDECESSOR_DRIFT:gl_draft_seal_guard'; END IF;
END;
$preflight$;
CREATE OR REPLACE FUNCTION public.gl_journal_insert_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $gl$
BEGIN
 IF NEW.sealed_at IS NOT NULL OR NOT EXISTS(
  SELECT 1 FROM public.gl_periods WHERE id=NEW.period_id AND company_id=NEW.company_id
   AND closed_at IS NULL AND NEW.posting_date BETWEEN start_date AND end_date FOR UPDATE
 ) OR NOT EXISTS(SELECT 1 FROM public.gl_rule_revisions WHERE id=NEW.rule_revision_id AND company_id=NEW.company_id AND source_type=NEW.source_type)
 THEN RAISE EXCEPTION 'GL_JOURNAL_SCOPE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $gl$;
CREATE OR REPLACE FUNCTION public.gl_line_insert_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $gl$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.gl_journals WHERE id=NEW.journal_id AND company_id=NEW.company_id AND sealed_at IS NULL FOR UPDATE)
 THEN RAISE EXCEPTION 'GL_JOURNAL_SEALED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $gl$;
CREATE OR REPLACE FUNCTION public.gl_journal_seal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $gl$
DECLARE d numeric; c numeric; n bigint;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'GL_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.sealed_at IS NOT NULL OR NEW.sealed_at IS NULL
 OR (to_jsonb(NEW)-'sealed_at') IS DISTINCT FROM (to_jsonb(OLD)-'sealed_at')
 THEN RAISE EXCEPTION 'GL_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.gl_periods WHERE id=NEW.period_id AND company_id=NEW.company_id AND closed_at IS NULL FOR UPDATE)
 THEN RAISE EXCEPTION 'GL_PERIOD_CLOSED' USING ERRCODE='23514'; END IF;
 SELECT coalesce(sum(amount_satang) FILTER(WHERE side='DEBIT'),0),
 coalesce(sum(amount_satang) FILTER(WHERE side='CREDIT'),0),count(*) INTO d,c,n
 FROM public.gl_journal_lines WHERE journal_id=NEW.id;
 IF n<2 OR d<=0 OR d<>c OR d>999999999999999999 THEN RAISE EXCEPTION 'GL_UNBALANCED' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM public.gl_journal_lines l JOIN public.gl_accounts a ON a.id=l.account_id AND a.company_id=l.company_id
 WHERE l.journal_id=NEW.id AND NOT a.is_active) THEN RAISE EXCEPTION 'GL_ACCOUNT_INACTIVE' USING ERRCODE='23514'; END IF;
 IF NEW.reverses_journal_id IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM public.gl_journals WHERE id=NEW.reverses_journal_id AND company_id=NEW.company_id AND sealed_at IS NOT NULL)
  OR EXISTS(
   (SELECT account_id,project_id,side,amount_satang FROM public.gl_journal_lines WHERE journal_id=NEW.id
    EXCEPT ALL SELECT account_id,project_id,CASE WHEN side='DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,amount_satang FROM public.gl_journal_lines WHERE journal_id=NEW.reverses_journal_id)
   UNION ALL
   (SELECT account_id,project_id,CASE WHEN side='DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,amount_satang FROM public.gl_journal_lines WHERE journal_id=NEW.reverses_journal_id
    EXCEPT ALL SELECT account_id,project_id,side,amount_satang FROM public.gl_journal_lines WHERE journal_id=NEW.id)
  ) THEN RAISE EXCEPTION 'GL_REVERSAL_MISMATCH' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $gl$;
CREATE OR REPLACE FUNCTION public.gl_require_sealed() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $gl$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.gl_journals WHERE id=NEW.id AND sealed_at IS NOT NULL)
 THEN RAISE EXCEPTION 'GL_JOURNAL_INCOMPLETE' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $gl$;
CREATE OR REPLACE FUNCTION public.gl_draft_post_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $draft$
DECLARE latest public.gl_journal_drafts%ROWTYPE;
BEGIN
 PERFORM 1 FROM public.companies WHERE id=NEW.company_id FOR UPDATE;
 SELECT * INTO latest FROM public.gl_journal_drafts WHERE company_id=NEW.company_id AND source_event_key=NEW.source_event_key ORDER BY version DESC LIMIT 1;
 IF FOUND THEN
  IF NEW.draft_revision_id IS DISTINCT FROM latest.id OR NEW.period_id<>latest.period_id OR NEW.rule_revision_id<>latest.rule_revision_id OR NEW.posting_date<>latest.posting_date
   OR NEW.source_type<>'SYNTHETIC_GENERAL' OR NEW.reverses_journal_id IS NOT NULL
  THEN RAISE EXCEPTION 'GL_DRAFT_POST_SCOPE' USING ERRCODE='23514'; END IF;
 ELSIF NEW.draft_revision_id IS NOT NULL THEN RAISE EXCEPTION 'GL_DRAFT_POST_SCOPE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $draft$;
CREATE OR REPLACE FUNCTION public.gl_draft_seal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $draft$
DECLARE expected jsonb; actual jsonb;
BEGIN
 IF NEW.draft_revision_id IS NULL THEN RETURN NEW; END IF;
 SELECT lines INTO expected FROM public.gl_journal_drafts WHERE id=NEW.draft_revision_id AND company_id=NEW.company_id;
 SELECT jsonb_agg(jsonb_build_object('accountId',account_id::text,'projectId',project_id::text,'side',side,'amount',(amount_satang::numeric/100)::numeric(18,2)::text) ORDER BY line_no)
 INTO actual FROM public.gl_journal_lines WHERE journal_id=NEW.id;
 IF expected IS DISTINCT FROM actual THEN RAISE EXCEPTION 'GL_DRAFT_LINE_MISMATCH' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $draft$;
COMMIT;
