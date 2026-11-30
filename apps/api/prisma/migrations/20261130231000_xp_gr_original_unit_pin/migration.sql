-- Explicit same-original-unit source evidence for unactivated XP GR items.
-- No conversion, activation, backfill, ledger mutation, or grants.
BEGIN;
CREATE TABLE public.xp_gr_original_unit_pins(
 receipt_item_id uuid PRIMARY KEY,
 receipt_id uuid NOT NULL,
 company_id uuid NOT NULL,
 project_id uuid NOT NULL,
 material_id uuid NOT NULL,
 source_uom_id uuid NOT NULL,
 source_quantity numeric(18,4) NOT NULL CHECK(source_quantity>0 AND source_quantity<>'NaN'::numeric),
 created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT xp_gr_unit_receipt_fk FOREIGN KEY(receipt_id) REFERENCES public.goods_receipts(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT xp_gr_unit_item_fk FOREIGN KEY(receipt_item_id) REFERENCES public.goods_receipt_items(id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX xp_gr_unit_receipt_idx ON public.xp_gr_original_unit_pins(receipt_id);
REVOKE ALL ON TABLE public.xp_gr_original_unit_pins FROM PUBLIC;
CREATE TRIGGER xp_root_stage_hold BEFORE INSERT OR UPDATE OR DELETE ON public.xp_gr_original_unit_pins
FOR EACH ROW EXECUTE FUNCTION public.xp_root_stage_hold();
CREATE TRIGGER xp_root_stage_no_truncate BEFORE TRUNCATE ON public.xp_gr_original_unit_pins
FOR EACH STATEMENT EXECUTE FUNCTION public.xp_root_stage_hold();
CREATE TRIGGER xp_root_proof_immutable BEFORE UPDATE OR DELETE ON public.xp_gr_original_unit_pins
FOR EACH ROW EXECUTE FUNCTION public.xp_root_proof_immutable();
CREATE TRIGGER xp_root_proof_no_truncate BEFORE TRUNCATE ON public.xp_gr_original_unit_pins
FOR EACH STATEMENT EXECUTE FUNCTION public.xp_root_proof_immutable();

CREATE FUNCTION public.xp_gr_original_unit_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE g public.goods_receipts; i public.goods_receipt_items;
BEGIN
 IF NOT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended('material-uom:'||NEW.company_id::text||':'||NEW.material_id::text,0))
 THEN RAISE EXCEPTION USING ERRCODE='40001',MESSAGE='XP_GR_UNIT_RETRY'; END IF;
 SELECT * INTO g FROM public.goods_receipts WHERE id=NEW.receipt_id FOR UPDATE NOWAIT;
 SELECT * INTO i FROM public.goods_receipt_items WHERE id=NEW.receipt_item_id FOR UPDATE NOWAIT;
 IF g.id IS NULL OR i.id IS NULL OR i.goods_receipt_id<>g.id OR g.company_id<>NEW.company_id
    OR g.project_id<>NEW.project_id OR i.material_id<>NEW.material_id OR i.uom_id<>NEW.source_uom_id
    OR i.quantity<>NEW.source_quantity OR g.submitted_at IS NULL OR g.posted_at IS NOT NULL OR g.reversed_at IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM public.goods_receipts r WHERE r.id=g.id AND r.xmin=pg_current_xact_id()::xid)
    OR NOT EXISTS(SELECT 1 FROM public.purchase_orders o JOIN public.receiving_deliveries d ON d.id=g.delivery_id
      JOIN public.approval_instances a ON a.id=g.approval_instance_id
      WHERE o.id=g.purchase_order_id AND o.company_id=g.company_id AND o.scope_kind='CONSOLIDATED' AND o.project_id IS NULL
        AND d.xp_root_id IS NOT NULL AND d.company_id=g.company_id AND d.project_id=g.project_id AND d.purchase_order_id=o.id
        AND a.company_id=g.company_id AND a.entity_type='GOODS_RECEIPT' AND a.entity_id=g.id AND a.approval_state='SUBMITTED')
    OR EXISTS(SELECT 1 FROM public.material_uom_activations a WHERE a.company_id=g.company_id AND a.material_id=i.material_id)
    OR EXISTS(SELECT 1 FROM public.material_uom_receipt_source_pins p WHERE p.receipt_item_id=i.id)
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_ORIGINAL_UNIT_SOURCE_INVALID'; END IF;
 RETURN NEW;
END $xp$;
CREATE TRIGGER xp_root_z_gr_unit_guard BEFORE INSERT ON public.xp_gr_original_unit_pins
FOR EACH ROW EXECUTE FUNCTION public.xp_gr_original_unit_guard();

DO $guard$ BEGIN
 IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.xp_gr_ledger_assert(uuid)'::regprocedure) IS DISTINCT FROM $prior$
DECLARE g public.goods_receipts; d public.receiving_deliveries; o public.purchase_orders;
 i public.goods_receipt_items; p public.material_uom_receipt_source_pins;
 pos public.stock_transactions; neg public.stock_transactions;
BEGIN
 SELECT * INTO g FROM public.goods_receipts WHERE id=gid;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO o FROM public.purchase_orders WHERE id=g.purchase_order_id;
 SELECT * INTO d FROM public.receiving_deliveries WHERE id=g.delivery_id;
 -- Preserve legacy behavior, including previously posted historical receipts.
 IF o.scope_kind='SINGLE_PROJECT' AND d.xp_root_id IS NULL THEN RETURN; END IF;
 SELECT * INTO STRICT g FROM public.goods_receipts WHERE id=gid FOR UPDATE NOWAIT;
 IF o.scope_kind IS DISTINCT FROM 'CONSOLIDATED' OR o.company_id<>g.company_id OR o.project_id IS NOT NULL
    OR d.id IS NULL OR d.xp_root_id IS NULL OR d.company_id<>g.company_id OR d.project_id<>g.project_id
    OR d.purchase_order_id IS DISTINCT FROM g.purchase_order_id OR d.supplier_id<>g.supplier_id
    OR o.supplier_id<>g.supplier_id OR d.warehouse_id<>g.warehouse_id OR d.status<>'CHECKED'
    OR NOT EXISTS(SELECT 1 FROM public.xp_delivery_roots r JOIN public.xp_root_checks c
      ON c.root_id=r.id AND c.root_version=r.version AND c.company_id=r.company_id AND c.revision_id=r.purchase_order_id
      JOIN public.xp_child_verified_bindings b ON b.root_check_id=c.id AND b.root_id=r.id AND b.company_id=r.company_id
      WHERE r.id=d.xp_root_id AND r.company_id=g.company_id AND r.purchase_order_id=g.purchase_order_id
      AND r.status='CHECKED' AND b.child_id=d.id AND b.child_version=d.version AND b.project_id=g.project_id)
    OR NOT EXISTS(SELECT 1 FROM public.receiving_project_policies q WHERE q.company_id=g.company_id AND q.project_id=g.project_id)
    OR NOT EXISTS(SELECT 1 FROM public.goods_receipt_items q WHERE q.goods_receipt_id=gid)
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_CUSTODY_PROOF_INCOMPLETE'; END IF;
 -- Exact set equality with acceptable child lines, not aggregate-only match.
 IF EXISTS(SELECT 1 FROM public.receiving_delivery_lines l WHERE l.delivery_id=d.id AND l.good_quantity>0
   AND NOT EXISTS(SELECT 1 FROM public.goods_receipt_items q WHERE q.goods_receipt_id=gid
     AND q.purchase_order_line_id=l.purchase_order_line_id AND q.quantity=l.good_quantity))
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_CUSTODY_PROOF_INCOMPLETE'; END IF;
 IF g.reversed_at IS NOT NULL AND g.posted_at IS NULL
    OR (g.approval_instance_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.approval_instances a
        WHERE a.id=g.approval_instance_id AND a.company_id=g.company_id AND a.entity_type='GOODS_RECEIPT' AND a.entity_id=gid))
    OR (g.posted_at IS NULL AND EXISTS(SELECT 1 FROM public.approval_instances a
        WHERE a.id=g.approval_instance_id AND a.approval_state='APPROVED'))
    OR (g.posted_at IS NOT NULL AND (g.submitted_at IS NULL OR g.posted_by_user_id IS NULL OR g.post_key IS NULL
        OR g.posted_by_user_id IN (g.created_by_user_id,g.submitted_by_user_id)
        OR NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.approval_actions k ON k.approval_instance_id=a.id
            JOIN public.approval_steps step ON step.id=k.approval_step_id AND step.approval_workflow_id=a.approval_workflow_id
          WHERE a.id=g.approval_instance_id AND a.approval_state='APPROVED' AND a.completed_at IS NOT NULL
            AND step.step_no=a.current_step_no AND k.action='APPROVE' AND k.action_by_user_id=g.posted_by_user_id)))
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_APPROVAL_PROOF_INCOMPLETE'; END IF;
 -- All effects reached by either header or item must agree, even if the
 -- other parent is NULL. Restrictive FKs and existing immutable guards stay.
 IF EXISTS(SELECT 1 FROM public.stock_transactions x WHERE
      (x.goods_receipt_id=gid OR x.goods_receipt_item_id IN (SELECT id FROM public.goods_receipt_items WHERE goods_receipt_id=gid)
       OR x.reversal_of_id IN (SELECT y.id FROM public.stock_transactions y WHERE y.goods_receipt_id=gid OR
          y.goods_receipt_item_id IN (SELECT id FROM public.goods_receipt_items WHERE goods_receipt_id=gid)))
      AND (x.goods_receipt_id IS DISTINCT FROM gid OR NOT EXISTS(SELECT 1 FROM public.goods_receipt_items q
        WHERE q.id=x.goods_receipt_item_id AND q.goods_receipt_id=gid)
        OR x.movement_type NOT IN ('GOODS_RECEIPT','GOODS_RECEIPT_REVERSAL')
        OR x.material_issue_id IS NOT NULL OR x.material_issue_item_id IS NOT NULL
        OR x.material_return_id IS NOT NULL OR x.material_return_item_id IS NOT NULL
        OR x.stock_transfer_id IS NOT NULL OR x.stock_transfer_item_id IS NOT NULL
        OR x.transfer_receipt_line_id IS NOT NULL OR x.stock_count_id IS NOT NULL
        OR x.wbs_id IS NOT NULL OR x.cost_code_id IS NOT NULL OR x.activity_id IS NOT NULL))
    OR EXISTS(SELECT 1 FROM public.material_uom_receipt_source_pins q WHERE
      (q.receipt_id=gid OR q.receipt_item_id IN (SELECT id FROM public.goods_receipt_items WHERE goods_receipt_id=gid))
      AND (q.receipt_id<>gid OR NOT EXISTS(SELECT 1 FROM public.goods_receipt_items z WHERE z.id=q.receipt_item_id AND z.goods_receipt_id=gid)))
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_EXTRANEOUS_EFFECT'; END IF;
 FOR i IN SELECT * FROM public.goods_receipt_items WHERE goods_receipt_id=gid ORDER BY id LOOP
  IF NOT EXISTS(SELECT 1 FROM public.receiving_delivery_lines l JOIN public.purchase_order_lines q ON q.id=l.purchase_order_line_id
      WHERE l.delivery_id=d.id AND l.xp_root_id=d.xp_root_id AND q.id=i.purchase_order_line_id
        AND q.purchase_order_id=g.purchase_order_id AND q.allocation_company_id=g.company_id AND q.allocation_project_id=g.project_id
        AND q.line_type='MATERIAL' AND q.quotation_award_id=i.quotation_award_id
        AND q.material_id=i.material_id AND l.material_id=i.material_id AND q.uom_id=i.uom_id AND l.uom_id=i.uom_id
        AND l.good_quantity=i.quantity AND i.quantity>0)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_CUSTODY_PROOF_INCOMPLETE'; END IF;
  SELECT * INTO p FROM public.material_uom_receipt_source_pins WHERE receipt_item_id=i.id;
  IF g.submitted_at IS NULL THEN
   IF p.receipt_item_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_SOURCE_PIN_INCOMPLETE'; END IF;
  ELSIF p.receipt_item_id IS NULL THEN
   -- Reuse DEC-050: no conversion before explicit activation. Historical
   -- original effects stay reversible without retrospective conversion pins.
   -- Existing material_uom_receipt_post_proof independently checks actual
   -- activation at the first posting transition, including unpinned items.
   IF g.posted_at IS NULL AND EXISTS(SELECT 1 FROM public.material_uom_activations a
      WHERE a.company_id=g.company_id AND a.material_id=i.material_id)
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_SOURCE_PIN_INCOMPLETE'; END IF;
  ELSIF p.company_id<>g.company_id OR p.project_id<>g.project_id OR p.receipt_id<>gid
      OR p.material_id<>i.material_id OR p.source_uom_id<>i.uom_id OR p.source_quantity<>i.quantity
      OR p.stock_quantity<=0 OR p.source_quantity*p.numerator::numeric<>p.stock_quantity*p.denominator::numeric
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_SOURCE_PIN_INCOMPLETE'; END IF;
  SELECT * INTO pos FROM public.stock_transactions WHERE goods_receipt_item_id=i.id AND movement_type='GOODS_RECEIPT';
  SELECT * INTO neg FROM public.stock_transactions WHERE goods_receipt_item_id=i.id AND movement_type='GOODS_RECEIPT_REVERSAL';
  IF g.posted_at IS NULL THEN
   IF pos.id IS NOT NULL OR neg.id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_UNPOSTED_EFFECT'; END IF;
   CONTINUE;
  END IF;
  -- Existing source/effect PKs and item/movement uniqueness enforce at most
  -- one; this enforces existence, canonical dimensions, pin and exact amount.
  IF pos.id IS NULL OR pos.goods_receipt_id<>gid OR pos.company_id<>g.company_id OR pos.project_id IS DISTINCT FROM g.project_id
     OR pos.warehouse_id<>g.warehouse_id OR pos.material_id<>i.material_id OR pos.uom_id<>COALESCE(p.stock_uom_id,i.uom_id)
     OR pos.quantity<>COALESCE(p.stock_quantity,i.quantity) OR pos.reversal_of_id IS NOT NULL OR pos.effect_key<>'receipt:'||i.id::text
     OR pos.posted_by_user_id<>g.posted_by_user_id
     OR (p.receipt_item_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.material_uom_effect_pins e WHERE e.stock_transaction_id=pos.id AND e.effect_sign=1
        AND (to_jsonb(e)-'stock_transaction_id'-'effect_sign'-'created_at')=
            (to_jsonb(p)-'receipt_item_id'-'receipt_id'-'project_id'-'created_at')))
     OR (p.receipt_item_id IS NULL AND EXISTS(SELECT 1 FROM public.material_uom_effect_pins e WHERE e.stock_transaction_id=pos.id))
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_POSITIVE_INCOMPLETE'; END IF;
  IF g.reversed_at IS NULL THEN
   IF neg.id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_UNREVERSED_EFFECT'; END IF;
  ELSIF neg.id IS NULL OR neg.goods_receipt_id<>gid OR neg.reversal_of_id IS DISTINCT FROM pos.id
     OR neg.company_id<>pos.company_id OR neg.project_id IS DISTINCT FROM pos.project_id OR neg.warehouse_id<>pos.warehouse_id
     OR neg.material_id<>pos.material_id OR neg.uom_id<>pos.uom_id OR neg.quantity<>-pos.quantity
     OR neg.effect_key<>'receipt-reversal:'||pos.id::text OR neg.posted_by_user_id IS DISTINCT FROM g.reversed_by_user_id
     OR (p.receipt_item_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.material_uom_effect_pins e JOIN public.material_uom_effect_pins original ON original.stock_transaction_id=pos.id
       WHERE e.stock_transaction_id=neg.id AND e.effect_sign=-1 AND
         (to_jsonb(e)-'stock_transaction_id'-'effect_sign'-'created_at')=
         (to_jsonb(original)-'stock_transaction_id'-'effect_sign'-'created_at')))
     OR (p.receipt_item_id IS NULL AND EXISTS(SELECT 1 FROM public.material_uom_effect_pins e WHERE e.stock_transaction_id=neg.id))
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_REVERSAL_INCOMPLETE'; END IF;
 END LOOP;
