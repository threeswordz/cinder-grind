-- Legacy invoker queries must not require SELECT on dormant XP tables.
-- Keep protected lookup in a separate PL/pgSQL branch, not a SQL OR.
BEGIN;
DO $xp$ BEGIN
 IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.enforce_goods_receipt_scope()'::regprocedure) IS DISTINCT FROM $prior$
DECLARE
  po RECORD;
  store RECORD;
BEGIN
  SELECT company_id, project_id, supplier_id, scope_kind INTO po
  FROM purchase_orders WHERE id = NEW.purchase_order_id;
  SELECT company_id, project_id, is_active INTO store
  FROM warehouses WHERE id = NEW.warehouse_id;
  IF NOT FOUND OR po.company_id IS DISTINCT FROM NEW.company_id
    OR NOT ((po.scope_kind='SINGLE_PROJECT' AND po.project_id IS NOT DISTINCT FROM NEW.project_id)
      OR (po.scope_kind='CONSOLIDATED' AND po.project_id IS NULL AND NEW.delivery_id IS NOT NULL
          AND EXISTS(SELECT 1 FROM public.receiving_deliveries d JOIN public.xp_delivery_roots r ON r.id=d.xp_root_id
            WHERE d.id=NEW.delivery_id AND d.company_id=NEW.company_id AND d.project_id=NEW.project_id
              AND d.purchase_order_id=NEW.purchase_order_id AND r.company_id=NEW.company_id AND r.purchase_order_id=NEW.purchase_order_id
              AND d.supplier_id=NEW.supplier_id AND d.warehouse_id=NEW.warehouse_id)))
    OR po.supplier_id IS DISTINCT FROM NEW.supplier_id
    OR store.company_id IS DISTINCT FROM NEW.company_id
    OR (store.project_id IS NOT NULL AND store.project_id <> NEW.project_id)
    OR NOT store.is_active
    OR NOT EXISTS (SELECT 1 FROM projects WHERE id = NEW.project_id AND company_id = NEW.company_id)
    OR NOT EXISTS (SELECT 1 FROM suppliers WHERE id = NEW.supplier_id AND company_id = NEW.company_id)
    OR NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.created_by_user_id AND company_id = NEW.company_id)
  THEN
    RAISE EXCEPTION 'Goods Receipt source and Warehouse must match Company and Project';
  END IF;
  RETURN NEW;
END; $prior$
 THEN RAISE EXCEPTION 'XP_GUARD_DEFINITION_CHANGED'; END IF;
END $xp$;
CREATE OR REPLACE FUNCTION enforce_goods_receipt_scope()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  po RECORD;
  store RECORD;
BEGIN
  SELECT company_id, project_id, supplier_id, scope_kind INTO po
  FROM purchase_orders WHERE id = NEW.purchase_order_id;
  SELECT company_id, project_id, is_active INTO store
  FROM warehouses WHERE id = NEW.warehouse_id;
  IF NOT FOUND OR po.company_id IS DISTINCT FROM NEW.company_id
    OR po.scope_kind NOT IN ('SINGLE_PROJECT','CONSOLIDATED')
    OR po.supplier_id IS DISTINCT FROM NEW.supplier_id
    OR store.company_id IS DISTINCT FROM NEW.company_id
    OR (store.project_id IS NOT NULL AND store.project_id <> NEW.project_id)
    OR NOT store.is_active
    OR NOT EXISTS (SELECT 1 FROM projects WHERE id = NEW.project_id AND company_id = NEW.company_id)
    OR NOT EXISTS (SELECT 1 FROM suppliers WHERE id = NEW.supplier_id AND company_id = NEW.company_id)
    OR NOT EXISTS (SELECT 1 FROM users WHERE id = NEW.created_by_user_id AND company_id = NEW.company_id)
  THEN
    RAISE EXCEPTION 'Goods Receipt source and Warehouse must match Company and Project';
  END IF;
  IF po.scope_kind='SINGLE_PROJECT' THEN
    IF po.project_id IS DISTINCT FROM NEW.project_id THEN
      RAISE EXCEPTION 'Goods Receipt source and Warehouse must match Company and Project';
    END IF;
  ELSIF po.project_id IS NOT NULL OR NEW.delivery_id IS NULL OR NOT EXISTS(
    SELECT 1 FROM public.receiving_deliveries d JOIN public.xp_delivery_roots r ON r.id=d.xp_root_id
    WHERE d.id=NEW.delivery_id AND d.company_id=NEW.company_id AND d.project_id=NEW.project_id
      AND d.purchase_order_id=NEW.purchase_order_id AND r.company_id=NEW.company_id AND r.purchase_order_id=NEW.purchase_order_id
      AND d.supplier_id=NEW.supplier_id AND d.warehouse_id=NEW.warehouse_id)
  THEN RAISE EXCEPTION 'XP_GR_CUSTODY_PROOF_INCOMPLETE'; END IF;
  RETURN NEW;
