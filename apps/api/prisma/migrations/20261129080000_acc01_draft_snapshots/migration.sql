-- ACC01 additive, synthetic draft snapshots only. Never relax sealed journals.
CREATE TABLE gl_journal_drafts (
 id uuid PRIMARY KEY, company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 source_event_key varchar(200) NOT NULL CHECK(source_event_key ~ '^SYNTHETIC:[0-9a-f-]{36}$'),
 version integer NOT NULL CHECK(version>0), period_id uuid NOT NULL, rule_revision_id uuid NOT NULL,
 posting_date date NOT NULL, maker_user_id uuid NOT NULL, lines jsonb NOT NULL, created_at timestamptz(6) NOT NULL DEFAULT now(),
 CONSTRAINT gl_drafts_period_fkey FOREIGN KEY(company_id,period_id) REFERENCES gl_periods(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT gl_drafts_rule_fkey FOREIGN KEY(company_id,rule_revision_id) REFERENCES gl_rule_revisions(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT gl_drafts_maker_fkey FOREIGN KEY(company_id,maker_user_id) REFERENCES users(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK(jsonb_typeof(lines)='array' AND jsonb_array_length(lines) BETWEEN 2 AND 1000)
);
CREATE UNIQUE INDEX gl_journal_drafts_company_id_id_key ON gl_journal_drafts(company_id,id);
CREATE UNIQUE INDEX gl_journal_drafts_company_id_source_event_key_version_key ON gl_journal_drafts(company_id,source_event_key,version);
ALTER TABLE gl_journals ADD COLUMN draft_revision_id uuid;
CREATE UNIQUE INDEX gl_journals_company_id_draft_revision_id_key ON gl_journals(company_id,draft_revision_id);
ALTER TABLE gl_journals ADD CONSTRAINT gl_journals_draft_fkey FOREIGN KEY(company_id,draft_revision_id) REFERENCES gl_journal_drafts(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION gl_draft_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $draft$
DECLARE expected integer; prior_maker uuid;
BEGIN
 PERFORM 1 FROM companies WHERE id=NEW.company_id FOR UPDATE;
 SELECT version+1,maker_user_id INTO expected,prior_maker FROM gl_journal_drafts WHERE company_id=NEW.company_id AND source_event_key=NEW.source_event_key ORDER BY version DESC LIMIT 1;
 IF NEW.version<>coalesce(expected,1) OR (prior_maker IS NOT NULL AND prior_maker<>NEW.maker_user_id)
 OR EXISTS(SELECT 1 FROM gl_journals WHERE company_id=NEW.company_id AND source_event_key=NEW.source_event_key)
 OR NOT EXISTS(SELECT 1 FROM gl_periods WHERE id=NEW.period_id AND company_id=NEW.company_id AND closed_at IS NULL AND NEW.posting_date BETWEEN start_date AND end_date FOR UPDATE)
 OR NOT EXISTS(SELECT 1 FROM gl_rule_revisions WHERE id=NEW.rule_revision_id AND company_id=NEW.company_id AND source_type='SYNTHETIC_GENERAL' AND evidence_reference='DISPOSABLE_NATIVE_TEST_ONLY')
 THEN RAISE EXCEPTION 'GL_DRAFT_SCOPE' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $draft$;
CREATE TRIGGER gl_draft_insert_guard BEFORE INSERT ON gl_journal_drafts FOR EACH ROW EXECUTE FUNCTION gl_draft_insert_guard();
CREATE TRIGGER gl_draft_immutable BEFORE UPDATE OR DELETE ON gl_journal_drafts FOR EACH ROW EXECUTE FUNCTION gl_immutable();

CREATE FUNCTION gl_draft_post_guard() RETURNS trigger LANGUAGE plpgsql AS $draft$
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
END $draft$;
CREATE TRIGGER gl_draft_post_guard BEFORE INSERT ON gl_journals FOR EACH ROW EXECUTE FUNCTION gl_draft_post_guard();

CREATE FUNCTION gl_draft_seal_guard() RETURNS trigger LANGUAGE plpgsql AS $draft$
DECLARE expected jsonb; actual jsonb;
BEGIN
 IF NEW.draft_revision_id IS NULL THEN RETURN NEW; END IF;
 SELECT lines INTO expected FROM gl_journal_drafts WHERE id=NEW.draft_revision_id AND company_id=NEW.company_id;
 SELECT jsonb_agg(jsonb_build_object('accountId',account_id::text,'projectId',project_id::text,'side',side,'amount',(amount_satang::numeric/100)::numeric(18,2)::text) ORDER BY line_no)
 INTO actual FROM gl_journal_lines WHERE journal_id=NEW.id;
 IF expected IS DISTINCT FROM actual THEN RAISE EXCEPTION 'GL_DRAFT_LINE_MISMATCH' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $draft$;
CREATE TRIGGER gl_draft_seal_guard BEFORE UPDATE ON gl_journals FOR EACH ROW EXECUTE FUNCTION gl_draft_seal_guard();
