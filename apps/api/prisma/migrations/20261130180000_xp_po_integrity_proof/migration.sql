-- Stage consolidated integrity proofs before relaxing either existing hold.
-- Legacy scope/line guards remain authoritative; no historical DML or grants.
BEGIN;
CREATE FUNCTION public.xp_po_allocation_pin_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
DECLARE p public.purchase_orders;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.allocation_company_id IS DISTINCT FROM OLD.allocation_company_id
    OR NEW.allocation_project_id IS DISTINCT FROM OLD.allocation_project_id) THEN
   RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_ALLOCATION_IDENTITY_IMMUTABLE';
 END IF;
 SELECT * INTO p FROM public.purchase_orders WHERE id=NEW.purchase_order_id;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_SOURCE_MISSING'; END IF;
 IF p.scope_kind='SINGLE_PROJECT' THEN
   IF NEW.allocation_company_id IS NOT NULL OR NEW.allocation_project_id IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_LEGACY_ALLOCATION_DENIED';
   END IF;
 ELSIF p.scope_kind='CONSOLIDATED' THEN
   IF p.project_id IS NOT NULL OR p.currency_code IS DISTINCT FROM 'THB'
     OR NEW.allocation_company_id IS DISTINCT FROM p.company_id OR NEW.allocation_project_id IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.quotation_awards a
       JOIN public.rfqs r ON r.id=a.rfq_id
       JOIN public.rfq_lines rl ON rl.id=a.rfq_line_id AND rl.rfq_id=r.id
       JOIN public.purchase_request_lines prl ON prl.id=rl.purchase_request_line_id
       JOIN public.purchase_requests pr ON pr.id=prl.purchase_request_id
       JOIN public.supplier_quotations q ON q.id=a.supplier_quotation_id
       JOIN public.supplier_quotation_lines ql ON ql.id=a.supplier_quotation_line_id
       WHERE a.id=NEW.quotation_award_id AND r.company_id=p.company_id
         AND r.project_id=NEW.allocation_project_id AND pr.company_id=p.company_id
         AND pr.project_id=NEW.allocation_project_id AND a.supplier_id=p.supplier_id
         AND q.company_id=p.company_id AND q.rfq_id=r.id AND q.supplier_id=p.supplier_id AND q.currency_code='THB'
         AND ql.supplier_quotation_id=q.id AND ql.rfq_line_id=rl.id
         AND NEW.rfq_id=r.id AND NEW.rfq_line_id=rl.id AND NEW.purchase_request_line_id=prl.id
         AND NEW.supplier_quotation_id=q.id AND NEW.supplier_quotation_line_id=ql.id
         AND NEW.uom_id=a.uom_id AND NEW.uom_id=ql.uom_id AND NEW.uom_id=prl.uom_id
         AND NEW.quantity>0 AND NEW.quantity NOT IN ('NaN'::numeric,'Infinity'::numeric)
         AND NEW.quantity<=a.quantity AND NEW.quantity<=ql.quantity AND NEW.quantity<=prl.quantity
         AND NEW.unit_price>=0 AND NEW.unit_price NOT IN ('NaN'::numeric,'Infinity'::numeric)
         AND NEW.amount=NEW.quantity*NEW.unit_price
     ) THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_ALLOCATION_SOURCE_INVALID'; END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_SCOPE_INVALID';
 END IF;
 RETURN NEW;
END $xp$;
CREATE TRIGGER xp_po_allocation_pin_guard BEFORE INSERT OR UPDATE ON public.purchase_order_lines
FOR EACH ROW EXECUTE FUNCTION public.xp_po_allocation_pin_guard();