END; $$;
DO $xp$ BEGIN
 IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.erp_receiving_assert_lines(uuid)'::regprocedure) IS DISTINCT FROM $prior$
DECLARE d receiving_deliveries; l receiving_delivery_lines; p purchase_order_lines; n integer;
BEGIN
 SELECT * INTO STRICT d FROM receiving_deliveries WHERE id=did;
 SELECT count(*) INTO n FROM receiving_delivery_lines WHERE delivery_id=did;
 IF n<1 OR n>100 THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM receiving_project_policies WHERE project_id=d.project_id AND company_id=d.company_id)
 OR NOT EXISTS(SELECT 1 FROM warehouses WHERE id=d.warehouse_id AND company_id=d.company_id AND (project_id IS NULL OR project_id=d.project_id))
 OR NOT EXISTS(SELECT 1 FROM suppliers WHERE id=d.supplier_id AND company_id=d.company_id)
 THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
 IF d.purchase_order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM purchase_orders o WHERE o.id=d.purchase_order_id AND o.company_id=d.company_id AND o.supplier_id=d.supplier_id
 AND ((d.xp_root_id IS NULL AND o.scope_kind='SINGLE_PROJECT' AND o.project_id=d.project_id)
   OR (d.xp_root_id IS NOT NULL AND o.scope_kind='CONSOLIDATED' AND o.project_id IS NULL AND EXISTS(
     SELECT 1 FROM public.xp_delivery_roots r WHERE r.id=d.xp_root_id AND r.company_id=d.company_id AND r.purchase_order_id=o.id
      AND r.supplier_id=d.supplier_id AND r.warehouse_id=d.warehouse_id AND r.received_at=d.received_at AND r.po_link_due_at=d.po_link_due_at))))
 THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
 FOR l IN SELECT * FROM receiving_delivery_lines WHERE delivery_id=did LOOP
  IF NOT EXISTS(SELECT 1 FROM materials WHERE id=l.material_id AND company_id=d.company_id) OR NOT EXISTS(SELECT 1 FROM units_of_measure WHERE id=l.uom_id AND company_id=d.company_id)
  THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
  IF d.xp_root_id IS NOT NULL AND (l.xp_root_id IS DISTINCT FROM d.xp_root_id OR l.purchase_order_line_id IS NULL
    OR NOT EXISTS(SELECT 1 FROM public.xp_delivery_root_lines x WHERE x.id=l.xp_root_line_id AND x.root_id=d.xp_root_id
      AND x.company_id=d.company_id AND x.material_id=l.material_id AND x.uom_id=l.uom_id))
  THEN RAISE EXCEPTION 'XP_ROOT_ALLOCATION_INVALID'; END IF;
  IF l.purchase_order_line_id IS NOT NULL THEN
   SELECT * INTO p FROM purchase_order_lines WHERE id=l.purchase_order_line_id;
   IF NOT FOUND OR d.purchase_order_id IS NULL OR p.purchase_order_id<>d.purchase_order_id OR p.line_type<>'MATERIAL' OR p.material_id IS DISTINCT FROM l.material_id OR p.uom_id<>l.uom_id
      OR (d.xp_root_id IS NOT NULL AND (p.allocation_company_id IS DISTINCT FROM d.company_id OR p.allocation_project_id IS DISTINCT FROM d.project_id OR l.good_quantity>p.quantity))
   THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
  END IF;
  IF d.status='CHECKED' AND l.good_quantity>0 AND (l.purchase_order_line_id IS NULL OR l.good_quantity>p.quantity)
  THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
 END LOOP;
