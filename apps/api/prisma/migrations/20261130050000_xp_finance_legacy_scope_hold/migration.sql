-- XP-D01 Finance hold: stage approved explicit PO scope discriminator while
-- project_id remains NOT NULL. Consolidated creation remains impossible until
-- separately admitted XP02 migration and adapters. Existing PO identity and
-- all prior columns/values, invoices, commitments and approvals are retained.
BEGIN;
ALTER TABLE public.purchase_orders ADD COLUMN scope_kind varchar(20) NOT NULL DEFAULT 'SINGLE_PROJECT';
ALTER TABLE public.purchase_orders ADD CONSTRAINT xp_po_scope_kind_project_check CHECK (
  (scope_kind='SINGLE_PROJECT' AND project_id IS NOT NULL) OR
  (scope_kind='CONSOLIDATED' AND project_id IS NULL)
);

CREATE FUNCTION public.xp_po_scope_kind_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
  IF NEW.scope_kind IS DISTINCT FROM OLD.scope_kind THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_SCOPE_KIND_IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$xp$;
CREATE TRIGGER xp_po_scope_kind_immutable BEFORE UPDATE OF scope_kind ON public.purchase_orders
FOR EACH ROW EXECUTE FUNCTION public.xp_po_scope_kind_immutable();

-- Positive legacy-only classification, including a GR-only source. Do not
-- infer a scope from the receipt's project alone or relax currency/state checks.
CREATE FUNCTION public.xp_finance_legacy_source_allowed(po_line uuid, gr_item uuid, cid uuid, pid uuid, sid uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $xp$
SELECT cid IS NOT NULL AND pid IS NOT NULL AND sid IS NOT NULL
AND (po_line IS NULL OR EXISTS(
  SELECT 1 FROM public.purchase_order_lines l JOIN public.purchase_orders p ON p.id=l.purchase_order_id
  WHERE l.id=po_line AND p.scope_kind='SINGLE_PROJECT' AND p.company_id=cid AND p.project_id=pid AND p.supplier_id=sid
))
AND (gr_item IS NULL OR EXISTS(
  SELECT 1 FROM public.goods_receipt_items i
  JOIN public.goods_receipts g ON g.id=i.goods_receipt_id
  JOIN public.purchase_order_lines l ON l.id=i.purchase_order_line_id
  JOIN public.purchase_orders p ON p.id=l.purchase_order_id
  WHERE i.id=gr_item AND g.purchase_order_id=p.id
    AND g.company_id=cid AND g.project_id=pid AND g.supplier_id=sid
    AND p.scope_kind='SINGLE_PROJECT' AND p.company_id=cid AND p.project_id=pid AND p.supplier_id=sid
    AND (po_line IS NULL OR l.id=po_line)
));
$xp$;

CREATE FUNCTION public.xp_finance_invoice_item_hold() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
DECLARE invoice_supplier uuid;
BEGIN
  SELECT supplier_id INTO invoice_supplier FROM public.supplier_invoices
    WHERE id=NEW.supplier_invoice_id AND company_id=NEW.company_id AND project_id=NEW.project_id;
  IF public.xp_finance_legacy_source_allowed(NEW.purchase_order_line_id,NEW.goods_receipt_item_id,
    NEW.company_id,NEW.project_id,invoice_supplier) IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_FINANCE_SOURCE_HELD';
  END IF;
  RETURN NEW;
END;
$xp$;
CREATE TRIGGER xp_finance_invoice_item_hold BEFORE INSERT OR UPDATE ON public.supplier_invoice_items
FOR EACH ROW EXECUTE FUNCTION public.xp_finance_invoice_item_hold();

-- Protect direct SQL state transitions as well as draft edits. No migration
-- scans or rewrites historical approved invoices. Existing header guards stay.
CREATE FUNCTION public.xp_finance_invoice_transition_hold() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state AND NEW.state IN ('SUBMITTED','APPROVED')
  AND EXISTS(SELECT 1 FROM public.supplier_invoice_items i WHERE i.supplier_invoice_id=NEW.id
    AND public.xp_finance_legacy_source_allowed(i.purchase_order_line_id,i.goods_receipt_item_id,
       NEW.company_id,NEW.project_id,NEW.supplier_id) IS DISTINCT FROM true) THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_FINANCE_SOURCE_HELD';
  END IF;
  RETURN NEW;
END;
$xp$;
CREATE TRIGGER xp_finance_invoice_transition_hold BEFORE UPDATE OF state ON public.supplier_invoices
FOR EACH ROW EXECUTE FUNCTION public.xp_finance_invoice_transition_hold();
-- Functions are invoker-rights and require the existing Finance table access.
-- No new roles or grants. Full runtime ACL remains a separate admission gate.
COMMIT;
