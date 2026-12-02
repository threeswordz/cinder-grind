-- Allow a nonempty incomplete consolidated draft; submitted/approved and
-- cancelled revisions still require at least two Projects. Stage holds remain.
-- Replace only the named deferred proof and edit-receipt constraint; no DML/grants.
BEGIN;
CREATE OR REPLACE FUNCTION public.xp_po_allocation_final_proof() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
DECLARE oid uuid; p public.purchase_orders; previous public.purchase_orders;
BEGIN
 IF TG_TABLE_NAME='purchase_orders' THEN oid:=CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END;
 ELSE oid:=CASE WHEN TG_OP='DELETE' THEN OLD.purchase_order_id ELSE NEW.purchase_order_id END; END IF;
 SELECT * INTO p FROM public.purchase_orders WHERE id=oid;
 IF NOT FOUND OR p.scope_kind='SINGLE_PROJECT' THEN RETURN NULL; END IF;
 IF p.scope_kind<>'CONSOLIDATED' OR p.project_id IS NOT NULL OR p.currency_code IS DISTINCT FROM 'THB'
    OR (SELECT count(DISTINCT allocation_project_id) FROM public.purchase_order_lines WHERE purchase_order_id=oid)
       < (CASE
          WHEN p.approval_instance_id IS NULL AND p.submitted_at IS NULL
            AND p.submitted_by_user_id IS NULL AND p.cancelled_at IS NULL THEN 1
          ELSE 2
        END)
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
ALTER TABLE public.xp_po_operations DROP CONSTRAINT xp_po_operation_shape_ck;
ALTER TABLE public.xp_po_operations ADD CONSTRAINT xp_po_operation_shape_ck CHECK(
 body_digest ~ '^[0-9a-f]{64}$' AND (
 (action IN ('CREATE_DRAFT','CREATE_REVISION','SUBMIT') AND edited_version_at IS NULL AND cardinality(affected_project_ids)=0)
 OR (action='EDIT_DRAFT' AND edited_version_at IS NOT NULL AND cardinality(affected_project_ids)>=1
   AND array_position(affected_project_ids,NULL) IS NULL)));
COMMIT;
