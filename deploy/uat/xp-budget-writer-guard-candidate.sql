-- HELD XP-04 domain writer enforcement candidate; NOT a Prisma migration.
-- Install only in the independently identified, owned synthetic PG17.11
-- fixture, after the exact held version-store candidate. No runtime grants.
-- This enforces participation, not budget availability or spending authority.
BEGIN ISOLATION LEVEL SERIALIZABLE;
SELECT set_config('xp_budget_fixture.expected_identity', :'fixture_identity', true);
DO $guard$
DECLARE token text := current_setting('xp_budget_fixture.expected_identity', true);
BEGIN
 IF token IS NULL OR token !~ '^[a-f0-9]{32}$'
 OR current_database() <> 'erp_xp_budget_' || token
 OR current_setting('xp_budget_fixture.identity', true) IS DISTINCT FROM token
 OR current_setting('server_version_num')::integer <> 170011
 THEN RAISE EXCEPTION 'XP_BUDGET_FIXTURE_IDENTITY_HOLD'; END IF;
END;
$guard$;

-- A top-level xid8, not a caller-controlled GUC or xmin (subtransaction IDs
-- can differ). The existing +1 guard and ACL remain in force.
ALTER TABLE public.xp_project_budget_versions ADD COLUMN advanced_xid xid8;
CREATE INDEX xp_budget_advanced_xid_idx ON public.xp_project_budget_versions(advanced_xid);
CREATE TABLE public.xp_budget_writer_scopes (
 xid xid8 PRIMARY KEY,
 company_id uuid NOT NULL,
 project_ids uuid[] NOT NULL CHECK (cardinality(project_ids)>0)
);
-- Fixture-only immutable receipt table. Operational retention/cleanup and
-- all-writer admission must be resolved before any production migration.
CREATE FUNCTION public.xp_budget_scope_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
 RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_SCOPE_IMMUTABLE';
END;
$xp$;
CREATE TRIGGER xp_budget_scope_immutable BEFORE UPDATE OR DELETE ON public.xp_budget_writer_scopes
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_scope_immutable();
CREATE TRIGGER xp_budget_scope_no_truncate BEFORE TRUNCATE ON public.xp_budget_writer_scopes
FOR EACH STATEMENT EXECUTE FUNCTION public.xp_budget_scope_immutable();

CREATE FUNCTION public.xp_budget_stamp_advance() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
 IF TG_OP='INSERT' THEN NEW.advanced_xid:=NULL; RETURN NEW; END IF;
 IF current_setting('transaction_isolation')<>'serializable' OR EXISTS (
   SELECT 1 FROM public.xp_budget_writer_scopes s WHERE s.xid=pg_current_xact_id()
 ) THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_ADVANCE_AFTER_SCOPE_OR_ISOLATION'; END IF;
 NEW.advanced_xid:=pg_current_xact_id();
 RETURN NEW;
END;
$xp$;
CREATE TRIGGER xp_budget_stamp_advance BEFORE INSERT OR UPDATE ON public.xp_project_budget_versions
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_stamp_advance();

