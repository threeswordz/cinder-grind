-- ACC05 bounded invoice VAT allocation: no seeded rate, real rule, grant,
-- filing or statutory document-content verification. Forward-only extension.
BEGIN;
ALTER TABLE gl_operational_private.invoice_rule_proposals
 ADD COLUMN vat_account_id uuid,
 ADD COLUMN vat_treatment text,
 ADD CONSTRAINT invoice_rule_vat_account_fk FOREIGN KEY(company_id,vat_account_id) REFERENCES public.gl_accounts(company_id,id) ON DELETE RESTRICT,
 ADD CONSTRAINT invoice_rule_vat_shape CHECK((vat_account_id IS NULL AND vat_treatment IS NULL) OR
 (vat_account_id IS NOT NULL AND vat_treatment IS NOT NULL AND vat_account_id NOT IN (debit_account_id,credit_account_id) AND
 ((kind='AP' AND vat_treatment='VAT_INPUT') OR (kind='AR' AND vat_treatment='VAT_OUTPUT'))));
-- The existing immutable proposal pin binds the complete submitted JSON,
-- including the explicit VAT allocation. Existing V1 pin/receipt unchanged.
CREATE OR REPLACE FUNCTION gl_operational_private.invoice_rule_json(r gl_operational_private.invoice_rule_proposals) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('revisionId',r.id,'companyId',r.company_id,'projectId',r.project_id,'kind',r.kind,
 'ruleCode',r.rule_code,'version',r.version,'effectiveFrom',r.effective_from,'effectiveThrough',r.effective_through,
 'dateBasis',r.date_basis,'eventTimezone',r.event_timezone,'debitAccountId',r.debit_account_id,'creditAccountId',r.credit_account_id,
 'taxPolicyReference',r.tax_policy_reference,'proposalPin',r.proposal_pin,'preparedByUserId',r.prepared_by,'approvedByUserId',r.approved_by,
 'approvalReference',r.approval_reference,'policyDigest',r.policy_digest,'state',CASE WHEN r.approved_by IS NULL THEN 'PREPARED' ELSE 'APPROVED' END)||CASE WHEN r.vat_account_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('vatAllocation',jsonb_build_object('treatment',r.vat_treatment,'accountId',r.vat_account_id)) END
$$;
CREATE OR REPLACE FUNCTION gl_operational_private.prepare_invoice_rule(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gl_operational_private.invoice_rule_proposals%ROWTYPE; pin text; rid uuid; debit uuid; credit uuid; f date; t date; zone text; vat uuid; treatment text; allocation jsonb;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.invoice.rule.prepare']);
 IF jsonb_typeof(cmd) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(cmd)) NOT IN (11,12) OR ((SELECT count(*) FROM jsonb_object_keys(cmd))=12 AND NOT cmd ? 'vatAllocation') OR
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
 IF cmd ? 'vatAllocation' THEN
  PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.tax.review']);
  allocation:=cmd->'vatAllocation';
  IF jsonb_typeof(allocation) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(allocation))<>2 OR NOT allocation ?& ARRAY['treatment','accountId'] THEN PERFORM gl_operational_private.hold(); END IF;
  vat:=(allocation->>'accountId')::uuid; treatment:=allocation->>'treatment';
  IF vat IS NULL OR vat IN (debit,credit) OR treatment IS DISTINCT FROM (CASE cmd->>'kind' WHEN 'AP' THEN 'VAT_INPUT' WHEN 'AR' THEN 'VAT_OUTPUT' END) OR
   NOT EXISTS(SELECT 1 FROM public.gl_accounts WHERE company_id=cid AND id=vat AND is_active) THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 pin:=gl_operational_private.digest_json(jsonb_build_array('ACC_D01_INVOICE_RULE_PROPOSAL_V1',cid,pid,uid,cmd));
 SELECT * INTO r FROM gl_operational_private.invoice_rule_proposals WHERE id=rid;
 IF FOUND THEN
  IF r.company_id<>cid OR r.project_id<>pid OR r.prepared_by<>uid OR r.proposal_pin<>pin THEN PERFORM gl_operational_private.hold(); END IF;
 ELSE
  INSERT INTO gl_operational_private.invoice_rule_proposals(id,company_id,project_id,kind,rule_code,version,effective_from,effective_through,date_basis,event_timezone,debit_account_id,credit_account_id,tax_policy_reference,prepared_by,proposal_pin,vat_account_id,vat_treatment)
   VALUES(rid,cid,pid,cmd->>'kind',cmd->>'ruleCode',(cmd->>'version')::integer,f,t,cmd->>'dateBasis',zone,debit,credit,cmd->>'taxPolicyReference',uid,pin,vat,treatment) RETURNING * INTO r;
 END IF;
 RETURN gl_operational_private.invoice_rule_json(r);
