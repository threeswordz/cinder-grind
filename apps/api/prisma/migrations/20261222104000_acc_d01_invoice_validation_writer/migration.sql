-- ACC-D01 bounded automatic invoice journal: a credential-verified Accounting
-- actor explicitly attests a two-line gross treatment for these exact source
-- facts. No inferred tax rate, tax split, policy, real grants or activation.
BEGIN;
CREATE TABLE gl_operational_private.invoice_posting_admissions (
 journal_id uuid PRIMARY KEY REFERENCES public.gl_journals(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 company_id uuid NOT NULL, project_id uuid NOT NULL, invoice_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('AP','AR')),
 revision_id uuid NOT NULL REFERENCES gl_operational_private.invoice_rule_proposals(id) ON DELETE RESTRICT,
 period_id uuid NOT NULL, actor_id uuid NOT NULL, debit_account_id uuid NOT NULL, credit_account_id uuid NOT NULL,
 posting_date date NOT NULL, amount_satang bigint NOT NULL CHECK(amount_satang BETWEEN 1 AND 999999999999999999),
 transaction_id xid8 NOT NULL, source_pin text NOT NULL CHECK(source_pin ~ '^[0-9a-f]{64}$'),
 evidence_reference text NOT NULL CHECK(length(evidence_reference) BETWEEN 1 AND 200 AND evidence_reference=btrim(evidence_reference)),
 tax_disposition text NOT NULL CHECK(tax_disposition='GROSS_ONLY_NO_SEPARATE_TAX_LINES'),
 receipt jsonb NOT NULL,
 UNIQUE(company_id,kind,invoice_id)
);
REVOKE ALL ON gl_operational_private.invoice_posting_admissions FROM PUBLIC;
CREATE TRIGGER invoice_admission_immutable BEFORE UPDATE OR DELETE ON gl_operational_private.invoice_posting_admissions FOR EACH ROW EXECUTE FUNCTION gl_operational_private.admission_immutable();
CREATE TRIGGER invoice_admission_no_truncate BEFORE TRUNCATE ON gl_operational_private.invoice_posting_admissions FOR EACH STATEMENT EXECUTE FUNCTION gl_operational_private.admission_immutable();