-- Freeze one canonical Company/Project union AFTER actual CAS and BEFORE
-- domain locking/mutation. Every advanced row must belong to exactly this
-- union; no second opening, late scope expansion or cross-Company receipt.
CREATE FUNCTION public.xp_budget_writer_scope_open(cid uuid, ids uuid[])
RETURNS TABLE("companyId" uuid, "projectIds" uuid[], "transactionId" text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE canonical uuid[]; advanced uuid[]; txid xid8 := pg_current_xact_id();
BEGIN
 IF current_setting('transaction_isolation')<>'serializable' OR cid IS NULL
 OR ids IS NULL OR cardinality(ids)=0 OR array_ndims(ids)<>1 OR array_lower(ids,1)<>1
 THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_SCOPE_OPEN_HOLD'; END IF;
 SELECT array_agg(DISTINCT p ORDER BY p) INTO canonical FROM unnest(ids) p WHERE p IS NOT NULL;
 IF canonical IS DISTINCT FROM ids OR EXISTS (
   SELECT 1 FROM public.xp_project_budget_versions v WHERE v.advanced_xid=txid AND v.company_id<>cid
 ) THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_SCOPE_OPEN_HOLD'; END IF;
 SELECT array_agg(v.project_id ORDER BY v.project_id) INTO advanced
 FROM public.xp_project_budget_versions v WHERE v.advanced_xid=txid AND v.company_id=cid;
 IF advanced IS DISTINCT FROM ids THEN
   RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_SCOPE_OPEN_HOLD'; END IF;
 INSERT INTO public.xp_budget_writer_scopes(xid,company_id,project_ids) VALUES(txid,cid,ids);
 RETURN QUERY SELECT cid,ids,txid::text;
END;
$xp$;

CREATE FUNCTION public.xp_budget_require_company(cid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
BEGIN
 IF current_setting('transaction_isolation')<>'serializable' OR cid IS NULL OR NOT EXISTS (
  SELECT 1 FROM public.xp_budget_writer_scopes s WHERE s.xid=pg_current_xact_id() AND s.company_id=cid
 ) THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_SCOPE_HOLD'; END IF;
END;
$xp$;
CREATE FUNCTION public.xp_budget_require_project(cid uuid,pid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
BEGIN
 PERFORM public.xp_budget_require_company(cid);
 IF pid IS NULL OR NOT EXISTS (
  SELECT 1 FROM public.xp_budget_writer_scopes s
  JOIN public.xp_project_budget_versions v ON v.company_id=s.company_id AND v.project_id=pid
  WHERE s.xid=pg_current_xact_id() AND s.company_id=cid
    AND pid=ANY(s.project_ids) AND v.advanced_xid=s.xid
 ) THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PROJECT_HOLD'; END IF;
END;
$xp$;

-- Parent lookup is restricted to a closed list of canonical root tables.
-- Every identifier is from this allowlist; all values remain bound.
CREATE FUNCTION public.xp_budget_require_parent(tbl text, rid uuid, cid uuid DEFAULT NULL, pid uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE row_data jsonb; co uuid; pr uuid;
BEGIN
 IF tbl IS NULL OR tbl NOT IN ('budget_revisions','subcontract_agreements','subcontract_agreement_versions',
 'subcontract_work_orders','subcontract_variations','subcontract_certifications','direct_cost_postings',
 'cost_forecasts','project_variations','supplier_invoices','client_invoices','payments')
 THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PARENT_HOLD'; END IF;
 EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE id=$1',tbl) INTO row_data USING rid;
 co:=(row_data->>'company_id')::uuid; pr:=(row_data->>'project_id')::uuid;
 IF row_data IS NULL OR (cid IS NOT NULL AND co IS DISTINCT FROM cid)
 OR (pid IS NOT NULL AND pr IS DISTINCT FROM pid)
 THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PARENT_HOLD'; END IF;
 PERFORM public.xp_budget_require_project(co,pr);
 RETURN row_data;
END;
$xp$;

-- All persisted members of an exact PO family, including earlier revisions.
-- A new consolidated header can precede its lines; each inserted line must
-- already be fenced and the deferred header check requires actual scope.
CREATE FUNCTION public.xp_budget_require_po_family(cid uuid,num text, allow_empty boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE h record; l record; seen boolean:=false;
BEGIN
 PERFORM public.xp_budget_require_company(cid);
 IF num IS NULL OR num='' THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PO_HOLD'; END IF;
 FOR h IN SELECT id,scope_kind,project_id FROM public.purchase_orders WHERE company_id=cid AND po_number=num LOOP
  IF h.scope_kind='SINGLE_PROJECT' AND h.project_id IS NOT NULL THEN
   PERFORM public.xp_budget_require_project(cid,h.project_id); seen:=true;
   IF EXISTS (SELECT 1 FROM public.purchase_order_lines WHERE purchase_order_id=h.id
     AND (allocation_company_id IS NOT NULL OR allocation_project_id IS NOT NULL))
   THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PO_SHAPE_HOLD'; END IF;
  ELSIF h.scope_kind='CONSOLIDATED' AND h.project_id IS NULL THEN
   FOR l IN SELECT allocation_company_id,allocation_project_id FROM public.purchase_order_lines WHERE purchase_order_id=h.id LOOP
    IF l.allocation_company_id IS DISTINCT FROM cid THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PO_SHAPE_HOLD'; END IF;
    PERFORM public.xp_budget_require_project(cid,l.allocation_project_id); seen:=true;
   END LOOP;
  ELSE RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PO_SHAPE_HOLD'; END IF;
 END LOOP;
 IF NOT seen AND NOT allow_empty THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PO_SCOPE_HOLD'; END IF;
END;
$xp$;

CREATE FUNCTION public.xp_budget_require_po_line(row_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE h record; ac uuid:=(row_data->>'allocation_company_id')::uuid; ap uuid:=(row_data->>'allocation_project_id')::uuid;
BEGIN
 SELECT company_id,po_number,scope_kind,project_id INTO h FROM public.purchase_orders
 WHERE id=(row_data->>'purchase_order_id')::uuid;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PARENT_HOLD'; END IF;
 PERFORM public.xp_budget_require_po_family(h.company_id,h.po_number,true);
 IF h.scope_kind='SINGLE_PROJECT' AND h.project_id IS NOT NULL AND ac IS NULL AND ap IS NULL THEN
  PERFORM public.xp_budget_require_project(h.company_id,h.project_id);
 ELSIF h.scope_kind='CONSOLIDATED' AND h.project_id IS NULL AND ac=h.company_id AND ap IS NOT NULL THEN
  PERFORM public.xp_budget_require_project(ac,ap);
 ELSE RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PO_SHAPE_HOLD'; END IF;
END;
$xp$;

CREATE FUNCTION public.xp_budget_require_approval(row_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE co uuid:=(row_data->>'company_id')::uuid; entity uuid:=(row_data->>'entity_id')::uuid;
 kind text:=row_data->>'entity_type'; tbl text; h record;
BEGIN
 IF co IS NULL OR entity IS NULL THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_APPROVAL_HOLD'; END IF;
 IF kind='PURCHASE_ORDER' THEN
  SELECT company_id,po_number INTO h FROM public.purchase_orders WHERE id=entity;
  IF NOT FOUND OR h.company_id IS DISTINCT FROM co THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_APPROVAL_HOLD'; END IF;
  PERFORM public.xp_budget_require_po_family(co,h.po_number,false);
 ELSE
  tbl:=CASE kind WHEN 'BUDGET_REVISION' THEN 'budget_revisions'
    WHEN 'SUBCONTRACT_AGREEMENT' THEN 'subcontract_agreement_versions'
    WHEN 'SUBCONTRACT_WORK_ORDER' THEN 'subcontract_work_orders'
    WHEN 'SUBCONTRACT_VARIATION' THEN 'subcontract_variations'
    WHEN 'SUBCONTRACT_CERTIFICATION' THEN 'subcontract_certifications'
    WHEN 'DIRECT_COST_POSTING' THEN 'direct_cost_postings'
    WHEN 'COST_FORECAST' THEN 'cost_forecasts'
    WHEN 'PROJECT_VARIATION' THEN 'project_variations'
    WHEN 'SUPPLIER_INVOICE' THEN 'supplier_invoices'
    WHEN 'CLIENT_INVOICE' THEN 'client_invoices'
    WHEN 'PAYMENT' THEN 'payments' ELSE NULL END;
  -- Unknown/unrelated approval kinds remain HELD until semantic disposition,
  -- not an operational allowlist and not an assertion they consume budget.
  IF tbl IS NULL THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_APPROVAL_KIND_HOLD'; END IF;
  PERFORM public.xp_budget_require_parent(tbl,entity,co);
 END IF;
END;
$xp$;

CREATE FUNCTION public.xp_budget_require_row(tbl text,row_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE co uuid:=(row_data->>'company_id')::uuid; pr uuid:=(row_data->>'project_id')::uuid;
 parent jsonb; target jsonb; source_line jsonb;
BEGIN
 CASE tbl
 WHEN 'purchase_orders' THEN
  PERFORM public.xp_budget_require_po_family(co,row_data->>'po_number',true);
  IF row_data->>'scope_kind'='SINGLE_PROJECT' AND pr IS NOT NULL THEN
   PERFORM public.xp_budget_require_project(co,pr);
  ELSIF row_data->>'scope_kind'='CONSOLIDATED' AND pr IS NULL THEN
   PERFORM public.xp_budget_require_company(co);
  ELSE RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PO_SHAPE_HOLD'; END IF;
 WHEN 'purchase_order_lines' THEN PERFORM public.xp_budget_require_po_line(row_data);
 WHEN 'budget_revision_lines' THEN PERFORM public.xp_budget_require_parent('budget_revisions',(row_data->>'budget_revision_id')::uuid);
 WHEN 'cost_forecast_lines' THEN
  PERFORM public.xp_budget_require_project(co,pr);
  PERFORM public.xp_budget_require_parent('cost_forecasts',(row_data->>'forecast_id')::uuid,co,pr);
 WHEN 'supplier_invoice_items' THEN
  PERFORM public.xp_budget_require_project(co,pr);
  PERFORM public.xp_budget_require_parent('supplier_invoices',(row_data->>'supplier_invoice_id')::uuid,co,pr);
  IF row_data->>'purchase_order_line_id' IS NOT NULL THEN
   SELECT to_jsonb(l) INTO source_line FROM public.purchase_order_lines l WHERE id=(row_data->>'purchase_order_line_id')::uuid;
   IF source_line IS NULL THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PARENT_HOLD'; END IF;
   PERFORM public.xp_budget_require_po_line(source_line);
  END IF;
 WHEN 'client_invoice_items' THEN
  PERFORM public.xp_budget_require_project(co,pr);
  PERFORM public.xp_budget_require_parent('client_invoices',(row_data->>'client_invoice_id')::uuid,co,pr);
 WHEN 'supplier_payment_allocations','client_receipt_allocations','subcontract_payment_allocations' THEN
  parent:=public.xp_budget_require_parent('payments',(row_data->>'payment_id')::uuid);
  co:=(parent->>'company_id')::uuid; pr:=(parent->>'project_id')::uuid;
  IF tbl='supplier_payment_allocations' THEN
   target:=public.xp_budget_require_parent('supplier_invoices',(row_data->>'supplier_invoice_id')::uuid,co,pr);
  ELSIF tbl='client_receipt_allocations' THEN
   target:=public.xp_budget_require_parent('client_invoices',(row_data->>'client_invoice_id')::uuid,co,pr);
  ELSE
   target:=public.xp_budget_require_parent('subcontract_certifications',(row_data->>'subcontract_certification_id')::uuid,co,pr);
  END IF;
 WHEN 'approval_instances' THEN PERFORM public.xp_budget_require_approval(row_data);
 WHEN 'approval_actions' THEN
  SELECT to_jsonb(a) INTO parent FROM public.approval_instances a WHERE id=(row_data->>'approval_instance_id')::uuid;
  IF parent IS NULL THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_APPROVAL_HOLD'; END IF;
  PERFORM public.xp_budget_require_approval(parent);
 WHEN 'subcontract_agreement_versions','subcontract_work_orders','subcontract_variations','subcontract_certifications' THEN
  PERFORM public.xp_budget_require_project(co,pr);
  PERFORM public.xp_budget_require_parent('subcontract_agreements',(row_data->>'agreement_id')::uuid,co,pr);
 WHEN 'budget_revisions','subcontract_agreements','direct_cost_postings','cost_forecasts',
 'project_variations','supplier_invoices','client_invoices','payments' THEN
  PERFORM public.xp_budget_require_project(co,pr);
 ELSE RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_TABLE_HOLD';
 END CASE;
END;
$xp$;

CREATE FUNCTION public.xp_budget_domain_writer_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
BEGIN
 IF TG_TABLE_SCHEMA<>'public' THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_TABLE_HOLD'; END IF;
 IF TG_OP='TRUNCATE' THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_TRUNCATE_HOLD'; END IF;
 IF TG_OP IN ('UPDATE','DELETE') THEN PERFORM public.xp_budget_require_row(TG_TABLE_NAME,to_jsonb(OLD)); END IF;
 IF TG_OP IN ('UPDATE','INSERT') THEN PERFORM public.xp_budget_require_row(TG_TABLE_NAME,to_jsonb(NEW)); RETURN NEW; END IF;
 RETURN OLD;
END;
$xp$;

CREATE FUNCTION public.xp_budget_po_final_scope_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE h record;
BEGIN
 SELECT company_id,po_number,scope_kind INTO h FROM public.purchase_orders WHERE id=NEW.id;
 IF FOUND THEN
  PERFORM public.xp_budget_require_po_family(h.company_id,h.po_number,false);
  IF h.scope_kind='CONSOLIDATED' AND NOT EXISTS (
   SELECT 1 FROM public.purchase_order_lines WHERE purchase_order_id=NEW.id
  ) THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PO_SCOPE_HOLD'; END IF;
 END IF;
 RETURN NULL;
END;
$xp$;
CREATE CONSTRAINT TRIGGER xp_budget_po_final_scope_guard
AFTER INSERT OR UPDATE ON public.purchase_orders DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_po_final_scope_guard();

-- A line move/delete can leave a consolidated header with no allocatable
-- scope without changing the header itself. Validate both parent identities
-- against the final transaction state, not merely the header trigger event.
CREATE FUNCTION public.xp_budget_po_line_final_scope_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE ids uuid[]:=ARRAY[]::uuid[]; pid uuid; h record;
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') THEN ids:=array_append(ids,OLD.purchase_order_id); END IF;
 IF TG_OP IN ('UPDATE','INSERT') THEN ids:=array_append(ids,NEW.purchase_order_id); END IF;
 FOR pid IN SELECT DISTINCT p FROM unnest(ids) p LOOP
  SELECT company_id,po_number,scope_kind INTO h FROM public.purchase_orders WHERE id=pid;
  IF FOUND THEN
   PERFORM public.xp_budget_require_po_family(h.company_id,h.po_number,false);
   IF h.scope_kind='CONSOLIDATED' AND NOT EXISTS (
    SELECT 1 FROM public.purchase_order_lines WHERE purchase_order_id=pid
   ) THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_BUDGET_WRITER_PO_SCOPE_HOLD'; END IF;
  END IF;
 END LOOP;
 RETURN NULL;
END;
$xp$;
CREATE CONSTRAINT TRIGGER xp_budget_po_line_final_scope_guard
AFTER INSERT OR UPDATE OR DELETE ON public.purchase_order_lines DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION public.xp_budget_po_line_final_scope_guard();

-- Positive table inventory; missing/renamed table fails installation. Neither
-- unknown source classes nor unrelated approval kinds are admitted by this candidate.
DO $install$
DECLARE tbl text;
BEGIN
 FOREACH tbl IN ARRAY ARRAY['budget_revisions','budget_revision_lines','purchase_orders','purchase_order_lines',
 'subcontract_agreements','subcontract_agreement_versions','subcontract_work_orders','subcontract_variations',
 'subcontract_certifications','direct_cost_postings','cost_forecasts','cost_forecast_lines','project_variations',
 'supplier_invoices','supplier_invoice_items','client_invoices','client_invoice_items','payments',
 'supplier_payment_allocations','client_receipt_allocations','subcontract_payment_allocations',
 'approval_instances','approval_actions'] LOOP
  EXECUTE format('CREATE TRIGGER xp_budget_domain_writer_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_budget_domain_writer_guard()',tbl);
  EXECUTE format('CREATE TRIGGER xp_budget_domain_writer_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.xp_budget_domain_writer_guard()',tbl);
 END LOOP;
END;
$install$;

REVOKE ALL ON TABLE public.xp_budget_writer_scopes FROM PUBLIC;
REVOKE ALL ON FUNCTION public.xp_budget_scope_immutable(),public.xp_budget_stamp_advance(),
 public.xp_budget_writer_scope_open(uuid,uuid[]),public.xp_budget_require_company(uuid),
 public.xp_budget_require_project(uuid,uuid),public.xp_budget_require_parent(text,uuid,uuid,uuid),
 public.xp_budget_require_po_family(uuid,text,boolean),public.xp_budget_require_po_line(jsonb),
 public.xp_budget_require_approval(jsonb),public.xp_budget_require_row(text,jsonb),
 public.xp_budget_domain_writer_guard(),public.xp_budget_po_final_scope_guard(),
 public.xp_budget_po_line_final_scope_guard() FROM PUBLIC;
ROLLBACK;