END $prior$
 THEN RAISE EXCEPTION 'XP_GUARD_DEFINITION_CHANGED'; END IF;
END $xp$;
CREATE OR REPLACE FUNCTION erp_receiving_assert_lines(did uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d receiving_deliveries; l receiving_delivery_lines; p purchase_order_lines; n integer;
BEGIN
 SELECT * INTO STRICT d FROM receiving_deliveries WHERE id=did;
 SELECT count(*) INTO n FROM receiving_delivery_lines WHERE delivery_id=did;
 IF n<1 OR n>100 THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM receiving_project_policies WHERE project_id=d.project_id AND company_id=d.company_id)
 OR NOT EXISTS(SELECT 1 FROM warehouses WHERE id=d.warehouse_id AND company_id=d.company_id AND (project_id IS NULL OR project_id=d.project_id))
 OR NOT EXISTS(SELECT 1 FROM suppliers WHERE id=d.supplier_id AND company_id=d.company_id)
 THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
 IF d.xp_root_id IS NULL THEN
  IF d.purchase_order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM purchase_orders o
   WHERE o.id=d.purchase_order_id AND o.company_id=d.company_id AND o.supplier_id=d.supplier_id
     AND o.scope_kind='SINGLE_PROJECT' AND o.project_id=d.project_id)
  THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
 ELSIF NOT EXISTS(SELECT 1 FROM purchase_orders o JOIN public.xp_delivery_roots r ON r.purchase_order_id=o.id
   WHERE o.id=d.purchase_order_id AND o.company_id=d.company_id AND o.supplier_id=d.supplier_id
     AND o.scope_kind='CONSOLIDATED' AND o.project_id IS NULL AND r.id=d.xp_root_id AND r.company_id=d.company_id
     AND r.supplier_id=d.supplier_id AND r.warehouse_id=d.warehouse_id AND r.received_at=d.received_at AND r.po_link_due_at=d.po_link_due_at)
 THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
 FOR l IN SELECT * FROM receiving_delivery_lines WHERE delivery_id=did LOOP
  IF NOT EXISTS(SELECT 1 FROM materials WHERE id=l.material_id AND company_id=d.company_id) OR NOT EXISTS(SELECT 1 FROM units_of_measure WHERE id=l.uom_id AND company_id=d.company_id)
  THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
  IF d.xp_root_id IS NOT NULL THEN
   IF l.xp_root_id IS DISTINCT FROM d.xp_root_id OR l.purchase_order_line_id IS NULL
     OR NOT EXISTS(SELECT 1 FROM public.xp_delivery_root_lines x WHERE x.id=l.xp_root_line_id AND x.root_id=d.xp_root_id
       AND x.company_id=d.company_id AND x.material_id=l.material_id AND x.uom_id=l.uom_id)
   THEN RAISE EXCEPTION 'XP_ROOT_ALLOCATION_INVALID'; END IF;
  END IF;
  IF l.purchase_order_line_id IS NOT NULL THEN
   SELECT * INTO p FROM purchase_order_lines WHERE id=l.purchase_order_line_id;
   IF NOT FOUND OR d.purchase_order_id IS NULL OR p.purchase_order_id<>d.purchase_order_id OR p.line_type<>'MATERIAL' OR p.material_id IS DISTINCT FROM l.material_id OR p.uom_id<>l.uom_id
      OR (d.xp_root_id IS NOT NULL AND (p.allocation_company_id IS DISTINCT FROM d.company_id OR p.allocation_project_id IS DISTINCT FROM d.project_id OR l.good_quantity>p.quantity))
   THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
  END IF;
  IF d.status='CHECKED' AND l.good_quantity>0 AND (l.purchase_order_line_id IS NULL OR l.good_quantity>p.quantity)
  THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
 END LOOP;
END $$;
COMMIT;
