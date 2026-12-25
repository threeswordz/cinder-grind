-- ACC-D01: invoice-specific rule custody, separate from approved-payment
-- mappings. No seeded policy, permissions, grants, journal or activation.
BEGIN;
CREATE TABLE gl_operational_private.invoice_rule_proposals (
 id uuid PRIMARY KEY,
 company_id uuid NOT NULL,
 project_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('AP','AR')),
 rule_code varchar(50) NOT NULL CHECK(rule_code=btrim(rule_code) AND length(rule_code)>0),
 version integer NOT NULL CHECK(version>0),
 effective_from date NOT NULL,
 effective_through date NOT NULL CHECK(effective_through>=effective_from),
 date_basis text NOT NULL,
 event_timezone text,
 debit_account_id uuid NOT NULL,
 credit_account_id uuid NOT NULL CHECK(credit_account_id<>debit_account_id),
 tax_policy_reference varchar(200) NOT NULL CHECK(tax_policy_reference=btrim(tax_policy_reference) AND length(tax_policy_reference)>0),
 prepared_by uuid NOT NULL,
 proposal_pin text NOT NULL CHECK(proposal_pin ~ '^[0-9a-f]{64}$'),
 approved_by uuid,
 approved_at timestamptz,
 approval_reference varchar(200),
 policy_digest text,
 CHECK((kind='AP' AND date_basis='INVOICE_DATE' AND event_timezone IS NULL) OR
       (kind='AP' AND date_basis='APPROVAL_DATE' AND event_timezone IS NOT NULL) OR
       (kind='AR' AND date_basis='ISSUANCE_DATE' AND event_timezone IS NOT NULL)),
 CHECK((approved_by IS NULL AND approved_at IS NULL AND approval_reference IS NULL AND policy_digest IS NULL) OR
       (approved_by IS NOT NULL AND approved_by<>prepared_by AND approved_at IS NOT NULL AND approval_reference IS NOT NULL
        AND length(btrim(approval_reference))>0 AND policy_digest ~ '^[0-9a-f]{64}$')),
 UNIQUE(company_id,rule_code,version),
 FOREIGN KEY(company_id,project_id) REFERENCES public.projects(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,debit_account_id) REFERENCES public.gl_accounts(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,credit_account_id) REFERENCES public.gl_accounts(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,prepared_by) REFERENCES public.users(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,approved_by) REFERENCES public.users(company_id,id) ON DELETE RESTRICT
);
REVOKE ALL ON gl_operational_private.invoice_rule_proposals FROM PUBLIC;
CREATE INDEX gl_invoice_rule_scope ON gl_operational_private.invoice_rule_proposals(company_id,project_id,kind,effective_from,effective_through);
CREATE FUNCTION gl_operational_private.invoice_rule_digest(r gl_operational_private.invoice_rule_proposals) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT gl_operational_private.digest_json(jsonb_build_array('ACC_D01_INVOICE_RULE_V1',r.proposal_pin,r.approved_by,r.approval_reference,
 to_char(r.approved_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
$$;
CREATE FUNCTION gl_operational_private.invoice_rule_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_OP IN ('DELETE','TRUNCATE') THEN PERFORM gl_operational_private.hold(); END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.approved_by IS NOT NULL THEN PERFORM gl_operational_private.hold(); END IF;
 ELSE
  IF OLD.approved_by IS NOT NULL OR NEW.approved_by IS NULL OR
    (to_jsonb(NEW)-ARRAY['approved_by','approved_at','approval_reference','policy_digest']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['approved_by','approved_at','approval_reference','policy_digest']) OR
    NEW.policy_digest IS DISTINCT FROM gl_operational_private.invoice_rule_digest(NEW)
  THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER gl_invoice_rule_guard BEFORE INSERT OR UPDATE OR DELETE ON gl_operational_private.invoice_rule_proposals FOR EACH ROW EXECUTE FUNCTION gl_operational_private.invoice_rule_guard();
CREATE TRIGGER gl_invoice_rule_no_truncate BEFORE TRUNCATE ON gl_operational_private.invoice_rule_proposals FOR EACH STATEMENT EXECUTE FUNCTION gl_operational_private.invoice_rule_guard();
CREATE FUNCTION gl_operational_private.invoice_rule_json(r gl_operational_private.invoice_rule_proposals) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('revisionId',r.id,'companyId',r.company_id,'projectId',r.project_id,'kind',r.kind,
 'ruleCode',r.rule_code,'version',r.version,'effectiveFrom',r.effective_from,'effectiveThrough',r.effective_through,
 'dateBasis',r.date_basis,'eventTimezone',r.event_timezone,'debitAccountId',r.debit_account_id,'creditAccountId',r.credit_account_id,
 'taxPolicyReference',r.tax_policy_reference,'proposalPin',r.proposal_pin,'preparedByUserId',r.prepared_by,'approvedByUserId',r.approved_by,
 'approvalReference',r.approval_reference,'policyDigest',r.policy_digest,'state',CASE WHEN r.approved_by IS NULL THEN 'PREPARED' ELSE 'APPROVED' END)
$$;
CREATE FUNCTION gl_operational_private.prepare_invoice_rule(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gl_operational_private.invoice_rule_proposals%ROWTYPE; pin text; rid uuid; debit uuid; credit uuid; f date; t date; zone text;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.invoice.rule.prepare']);
 IF jsonb_typeof(cmd) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(cmd))<>11 OR
 NOT cmd ?& ARRAY['revisionId','kind','ruleCode','version','effectiveFrom','effectiveThrough','dateBasis','eventTimezone','debitAccountId','creditAccountId','taxPolicyReference'] OR
 jsonb_typeof(cmd->'version') IS DISTINCT FROM 'number' OR (cmd->>'version') !~ '^[1-9][0-9]*$'
 THEN PERFORM gl_operational_private.hold(); END IF;
 rid:=(cmd->>'revisionId')::uuid; debit:=(cmd->>'debitAccountId')::uuid; credit:=(cmd->>'creditAccountId')::uuid;
 f:=(cmd->>'effectiveFrom')::date; t:=(cmd->>'effectiveThrough')::date; zone:=cmd->>'eventTimezone';
 IF rid IS NULL OR debit IS NULL OR credit IS NULL OR debit=credit OR f IS NULL OR t IS NULL OR f>t OR
 to_char(f,'YYYY-MM-DD') IS DISTINCT FROM cmd->>'effectiveFrom' OR to_char(t,'YYYY-MM-DD') IS DISTINCT FROM cmd->>'effectiveThrough' OR
 (zone IS NOT NULL AND (length(zone)>100 OR NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=zone))) OR
 (SELECT count(*) FROM public.gl_accounts WHERE company_id=cid AND id IN (debit,credit) AND is_active)<>2
 THEN PERFORM gl_operational_private.hold(); END IF;
 pin:=gl_operational_private.digest_json(jsonb_build_array('ACC_D01_INVOICE_RULE_PROPOSAL_V1',cid,pid,uid,cmd));
 SELECT * INTO r FROM gl_operational_private.invoice_rule_proposals WHERE id=rid;
 IF FOUND THEN
  IF r.company_id<>cid OR r.project_id<>pid OR r.prepared_by<>uid OR r.proposal_pin<>pin THEN PERFORM gl_operational_private.hold(); END IF;
 ELSE
  INSERT INTO gl_operational_private.invoice_rule_proposals(id,company_id,project_id,kind,rule_code,version,effective_from,effective_through,date_basis,event_timezone,debit_account_id,credit_account_id,tax_policy_reference,prepared_by,proposal_pin)
   VALUES(rid,cid,pid,cmd->>'kind',cmd->>'ruleCode',(cmd->>'version')::integer,f,t,cmd->>'dateBasis',zone,debit,credit,cmd->>'taxPolicyReference',uid,pin) RETURNING * INTO r;
 END IF;
 RETURN gl_operational_private.invoice_rule_json(r);
END $$;
CREATE FUNCTION gl_operational_private.review_invoice_rule(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,rid uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gl_operational_private.invoice_rule_proposals%ROWTYPE;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.invoice.rule.review']);
 SELECT * INTO r FROM gl_operational_private.invoice_rule_proposals WHERE id=rid AND company_id=cid AND project_id=pid;
 IF NOT FOUND THEN PERFORM gl_operational_private.hold(); END IF;
 RETURN gl_operational_private.invoice_rule_json(r);
END $$;
-- The canonical GL revision is immutable. An invoice revision cannot be forged
-- through the old generic or synthetic writer.
CREATE FUNCTION gl_operational_private.invoice_revision_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.source_type='OPERATIONAL_INVOICE_ACCRUAL' OR NEW.evidence_reference LIKE 'ACC_D01_INVOICE_RULE_V1:%' THEN
  IF NOT EXISTS(SELECT 1 FROM gl_operational_private.invoice_rule_proposals r WHERE r.id=NEW.id AND r.company_id=NEW.company_id
   AND r.rule_code=NEW.rule_code AND r.version=NEW.version AND r.approved_by IS NOT NULL AND NEW.source_type='OPERATIONAL_INVOICE_ACCRUAL'
   AND NEW.synthetic_mapping IS NULL AND NEW.evidence_reference='ACC_D01_INVOICE_RULE_V1:'||r.policy_digest)
  THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER gl_invoice_revision_guard BEFORE INSERT ON public.gl_rule_revisions FOR EACH ROW EXECUTE FUNCTION gl_operational_private.invoice_revision_guard();
CREATE FUNCTION gl_operational_private.approve_invoice_rule(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,rid uuid,pin text,reference text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gl_operational_private.invoice_rule_proposals%ROWTYPE;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.invoice.rule.review','accounting.operational.invoice.rule.approve']);
 PERFORM 1 FROM public.projects WHERE id=pid AND company_id=cid FOR UPDATE;
 SELECT * INTO r FROM gl_operational_private.invoice_rule_proposals WHERE id=rid AND company_id=cid AND project_id=pid FOR UPDATE;
 IF NOT FOUND OR uid=r.prepared_by OR pin IS DISTINCT FROM r.proposal_pin OR reference IS NULL OR reference<>btrim(reference) OR length(reference) NOT BETWEEN 1 AND 200
 THEN PERFORM gl_operational_private.hold(); END IF;
 IF r.approved_by IS NOT NULL THEN
  IF r.approved_by<>uid OR r.approval_reference<>reference THEN PERFORM gl_operational_private.hold(); END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM gl_operational_private.invoice_rule_proposals q WHERE q.company_id=cid AND q.project_id=pid AND q.kind=r.kind
    AND q.approved_by IS NOT NULL AND ((q.effective_from<=r.effective_through AND q.effective_through>=r.effective_from)
    OR q.date_basis<>r.date_basis OR q.event_timezone IS DISTINCT FROM r.event_timezone))
   OR (SELECT count(*) FROM public.gl_accounts WHERE company_id=cid AND id IN (r.debit_account_id,r.credit_account_id) AND is_active)<>2
  THEN PERFORM gl_operational_private.hold(); END IF;
  r.approved_by:=uid; r.approved_at:=date_trunc('milliseconds',clock_timestamp()); r.approval_reference:=reference;
  r.policy_digest:=gl_operational_private.invoice_rule_digest(r);
  UPDATE gl_operational_private.invoice_rule_proposals SET approved_by=r.approved_by,approved_at=r.approved_at,approval_reference=r.approval_reference,policy_digest=r.policy_digest WHERE id=rid;
  INSERT INTO public.gl_rule_revisions(id,company_id,rule_code,version,source_type,evidence_reference)
    VALUES(r.id,cid,r.rule_code,r.version,'OPERATIONAL_INVOICE_ACCRUAL','ACC_D01_INVOICE_RULE_V1:'||r.policy_digest);
 END IF;
 RETURN gl_operational_private.invoice_rule_json(r);
END $$;
CREATE FUNCTION gl_operational_private.invoice_revision_required() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.approved_by IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.gl_rule_revisions r WHERE r.id=NEW.id AND r.company_id=NEW.company_id
   AND r.source_type='OPERATIONAL_INVOICE_ACCRUAL' AND r.evidence_reference='ACC_D01_INVOICE_RULE_V1:'||NEW.policy_digest)
 THEN PERFORM gl_operational_private.hold(); END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER gl_invoice_revision_required AFTER UPDATE ON gl_operational_private.invoice_rule_proposals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gl_operational_private.invoice_revision_required();
-- Reserve the invoice journal namespace until a dedicated protected writer can
-- create a transaction-bound admission and independently validate tax custody.
CREATE FUNCTION gl_operational_private.invoice_journal_hold() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.source_type='OPERATIONAL_INVOICE_ACCRUAL' OR NEW.source_event_key LIKE 'OPERATIONAL_INVOICE:%'
 THEN PERFORM gl_operational_private.hold(); END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER gl_invoice_journal_hold BEFORE INSERT ON public.gl_journals FOR EACH ROW EXECUTE FUNCTION gl_operational_private.invoice_journal_hold();
REVOKE ALL ON FUNCTION gl_operational_private.invoice_rule_digest(gl_operational_private.invoice_rule_proposals),gl_operational_private.invoice_rule_json(gl_operational_private.invoice_rule_proposals),
 gl_operational_private.invoice_rule_guard(),gl_operational_private.invoice_revision_guard(),gl_operational_private.invoice_revision_required(),gl_operational_private.invoice_journal_hold(),
 gl_operational_private.prepare_invoice_rule(uuid,uuid,uuid,uuid,text,text,jsonb),gl_operational_private.review_invoice_rule(uuid,uuid,uuid,uuid,text,text,uuid),
 gl_operational_private.approve_invoice_rule(uuid,uuid,uuid,uuid,text,text,uuid,text,text) FROM PUBLIC;
COMMIT;