-- Independent DB derivation: do not accept caller-supplied source facts, date,
-- amount, account IDs, or approval identity. The canonical source is immutable
-- after approval/issuance; include approval, item and audit evidence in the pin.
CREATE FUNCTION gl_operational_private.invoice_plan(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,iid uuid,dir text,rid uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE ap public.supplier_invoices%ROWTYPE; ar public.client_invoices%ROWTYPE;
 r gl_operational_private.invoice_rule_proposals%ROWTYPE; per public.gl_periods%ROWTYPE;
 inst public.approval_instances%ROWTYPE; conf public.client_billing_confirmations%ROWTYPE; iss public.client_billing_issuances%ROWTYPE;
 maker uuid; checker uuid; creator uuid; event_at timestamptz; inv_date date; posting date; amt numeric; n bigint; total numeric;
 header jsonb; items jsonb; actions jsonb; audits jsonb; source jsonb;
BEGIN
 IF dir IS NULL OR dir NOT IN ('AP','AR') OR iid IS NULL OR rid IS NULL THEN PERFORM gl_operational_private.hold(); END IF;
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.preview','accounting.operational.invoice.rule.review',
   CASE WHEN dir='AP' THEN 'finance.ap.view' ELSE 'finance.ar.view' END,
   CASE WHEN dir='AP' THEN 'finance.supplier_invoice.view' ELSE 'finance.client_invoice.view' END]);
 SELECT * INTO r FROM gl_operational_private.invoice_rule_proposals WHERE id=rid AND company_id=cid AND project_id=pid AND kind=dir AND approved_by IS NOT NULL;
 IF NOT FOUND OR r.policy_digest IS DISTINCT FROM gl_operational_private.invoice_rule_digest(r)
 OR NOT EXISTS(SELECT 1 FROM public.gl_rule_revisions g WHERE g.id=r.id AND g.company_id=cid AND g.source_type='OPERATIONAL_INVOICE_ACCRUAL'
 AND g.rule_code=r.rule_code AND g.version=r.version AND g.evidence_reference='ACC_D01_INVOICE_RULE_V1:'||r.policy_digest AND g.synthetic_mapping IS NULL)
 OR (SELECT count(*) FROM public.gl_accounts WHERE company_id=cid AND id IN (r.debit_account_id,r.credit_account_id) AND is_active)<>2 THEN PERFORM gl_operational_private.hold(); END IF;
 IF dir='AP' THEN
  SELECT * INTO ap FROM public.supplier_invoices WHERE id=iid AND company_id=cid AND project_id=pid AND currency_code='THB' AND state='APPROVED'
    AND total_amount>0 AND approved_by_user_id IS NOT NULL AND approved_by_user_id<>created_by_user_id AND approved_at IS NOT NULL AND approved_at=decided_at;
  IF NOT FOUND OR NOT public.xp_finance_invoice_legacy_allowed(iid,cid,pid,ap.supplier_id) THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT * INTO inst FROM public.approval_instances WHERE id=ap.approval_instance_id AND company_id=cid AND entity_type='SUPPLIER_INVOICE' AND entity_id=iid AND approval_state='APPROVED' AND completed_at IS NOT NULL;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.approval_workflows w WHERE w.id=inst.approval_workflow_id AND w.company_id=cid AND w.entity_type='SUPPLIER_INVOICE') THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT count(*),jsonb_agg(to_jsonb(a) ORDER BY a.id) INTO n,actions FROM public.approval_actions a WHERE a.approval_instance_id=inst.id;
  IF n NOT BETWEEN 1 AND 100 OR EXISTS(SELECT 1 FROM public.approval_actions a
    LEFT JOIN public.approval_steps s ON s.id=a.approval_step_id LEFT JOIN public.users u ON u.id=a.action_by_user_id
    WHERE a.approval_instance_id=inst.id AND (s.approval_workflow_id IS DISTINCT FROM inst.approval_workflow_id OR s.step_no>inst.current_step_no OR s.step_no<1
     OR u.company_id IS DISTINCT FROM cid OR a.action<>'APPROVE' OR a.action_by_user_id=ap.created_by_user_id))
   OR (SELECT count(*) FROM public.approval_actions a JOIN public.approval_steps s ON s.id=a.approval_step_id WHERE a.approval_instance_id=inst.id AND s.step_no=inst.current_step_no AND a.action='APPROVE' AND a.action_by_user_id=ap.approved_by_user_id)<>1
   OR EXISTS(SELECT 1 FROM public.approval_actions a WHERE a.approval_instance_id=inst.id GROUP BY a.approval_step_id,a.action_by_user_id,a.action HAVING count(*)>1)
   THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT count(*),jsonb_agg(to_jsonb(a) ORDER BY a.id) INTO n,audits FROM public.audit_logs a WHERE a.company_id=cid AND a.entity_type='SUPPLIER_INVOICE' AND a.entity_id=iid AND a.action='APPROVE';
  IF n NOT BETWEEN 1 AND 100 OR EXISTS(SELECT 1 FROM public.audit_logs a LEFT JOIN public.users u ON u.id=a.actor_user_id WHERE a.company_id=cid AND a.entity_type='SUPPLIER_INVOICE' AND a.entity_id=iid AND a.action='APPROVE' AND u.company_id IS DISTINCT FROM cid)
    OR NOT EXISTS(SELECT 1 FROM public.audit_logs a WHERE a.company_id=cid AND a.entity_type='SUPPLIER_INVOICE' AND a.entity_id=iid AND a.action='APPROVE' AND a.actor_user_id=ap.approved_by_user_id)
  THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT count(*),sum(i.amount),jsonb_agg(to_jsonb(i) ORDER BY i.line_no,i.id) INTO n,total,items FROM public.supplier_invoice_items i WHERE i.company_id=cid AND i.project_id=pid AND i.supplier_invoice_id=iid AND i.amount>0 AND i.line_no>0;
  IF n<>(SELECT count(*) FROM public.supplier_invoice_items WHERE supplier_invoice_id=iid) THEN PERFORM gl_operational_private.hold(); END IF;
  creator:=ap.created_by_user_id; maker:=ap.created_by_user_id; checker:=ap.approved_by_user_id; event_at:=ap.approved_at; inv_date:=ap.invoice_date; amt:=ap.total_amount;
  header:=to_jsonb(ap); source:=jsonb_build_array(to_jsonb(inst),actions,audits);
 ELSE
  -- DEC-047: only confirmed issuance; no legacy approval inference or second
  -- billing approval. Confirmation + issuance receipts and exact immutable
  -- invoice snapshot are required, not just an ISSUED status.
  SELECT * INTO ar FROM public.client_invoices WHERE id=iid AND company_id=cid AND project_id=pid AND currency_code='THB' AND state='ISSUED' AND approval_instance_id IS NULL AND total_amount>0;
  IF NOT FOUND THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT * INTO iss FROM public.client_billing_issuances WHERE company_id=cid AND project_id=pid AND client_invoice_id=iid;
  IF NOT FOUND OR (SELECT count(*) FROM public.client_billing_issuances WHERE client_invoice_id=iid)<>1 THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT * INTO conf FROM public.client_billing_confirmations WHERE id=iss.confirmation_id AND company_id=cid AND project_id=pid AND client_invoice_id=iid
    AND confirmed_by_user_id<>iss.issued_by_user_id AND snapshot_hash=iss.snapshot_hash AND snapshot_hash=encode(sha256(convert_to(snapshot::text,'UTF8')),'hex');
  IF NOT FOUND OR conf.snapshot->>'companyId' IS DISTINCT FROM cid::text OR conf.snapshot->>'projectId' IS DISTINCT FROM pid::text OR conf.snapshot->>'invoiceId' IS DISTINCT FROM iid::text
    OR conf.snapshot->>'customerId' IS DISTINCT FROM ar.customer_id::text OR conf.snapshot->>'invoiceNumber' IS DISTINCT FROM ar.client_invoice_number
    OR conf.snapshot->>'invoiceDate' IS DISTINCT FROM to_char(ar.invoice_date,'YYYY-MM-DD') OR conf.snapshot->>'dueDate' IS DISTINCT FROM to_char(ar.due_date,'YYYY-MM-DD')
    OR conf.snapshot->>'currency' IS DISTINCT FROM 'THB' OR conf.snapshot->>'totalAmount' IS DISTINCT FROM ar.total_amount::text
    OR conf.snapshot->>'updatedAt' IS DISTINCT FROM to_char(ar.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') THEN PERFORM gl_operational_private.hold(); END IF;
  IF NOT (SELECT count(*)=1 AND coalesce(bool_and(au.actor_user_id=conf.confirmed_by_user_id AND au.new_values=jsonb_build_object('confirmationId',conf.id::text,'snapshotHash',conf.snapshot_hash,'arRecognized',false,'issued',false)),false)
    FROM public.audit_logs au WHERE au.company_id=cid AND au.entity_type='CLIENT_INVOICE' AND au.entity_id=iid AND au.action='BILLING_CONFIRMATION_EVIDENCE' AND au.new_values->>'confirmationId'=conf.id::text)
   OR NOT (SELECT count(*)=1 AND coalesce(bool_and(au.actor_user_id=iss.issued_by_user_id AND au.new_values=jsonb_build_object('issuanceId',iss.id::text,'confirmationId',conf.id::text,'snapshotHash',conf.snapshot_hash,'glPosted',false)),false)
    FROM public.audit_logs au WHERE au.company_id=cid AND au.entity_type='CLIENT_INVOICE' AND au.entity_id=iid AND au.action='BILLING_ISSUED') THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT count(*),sum(i.amount),jsonb_agg(jsonb_build_object('id',i.id,'lineNo',i.line_no,'description',i.description,'amount',i.amount::text,
    'updatedAt',to_char(i.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) ORDER BY i.line_no,i.id) INTO n,total,items
  FROM public.client_invoice_items i WHERE i.company_id=cid AND i.project_id=pid AND i.client_invoice_id=iid AND i.amount>0 AND i.line_no>0;
  IF n<>(SELECT count(*) FROM public.client_invoice_items WHERE client_invoice_id=iid) OR items IS DISTINCT FROM conf.snapshot->'lines' THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) INTO audits FROM public.audit_logs a WHERE a.company_id=cid AND a.entity_type='CLIENT_INVOICE' AND a.entity_id=iid AND
    (a.action='BILLING_ISSUED' OR a.action='BILLING_CONFIRMATION_EVIDENCE' AND a.new_values->>'confirmationId'=conf.id::text);
  creator:=ar.created_by_user_id; maker:=conf.confirmed_by_user_id; checker:=iss.issued_by_user_id; event_at:=iss.issued_at; inv_date:=ar.invoice_date; amt:=ar.total_amount;
  header:=to_jsonb(ar); source:=jsonb_build_array(to_jsonb(conf),to_jsonb(iss),audits);
 END IF;
 IF n NOT BETWEEN 1 AND 1000 OR total IS DISTINCT FROM amt OR event_at IS NULL OR amt*100 NOT BETWEEN 1 AND 999999999999999999 THEN PERFORM gl_operational_private.hold(); END IF;
 posting:=CASE WHEN r.date_basis='INVOICE_DATE' THEN inv_date ELSE (event_at AT TIME ZONE r.event_timezone)::date END;
 IF posting IS NULL OR posting NOT BETWEEN r.effective_from AND r.effective_through OR
 (SELECT count(*) FROM public.gl_periods WHERE company_id=cid AND posting BETWEEN start_date AND end_date)<>1 THEN PERFORM gl_operational_private.hold(); END IF;
 SELECT * INTO per FROM public.gl_periods WHERE company_id=cid AND posting BETWEEN start_date AND end_date;
 RETURN jsonb_build_object('companyId',cid,'projectId',pid,'invoiceId',iid,'kind',dir,'revisionId',rid,'periodId',per.id,'postingDate',posting,
   'amount',amt::text,'makerId',maker,'creatorId',creator,'checkerId',checker,'debitAccountId',r.debit_account_id,'creditAccountId',r.credit_account_id,'ruleDigest',r.policy_digest,
   'taxPolicyReference',r.tax_policy_reference,'periodClosed',per.closed_at IS NOT NULL,
   'sourcePin',gl_operational_private.digest_json(jsonb_build_array('ACC_D01_INVOICE_DB_PLAN_V1',cid,pid,iid,dir,rid,r.policy_digest,per.id,per.start_date,per.end_date,posting,header,items,source)));
END $$;

-- Transaction-bound guard supersedes the previous absolute INSERT hold only
-- for this verified invoice admission. No caller may insert arbitrary lines.
CREATE OR REPLACE FUNCTION gl_operational_private.invoice_journal_hold() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a gl_operational_private.invoice_posting_admissions%ROWTYPE;
BEGIN
 IF NEW.source_type='OPERATIONAL_INVOICE_ACCRUAL' OR NEW.source_event_key LIKE 'OPERATIONAL_INVOICE:%' THEN
  SELECT * INTO a FROM gl_operational_private.invoice_posting_admissions WHERE journal_id=NEW.id AND transaction_id=pg_current_xact_id();
  IF NOT FOUND OR NEW.company_id<>a.company_id OR NEW.period_id<>a.period_id OR NEW.rule_revision_id<>a.revision_id OR NEW.actor_user_id<>a.actor_id
    OR NEW.source_event_key<>'OPERATIONAL_INVOICE:'||a.kind||':'||a.invoice_id::text OR NEW.source_type<>'OPERATIONAL_INVOICE_ACCRUAL' OR NEW.currency_code<>'THB'
    OR NEW.posting_date<>a.posting_date OR NEW.draft_revision_id IS NOT NULL OR NEW.reverses_journal_id IS NOT NULL THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER gl_invoice_journal_update_guard BEFORE UPDATE ON public.gl_journals FOR EACH ROW EXECUTE FUNCTION gl_operational_private.invoice_journal_hold();
CREATE FUNCTION gl_operational_private.invoice_line_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a gl_operational_private.invoice_posting_admissions%ROWTYPE;
BEGIN
 IF EXISTS(SELECT 1 FROM public.gl_journals WHERE id=NEW.journal_id AND source_type='OPERATIONAL_INVOICE_ACCRUAL') THEN
  SELECT * INTO a FROM gl_operational_private.invoice_posting_admissions WHERE journal_id=NEW.journal_id AND transaction_id=pg_current_xact_id();
  IF NOT FOUND OR NEW.company_id<>a.company_id OR NEW.project_id IS DISTINCT FROM a.project_id OR NEW.amount_satang<>a.amount_satang
   OR NOT ((NEW.line_no=1 AND NEW.side='DEBIT' AND NEW.account_id=a.debit_account_id) OR (NEW.line_no=2 AND NEW.side='CREDIT' AND NEW.account_id=a.credit_account_id))
  THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER gl_invoice_line_guard BEFORE INSERT ON public.gl_journal_lines FOR EACH ROW EXECUTE FUNCTION gl_operational_private.invoice_line_guard();
CREATE FUNCTION gl_operational_private.invoice_audit_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE a gl_operational_private.invoice_posting_admissions%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' AND OLD.entity_type='GL_OPERATIONAL_INVOICE' THEN PERFORM gl_operational_private.hold(); END IF;
 IF TG_OP<>'DELETE' AND NEW.entity_type='GL_OPERATIONAL_INVOICE' THEN
  SELECT * INTO a FROM gl_operational_private.invoice_posting_admissions WHERE journal_id=NEW.entity_id AND transaction_id=pg_current_xact_id();
  IF TG_OP<>'INSERT' OR NOT FOUND OR NEW.company_id<>a.company_id OR NEW.actor_user_id<>a.actor_id OR NEW.action<>'VALIDATE_AND_POST'
    OR NEW.new_values IS DISTINCT FROM a.receipt OR EXISTS(SELECT 1 FROM public.audit_logs WHERE entity_type='GL_OPERATIONAL_INVOICE' AND entity_id=NEW.entity_id)
  THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
CREATE TRIGGER gl_invoice_audit_guard BEFORE INSERT OR UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION gl_operational_private.invoice_audit_guard();
CREATE FUNCTION gl_operational_private.invoice_audit_truncate_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM gl_operational_private.invoice_posting_admissions) THEN PERFORM gl_operational_private.hold(); END IF; RETURN NULL;
END $$;
CREATE TRIGGER gl_invoice_audit_no_truncate BEFORE TRUNCATE ON public.audit_logs FOR EACH STATEMENT EXECUTE FUNCTION gl_operational_private.invoice_audit_truncate_guard();