CREATE FUNCTION public.xp_po_allocation_final_proof() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
DECLARE oid uuid; p public.purchase_orders; previous public.purchase_orders;
BEGIN
 IF TG_TABLE_NAME='purchase_orders' THEN oid:=CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END;
 ELSE oid:=CASE WHEN TG_OP='DELETE' THEN OLD.purchase_order_id ELSE NEW.purchase_order_id END; END IF;
 SELECT * INTO p FROM public.purchase_orders WHERE id=oid;
 IF NOT FOUND OR p.scope_kind='SINGLE_PROJECT' THEN RETURN NULL; END IF;
 IF p.scope_kind<>'CONSOLIDATED' OR p.project_id IS NOT NULL OR p.currency_code IS DISTINCT FROM 'THB'
    OR (SELECT count(DISTINCT allocation_project_id) FROM public.purchase_order_lines WHERE purchase_order_id=oid)<2
    OR EXISTS(SELECT 1 FROM public.purchase_order_lines WHERE purchase_order_id=oid
       AND (allocation_company_id IS DISTINCT FROM p.company_id OR allocation_project_id IS NULL))
 THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_ALLOCATION_FINAL_PROOF'; END IF;
 IF p.revision_no>0 THEN
   SELECT * INTO previous FROM public.purchase_orders WHERE id=p.previous_revision_id;
   IF NOT FOUND OR previous.company_id<>p.company_id OR previous.scope_kind<>p.scope_kind
      OR previous.supplier_id<>p.supplier_id OR previous.po_number<>p.po_number
      OR previous.currency_code IS DISTINCT FROM p.currency_code
      OR previous.revision_no+1<>p.revision_no
      OR previous.po_display_number IS DISTINCT FROM p.po_display_number
      OR previous.supplier_short_name_snapshot IS DISTINCT FROM p.supplier_short_name_snapshot
   THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_REVISION_IDENTITY_INVALID'; END IF;
 END IF;
 RETURN NULL;
END $xp$;
CREATE CONSTRAINT TRIGGER xp_po_allocation_final_proof AFTER INSERT OR UPDATE OR DELETE ON public.purchase_orders
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_po_allocation_final_proof();
CREATE CONSTRAINT TRIGGER xp_po_allocation_final_proof AFTER INSERT OR UPDATE OR DELETE ON public.purchase_order_lines
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_po_allocation_final_proof();

CREATE FUNCTION public.xp_po_dispatch_scope_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
DECLARE p public.purchase_orders; actual uuid[];
BEGIN
 SELECT * INTO p FROM public.purchase_orders WHERE id=NEW.purchase_order_id AND company_id=NEW.company_id;
 IF NOT FOUND OR p.scope_kind<>'CONSOLIDATED' OR p.project_id IS NOT NULL THEN
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_DISPATCH_SCOPE_INVALID';
 END IF;
 SELECT ARRAY(SELECT DISTINCT allocation_project_id FROM public.purchase_order_lines
   WHERE purchase_order_id=p.id AND allocation_project_id IS NOT NULL ORDER BY allocation_project_id) INTO actual;
 IF cardinality(actual)<2 OR NEW.project_ids IS DISTINCT FROM actual THEN
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_DISPATCH_SCOPE_INVALID';
 END IF;
 IF NEW.kind='DISPATCH' THEN
   IF p.cancelled_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM public.approval_instances
     WHERE id=p.approval_instance_id AND company_id=p.company_id AND entity_type='PURCHASE_ORDER'
       AND entity_id=p.id AND approval_state='APPROVED' AND completed_at IS NOT NULL)
      OR EXISTS(SELECT 1 FROM public.purchase_orders successor JOIN public.approval_instances ai ON ai.id=successor.approval_instance_id
         WHERE successor.company_id=p.company_id AND successor.po_number=p.po_number
           AND successor.revision_no>p.revision_no AND ai.approval_state='APPROVED')
   THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_DISPATCH_APPROVAL_REQUIRED'; END IF;
 ELSIF NEW.kind='ACKNOWLEDGMENT' THEN
   IF NOT EXISTS(SELECT 1 FROM public.xp_po_dispatch_events e WHERE e.id=NEW.acknowledges_event_id
     AND e.company_id=NEW.company_id AND e.purchase_order_id=NEW.purchase_order_id
     AND e.kind='DISPATCH' AND e.project_ids=NEW.project_ids)
   THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_ACK_SOURCE_INVALID'; END IF;
 ELSE RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='XP_PO_DISPATCH_KIND_INVALID';
 END IF;
 RETURN NEW;
END $xp$;
CREATE TRIGGER xp_po_dispatch_scope_guard BEFORE INSERT ON public.xp_po_dispatch_events
FOR EACH ROW EXECUTE FUNCTION public.xp_po_dispatch_scope_guard();
REVOKE ALL ON FUNCTION public.xp_po_allocation_pin_guard(),public.xp_po_allocation_final_proof(),public.xp_po_dispatch_scope_guard() FROM PUBLIC;
COMMIT;
