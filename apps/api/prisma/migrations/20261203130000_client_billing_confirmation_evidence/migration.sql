-- ACC03 / DEC-047: immutable scoped billing confirmation EVIDENCE ONLY.
-- No new invoice state, AR/GL recognition, role assignment, route or runtime grant.
-- Forward-only, held pending native proof and the complete issuance successor.
BEGIN;
CREATE TABLE public.client_billing_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  project_id uuid NOT NULL,
  client_invoice_id uuid NOT NULL,
  confirmed_by_user_id uuid NOT NULL,
  request_key varchar(120) NOT NULL CHECK (request_key ~ '^[A-Za-z0-9._:-]{1,120}$'),
  source_document_ids uuid[] NOT NULL CHECK (cardinality(source_document_ids) BETWEEN 1 AND 50),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='object'),
  snapshot_hash varchar(64) NOT NULL CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
  confirmed_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT client_billing_confirmation_invoice_fk FOREIGN KEY(company_id,project_id,client_invoice_id)
    REFERENCES public.client_invoices(company_id,project_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT client_billing_confirmation_actor_fk FOREIGN KEY(company_id,confirmed_by_user_id)
    REFERENCES public.users(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT client_billing_confirmation_request_key UNIQUE(company_id,confirmed_by_user_id,request_key),
  CONSTRAINT client_billing_confirmation_snapshot_key UNIQUE(company_id,project_id,client_invoice_id,snapshot_hash)
);
-- Metadata only. The snapshot does not attest the contents of a document,
-- a customer's acceptance, installment semantics, tax or retention policy.
-- The caller must first establish current actor and exact Project authority.
CREATE FUNCTION public.client_billing_confirmation_snapshot(cid uuid,pid uuid,iid uuid,docs uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $body$
DECLARE inv record; lines jsonb; sources jsonb; n bigint; summed numeric; source_count bigint;
BEGIN
  IF docs IS NULL OR cardinality(docs) NOT BETWEEN 1 AND 50 OR
     array_position(docs,NULL) IS NOT NULL OR
     (SELECT count(DISTINCT v) FROM unnest(docs) AS a(v)) <> cardinality(docs)
  THEN RETURN NULL; END IF;
  SELECT i.* INTO inv FROM public.client_invoices i
    JOIN public.companies c ON c.id=i.company_id AND c.is_active AND c.base_currency_code='THB'
    JOIN public.projects p ON p.id=i.project_id AND p.company_id=i.company_id AND p.is_active
    JOIN public.customers cu ON cu.id=i.customer_id AND cu.company_id=i.company_id AND cu.is_active
    WHERE i.id=iid AND i.company_id=cid AND i.project_id=pid AND p.customer_id=i.customer_id
      AND i.state='DRAFT' AND i.currency_code='THB' AND i.total_amount>0
      AND i.approval_instance_id IS NULL AND i.submitted_by_user_id IS NULL AND i.submitted_at IS NULL
      AND i.approved_by_user_id IS NULL AND i.approved_at IS NULL AND i.decided_at IS NULL
      AND i.rejected_by_user_id IS NULL AND i.rejected_at IS NULL AND i.rejection_reason IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT count(*),sum(l.amount),jsonb_agg(jsonb_build_object(
      'id',l.id,'lineNo',l.line_no,'description',l.description,'amount',l.amount::text,
      'updatedAt',to_char(l.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      ORDER BY l.line_no,l.id)
    INTO n,summed,lines FROM public.client_invoice_items l
    WHERE l.company_id=cid AND l.project_id=pid AND l.client_invoice_id=iid;
  IF n NOT BETWEEN 1 AND 1000 OR summed IS DISTINCT FROM inv.total_amount THEN RETURN NULL; END IF;
  -- Conservative first increment: only directly linked Project documents
  -- with no other links or protected attachment ownership. No raw BOQ reveal.
  SELECT count(*),jsonb_agg(jsonb_build_object(
      'id',d.id,'checksum',d.checksum,'size',d.file_size_bytes,'documentTypeId',d.document_type_id,
      'updatedAt',to_char(d.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) ORDER BY d.id)
    INTO source_count,sources
    FROM public.documents d JOIN public.document_types dt
      ON dt.id=d.document_type_id AND dt.company_id=cid AND dt.is_active
    WHERE d.company_id=cid AND d.id=ANY(docs) AND d.is_active
      AND d.checksum ~ '^[a-f0-9]{64}$' AND d.file_size_bytes>0
      AND EXISTS (SELECT 1 FROM public.document_links l WHERE l.document_id=d.id AND l.entity_type='PROJECT' AND l.entity_id=pid)
      AND NOT EXISTS (SELECT 1 FROM public.document_links l WHERE l.document_id=d.id AND (l.entity_type<>'PROJECT' OR l.entity_id<>pid))
      AND NOT EXISTS (SELECT 1 FROM public.hr_document_attachments a WHERE a.document_id=d.id)
      AND NOT EXISTS (SELECT 1 FROM public.xp_root_document_owners a WHERE a.document_id=d.id)
      AND NOT EXISTS (SELECT 1 FROM public.xp_po_dispatch_attachments a WHERE a.document_id=d.id);
  IF source_count IS DISTINCT FROM cardinality(docs)::bigint THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('version',1,'companyId',cid,'projectId',pid,'invoiceId',iid,
    'customerId',inv.customer_id,'invoiceNumber',inv.client_invoice_number,
    'invoiceDate',to_char(inv.invoice_date,'YYYY-MM-DD'),'dueDate',to_char(inv.due_date,'YYYY-MM-DD'),
    'currency','THB','totalAmount',inv.total_amount::text,
    'updatedAt',to_char(inv.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'lines',lines,'documents',sources);
END;
$body$;
CREATE FUNCTION public.client_billing_confirmation_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $body$
DECLARE actual jsonb;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'CLIENT_BILLING_CONFIRMATION_IMMUTABLE'; END IF;
  IF current_setting('transaction_isolation')<>'serializable' THEN
    RAISE EXCEPTION 'CLIENT_BILLING_CONFIRMATION_SERIALIZABLE_REQUIRED';
  END IF;
  -- Use the canonical invoice parent lock shared by legacy item/edit writers.
  PERFORM 1 FROM public.client_invoices i
    WHERE i.id=NEW.client_invoice_id AND i.company_id=NEW.company_id AND i.project_id=NEW.project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CLIENT_BILLING_CONFIRMATION_SCOPE_INVALID'; END IF;
  actual:=public.client_billing_confirmation_snapshot(NEW.company_id,NEW.project_id,NEW.client_invoice_id,NEW.source_document_ids);
  IF actual IS NULL OR actual IS DISTINCT FROM NEW.snapshot OR
    encode(sha256(convert_to(actual::text,'UTF8')),'hex') IS DISTINCT FROM NEW.snapshot_hash
  THEN RAISE EXCEPTION 'CLIENT_BILLING_CONFIRMATION_STALE'; END IF;
  NEW.confirmed_at:=clock_timestamp();
  RETURN NEW;
END;
$body$;
CREATE TRIGGER client_billing_confirmation_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.client_billing_confirmations
  FOR EACH ROW EXECUTE FUNCTION public.client_billing_confirmation_guard();
CREATE TRIGGER client_billing_confirmation_no_truncate
  BEFORE TRUNCATE ON public.client_billing_confirmations
  FOR EACH STATEMENT EXECUTE FUNCTION public.client_billing_confirmation_guard();
INSERT INTO public.permissions(id,permission_code,module_code,description)
  VALUES (gen_random_uuid(),'finance.client_billing.confirm','FINANCE','Record scoped ACC03 billing confirmation evidence (held; not issuance)')
  ON CONFLICT(permission_code) DO NOTHING;
REVOKE ALL ON TABLE public.client_billing_confirmations FROM PUBLIC;
REVOKE ALL ON FUNCTION public.client_billing_confirmation_snapshot(uuid,uuid,uuid,uuid[]),
  public.client_billing_confirmation_guard() FROM PUBLIC;
COMMIT;