CREATE FUNCTION gl_operational_private.validate_and_post_invoice(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,iid uuid,dir text,rid uuid,expected_pin text,evidence text,disposition text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE p jsonb; a gl_operational_private.invoice_posting_admissions%ROWTYPE; j uuid; per uuid; posting date; amt bigint; receipt jsonb;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.post','accounting.operational.invoice.validate']);
 IF expected_pin IS NULL OR expected_pin !~ '^[0-9a-f]{64}$' OR evidence IS NULL OR length(evidence) NOT BETWEEN 1 AND 200 OR evidence<>btrim(evidence)
  OR disposition IS DISTINCT FROM 'GROSS_ONLY_NO_SEPARATE_TAX_LINES' THEN PERFORM gl_operational_private.hold(); END IF;
 p:=gl_operational_private.invoice_plan(cid,pid,uid,sid,bearer,csrf,iid,dir,rid);
 IF p->>'sourcePin' IS DISTINCT FROM expected_pin OR ((p->>'makerId')::uuid=uid OR (p->>'creatorId')::uuid=uid) THEN PERFORM gl_operational_private.hold(); END IF;
 per:=(p->>'periodId')::uuid; posting:=(p->>'postingDate')::date; amt:=((p->>'amount')::numeric*100)::bigint;
 receipt:=jsonb_build_object('sourceEventKey','OPERATIONAL_INVOICE:'||dir||':'||iid::text,'invoiceId',iid,'kind',dir,'projectId',pid,'ruleRevisionId',rid,
 'ruleDigest',p->>'ruleDigest','sourcePin',expected_pin,'periodId',per,'postingDate',posting,'amountSatang',amt::text,'taxPolicyReference',p->>'taxPolicyReference',
 'accountingEvidenceReference',evidence,'taxDisposition',disposition,'validatedByUserId',uid);
 SELECT * INTO a FROM gl_operational_private.invoice_posting_admissions WHERE company_id=cid AND kind=dir AND invoice_id=iid;
 IF FOUND THEN
  IF a.actor_id<>uid OR a.receipt IS DISTINCT FROM receipt OR NOT EXISTS(SELECT 1 FROM public.gl_journals g WHERE g.id=a.journal_id AND g.company_id=cid AND g.sealed_at IS NOT NULL
   AND g.source_type='OPERATIONAL_INVOICE_ACCRUAL' AND g.source_event_key=receipt->>'sourceEventKey' AND g.period_id=per AND g.rule_revision_id=rid AND g.actor_user_id=uid AND g.posting_date=posting AND g.currency_code='THB' AND g.reverses_journal_id IS NULL AND g.draft_revision_id IS NULL)
   OR (SELECT count(*) FROM public.gl_journal_lines l WHERE l.journal_id=a.journal_id)<>2
   OR (SELECT count(*) FROM public.gl_journal_lines l WHERE l.journal_id=a.journal_id AND l.company_id=cid AND l.project_id=pid AND l.amount_satang=amt AND
    ((l.line_no=1 AND l.side='DEBIT' AND l.account_id=a.debit_account_id) OR (l.line_no=2 AND l.side='CREDIT' AND l.account_id=a.credit_account_id)))<>2
   OR NOT (SELECT count(*)=1 AND coalesce(bool_and(x.actor_user_id=uid AND x.new_values=receipt),false) FROM public.audit_logs x WHERE x.company_id=cid AND x.entity_type='GL_OPERATIONAL_INVOICE' AND x.entity_id=a.journal_id AND x.action='VALIDATE_AND_POST')
  THEN PERFORM gl_operational_private.hold(); END IF;
  RETURN receipt||jsonb_build_object('journalId',a.journal_id,'state','REPLAYED');
 END IF;
 IF (p->>'periodClosed')::boolean THEN PERFORM gl_operational_private.hold(); END IF;
 j:=gen_random_uuid();
 INSERT INTO gl_operational_private.invoice_posting_admissions(journal_id,company_id,project_id,invoice_id,kind,revision_id,period_id,actor_id,debit_account_id,credit_account_id,posting_date,amount_satang,transaction_id,source_pin,evidence_reference,tax_disposition,receipt)
 VALUES(j,cid,pid,iid,dir,rid,per,uid,(p->>'debitAccountId')::uuid,(p->>'creditAccountId')::uuid,posting,amt,pg_current_xact_id(),expected_pin,evidence,disposition,receipt);
 INSERT INTO public.gl_journals(id,company_id,period_id,rule_revision_id,source_event_key,source_type,posting_date,currency_code,actor_user_id)
 VALUES(j,cid,per,rid,receipt->>'sourceEventKey','OPERATIONAL_INVOICE_ACCRUAL',posting,'THB',uid);
 INSERT INTO public.gl_journal_lines(id,company_id,journal_id,line_no,account_id,project_id,side,amount_satang) VALUES
 (gen_random_uuid(),cid,j,1,(p->>'debitAccountId')::uuid,pid,'DEBIT',amt),(gen_random_uuid(),cid,j,2,(p->>'creditAccountId')::uuid,pid,'CREDIT',amt);
 UPDATE public.gl_journals SET sealed_at=clock_timestamp() WHERE id=j;
 INSERT INTO public.audit_logs(id,company_id,entity_type,entity_id,action,actor_user_id,new_values) VALUES(gen_random_uuid(),cid,'GL_OPERATIONAL_INVOICE',j,'VALIDATE_AND_POST',uid,receipt);
 RETURN receipt||jsonb_build_object('journalId',j,'state','POSTED');
END $$;
REVOKE ALL ON FUNCTION gl_operational_private.invoice_plan(uuid,uuid,uuid,uuid,text,text,uuid,text,uuid),
 gl_operational_private.validate_and_post_invoice(uuid,uuid,uuid,uuid,text,text,uuid,text,uuid,text,text,text),gl_operational_private.invoice_line_guard(),
 gl_operational_private.invoice_audit_guard(),gl_operational_private.invoice_audit_truncate_guard() FROM PUBLIC;
COMMIT;