END $$;
CREATE OR REPLACE FUNCTION gl_operational_private.approve_invoice_rule(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,rid uuid,pin text,reference text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gl_operational_private.invoice_rule_proposals%ROWTYPE;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.invoice.rule.review','accounting.operational.invoice.rule.approve']);
 PERFORM 1 FROM public.projects WHERE id=pid AND company_id=cid FOR UPDATE;
 SELECT * INTO r FROM gl_operational_private.invoice_rule_proposals WHERE id=rid AND company_id=cid AND project_id=pid FOR UPDATE;
 IF NOT FOUND OR uid=r.prepared_by OR pin IS DISTINCT FROM r.proposal_pin OR reference IS NULL OR reference<>btrim(reference) OR length(reference) NOT BETWEEN 1 AND 200
 THEN PERFORM gl_operational_private.hold(); END IF;
 IF r.vat_account_id IS NOT NULL THEN PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.tax.review']); END IF;
 IF r.approved_by IS NOT NULL THEN
  IF r.approved_by<>uid OR r.approval_reference<>reference THEN PERFORM gl_operational_private.hold(); END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM gl_operational_private.invoice_rule_proposals q WHERE q.company_id=cid AND q.project_id=pid AND q.kind=r.kind
    AND q.approved_by IS NOT NULL AND ((q.effective_from<=r.effective_through AND q.effective_through>=r.effective_from)
    OR q.date_basis<>r.date_basis OR q.event_timezone IS DISTINCT FROM r.event_timezone))
   OR (SELECT count(*) FROM public.gl_accounts WHERE company_id=cid AND id IN (r.debit_account_id,r.credit_account_id,r.vat_account_id) AND is_active)<>(CASE WHEN r.vat_account_id IS NULL THEN 2 ELSE 3 END)
  THEN PERFORM gl_operational_private.hold(); END IF;
  r.approved_by:=uid; r.approved_at:=date_trunc('milliseconds',clock_timestamp()); r.approval_reference:=reference;
  r.policy_digest:=gl_operational_private.invoice_rule_digest(r);
  UPDATE gl_operational_private.invoice_rule_proposals SET approved_by=r.approved_by,approved_at=r.approved_at,approval_reference=r.approval_reference,policy_digest=r.policy_digest WHERE id=rid;
  INSERT INTO public.gl_rule_revisions(id,company_id,rule_code,version,source_type,evidence_reference)
    VALUES(r.id,cid,r.rule_code,r.version,'OPERATIONAL_INVOICE_ACCRUAL','ACC_D01_INVOICE_RULE_V1:'||r.policy_digest);
 END IF;
 RETURN gl_operational_private.invoice_rule_json(r);
END $$;

ALTER TABLE gl_operational_private.invoice_posting_admissions DROP CONSTRAINT invoice_posting_admissions_tax_disposition_check,
 ADD CONSTRAINT invoice_posting_admissions_tax_disposition_check CHECK(tax_disposition IN ('GROSS_ONLY_NO_SEPARATE_TAX_LINES','DECLARED_VAT_SEPARATE_LINES'));
