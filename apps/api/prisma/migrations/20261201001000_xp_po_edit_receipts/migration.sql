-- Forward-only edit receipts, retaining one-shot uniqueness for earlier actions.
-- The protected stage hold remains in place; no data backfill or grants.
BEGIN;
ALTER TABLE public.xp_po_operations ADD COLUMN affected_project_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
 ADD COLUMN edited_version_at timestamptz(6);
ALTER TABLE public.xp_po_operations DROP CONSTRAINT xp_po_operation_order_action_key;
CREATE UNIQUE INDEX xp_po_operation_order_action_key ON public.xp_po_operations(company_id,purchase_order_id,action)
 WHERE action<>'EDIT_DRAFT';
CREATE INDEX xp_po_operation_order_action_idx ON public.xp_po_operations(company_id,purchase_order_id,action);
CREATE UNIQUE INDEX xp_po_operation_edit_version_key ON public.xp_po_operations(company_id,purchase_order_id,edited_version_at)
 WHERE action='EDIT_DRAFT';
ALTER TABLE public.xp_po_operations DROP CONSTRAINT xp_po_operation_shape_ck;
ALTER TABLE public.xp_po_operations ADD CONSTRAINT xp_po_operation_shape_ck CHECK(
 body_digest ~ '^[0-9a-f]{64}$' AND (
 (action IN ('CREATE_DRAFT','CREATE_REVISION','SUBMIT') AND edited_version_at IS NULL AND cardinality(affected_project_ids)=0)
 OR (action='EDIT_DRAFT' AND edited_version_at IS NOT NULL AND cardinality(affected_project_ids)>=2
   AND array_position(affected_project_ids,NULL) IS NULL)));
CREATE FUNCTION public.xp_po_operation_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
DECLARE o public.purchase_orders; projects uuid[];
BEGIN
 SELECT * INTO o FROM public.purchase_orders WHERE company_id=NEW.company_id AND id=NEW.purchase_order_id;
 IF NOT FOUND OR o.scope_kind<>'CONSOLIDATED' OR o.project_id IS NOT NULL OR o.currency_code IS DISTINCT FROM 'THB' OR o.cancelled_at IS NOT NULL
 THEN RAISE EXCEPTION 'XP_PO_OPERATION_SOURCE_INVALID'; END IF;
 IF NEW.action IN ('CREATE_DRAFT','CREATE_REVISION') THEN
  IF o.created_by_user_id<>NEW.actor_user_id OR o.submitted_at IS NOT NULL OR o.approval_instance_id IS NOT NULL
    OR (NEW.action='CREATE_DRAFT' AND (o.revision_no<>0 OR o.previous_revision_id IS NOT NULL))
    OR (NEW.action='CREATE_REVISION' AND (o.revision_no<=0 OR o.previous_revision_id IS NULL))
  THEN RAISE EXCEPTION 'XP_PO_OPERATION_SOURCE_INVALID'; END IF;
 ELSIF NEW.action='SUBMIT' THEN
  IF o.submitted_by_user_id IS DISTINCT FROM NEW.actor_user_id OR o.submitted_at IS NULL
    OR NOT EXISTS(SELECT 1 FROM public.approval_instances a WHERE a.id=o.approval_instance_id
      AND a.company_id=o.company_id AND a.entity_type='PURCHASE_ORDER' AND a.entity_id=o.id AND a.approval_state='SUBMITTED')
  THEN RAISE EXCEPTION 'XP_PO_OPERATION_SOURCE_INVALID'; END IF;
 ELSIF NEW.action='EDIT_DRAFT' THEN
  SELECT ARRAY(SELECT DISTINCT p FROM unnest(NEW.affected_project_ids) AS p ORDER BY p) INTO projects;
  IF o.submitted_at IS NOT NULL OR o.approval_instance_id IS NOT NULL OR NEW.edited_version_at IS DISTINCT FROM o.updated_at
    OR projects IS DISTINCT FROM NEW.affected_project_ids
    OR (SELECT count(*) FROM public.projects p WHERE p.company_id=NEW.company_id AND p.is_active AND p.id=ANY(projects))<>cardinality(projects)
    OR EXISTS(SELECT 1 FROM public.purchase_orders f JOIN public.purchase_order_lines l ON l.purchase_order_id=f.id
      WHERE f.company_id=o.company_id AND f.po_number=o.po_number
       AND (l.allocation_company_id IS DISTINCT FROM NEW.company_id OR l.allocation_project_id IS NULL OR NOT l.allocation_project_id=ANY(projects)))
  THEN RAISE EXCEPTION 'XP_PO_OPERATION_SOURCE_INVALID'; END IF;
 ELSE RAISE EXCEPTION 'XP_PO_OPERATION_SOURCE_INVALID'; END IF;
 RETURN NEW;
END $xp$;
CREATE TRIGGER xp_root_z_po_operation_guard BEFORE INSERT ON public.xp_po_operations
FOR EACH ROW EXECUTE FUNCTION public.xp_po_operation_guard();
REVOKE ALL ON FUNCTION public.xp_po_operation_guard() FROM PUBLIC;
COMMIT;
