-- Additive, dormant operational payment rules and credential-bound writer.
-- Private SQL custody, like xp_check_private: no ORM CRUD, seeded rules,
-- credentials, accounts, grants, permission assignments or production activation.
BEGIN;
CREATE SCHEMA gl_operational_private;
REVOKE ALL ON SCHEMA gl_operational_private FROM PUBLIC;
CREATE TABLE gl_operational_private.rule_proposals (
 id uuid PRIMARY KEY,
 company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE RESTRICT,
 project_id uuid NOT NULL,
 direction text NOT NULL CHECK(direction IN ('INBOUND','OUTBOUND')),
 rule_code varchar(50) NOT NULL CHECK(rule_code=btrim(rule_code) AND length(rule_code)>0),
 version integer NOT NULL CHECK(version>0),
 effective_from date NOT NULL,
 effective_through date NOT NULL CHECK(effective_through>=effective_from),
 debit_account_id uuid NOT NULL,
 credit_account_id uuid NOT NULL CHECK(credit_account_id<>debit_account_id),
 prepared_by uuid NOT NULL,
 prepared_at timestamptz NOT NULL,
 proposal_pin text NOT NULL CHECK(proposal_pin ~ '^[0-9a-f]{64}$'),
 approved_by uuid,
 approved_at timestamptz,
 approval_reference varchar(200),
 policy_digest text,
 CHECK((approved_by IS NULL AND approved_at IS NULL AND approval_reference IS NULL AND policy_digest IS NULL) OR
  (approved_by IS NOT NULL AND approved_at IS NOT NULL AND approval_reference IS NOT NULL AND policy_digest IS NOT NULL
   AND approved_by<>prepared_by AND approved_at>=prepared_at AND length(btrim(approval_reference))>0 AND policy_digest ~ '^[0-9a-f]{64}$')),
 UNIQUE(company_id,rule_code,version),
 FOREIGN KEY(company_id,project_id) REFERENCES public.projects(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,debit_account_id) REFERENCES public.gl_accounts(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,credit_account_id) REFERENCES public.gl_accounts(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,prepared_by) REFERENCES public.users(company_id,id) ON DELETE RESTRICT,
 FOREIGN KEY(company_id,approved_by) REFERENCES public.users(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX gl_operational_rule_scope ON gl_operational_private.rule_proposals(company_id,project_id,direction,effective_from,effective_through);
CREATE TABLE gl_operational_private.posting_admissions (
 journal_id uuid PRIMARY KEY REFERENCES public.gl_journals(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 company_id uuid NOT NULL,
 project_id uuid NOT NULL,
 payment_id uuid NOT NULL,
 revision_id uuid NOT NULL REFERENCES gl_operational_private.rule_proposals(id) ON DELETE RESTRICT,
 period_id uuid NOT NULL,
 actor_id uuid NOT NULL,
 debit_account_id uuid NOT NULL,
 credit_account_id uuid NOT NULL,
 posting_date date NOT NULL,
 amount_satang bigint NOT NULL CHECK(amount_satang BETWEEN 1 AND 999999999999999999),
 transaction_id xid8 NOT NULL,
 source_pin text NOT NULL CHECK(source_pin ~ '^[0-9a-f]{64}$'),
 review_pin text NOT NULL CHECK(review_pin ~ '^[0-9a-f]{64}$'),
 batch_review_pin text CHECK(batch_review_pin ~ '^[0-9a-f]{64}$'),
 batch_members jsonb,
 CHECK((batch_review_pin IS NULL)=(batch_members IS NULL)),
 UNIQUE(company_id,payment_id)
);
REVOKE ALL ON ALL TABLES IN SCHEMA gl_operational_private FROM PUBLIC;

CREATE FUNCTION gl_operational_private.hold() RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $gl$
BEGIN RAISE EXCEPTION 'OPERATIONAL_GL_WRITER_HOLD' USING ERRCODE='42501'; END $gl$;

-- Credentials are one-way verified against the actual live session. Neither a
-- caller's actor/role claim nor an arbitrary session UUID is a credential.
-- Fence before reading authority; app callers must also use the existing first-
-- statement authority transaction. No credential is stored in this schema.
CREATE FUNCTION gl_operational_private.assert_actor(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,required text[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
DECLARE eid uuid; actual text[];
BEGIN
 IF current_setting('transaction_isolation')<>'serializable' OR cid IS NULL OR pid IS NULL OR uid IS NULL OR sid IS NULL
 OR bearer IS NULL OR csrf IS NULL OR bearer !~ '^[A-Za-z0-9_-]{43}$' OR csrf !~ '^[A-Za-z0-9_-]{43}$'
 THEN PERFORM gl_operational_private.hold(); END IF;
 PERFORM public.xp_authority_epoch_shared(cid);
 SELECT e.id INTO eid FROM public.user_sessions s JOIN public.users u ON u.id=s.user_id
 JOIN public.companies c ON c.id=u.company_id
 JOIN public.employees e ON e.id=u.employee_id AND e.company_id=u.company_id
 WHERE s.id=sid AND u.id=uid AND u.company_id=cid AND u.is_active AND c.is_active AND c.base_currency_code='THB' AND e.is_active
 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
 AND s.token_hash=encode(sha256(convert_to(bearer,'UTF8')),'hex')
 AND s.csrf_token_hash=encode(sha256(convert_to(csrf,'UTF8')),'hex');
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM public.projects p WHERE p.id=pid AND p.company_id=cid AND p.is_active)
 OR EXISTS(SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id=ur.role_id WHERE ur.user_id=uid AND (ur.company_id<>cid OR r.company_id<>cid))
 THEN PERFORM gl_operational_private.hold(); END IF;
 SELECT coalesce(array_agg(DISTINCT pe.permission_code),'{}') INTO actual
 FROM public.user_roles ur JOIN public.roles r ON r.id=ur.role_id AND r.company_id=cid AND r.is_active
 JOIN public.role_permissions rp ON rp.role_id=r.id JOIN public.permissions pe ON pe.id=rp.permission_id
 WHERE ur.user_id=uid AND ur.company_id=cid;
 IF NOT actual @> required OR (NOT 'projects.access_all'=ANY(actual) AND NOT EXISTS(
 SELECT 1 FROM public.project_members pm WHERE pm.project_id=pid AND pm.employee_id=eid AND pm.is_active))
 THEN PERFORM gl_operational_private.hold(); END IF;
END $gl$;

CREATE FUNCTION gl_operational_private.digest_json(a jsonb) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp
AS $$ SELECT encode(sha256(convert_to(a::text,'UTF8')),'hex') $$;
-- Preserve the existing JavaScript SHA-256 wire contract exactly (no spaces
-- between individual JSON array elements, strings retain JSON escaping).
CREATE FUNCTION gl_operational_private.policy_digest(r gl_operational_private.rule_proposals) RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $gl$
 SELECT encode(sha256(convert_to('['||string_agg(x.v::text,',' ORDER BY x.n)||']','UTF8')),'hex')
 FROM json_array_elements(json_build_array(
 'OPERATIONAL_GL_POLICY_V1',r.company_id::text,r.project_id::text,r.direction,r.id::text,r.rule_code,r.version,
 'APPROVED_PAYMENT','PAYMENT_DATE',to_char(r.effective_from,'YYYY-MM-DD'),to_char(r.effective_through,'YYYY-MM-DD'),
 r.debit_account_id::text,r.credit_account_id::text,r.prepared_by::text,r.approved_by::text,r.approval_reference,
 to_char(r.approved_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) WITH ORDINALITY AS x(v,n)
$gl$;
CREATE FUNCTION gl_operational_private.policy_json(r gl_operational_private.rule_proposals) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $gl$
 SELECT jsonb_build_object('companyId',r.company_id,'projectId',r.project_id,'direction',r.direction,'revisionId',r.id,
 'ruleCode',r.rule_code,'version',r.version,'sourceEvent','APPROVED_PAYMENT','dateBasis','PAYMENT_DATE',
 'effectiveFrom',to_char(r.effective_from,'YYYY-MM-DD'),'effectiveThrough',to_char(r.effective_through,'YYYY-MM-DD'),
 'debitAccountId',r.debit_account_id,'creditAccountId',r.credit_account_id,'preparedByUserId',r.prepared_by,
 'approvedByUserId',r.approved_by,'approvalReference',r.approval_reference,
 'approvedAt',to_char(r.approved_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
$gl$;

CREATE FUNCTION gl_operational_private.rule_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $gl$
BEGIN
 IF TG_OP='DELETE' OR TG_OP='TRUNCATE' THEN PERFORM gl_operational_private.hold(); END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.approved_by IS NOT NULL THEN PERFORM gl_operational_private.hold(); END IF;
 ELSE
  IF OLD.approved_by IS NOT NULL OR NEW.approved_by IS NULL OR
   (to_jsonb(NEW)-ARRAY['approved_by','approved_at','approval_reference','policy_digest']) IS DISTINCT FROM
   (to_jsonb(OLD)-ARRAY['approved_by','approved_at','approval_reference','policy_digest'])
   OR NEW.policy_digest IS DISTINCT FROM gl_operational_private.policy_digest(NEW)
  THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 RETURN NEW;
END $gl$;
CREATE TRIGGER operational_rule_guard BEFORE INSERT OR UPDATE OR DELETE ON gl_operational_private.rule_proposals FOR EACH ROW EXECUTE FUNCTION gl_operational_private.rule_guard();
CREATE TRIGGER operational_rule_no_truncate BEFORE TRUNCATE ON gl_operational_private.rule_proposals FOR EACH STATEMENT EXECUTE FUNCTION gl_operational_private.rule_guard();

CREATE FUNCTION gl_operational_private.prepare_rule(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,cmd jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
DECLARE r gl_operational_private.rule_proposals%ROWTYPE; pin text; rid uuid; debit uuid; credit uuid; f date; t date;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.rule.prepare']);
 IF jsonb_typeof(cmd)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(cmd))<>8 OR NOT cmd ?& ARRAY['revisionId','ruleCode','version','direction','effectiveFrom','effectiveThrough','debitAccountId','creditAccountId']
 OR jsonb_typeof(cmd->'version')<>'number' OR (cmd->>'version') !~ '^[1-9][0-9]*$'
 THEN PERFORM gl_operational_private.hold(); END IF;
 rid:=(cmd->>'revisionId')::uuid; debit:=(cmd->>'debitAccountId')::uuid; credit:=(cmd->>'creditAccountId')::uuid;
 f:=(cmd->>'effectiveFrom')::date; t:=(cmd->>'effectiveThrough')::date;
 IF rid IS NULL OR debit IS NULL OR credit IS NULL OR debit=credit OR f IS NULL OR t IS NULL OR f>t
 OR to_char(f,'YYYY-MM-DD') IS DISTINCT FROM cmd->>'effectiveFrom' OR to_char(t,'YYYY-MM-DD') IS DISTINCT FROM cmd->>'effectiveThrough'
 OR NOT EXISTS(SELECT 1 FROM public.gl_accounts WHERE company_id=cid AND id=debit AND is_active)
 OR NOT EXISTS(SELECT 1 FROM public.gl_accounts WHERE company_id=cid AND id=credit AND is_active)
 THEN PERFORM gl_operational_private.hold(); END IF;
 pin:=gl_operational_private.digest_json(jsonb_build_array('OPERATIONAL_GL_PROPOSAL_V1',cid,pid,uid,cmd));
 SELECT * INTO r FROM gl_operational_private.rule_proposals WHERE id=rid;
 IF FOUND THEN
  IF r.company_id<>cid OR r.project_id<>pid OR r.prepared_by<>uid OR r.proposal_pin<>pin THEN PERFORM gl_operational_private.hold(); END IF;
 ELSE
  INSERT INTO gl_operational_private.rule_proposals(id,company_id,project_id,direction,rule_code,version,effective_from,effective_through,debit_account_id,credit_account_id,prepared_by,prepared_at,proposal_pin)
  VALUES(rid,cid,pid,cmd->>'direction',cmd->>'ruleCode',(cmd->>'version')::integer,f,t,debit,credit,uid,date_trunc('milliseconds',clock_timestamp()),pin) RETURNING * INTO r;
 END IF;
 RETURN jsonb_build_object('revisionId',r.id,'proposalPin',r.proposal_pin,'state',CASE WHEN r.approved_by IS NULL THEN 'PREPARED' ELSE 'APPROVED' END);
END $gl$;

CREATE FUNCTION gl_operational_private.review_rule(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,rid uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
DECLARE r gl_operational_private.rule_proposals%ROWTYPE;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.rule.review']);
 SELECT * INTO r FROM gl_operational_private.rule_proposals WHERE id=rid AND company_id=cid AND project_id=pid;
 IF NOT FOUND THEN PERFORM gl_operational_private.hold(); END IF;
 RETURN jsonb_build_object('revisionId',r.id,'proposalPin',r.proposal_pin,'companyId',cid,'projectId',pid,'direction',r.direction,
 'ruleCode',r.rule_code,'version',r.version,'effectiveFrom',r.effective_from,'effectiveThrough',r.effective_through,
 'debitAccountId',r.debit_account_id,'creditAccountId',r.credit_account_id,'preparedByUserId',r.prepared_by,
 'state',CASE WHEN r.approved_by IS NULL THEN 'PREPARED' ELSE 'APPROVED' END);
END $gl$;

CREATE FUNCTION gl_operational_private.revision_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
BEGIN
 IF NEW.source_type='OPERATIONAL_PAYMENT_APPROVED' OR NEW.evidence_reference LIKE 'OPERATIONAL_GL_POLICY_V1:%' THEN
  IF NOT EXISTS(SELECT 1 FROM gl_operational_private.rule_proposals r WHERE r.id=NEW.id AND r.company_id=NEW.company_id
   AND r.rule_code=NEW.rule_code AND r.version=NEW.version AND r.approved_by IS NOT NULL
   AND NEW.source_type='OPERATIONAL_PAYMENT_APPROVED' AND NEW.synthetic_mapping IS NULL
   AND NEW.evidence_reference='OPERATIONAL_GL_POLICY_V1:'||r.policy_digest)
  THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 RETURN NEW;
END $gl$;
CREATE TRIGGER gl_operational_revision_guard BEFORE INSERT ON public.gl_rule_revisions FOR EACH ROW EXECUTE FUNCTION gl_operational_private.revision_guard();
CREATE FUNCTION gl_operational_private.require_approved_revision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
BEGIN
 IF NEW.approved_by IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.gl_rule_revisions r WHERE r.id=NEW.id AND r.company_id=NEW.company_id AND r.source_type='OPERATIONAL_PAYMENT_APPROVED' AND r.evidence_reference='OPERATIONAL_GL_POLICY_V1:'||NEW.policy_digest)
 THEN PERFORM gl_operational_private.hold(); END IF;
 RETURN NULL;
END $gl$;
CREATE CONSTRAINT TRIGGER gl_operational_revision_required AFTER UPDATE ON gl_operational_private.rule_proposals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gl_operational_private.require_approved_revision();

CREATE FUNCTION gl_operational_private.approve_rule(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,rid uuid,pin text,reference text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
DECLARE r gl_operational_private.rule_proposals%ROWTYPE;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.rule.review','accounting.operational.rule.approve']);
 -- All competing revisions in this Project share a SERIALIZABLE row fence.
 PERFORM 1 FROM public.projects WHERE id=pid AND company_id=cid FOR UPDATE;
 SELECT * INTO r FROM gl_operational_private.rule_proposals WHERE id=rid AND company_id=cid AND project_id=pid FOR UPDATE;
 IF NOT FOUND OR uid=r.prepared_by OR pin IS DISTINCT FROM r.proposal_pin OR reference IS NULL OR reference<>btrim(reference) OR length(reference) NOT BETWEEN 1 AND 200
 THEN PERFORM gl_operational_private.hold(); END IF;
 IF r.approved_by IS NOT NULL THEN
  IF r.approved_by<>uid OR r.approval_reference<>reference THEN PERFORM gl_operational_private.hold(); END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM gl_operational_private.rule_proposals q WHERE q.company_id=cid AND q.project_id=pid AND q.direction=r.direction AND q.approved_by IS NOT NULL
      AND q.effective_from<=r.effective_through AND r.effective_from<=q.effective_through)
   OR NOT EXISTS(SELECT 1 FROM public.gl_accounts WHERE id=r.debit_account_id AND company_id=cid AND is_active)
   OR NOT EXISTS(SELECT 1 FROM public.gl_accounts WHERE id=r.credit_account_id AND company_id=cid AND is_active)
  THEN PERFORM gl_operational_private.hold(); END IF;
  r.approved_by:=uid; r.approved_at:=date_trunc('milliseconds',clock_timestamp()); r.approval_reference:=reference;
  r.policy_digest:=gl_operational_private.policy_digest(r);
  UPDATE gl_operational_private.rule_proposals SET approved_by=r.approved_by,approved_at=r.approved_at,approval_reference=r.approval_reference,policy_digest=r.policy_digest WHERE id=rid;
  INSERT INTO public.gl_rule_revisions(id,company_id,rule_code,version,source_type,evidence_reference)
  VALUES(r.id,cid,r.rule_code,r.version,'OPERATIONAL_PAYMENT_APPROVED','OPERATIONAL_GL_POLICY_V1:'||r.policy_digest);
 END IF;
 RETURN gl_operational_private.policy_json(r);
END $gl$;

-- DB resolves the source, rule, open/closed period, exact amount and account
-- sides itself. This is independent of the app's richer settlement review.
-- No caller-supplied amount, account, effective date or direction mapping.
CREATE FUNCTION gl_operational_private.payment_plan(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,payment_key uuid,dir text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $gl$
DECLARE p public.payments%ROWTYPE; r gl_operational_private.rule_proposals%ROWTYPE;
 per public.gl_periods%ROWTYPE; source_evidence jsonb; targets jsonb; n bigint; total numeric; action_id uuid;
BEGIN
 IF dir NOT IN ('INBOUND','OUTBOUND') OR dir IS NULL THEN PERFORM gl_operational_private.hold(); END IF;
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.preview','finance.payment.view',CASE WHEN dir='OUTBOUND' THEN 'finance.ap.view' ELSE 'finance.ar.view' END]);
 SELECT * INTO p FROM public.payments WHERE id=payment_key AND company_id=cid AND project_id=pid AND payment_direction=dir
 AND currency_code='THB' AND state='APPROVED' AND cancelled_at IS NULL AND subcontractor_id IS NULL
 AND approved_by_user_id IS NOT NULL AND created_by_user_id<>approved_by_user_id AND approved_at IS NOT NULL AND approved_at=decided_at AND amount>0;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public.subcontract_payment_allocations WHERE payment_id=payment_key) THEN PERFORM gl_operational_private.hold(); END IF;
 SELECT a.id INTO action_id FROM public.approval_instances i JOIN public.approval_steps s ON s.approval_workflow_id=i.approval_workflow_id AND s.step_no=i.current_step_no
 JOIN public.approval_actions a ON a.approval_instance_id=i.id AND a.approval_step_id=s.id
 JOIN public.users u ON u.id=a.action_by_user_id AND u.company_id=cid
 WHERE i.id=p.approval_instance_id AND i.company_id=cid AND i.entity_type='PAYMENT' AND i.entity_id=p.id AND i.approval_state='APPROVED' AND i.completed_at IS NOT NULL
 AND a.action='APPROVE' AND a.action_by_user_id=p.approved_by_user_id AND a.action_at=p.approved_at AND a.payment_decision_order IS NOT NULL;
 IF NOT FOUND THEN PERFORM gl_operational_private.hold(); END IF;
 SELECT count(*) INTO n FROM gl_operational_private.rule_proposals q WHERE q.company_id=cid AND q.project_id=pid AND q.direction=dir AND q.approved_at<=clock_timestamp() AND p.payment_date BETWEEN q.effective_from AND q.effective_through;
 IF n<>1 THEN PERFORM gl_operational_private.hold(); END IF;
 SELECT * INTO r FROM gl_operational_private.rule_proposals q WHERE q.company_id=cid AND q.project_id=pid AND q.direction=dir AND q.approved_at<=clock_timestamp() AND p.payment_date BETWEEN q.effective_from AND q.effective_through;
 IF r.policy_digest IS DISTINCT FROM gl_operational_private.policy_digest(r) OR NOT EXISTS(SELECT 1 FROM public.gl_rule_revisions gr WHERE gr.id=r.id AND gr.company_id=cid AND gr.source_type='OPERATIONAL_PAYMENT_APPROVED' AND gr.rule_code=r.rule_code AND gr.version=r.version AND gr.evidence_reference='OPERATIONAL_GL_POLICY_V1:'||r.policy_digest AND gr.synthetic_mapping IS NULL)
 OR (SELECT count(*) FROM public.gl_accounts WHERE company_id=cid AND id IN (r.debit_account_id,r.credit_account_id) AND is_active)<>2 THEN PERFORM gl_operational_private.hold(); END IF;
 SELECT count(*) INTO n FROM public.gl_periods q WHERE q.company_id=cid AND p.payment_date BETWEEN q.start_date AND q.end_date;
 IF n<>1 THEN PERFORM gl_operational_private.hold(); END IF;
 SELECT * INTO per FROM public.gl_periods q WHERE q.company_id=cid AND p.payment_date BETWEEN q.start_date AND q.end_date;
 IF dir='OUTBOUND' THEN
  IF p.supplier_id IS NULL OR p.customer_id IS NOT NULL OR EXISTS(SELECT 1 FROM public.client_receipt_allocations WHERE payment_id=p.id) THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT count(*),sum(a.allocated_amount),jsonb_agg(to_jsonb(a) ORDER BY a.id) INTO n,total,source_evidence FROM public.supplier_payment_allocations a WHERE a.payment_id=p.id;
  IF n NOT BETWEEN 1 AND 1000 OR total IS DISTINCT FROM p.amount OR EXISTS(
   SELECT 1 FROM public.supplier_payment_allocations a JOIN public.supplier_invoices i ON i.id=a.supplier_invoice_id
   WHERE a.payment_id=p.id AND (i.company_id<>cid OR i.project_id<>pid OR i.supplier_id<>p.supplier_id OR i.currency_code<>'THB' OR i.state<>'APPROVED'
   OR NOT public.xp_finance_invoice_legacy_allowed(i.id,cid,pid,p.supplier_id)
   OR (SELECT coalesce(sum(x.allocated_amount),0) FROM public.supplier_payment_allocations x JOIN public.payments y ON y.id=x.payment_id WHERE x.supplier_invoice_id=i.id AND y.state='APPROVED')>i.total_amount
   OR EXISTS(SELECT 1 FROM public.supplier_payment_allocations x JOIN public.payments y ON y.id=x.payment_id WHERE x.supplier_invoice_id=i.id AND y.state='APPROVED' AND (y.company_id<>cid OR y.project_id<>pid OR y.supplier_id IS DISTINCT FROM p.supplier_id OR y.payment_direction<>'OUTBOUND' OR y.currency_code<>'THB'))))
  THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT jsonb_agg(jsonb_build_array(i.id,i.total_amount,i.approval_instance_id,x.id,x.payment_id,x.allocated_amount,y.state,y.approved_at) ORDER BY i.id,x.id)
  INTO targets FROM public.supplier_invoices i JOIN public.supplier_payment_allocations x ON x.supplier_invoice_id=i.id
  JOIN public.payments y ON y.id=x.payment_id WHERE y.state='APPROVED' AND EXISTS(SELECT 1 FROM public.supplier_payment_allocations a WHERE a.payment_id=p.id AND a.supplier_invoice_id=i.id);
 ELSE
  IF p.customer_id IS NULL OR p.supplier_id IS NOT NULL OR EXISTS(SELECT 1 FROM public.supplier_payment_allocations WHERE payment_id=p.id) THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT count(*),sum(a.allocated_amount),jsonb_agg(to_jsonb(a) ORDER BY a.id) INTO n,total,source_evidence FROM public.client_receipt_allocations a WHERE a.payment_id=p.id;
  IF n NOT BETWEEN 1 AND 1000 OR total IS DISTINCT FROM p.amount OR EXISTS(
   SELECT 1 FROM public.client_receipt_allocations a JOIN public.client_invoices i ON i.id=a.client_invoice_id WHERE a.payment_id=p.id AND
   (i.company_id<>cid OR i.project_id<>pid OR i.customer_id<>p.customer_id OR i.currency_code<>'THB' OR NOT (
    (i.state='APPROVED' AND NOT EXISTS(SELECT 1 FROM public.client_billing_issuances WHERE client_invoice_id=i.id)) OR
    (i.state='ISSUED' AND i.approval_instance_id IS NULL AND (SELECT count(*) FROM public.client_billing_issuances WHERE client_invoice_id=i.id)=1
     AND EXISTS(SELECT 1 FROM public.client_billing_issuances x JOIN public.client_billing_confirmations c ON c.id=x.confirmation_id
     WHERE x.client_invoice_id=i.id AND x.company_id=cid AND x.project_id=pid AND c.client_invoice_id=i.id AND c.company_id=cid AND c.project_id=pid
     AND c.confirmed_by_user_id<>x.issued_by_user_id AND c.snapshot_hash=x.snapshot_hash AND c.snapshot_hash=encode(sha256(convert_to(c.snapshot::text,'UTF8')),'hex')
     AND (SELECT count(*)=1 AND coalesce(bool_and(au.actor_user_id=c.confirmed_by_user_id AND au.new_values=jsonb_build_object('confirmationId',c.id::text,'snapshotHash',c.snapshot_hash,'arRecognized',false,'issued',false)),false)
      FROM public.audit_logs au WHERE au.company_id=cid AND au.entity_type='CLIENT_INVOICE' AND au.entity_id=i.id AND au.action='BILLING_CONFIRMATION_EVIDENCE' AND au.new_values->>'confirmationId'=c.id::text)
     AND (SELECT count(*)=1 AND coalesce(bool_and(au.actor_user_id=x.issued_by_user_id AND au.new_values=jsonb_build_object('issuanceId',x.id::text,'confirmationId',c.id::text,'snapshotHash',x.snapshot_hash,'glPosted',false)),false)
      FROM public.audit_logs au WHERE au.company_id=cid AND au.entity_type='CLIENT_INVOICE' AND au.entity_id=i.id AND au.action='BILLING_ISSUED'))))
   OR (SELECT coalesce(sum(x.allocated_amount),0) FROM public.client_receipt_allocations x JOIN public.payments y ON y.id=x.payment_id WHERE x.client_invoice_id=i.id AND y.state='APPROVED')>i.total_amount
   OR EXISTS(SELECT 1 FROM public.client_receipt_allocations x JOIN public.payments y ON y.id=x.payment_id WHERE x.client_invoice_id=i.id AND y.state='APPROVED' AND (y.company_id<>cid OR y.project_id<>pid OR y.customer_id IS DISTINCT FROM p.customer_id OR y.payment_direction<>'INBOUND' OR y.currency_code<>'THB'))))
  THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT jsonb_agg(jsonb_build_array(i.id,i.total_amount,i.state,i.approval_instance_id,x.id,x.payment_id,x.allocated_amount,y.state,y.approved_at,iss.id,iss.snapshot_hash) ORDER BY i.id,x.id)
  INTO targets FROM public.client_invoices i JOIN public.client_receipt_allocations x ON x.client_invoice_id=i.id JOIN public.payments y ON y.id=x.payment_id
  LEFT JOIN public.client_billing_issuances iss ON iss.client_invoice_id=i.id
  WHERE y.state='APPROVED' AND EXISTS(SELECT 1 FROM public.client_receipt_allocations a WHERE a.payment_id=p.id AND a.client_invoice_id=i.id);
 END IF;
 RETURN jsonb_build_object('policy',gl_operational_private.policy_json(r),'periodId',per.id,'postingDate',p.payment_date,'amount',p.amount::text,
 'makerId',p.created_by_user_id,
 'sourcePin',gl_operational_private.digest_json(jsonb_build_array('OPERATIONAL_PAYMENT_DB_PIN_V1',p.id,p.company_id,p.project_id,p.payment_direction,p.payment_date,p.amount,p.supplier_id,p.customer_id,p.approval_instance_id,action_id,p.created_by_user_id,p.approved_by_user_id,p.approved_at,r.policy_digest,per.id,source_evidence,targets)));
END $gl$;

-- Only a protected function can create an admission for this exact transaction.
-- Public row guards bind the header and each line to that admission; the older
-- synthetic ledger remains untouched and cannot claim this source-key namespace.
CREATE FUNCTION gl_operational_private.journal_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
DECLARE a gl_operational_private.posting_admissions%ROWTYPE;
BEGIN
 -- No operational reversal route is approved: nothing may reverse an
 -- operational journal, whatever source the reversing row claims.
 IF NEW.reverses_journal_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.gl_journals o WHERE o.id=NEW.reverses_journal_id
  AND o.source_type IN ('OPERATIONAL_PAYMENT_APPROVED','OPERATIONAL_INVOICE_ACCRUAL')) THEN PERFORM gl_operational_private.hold(); END IF;
 IF NEW.source_type='OPERATIONAL_PAYMENT_APPROVED' OR NEW.source_event_key LIKE 'OPERATIONAL_PAYMENT:%' THEN
  SELECT * INTO a FROM gl_operational_private.posting_admissions WHERE journal_id=NEW.id AND transaction_id=pg_current_xact_id();
  IF NOT FOUND OR NEW.company_id<>a.company_id OR NEW.period_id<>a.period_id OR NEW.rule_revision_id<>a.revision_id OR NEW.actor_user_id<>a.actor_id
   OR NEW.source_event_key<>'OPERATIONAL_PAYMENT:'||a.payment_id::text OR NEW.source_type<>'OPERATIONAL_PAYMENT_APPROVED' OR NEW.currency_code<>'THB'
   OR NEW.posting_date<>a.posting_date OR NEW.draft_revision_id IS NOT NULL OR NEW.reverses_journal_id IS NOT NULL THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 RETURN NEW;
END $gl$;
CREATE TRIGGER gl_operational_journal_guard BEFORE INSERT OR UPDATE ON public.gl_journals FOR EACH ROW EXECUTE FUNCTION gl_operational_private.journal_guard();
CREATE FUNCTION gl_operational_private.line_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
DECLARE a gl_operational_private.posting_admissions%ROWTYPE;
BEGIN
 IF EXISTS(SELECT 1 FROM public.gl_journals WHERE id=NEW.journal_id AND source_type='OPERATIONAL_PAYMENT_APPROVED') THEN
  SELECT * INTO a FROM gl_operational_private.posting_admissions WHERE journal_id=NEW.journal_id AND transaction_id=pg_current_xact_id();
  IF NOT FOUND OR NEW.company_id<>a.company_id OR NEW.project_id IS DISTINCT FROM a.project_id OR NEW.amount_satang<>a.amount_satang
   OR NOT ((NEW.line_no=1 AND NEW.side='DEBIT' AND NEW.account_id=a.debit_account_id) OR (NEW.line_no=2 AND NEW.side='CREDIT' AND NEW.account_id=a.credit_account_id))
  THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 RETURN NEW;
END $gl$;
CREATE TRIGGER gl_operational_line_guard BEFORE INSERT ON public.gl_journal_lines FOR EACH ROW EXECUTE FUNCTION gl_operational_private.line_guard();

CREATE FUNCTION gl_operational_private.append_payment(cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,payment_key uuid,dir text,source_pin text,review_pin text,batch_pin text,members jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
DECLARE p jsonb; r jsonb; rid uuid; per uuid; journal uuid; amt bigint; posting date; receipt jsonb; expected_batch text; member_count bigint;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.post']);
 -- Payment cancellation runs at Read Committed, so Serializable alone cannot
 -- detect it. Lock the row until commit: an earlier or open cancellation makes
 -- this posting fail, and a later one waits and then meets the posted guard.
 PERFORM 1 FROM public.payments WHERE id=payment_key AND company_id=cid AND project_id=pid FOR SHARE;
 p:=gl_operational_private.payment_plan(cid,pid,uid,sid,bearer,csrf,payment_key,dir);
 IF (p->>'makerId')::uuid=uid OR source_pin IS DISTINCT FROM p->>'sourcePin' OR review_pin IS NULL OR review_pin !~ '^[0-9a-f]{64}$' OR (batch_pin IS NOT NULL AND batch_pin !~ '^[0-9a-f]{64}$') THEN PERFORM gl_operational_private.hold(); END IF;
 r:=p->'policy';rid:=(r->>'revisionId')::uuid;per:=(p->>'periodId')::uuid;posting:=(p->>'postingDate')::date;amt:=((p->>'amount')::numeric*100)::bigint;
 IF (batch_pin IS NULL)<>(members IS NULL) THEN PERFORM gl_operational_private.hold(); END IF;
 IF members IS NOT NULL THEN
  IF jsonb_typeof(members)<>'array' OR jsonb_array_length(members) NOT BETWEEN 2 AND 20 OR EXISTS(
    SELECT 1 FROM jsonb_array_elements(members) x(v) WHERE jsonb_typeof(x.v)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(x.v))<>3
     OR NOT x.v ?& ARRAY['paymentId','direction','reviewPin'] OR jsonb_typeof(x.v->'paymentId')<>'string' OR jsonb_typeof(x.v->'direction')<>'string' OR jsonb_typeof(x.v->'reviewPin')<>'string' OR (x.v->>'paymentId') !~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
     OR (x.v->>'direction') NOT IN ('INBOUND','OUTBOUND') OR (x.v->>'reviewPin') !~ '^[a-f0-9]{64}$')
  THEN PERFORM gl_operational_private.hold(); END IF;
  SELECT count(DISTINCT x.v->>'paymentId'),encode(sha256(convert_to(replace(json_build_array('OPERATIONAL_PAYMENT_BATCH_V1',per::text,
    json_agg(json_build_array(cid::text,pid::text,x.v->>'paymentId',x.v->>'direction',x.v->>'reviewPin') ORDER BY x.v->>'paymentId') )::text,' ',''),'UTF8')),'hex')
  INTO member_count,expected_batch FROM jsonb_array_elements(members) x(v);
  IF member_count<>jsonb_array_length(members) OR expected_batch IS DISTINCT FROM batch_pin OR NOT EXISTS(
   SELECT 1 FROM jsonb_array_elements(members) x(v) WHERE x.v->>'paymentId'=payment_key::text AND x.v->>'direction'=dir AND x.v->>'reviewPin'=review_pin)
  THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 journal:=gen_random_uuid();
 INSERT INTO gl_operational_private.posting_admissions(journal_id,company_id,project_id,payment_id,revision_id,period_id,actor_id,debit_account_id,credit_account_id,posting_date,amount_satang,transaction_id,source_pin,review_pin,batch_review_pin,batch_members)
 VALUES(journal,cid,pid,payment_key,rid,per,uid,(r->>'debitAccountId')::uuid,(r->>'creditAccountId')::uuid,posting,amt,pg_current_xact_id(),source_pin,review_pin,batch_pin,members);
 INSERT INTO public.gl_journals(id,company_id,period_id,rule_revision_id,source_event_key,source_type,posting_date,currency_code,actor_user_id)
 VALUES(journal,cid,per,rid,'OPERATIONAL_PAYMENT:'||payment_key::text,'OPERATIONAL_PAYMENT_APPROVED',posting,'THB',uid);
 INSERT INTO public.gl_journal_lines(id,company_id,journal_id,line_no,account_id,project_id,side,amount_satang) VALUES
 (gen_random_uuid(),cid,journal,1,(r->>'debitAccountId')::uuid,pid,'DEBIT',amt),(gen_random_uuid(),cid,journal,2,(r->>'creditAccountId')::uuid,pid,'CREDIT',amt);
 UPDATE public.gl_journals SET sealed_at=clock_timestamp() WHERE id=journal;
 receipt:=jsonb_build_object('sourceEventKey','OPERATIONAL_PAYMENT:'||payment_key::text,'ruleRevisionId',rid,'ruleDigest',(SELECT policy_digest FROM gl_operational_private.rule_proposals WHERE id=rid),
 'reviewPin',review_pin,'periodId',per,'postingDate',to_char(posting,'YYYY-MM-DD'),'paymentId',payment_key);
 IF batch_pin IS NOT NULL THEN receipt:=receipt||jsonb_build_object('batchReviewPin',batch_pin); END IF;
 INSERT INTO public.audit_logs(id,company_id,entity_type,entity_id,action,actor_user_id,new_values)
 VALUES(gen_random_uuid(),cid,'GL_OPERATIONAL_JOURNAL',journal,'POST',uid,receipt);
 RETURN journal;
END $gl$;
-- Deferred membership validation cannot be evaded by calling just one SQL
-- member writer and committing. Every declared member must seal in this tx.
CREATE FUNCTION gl_operational_private.require_complete_batch() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
BEGIN
 IF NEW.batch_review_pin IS NOT NULL AND (
  (SELECT count(*) FROM gl_operational_private.posting_admissions a WHERE a.company_id=NEW.company_id AND a.project_id=NEW.project_id AND a.period_id=NEW.period_id
     AND a.actor_id=NEW.actor_id AND a.transaction_id=NEW.transaction_id AND a.batch_review_pin=NEW.batch_review_pin AND a.batch_members=NEW.batch_members)<>jsonb_array_length(NEW.batch_members)
  OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.batch_members) x(v) WHERE NOT EXISTS(
   SELECT 1 FROM gl_operational_private.posting_admissions a JOIN public.payments p ON p.id=a.payment_id JOIN public.gl_journals j ON j.id=a.journal_id
   WHERE a.company_id=NEW.company_id AND a.project_id=NEW.project_id AND a.period_id=NEW.period_id AND a.actor_id=NEW.actor_id AND a.transaction_id=NEW.transaction_id
    AND a.batch_review_pin=NEW.batch_review_pin AND a.batch_members=NEW.batch_members AND a.payment_id::text=x.v->>'paymentId' AND p.payment_direction=x.v->>'direction' AND a.review_pin=x.v->>'reviewPin' AND j.sealed_at IS NOT NULL)))
 THEN PERFORM gl_operational_private.hold(); END IF;
 RETURN NULL;
END $gl$;
CREATE CONSTRAINT TRIGGER gl_operational_batch_complete AFTER INSERT ON gl_operational_private.posting_admissions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gl_operational_private.require_complete_batch();
CREATE FUNCTION gl_operational_private.admission_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $gl$
BEGIN PERFORM gl_operational_private.hold(); RETURN NULL; END $gl$;
CREATE TRIGGER gl_operational_admission_immutable BEFORE UPDATE OR DELETE ON gl_operational_private.posting_admissions FOR EACH ROW EXECUTE FUNCTION gl_operational_private.admission_immutable();
CREATE TRIGGER gl_operational_admission_no_truncate BEFORE TRUNCATE ON gl_operational_private.posting_admissions FOR EACH STATEMENT EXECUTE FUNCTION gl_operational_private.admission_immutable();
-- Existing audit history semantics remain unchanged for every other entity.
CREATE FUNCTION gl_operational_private.audit_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
DECLARE a gl_operational_private.posting_admissions%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' AND OLD.entity_type='GL_OPERATIONAL_JOURNAL' THEN PERFORM gl_operational_private.hold(); END IF;
 IF TG_OP<>'DELETE' AND NEW.entity_type='GL_OPERATIONAL_JOURNAL' THEN
  SELECT * INTO a FROM gl_operational_private.posting_admissions WHERE journal_id=NEW.entity_id AND transaction_id=pg_current_xact_id();
  IF TG_OP<>'INSERT' OR NOT FOUND OR NEW.action<>'POST' OR NEW.company_id<>a.company_id OR NEW.actor_user_id<>a.actor_id
   OR NEW.new_values->>'reviewPin' IS DISTINCT FROM a.review_pin OR NEW.new_values->>'batchReviewPin' IS DISTINCT FROM a.batch_review_pin
   OR EXISTS(SELECT 1 FROM public.audit_logs WHERE entity_type='GL_OPERATIONAL_JOURNAL' AND entity_id=NEW.entity_id)
  THEN PERFORM gl_operational_private.hold(); END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $gl$;
CREATE TRIGGER gl_operational_audit_guard BEFORE INSERT OR UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION gl_operational_private.audit_guard();
CREATE FUNCTION gl_operational_private.posted_payment_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
BEGIN
 IF NEW.state IS DISTINCT FROM OLD.state AND EXISTS(SELECT 1 FROM gl_operational_private.posting_admissions a WHERE a.company_id=OLD.company_id AND a.payment_id=OLD.id)
 THEN PERFORM gl_operational_private.hold(); END IF;
 RETURN NEW;
END $gl$;
CREATE TRIGGER gl_operational_posted_payment_guard BEFORE UPDATE OF state ON public.payments FOR EACH ROW EXECUTE FUNCTION gl_operational_private.posted_payment_guard();
CREATE FUNCTION gl_operational_private.audit_truncate_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
BEGIN
 IF EXISTS(SELECT 1 FROM gl_operational_private.posting_admissions) THEN PERFORM gl_operational_private.hold(); END IF;
 RETURN NULL;
END $gl$;
CREATE TRIGGER gl_operational_audit_no_truncate BEFORE TRUNCATE ON public.audit_logs FOR EACH STATEMENT EXECUTE FUNCTION gl_operational_private.audit_truncate_guard();
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA gl_operational_private FROM PUBLIC;
COMMIT;