CREATE FUNCTION gl_operational_private.invoice_tax_admission_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE r gl_operational_private.invoice_rule_proposals%ROWTYPE; x jsonb;
BEGIN
 SELECT * INTO r FROM gl_operational_private.invoice_rule_proposals WHERE id=NEW.revision_id AND company_id=NEW.company_id AND project_id=NEW.project_id AND kind=NEW.kind;
 IF NOT FOUND OR r.approved_by IS NULL THEN PERFORM gl_operational_private.hold(); END IF;
 IF r.vat_account_id IS NULL THEN
  IF NEW.tax_disposition<>'GROSS_ONLY_NO_SEPARATE_TAX_LINES' THEN PERFORM gl_operational_private.hold(); END IF;
 ELSE
  x:=NEW.receipt->'vatAllocation';
  IF NEW.tax_disposition<>'DECLARED_VAT_SEPARATE_LINES' OR x->>'taxAccountId' IS DISTINCT FROM r.vat_account_id::text OR x->>'treatment' IS DISTINCT FROM r.vat_treatment OR
    x->>'debitAccountId' IS DISTINCT FROM r.debit_account_id::text OR x->>'creditAccountId' IS DISTINCT FROM r.credit_account_id::text OR
    coalesce(x->>'baseSatang','') !~ '^[1-9][0-9]{0,17}$' OR coalesce(x->>'taxSatang','') !~ '^[1-9][0-9]{0,17}$' OR
    (x->>'baseSatang')::numeric+(x->>'taxSatang')::numeric<>NEW.amount_satang THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER invoice_tax_admission_guard BEFORE INSERT ON gl_operational_private.invoice_posting_admissions FOR EACH ROW EXECUTE FUNCTION gl_operational_private.invoice_tax_admission_guard();
