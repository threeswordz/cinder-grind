BEGIN;
-- Deferred XP proof uses a restricted search path. Resolve the same receiving
-- snapshot tables explicitly without changing the historical JSON shape.
CREATE OR REPLACE FUNCTION public.erp_receiving_snapshot(did uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog AS $snapshot$
 SELECT jsonb_build_object(
   'delivery', to_jsonb(d) - 'xp_root_id',
   'lines', COALESCE((
     SELECT jsonb_agg(
       (to_jsonb(l) - 'xp_root_id' - 'xp_root_line_id' - 'observed_quantity' - 'good_quantity')
       || jsonb_build_object('observed_quantity', l.observed_quantity::text, 'good_quantity', l.good_quantity::text)
       ORDER BY l.line_no
     )
     FROM public.receiving_delivery_lines l WHERE l.delivery_id = did
   ), '[]'::jsonb),
   'evidence', COALESCE((
     SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id)
     FROM public.receiving_delivery_evidence e WHERE e.delivery_id = did
   ), '[]'::jsonb)
 )
 FROM public.receiving_deliveries d WHERE d.id = did
$snapshot$;

-- Keep the root evidence SQL alias distinct from the legacy evidence cursor.
CREATE OR REPLACE FUNCTION public.erp_receiving_assert_ready(did uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d receiving_deliveries; e receiving_delivery_evidence; required text; p purchase_orders;
 root_proof RECORD; pid uuid; cap text;
BEGIN
 SELECT * INTO STRICT d FROM receiving_deliveries WHERE id=did FOR SHARE;
 IF d.status<>'CHECKED' OR d.purchase_order_id IS NULL OR d.checked_by_user_id=d.created_by_user_id
 OR NOT erp_receiving_actor(d.checked_by_user_id,d.company_id,d.project_id,'inventory.receiving.check')
 OR NOT erp_receiving_actor(d.checked_by_user_id,d.company_id,d.project_id,'documents.document.view')
 THEN RAISE EXCEPTION 'RECEIVING_CHECK_REQUIRED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM projects WHERE id=d.project_id AND company_id=d.company_id AND is_active)
 OR NOT EXISTS(SELECT 1 FROM warehouses WHERE id=d.warehouse_id AND company_id=d.company_id AND is_active AND (project_id IS NULL OR project_id=d.project_id))
 OR NOT EXISTS(SELECT 1 FROM suppliers WHERE id=d.supplier_id AND company_id=d.company_id AND is_active)
 OR EXISTS(SELECT 1 FROM receiving_delivery_lines l JOIN materials m ON m.id=l.material_id JOIN units_of_measure u ON u.id=l.uom_id WHERE l.delivery_id=did AND (NOT m.is_active OR NOT u.is_active))
 THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
 PERFORM erp_receiving_assert_lines(did);
 SELECT po.* INTO p FROM purchase_orders po JOIN approval_instances ai ON ai.id=po.approval_instance_id WHERE po.id=d.purchase_order_id AND ai.approval_state='APPROVED' AND po.cancelled_at IS NULL;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM purchase_orders newer JOIN approval_instances ai ON ai.id=newer.approval_instance_id
 WHERE newer.company_id=p.company_id AND newer.po_number=p.po_number AND newer.revision_no>p.revision_no AND newer.cancelled_at IS NULL AND ai.approval_state='APPROVED')
 THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
 IF d.xp_root_id IS NOT NULL THEN
  SELECT r.id AS root_id,c.id AS check_id,c.checker_user_id,c.checked_at,o.role_codes,o.permission_codes,o.project_ids
    INTO root_proof FROM public.xp_delivery_roots r
    JOIN public.xp_root_checks c ON c.root_id=r.id AND c.root_version=r.version AND c.company_id=r.company_id AND c.revision_id=r.purchase_order_id
    JOIN public.xp_receiving_check_origins o ON o.check_id=c.id AND o.company_id=r.company_id AND o.revision_id=r.purchase_order_id AND o.checker_user_id=c.checker_user_id
    JOIN public.xp_child_verified_bindings b ON b.root_check_id=c.id AND b.root_id=r.id AND b.child_id=d.id AND b.child_version=d.version AND b.project_id=d.project_id
    WHERE r.id=d.xp_root_id AND r.status='CHECKED' AND r.company_id=d.company_id AND r.purchase_order_id=d.purchase_order_id
      AND NOT EXISTS(SELECT 1 FROM public.xp_receiving_check_invalidations i WHERE i.check_id=c.id);
  IF NOT FOUND OR root_proof.checker_user_id IS DISTINCT FROM d.checked_by_user_id OR root_proof.checked_at IS DISTINCT FROM d.checked_at
    OR NOT ('PROCUREMENT_OFFICER'=ANY(root_proof.role_codes)) OR NOT EXISTS(SELECT 1 FROM public.user_roles ur JOIN public.roles ro ON ro.id=ur.role_id
      WHERE ur.user_id=root_proof.checker_user_id AND ur.company_id=d.company_id AND ro.company_id=d.company_id AND ro.is_active AND ro.role_code='PROCUREMENT_OFFICER')
    OR root_proof.project_ids IS DISTINCT FROM ARRAY(SELECT DISTINCT allocation_project_id FROM public.purchase_order_lines WHERE purchase_order_id=p.id ORDER BY allocation_project_id)
  THEN RAISE EXCEPTION 'XP_ROOT_CHECK_REQUIRED'; END IF;
  FOREACH pid IN ARRAY root_proof.project_ids LOOP
   FOREACH cap IN ARRAY ARRAY['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'] LOOP
    IF NOT (cap=ANY(root_proof.permission_codes)) OR NOT erp_receiving_actor(root_proof.checker_user_id,d.company_id,pid,cap)
    THEN RAISE EXCEPTION 'XP_ROOT_CHECK_REQUIRED'; END IF;
   END LOOP;
   IF NOT ('projects.access_all'=ANY(root_proof.permission_codes)) AND NOT EXISTS(
    SELECT 1 FROM public.users u JOIN public.project_members m ON m.employee_id=u.employee_id
     WHERE u.id=root_proof.checker_user_id AND u.company_id=d.company_id AND m.project_id=pid AND m.is_active)
   THEN RAISE EXCEPTION 'XP_ROOT_CHECK_REQUIRED'; END IF;
  END LOOP;
  FOREACH required IN ARRAY ARRAY['DELIVERY_NOTE','RECEIVER_SIGNATURE','CONDITION_PHOTO']||(CASE WHEN EXISTS(SELECT 1 FROM public.receiving_deliveries child WHERE child.xp_root_id=d.xp_root_id AND child.status<>'VOID' AND child.quality_required) THEN ARRAY['QUALITY_RESULT'] ELSE ARRAY[]::text[] END) LOOP
   IF NOT EXISTS(SELECT 1 FROM public.xp_delivery_root_evidence root_evidence JOIN public.documents doc ON doc.id=root_evidence.document_id
     JOIN public.xp_root_document_owners own ON own.document_id=root_evidence.document_id AND own.company_id=root_evidence.company_id AND own.root_id=root_evidence.root_id
     WHERE root_evidence.root_id=d.xp_root_id AND root_evidence.company_id=d.company_id AND root_evidence.purpose=required
       AND (required<>'RECEIVER_SIGNATURE' OR root_evidence.signature_confirmed) AND doc.is_active AND doc.checksum=root_evidence.checksum
       AND NOT EXISTS(SELECT 1 FROM public.xp_delivery_root_evidence newer WHERE newer.supersedes_id=root_evidence.id)
       AND (SELECT count(*) FROM public.document_links dl WHERE dl.document_id=doc.id)=1
       AND EXISTS(SELECT 1 FROM public.document_links dl WHERE dl.document_id=doc.id AND dl.entity_type='XP_DELIVERY_ROOT' AND dl.entity_id=d.xp_root_id))
   THEN RAISE EXCEPTION 'XP_ROOT_EVIDENCE_INVALID'; END IF;
  END LOOP;
  RETURN;
 END IF;
 FOREACH required IN ARRAY ARRAY['DELIVERY_NOTE','RECEIVER_SIGNATURE','CONDITION_PHOTO']||(CASE WHEN d.quality_required THEN ARRAY['QUALITY_RESULT'] ELSE ARRAY[]::text[] END) LOOP
  IF NOT EXISTS(SELECT 1 FROM receiving_delivery_evidence x WHERE x.delivery_id=did AND x.purpose=required AND NOT EXISTS(SELECT 1 FROM receiving_delivery_evidence replacement WHERE replacement.supersedes_id=x.id))
  THEN RAISE EXCEPTION 'RECEIVING_EVIDENCE_INVALID'; END IF;
 END LOOP;
 FOR e IN SELECT x.* FROM receiving_delivery_evidence x WHERE x.delivery_id=did AND NOT EXISTS(SELECT 1 FROM receiving_delivery_evidence replacement WHERE replacement.supersedes_id=x.id) LOOP
  PERFORM id FROM documents WHERE id=e.document_id FOR SHARE;
  IF NOT EXISTS(SELECT 1 FROM documents doc WHERE doc.id=e.document_id AND doc.company_id=d.company_id AND doc.is_active AND doc.checksum=e.checksum AND doc.mime_type IN('application/pdf','image/png','image/jpeg')
   AND EXISTS(SELECT 1 FROM document_links dl WHERE dl.document_id=doc.id AND dl.entity_type='PROJECT' AND dl.entity_id=d.project_id)
   AND EXISTS(SELECT 1 FROM document_links dl WHERE dl.document_id=doc.id AND dl.entity_type='RECEIVING_DELIVERY' AND dl.entity_id=did)
   AND NOT EXISTS(SELECT 1 FROM document_links dl WHERE dl.document_id=doc.id AND left(upper(dl.entity_type),3)='HR_'))
  THEN RAISE EXCEPTION 'RECEIVING_EVIDENCE_INVALID'; END IF;
 END LOOP;
END $$;
COMMIT;