END $prior$
 THEN RAISE EXCEPTION 'XP_GR_LEDGER_DEFINITION_CHANGED'; END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.xp_gr_ledger_assert(gid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE g public.goods_receipts; d public.receiving_deliveries; o public.purchase_orders;
 i public.goods_receipt_items; p public.material_uom_receipt_source_pins; u public.xp_gr_original_unit_pins;
 pos public.stock_transactions; neg public.stock_transactions;
BEGIN
 SELECT * INTO g FROM public.goods_receipts WHERE id=gid;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO o FROM public.purchase_orders WHERE id=g.purchase_order_id;
 SELECT * INTO d FROM public.receiving_deliveries WHERE id=g.delivery_id;
 -- Preserve legacy behavior, including previously posted historical receipts.
 IF o.scope_kind='SINGLE_PROJECT' AND d.xp_root_id IS NULL THEN RETURN; END IF;
 SELECT * INTO STRICT g FROM public.goods_receipts WHERE id=gid FOR UPDATE NOWAIT;
 IF o.scope_kind IS DISTINCT FROM 'CONSOLIDATED' OR o.company_id<>g.company_id OR o.project_id IS NOT NULL
    OR d.id IS NULL OR d.xp_root_id IS NULL OR d.company_id<>g.company_id OR d.project_id<>g.project_id
    OR d.purchase_order_id IS DISTINCT FROM g.purchase_order_id OR d.supplier_id<>g.supplier_id
    OR o.supplier_id<>g.supplier_id OR d.warehouse_id<>g.warehouse_id OR d.status<>'CHECKED'
    OR NOT EXISTS(SELECT 1 FROM public.xp_delivery_roots r JOIN public.xp_root_checks c
      ON c.root_id=r.id AND c.root_version=r.version AND c.company_id=r.company_id AND c.revision_id=r.purchase_order_id
      JOIN public.xp_child_verified_bindings b ON b.root_check_id=c.id AND b.root_id=r.id AND b.company_id=r.company_id
      WHERE r.id=d.xp_root_id AND r.company_id=g.company_id AND r.purchase_order_id=g.purchase_order_id
      AND r.status='CHECKED' AND b.child_id=d.id AND b.child_version=d.version AND b.project_id=g.project_id)
    OR NOT EXISTS(SELECT 1 FROM public.receiving_project_policies q WHERE q.company_id=g.company_id AND q.project_id=g.project_id)
    OR NOT EXISTS(SELECT 1 FROM public.goods_receipt_items q WHERE q.goods_receipt_id=gid)
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_CUSTODY_PROOF_INCOMPLETE'; END IF;
 -- Exact set equality with acceptable child lines, not aggregate-only match.
 IF EXISTS(SELECT 1 FROM public.receiving_delivery_lines l WHERE l.delivery_id=d.id AND l.good_quantity>0
   AND NOT EXISTS(SELECT 1 FROM public.goods_receipt_items q WHERE q.goods_receipt_id=gid
     AND q.purchase_order_line_id=l.purchase_order_line_id AND q.quantity=l.good_quantity))
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_CUSTODY_PROOF_INCOMPLETE'; END IF;
 IF g.reversed_at IS NOT NULL AND g.posted_at IS NULL
    OR (g.approval_instance_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.approval_instances a
        WHERE a.id=g.approval_instance_id AND a.company_id=g.company_id AND a.entity_type='GOODS_RECEIPT' AND a.entity_id=gid))
    OR (g.posted_at IS NULL AND EXISTS(SELECT 1 FROM public.approval_instances a
        WHERE a.id=g.approval_instance_id AND a.approval_state='APPROVED'))
    OR (g.posted_at IS NOT NULL AND (g.submitted_at IS NULL OR g.posted_by_user_id IS NULL OR g.post_key IS NULL
        OR g.posted_by_user_id IN (g.created_by_user_id,g.submitted_by_user_id)
        OR NOT EXISTS(SELECT 1 FROM public.approval_instances a JOIN public.approval_actions k ON k.approval_instance_id=a.id
            JOIN public.approval_steps step ON step.id=k.approval_step_id AND step.approval_workflow_id=a.approval_workflow_id
          WHERE a.id=g.approval_instance_id AND a.approval_state='APPROVED' AND a.completed_at IS NOT NULL
            AND step.step_no=a.current_step_no AND k.action='APPROVE' AND k.action_by_user_id=g.posted_by_user_id)))
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_APPROVAL_PROOF_INCOMPLETE'; END IF;
 -- All effects reached by either header or item must agree, even if the
 -- other parent is NULL. Restrictive FKs and existing immutable guards stay.
 IF EXISTS(SELECT 1 FROM public.stock_transactions x WHERE
      (x.goods_receipt_id=gid OR x.goods_receipt_item_id IN (SELECT id FROM public.goods_receipt_items WHERE goods_receipt_id=gid)
       OR x.reversal_of_id IN (SELECT y.id FROM public.stock_transactions y WHERE y.goods_receipt_id=gid OR
          y.goods_receipt_item_id IN (SELECT id FROM public.goods_receipt_items WHERE goods_receipt_id=gid)))
      AND (x.goods_receipt_id IS DISTINCT FROM gid OR NOT EXISTS(SELECT 1 FROM public.goods_receipt_items q
        WHERE q.id=x.goods_receipt_item_id AND q.goods_receipt_id=gid)
        OR x.movement_type NOT IN ('GOODS_RECEIPT','GOODS_RECEIPT_REVERSAL')
        OR x.material_issue_id IS NOT NULL OR x.material_issue_item_id IS NOT NULL
        OR x.material_return_id IS NOT NULL OR x.material_return_item_id IS NOT NULL
        OR x.stock_transfer_id IS NOT NULL OR x.stock_transfer_item_id IS NOT NULL
        OR x.transfer_receipt_line_id IS NOT NULL OR x.stock_count_id IS NOT NULL
        OR x.wbs_id IS NOT NULL OR x.cost_code_id IS NOT NULL OR x.activity_id IS NOT NULL))
    OR EXISTS(SELECT 1 FROM public.material_uom_receipt_source_pins q WHERE
      (q.receipt_id=gid OR q.receipt_item_id IN (SELECT id FROM public.goods_receipt_items WHERE goods_receipt_id=gid))
      AND (q.receipt_id<>gid OR NOT EXISTS(SELECT 1 FROM public.goods_receipt_items z WHERE z.id=q.receipt_item_id AND z.goods_receipt_id=gid)))
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_EXTRANEOUS_EFFECT'; END IF;
 FOR i IN SELECT * FROM public.goods_receipt_items WHERE goods_receipt_id=gid ORDER BY id LOOP
  IF NOT EXISTS(SELECT 1 FROM public.receiving_delivery_lines l JOIN public.purchase_order_lines q ON q.id=l.purchase_order_line_id
      WHERE l.delivery_id=d.id AND l.xp_root_id=d.xp_root_id AND q.id=i.purchase_order_line_id
        AND q.purchase_order_id=g.purchase_order_id AND q.allocation_company_id=g.company_id AND q.allocation_project_id=g.project_id
        AND q.line_type='MATERIAL' AND q.quotation_award_id=i.quotation_award_id
        AND q.material_id=i.material_id AND l.material_id=i.material_id AND q.uom_id=i.uom_id AND l.uom_id=i.uom_id
        AND l.good_quantity=i.quantity AND i.quantity>0)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_CUSTODY_PROOF_INCOMPLETE'; END IF;
  SELECT * INTO p FROM public.material_uom_receipt_source_pins WHERE receipt_item_id=i.id;
  SELECT * INTO u FROM public.xp_gr_original_unit_pins WHERE receipt_item_id=i.id;
  IF g.submitted_at IS NULL THEN
   IF p.receipt_item_id IS NOT NULL OR u.receipt_item_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_SOURCE_PIN_INCOMPLETE'; END IF;
  ELSIF p.receipt_item_id IS NULL THEN
   -- Reuse DEC-050: no conversion before explicit activation. Historical
   -- original effects stay reversible without retrospective conversion pins.
   -- Existing material_uom_receipt_post_proof independently checks actual
   -- activation at the first posting transition, including unpinned items.
   IF u.receipt_item_id IS NULL OR u.receipt_id<>gid OR u.company_id<>g.company_id OR u.project_id<>g.project_id
      OR u.material_id<>i.material_id OR u.source_uom_id<>i.uom_id OR u.source_quantity<>i.quantity
      OR (g.posted_at IS NULL AND EXISTS(SELECT 1 FROM public.material_uom_activations a
      WHERE a.company_id=g.company_id AND a.material_id=i.material_id))
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_SOURCE_PIN_INCOMPLETE'; END IF;
  ELSIF u.receipt_item_id IS NOT NULL OR p.company_id<>g.company_id OR p.project_id<>g.project_id OR p.receipt_id<>gid
      OR p.material_id<>i.material_id OR p.source_uom_id<>i.uom_id OR p.source_quantity<>i.quantity
      OR p.stock_quantity<=0 OR p.source_quantity*p.numerator::numeric<>p.stock_quantity*p.denominator::numeric
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_SOURCE_PIN_INCOMPLETE'; END IF;
  SELECT * INTO pos FROM public.stock_transactions WHERE goods_receipt_item_id=i.id AND movement_type='GOODS_RECEIPT';
  SELECT * INTO neg FROM public.stock_transactions WHERE goods_receipt_item_id=i.id AND movement_type='GOODS_RECEIPT_REVERSAL';
  IF g.posted_at IS NULL THEN
   IF pos.id IS NOT NULL OR neg.id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_UNPOSTED_EFFECT'; END IF;
   CONTINUE;
  END IF;
  -- Existing source/effect PKs and item/movement uniqueness enforce at most
  -- one; this enforces existence, canonical dimensions, pin and exact amount.
  IF pos.id IS NULL OR pos.goods_receipt_id<>gid OR pos.company_id<>g.company_id OR pos.project_id IS DISTINCT FROM g.project_id
     OR pos.warehouse_id<>g.warehouse_id OR pos.material_id<>i.material_id OR pos.uom_id<>COALESCE(p.stock_uom_id,u.source_uom_id)
     OR pos.quantity<>COALESCE(p.stock_quantity,u.source_quantity) OR pos.reversal_of_id IS NOT NULL OR pos.effect_key<>'receipt:'||i.id::text
     OR pos.posted_by_user_id<>g.posted_by_user_id
     OR (p.receipt_item_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.material_uom_effect_pins e WHERE e.stock_transaction_id=pos.id AND e.effect_sign=1
        AND (to_jsonb(e)-'stock_transaction_id'-'effect_sign'-'created_at')=
            (to_jsonb(p)-'receipt_item_id'-'receipt_id'-'project_id'-'created_at')))
     OR (p.receipt_item_id IS NULL AND EXISTS(SELECT 1 FROM public.material_uom_effect_pins e WHERE e.stock_transaction_id=pos.id))
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_POSITIVE_INCOMPLETE'; END IF;
  IF g.reversed_at IS NULL THEN
   IF neg.id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_UNREVERSED_EFFECT'; END IF;
  ELSIF neg.id IS NULL OR neg.goods_receipt_id<>gid OR neg.reversal_of_id IS DISTINCT FROM pos.id
     OR neg.company_id<>pos.company_id OR neg.project_id IS DISTINCT FROM pos.project_id OR neg.warehouse_id<>pos.warehouse_id
     OR neg.material_id<>pos.material_id OR neg.uom_id<>pos.uom_id OR neg.quantity<>-pos.quantity
     OR neg.effect_key<>'receipt-reversal:'||pos.id::text OR neg.posted_by_user_id IS DISTINCT FROM g.reversed_by_user_id
     OR (p.receipt_item_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.material_uom_effect_pins e JOIN public.material_uom_effect_pins original ON original.stock_transaction_id=pos.id
       WHERE e.stock_transaction_id=neg.id AND e.effect_sign=-1 AND
         (to_jsonb(e)-'stock_transaction_id'-'effect_sign'-'created_at')=
         (to_jsonb(original)-'stock_transaction_id'-'effect_sign'-'created_at')))
     OR (p.receipt_item_id IS NULL AND EXISTS(SELECT 1 FROM public.material_uom_effect_pins e WHERE e.stock_transaction_id=neg.id))
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_REVERSAL_INCOMPLETE'; END IF;
 END LOOP;
END $xp$;
CREATE FUNCTION public.xp_gr_unit_final_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
BEGIN
 PERFORM public.xp_gr_ledger_assert(NEW.receipt_id);
 RETURN NULL;
END $xp$;
CREATE CONSTRAINT TRIGGER xp_gr_unit_final_proof AFTER INSERT ON public.xp_gr_original_unit_pins
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_gr_unit_final_proof();
REVOKE ALL ON FUNCTION public.xp_gr_original_unit_guard(),public.xp_gr_unit_final_proof(),public.xp_gr_ledger_assert(uuid) FROM PUBLIC;
COMMIT;