-- Canonical source/approval/issuance/recognition and gross amount are still
-- independently derived by invoice_plan. Only declared exact amounts enter
-- this proposal; no calculation from a rate, tax point or external document.
CREATE FUNCTION gl_operational_private.invoice_vat_plan(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,iid uuid,dir text,rid uuid,ev jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE p jsonb; r gl_operational_private.invoice_rule_proposals%ROWTYPE; base bigint; tax bigint; d date; x jsonb; gross bigint;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.tax.review']);
 p:=gl_operational_private.invoice_plan(cid,pid,uid,sid,bearer,csrf,iid,dir,rid);
 SELECT * INTO r FROM gl_operational_private.invoice_rule_proposals WHERE id=rid AND company_id=cid AND project_id=pid AND kind=dir AND approved_by IS NOT NULL;
 IF NOT FOUND OR r.vat_account_id IS NULL OR NOT EXISTS(SELECT 1 FROM public.gl_accounts WHERE company_id=cid AND id=r.vat_account_id AND is_active) OR
 jsonb_typeof(ev) IS DISTINCT FROM 'object' OR (SELECT count(*) FROM jsonb_object_keys(ev))<>4 OR NOT ev ?& ARRAY['documentReference','documentDate','base','tax'] OR
 jsonb_typeof(ev->'base') IS DISTINCT FROM 'string' OR jsonb_typeof(ev->'tax') IS DISTINCT FROM 'string' OR
 coalesce(ev->>'base','') !~ '^(0|[1-9][0-9]{0,15})\.[0-9]{2}$' OR coalesce(ev->>'tax','') !~ '^(0|[1-9][0-9]{0,15})\.[0-9]{2}$' OR
 jsonb_typeof(ev->'documentReference') IS DISTINCT FROM 'string' OR length(ev->>'documentReference') NOT BETWEEN 1 AND 200 OR ev->>'documentReference'<>btrim(ev->>'documentReference') OR
 jsonb_typeof(ev->'documentDate') IS DISTINCT FROM 'string' OR coalesce(ev->>'documentDate','') !~ '^\d{4}-\d{2}-\d{2}$' THEN PERFORM gl_operational_private.hold(); END IF;
 d:=(ev->>'documentDate')::date; base:=((ev->>'base')::numeric*100)::bigint; tax:=((ev->>'tax')::numeric*100)::bigint; gross:=((p->>'amount')::numeric*100)::bigint;
 IF to_char(d,'YYYY-MM-DD') IS DISTINCT FROM ev->>'documentDate' OR base<=0 OR tax<=0 OR base+tax<>gross THEN PERFORM gl_operational_private.hold(); END IF;
 x:=jsonb_build_object('treatment',r.vat_treatment,'taxAccountId',r.vat_account_id,'debitAccountId',r.debit_account_id,'creditAccountId',r.credit_account_id,
 'documentReference',ev->>'documentReference','documentDate',d,'baseSatang',base::text,'taxSatang',tax::text);
 RETURN p||jsonb_build_object('vatAllocation',x,'taxReviewPin',gl_operational_private.digest_json(jsonb_build_array('ACC05_INVOICE_VAT_REVIEW_V1',p->>'sourcePin',p->>'ruleDigest',x)));
END $$;
-- The exact admissible lines for both versions; no caller-provided amount,
-- side, account or line sequence bypasses the same protected journal trigger.
CREATE FUNCTION gl_operational_private.invoice_admitted_lines(a gl_operational_private.invoice_posting_admissions)
RETURNS TABLE(line_no integer,account_id uuid,side text,amount_satang bigint) LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT 1,a.debit_account_id,'DEBIT',CASE WHEN a.tax_disposition='DECLARED_VAT_SEPARATE_LINES' AND a.kind='AP' THEN (a.receipt->'vatAllocation'->>'baseSatang')::bigint ELSE a.amount_satang END
 UNION ALL SELECT 2,a.credit_account_id,'CREDIT',CASE WHEN a.tax_disposition='DECLARED_VAT_SEPARATE_LINES' AND a.kind='AR' THEN (a.receipt->'vatAllocation'->>'baseSatang')::bigint ELSE a.amount_satang END
 UNION ALL SELECT 3,(a.receipt->'vatAllocation'->>'taxAccountId')::uuid,CASE WHEN a.kind='AP' THEN 'DEBIT' ELSE 'CREDIT' END,(a.receipt->'vatAllocation'->>'taxSatang')::bigint WHERE a.tax_disposition='DECLARED_VAT_SEPARATE_LINES'
$$;
CREATE OR REPLACE FUNCTION gl_operational_private.invoice_line_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a gl_operational_private.invoice_posting_admissions%ROWTYPE;
BEGIN
 IF EXISTS(SELECT 1 FROM public.gl_journals WHERE id=NEW.journal_id AND source_type='OPERATIONAL_INVOICE_ACCRUAL') THEN
  SELECT * INTO a FROM gl_operational_private.invoice_posting_admissions WHERE journal_id=NEW.journal_id AND transaction_id=pg_current_xact_id();
  IF NOT FOUND OR NEW.company_id<>a.company_id OR NEW.project_id IS DISTINCT FROM a.project_id OR NOT EXISTS(SELECT 1 FROM gl_operational_private.invoice_admitted_lines(a) l WHERE l.line_no=NEW.line_no AND l.account_id=NEW.account_id AND l.side=NEW.side::text AND l.amount_satang=NEW.amount_satang)
  THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION gl_operational_private.validate_and_post_invoice_vat(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,iid uuid,dir text,rid uuid,ev jsonb,expected_pin text,evidence text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE p jsonb; a gl_operational_private.invoice_posting_admissions%ROWTYPE; j uuid; per uuid; posting date; amt bigint; receipt jsonb;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.post','accounting.operational.invoice.validate']);
 IF expected_pin IS NULL OR expected_pin !~ '^[0-9a-f]{64}$' OR evidence IS NULL OR length(evidence) NOT BETWEEN 1 AND 200 OR evidence<>btrim(evidence)
   THEN PERFORM gl_operational_private.hold(); END IF;
 p:=gl_operational_private.invoice_vat_plan(cid,pid,uid,sid,bearer,csrf,iid,dir,rid,ev);
 IF p->>'taxReviewPin' IS DISTINCT FROM expected_pin OR ((p->>'makerId')::uuid=uid OR (p->>'creatorId')::uuid=uid) THEN PERFORM gl_operational_private.hold(); END IF;
 per:=(p->>'periodId')::uuid; posting:=(p->>'postingDate')::date; amt:=((p->>'amount')::numeric*100)::bigint;
 receipt:=jsonb_build_object('sourceEventKey','OPERATIONAL_INVOICE:'||dir||':'||iid::text,'invoiceId',iid,'kind',dir,'projectId',pid,'ruleRevisionId',rid,
 'ruleDigest',p->>'ruleDigest','sourcePin',p->>'sourcePin','periodId',per,'postingDate',posting,'amountSatang',amt::text,'taxPolicyReference',p->>'taxPolicyReference',
 'accountingEvidenceReference',evidence,'taxDisposition','DECLARED_VAT_SEPARATE_LINES','validatedByUserId',uid,'vatAllocation',p->'vatAllocation','taxReviewPin',expected_pin);
 SELECT * INTO a FROM gl_operational_private.invoice_posting_admissions WHERE company_id=cid AND kind=dir AND invoice_id=iid;
 IF FOUND THEN
  IF a.actor_id<>uid OR a.receipt IS DISTINCT FROM receipt OR NOT EXISTS(SELECT 1 FROM public.gl_journals g WHERE g.id=a.journal_id AND g.company_id=cid AND g.sealed_at IS NOT NULL
   AND g.source_type='OPERATIONAL_INVOICE_ACCRUAL' AND g.source_event_key=receipt->>'sourceEventKey' AND g.period_id=per AND g.rule_revision_id=rid AND g.actor_user_id=uid AND g.posting_date=posting AND g.currency_code='THB' AND g.reverses_journal_id IS NULL AND g.draft_revision_id IS NULL)
   OR (SELECT count(*) FROM public.gl_journal_lines l WHERE l.journal_id=a.journal_id)<>3
   OR (SELECT count(*) FROM public.gl_journal_lines l WHERE l.journal_id=a.journal_id AND l.company_id=cid AND l.project_id=pid AND EXISTS(SELECT 1 FROM gl_operational_private.invoice_admitted_lines(a) al WHERE al.line_no=l.line_no AND al.account_id=l.account_id AND al.side=l.side::text AND al.amount_satang=l.amount_satang))<>3
   OR NOT (SELECT count(*)=1 AND coalesce(bool_and(x.actor_user_id=uid AND x.new_values=receipt),false) FROM public.audit_logs x WHERE x.company_id=cid AND x.entity_type='GL_OPERATIONAL_INVOICE' AND x.entity_id=a.journal_id AND x.action='VALIDATE_AND_POST')
  THEN PERFORM gl_operational_private.hold(); END IF;
  RETURN receipt||jsonb_build_object('journalId',a.journal_id,'state','REPLAYED');
 END IF;
 IF (p->>'periodClosed')::boolean THEN PERFORM gl_operational_private.hold(); END IF;
 j:=gen_random_uuid();
 INSERT INTO gl_operational_private.invoice_posting_admissions(journal_id,company_id,project_id,invoice_id,kind,revision_id,period_id,actor_id,debit_account_id,credit_account_id,posting_date,amount_satang,transaction_id,source_pin,evidence_reference,tax_disposition,receipt)
 VALUES(j,cid,pid,iid,dir,rid,per,uid,(p->>'debitAccountId')::uuid,(p->>'creditAccountId')::uuid,posting,amt,pg_current_xact_id(),p->>'sourcePin',evidence,'DECLARED_VAT_SEPARATE_LINES',receipt) RETURNING * INTO a;
 INSERT INTO public.gl_journals(id,company_id,period_id,rule_revision_id,source_event_key,source_type,posting_date,currency_code,actor_user_id)
 VALUES(j,cid,per,rid,receipt->>'sourceEventKey','OPERATIONAL_INVOICE_ACCRUAL',posting,'THB',uid);
 INSERT INTO public.gl_journal_lines(id,company_id,journal_id,line_no,account_id,project_id,side,amount_satang) SELECT gen_random_uuid(),cid,j,l.line_no,l.account_id,pid,l.side,l.amount_satang FROM gl_operational_private.invoice_admitted_lines(a) l;
 UPDATE public.gl_journals SET sealed_at=clock_timestamp() WHERE id=j;
 INSERT INTO public.audit_logs(id,company_id,entity_type,entity_id,action,actor_user_id,new_values) VALUES(gen_random_uuid(),cid,'GL_OPERATIONAL_INVOICE',j,'VALIDATE_AND_POST',uid,receipt);
 RETURN receipt||jsonb_build_object('journalId',j,'state','POSTED');
END $$;
REVOKE ALL ON FUNCTION gl_operational_private.invoice_tax_admission_guard(),gl_operational_private.invoice_vat_plan(uuid,uuid,uuid,uuid,text,text,uuid,text,uuid,jsonb),gl_operational_private.invoice_admitted_lines(gl_operational_private.invoice_posting_admissions),gl_operational_private.validate_and_post_invoice_vat(uuid,uuid,uuid,uuid,text,text,uuid,text,uuid,jsonb,text,text) FROM PUBLIC;
COMMIT;
