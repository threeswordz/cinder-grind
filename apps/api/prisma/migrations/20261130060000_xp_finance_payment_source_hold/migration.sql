-- XP-D01 downstream Finance hold. Preserve existing approved settlement and
-- cancellation history; do not activate consolidated settlement or accounting.
BEGIN;
CREATE FUNCTION public.xp_finance_invoice_legacy_allowed(iid uuid,cid uuid,pid uuid,sid uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $xp$
 SELECT EXISTS (
   SELECT 1 FROM public.supplier_invoices i
   WHERE i.id=iid AND i.company_id=cid AND i.project_id=pid AND i.supplier_id=sid
   AND i.state='APPROVED'
   AND NOT EXISTS (
     SELECT 1 FROM public.supplier_invoice_items l WHERE l.supplier_invoice_id=i.id
     AND public.xp_finance_legacy_source_allowed(l.purchase_order_line_id,l.goods_receipt_item_id,
        i.company_id,i.project_id,i.supplier_id) IS DISTINCT FROM true
   )
 );
$xp$;

CREATE FUNCTION public.xp_finance_supplier_payment_hold() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
DECLARE p public.payments%ROWTYPE;
BEGIN
 SELECT * INTO p FROM public.payments WHERE id=NEW.payment_id FOR UPDATE;
 IF NOT FOUND OR public.xp_finance_invoice_legacy_allowed(NEW.supplier_invoice_id,
     p.company_id,p.project_id,p.supplier_id) IS DISTINCT FROM true THEN
   RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='PAYMENT_SUPPLIER_TARGET_INVALID';
 END IF;
 RETURN NEW;
END;
$xp$;
CREATE TRIGGER xp_finance_supplier_payment_hold BEFORE INSERT OR UPDATE ON public.supplier_payment_allocations
FOR EACH ROW EXECUTE FUNCTION public.xp_finance_supplier_payment_hold();

CREATE FUNCTION public.xp_finance_payment_transition_hold() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
 IF NEW.state IS DISTINCT FROM OLD.state AND NEW.state IN ('SUBMITTED','APPROVED')
 AND EXISTS (
   SELECT 1 FROM public.supplier_payment_allocations a WHERE a.payment_id=NEW.id
   AND public.xp_finance_invoice_legacy_allowed(a.supplier_invoice_id,
      NEW.company_id,NEW.project_id,NEW.supplier_id) IS DISTINCT FROM true
 ) THEN
   RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='PAYMENT_SUPPLIER_TARGET_INVALID';
 END IF;
 RETURN NEW;
END;
$xp$;
CREATE TRIGGER xp_finance_payment_transition_hold BEFORE UPDATE OF state ON public.payments
FOR EACH ROW EXECUTE FUNCTION public.xp_finance_payment_transition_hold();
-- Cancellation and history reads unchanged; no retroactive reclassification,
-- financial posting, new grant, or modification to prior migrations.
COMMIT;
