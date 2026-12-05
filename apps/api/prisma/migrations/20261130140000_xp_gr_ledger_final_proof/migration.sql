-- Consolidated GR ledger final proof, still behind existing root/allocation
-- admission holds. Keep all original receiving and UOM triggers untouched.
BEGIN;
CREATE FUNCTION public.xp_gr_ledger_assert(gid uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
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
  ELSIF p.receipt_item_id IS NULL OR p.company_id<>g.company_id OR p.project_id<>g.project_id OR p.receipt_id<>gid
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
     OR pos.warehouse_id<>g.warehouse_id OR pos.material_id<>i.material_id OR pos.uom_id<>p.stock_uom_id
     OR pos.quantity<>p.stock_quantity OR pos.reversal_of_id IS NOT NULL OR pos.effect_key<>'receipt:'||i.id::text
     OR pos.posted_by_user_id<>g.posted_by_user_id
     OR NOT EXISTS(SELECT 1 FROM public.material_uom_effect_pins e WHERE e.stock_transaction_id=pos.id AND e.effect_sign=1
        AND (to_jsonb(e)-'stock_transaction_id'-'effect_sign'-'created_at')=
            (to_jsonb(p)-'receipt_item_id'-'receipt_id'-'project_id'-'created_at'))
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_POSITIVE_INCOMPLETE'; END IF;
  IF g.reversed_at IS NULL THEN
   IF neg.id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_UNREVERSED_EFFECT'; END IF;
  ELSIF neg.id IS NULL OR neg.goods_receipt_id<>gid OR neg.reversal_of_id IS DISTINCT FROM pos.id
     OR neg.company_id<>pos.company_id OR neg.project_id IS DISTINCT FROM pos.project_id OR neg.warehouse_id<>pos.warehouse_id
     OR neg.material_id<>pos.material_id OR neg.uom_id<>pos.uom_id OR neg.quantity<>-pos.quantity
     OR neg.effect_key<>'receipt-reversal:'||pos.id::text OR neg.posted_by_user_id IS DISTINCT FROM g.reversed_by_user_id
     OR NOT EXISTS(SELECT 1 FROM public.material_uom_effect_pins e JOIN public.material_uom_effect_pins original ON original.stock_transaction_id=pos.id
       WHERE e.stock_transaction_id=neg.id AND e.effect_sign=-1 AND
         (to_jsonb(e)-'stock_transaction_id'-'effect_sign'-'created_at')=
         (to_jsonb(original)-'stock_transaction_id'-'effect_sign'-'created_at'))
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_REVERSAL_INCOMPLETE'; END IF;
 END LOOP;
END $xp$;
CREATE FUNCTION public.xp_gr_ledger_final_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE rowdata jsonb; affected uuid[]:=ARRAY[]::uuid[]; gid uuid; sid uuid;
BEGIN
 FOR rowdata IN SELECT v FROM unnest(ARRAY[CASE WHEN TG_OP<>'INSERT' THEN to_jsonb(OLD) END,
                                            CASE WHEN TG_OP<>'DELETE' THEN to_jsonb(NEW) END]) v WHERE v IS NOT NULL LOOP
  CASE TG_TABLE_NAME
   WHEN 'goods_receipts' THEN affected:=array_append(affected,(rowdata->>'id')::uuid);
   WHEN 'goods_receipt_items' THEN affected:=array_append(affected,(rowdata->>'goods_receipt_id')::uuid);
   WHEN 'approval_instances' THEN
    IF rowdata->>'entity_type'='GOODS_RECEIPT' THEN affected:=array_append(affected,(rowdata->>'entity_id')::uuid); END IF;
    affected:=affected||ARRAY(SELECT id FROM public.goods_receipts WHERE approval_instance_id=(rowdata->>'id')::uuid);
   WHEN 'approval_actions' THEN
    affected:=affected||ARRAY(SELECT id FROM public.goods_receipts WHERE approval_instance_id=(rowdata->>'approval_instance_id')::uuid)
      ||ARRAY(SELECT entity_id FROM public.approval_instances WHERE id=(rowdata->>'approval_instance_id')::uuid AND entity_type='GOODS_RECEIPT');
   WHEN 'stock_transactions' THEN
    affected:=array_append(affected,(rowdata->>'goods_receipt_id')::uuid)
      ||ARRAY(SELECT goods_receipt_id FROM public.goods_receipt_items WHERE id=(rowdata->>'goods_receipt_item_id')::uuid)
      ||ARRAY(SELECT x.goods_receipt_id FROM public.stock_transactions x WHERE x.id=(rowdata->>'reversal_of_id')::uuid)
      ||ARRAY(SELECT q.goods_receipt_id FROM public.stock_transactions x JOIN public.goods_receipt_items q ON q.id=x.goods_receipt_item_id WHERE x.id=(rowdata->>'reversal_of_id')::uuid);
   WHEN 'material_uom_receipt_source_pins' THEN
    affected:=array_append(affected,(rowdata->>'receipt_id')::uuid)
      ||ARRAY(SELECT goods_receipt_id FROM public.goods_receipt_items WHERE id=(rowdata->>'receipt_item_id')::uuid);
   WHEN 'material_uom_effect_pins' THEN
    sid:=(rowdata->>'stock_transaction_id')::uuid;
    affected:=affected||ARRAY(SELECT goods_receipt_id FROM public.stock_transactions WHERE id=sid)
      ||ARRAY(SELECT q.goods_receipt_id FROM public.stock_transactions x JOIN public.goods_receipt_items q ON q.id=x.goods_receipt_item_id WHERE x.id=sid)
      ||ARRAY(SELECT o.goods_receipt_id FROM public.stock_transactions x JOIN public.stock_transactions o ON o.id=x.reversal_of_id WHERE x.id=sid)
      ||ARRAY(SELECT q.goods_receipt_id FROM public.stock_transactions x JOIN public.stock_transactions o ON o.id=x.reversal_of_id
         JOIN public.goods_receipt_items q ON q.id=o.goods_receipt_item_id WHERE x.id=sid);
   WHEN 'receiving_deliveries' THEN
    IF rowdata->>'xp_root_id' IS NOT NULL THEN affected:=affected||ARRAY(SELECT id FROM public.goods_receipts WHERE delivery_id=(rowdata->>'id')::uuid); END IF;
   WHEN 'xp_child_verified_bindings' THEN
    affected:=affected||ARRAY(SELECT id FROM public.goods_receipts WHERE delivery_id=(rowdata->>'child_id')::uuid);
   ELSE RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_GR_LEDGER_PROOF_TRIGGER_INVALID';
  END CASE;
 END LOOP;
 FOR gid IN SELECT DISTINCT v FROM unnest(affected) v WHERE v IS NOT NULL ORDER BY v LOOP
  PERFORM public.xp_gr_ledger_assert(gid);
 END LOOP;
 RETURN NULL;
END $xp$;
DO $xp$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['goods_receipts','goods_receipt_items','approval_instances','approval_actions','stock_transactions',
 'material_uom_receipt_source_pins','material_uom_effect_pins','receiving_deliveries','xp_child_verified_bindings'] LOOP
  EXECUTE format('CREATE CONSTRAINT TRIGGER xp_gr_ledger_final_proof AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_gr_ledger_final_proof()',t);
 END LOOP;
END $xp$;
REVOKE ALL ON FUNCTION public.xp_gr_ledger_assert(uuid),public.xp_gr_ledger_final_proof() FROM PUBLIC;
COMMIT;
