-- Dormant XP root check relational completeness. The existing stage hold
-- remains unchanged; this is not runtime admission or a permission grant.
-- Byte/digest equality, root immutable capture and stock effect completeness
-- remain independent gates. Only current CHECKED state is certified here.
BEGIN;
CREATE FUNCTION public.xp_root_check_final_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE affected uuid[] := ARRAY[]::uuid[]; rid uuid;
 r public.xp_delivery_roots; c public.xp_root_checks;
BEGIN
 IF TG_TABLE_NAME='xp_delivery_roots' THEN
  IF TG_OP<>'INSERT' THEN affected:=array_append(affected,OLD.id); END IF;
  IF TG_OP<>'DELETE' THEN affected:=array_append(affected,NEW.id); END IF;
 ELSIF TG_TABLE_NAME IN ('receiving_deliveries','receiving_delivery_lines') THEN
  IF TG_OP<>'INSERT' THEN affected:=array_append(affected,OLD.xp_root_id); END IF;
  IF TG_OP<>'DELETE' THEN affected:=array_append(affected,NEW.xp_root_id); END IF;
 ELSIF TG_TABLE_NAME IN ('xp_root_checks','xp_child_verified_bindings','xp_delivery_root_lines') THEN
  IF TG_OP<>'INSERT' THEN affected:=array_append(affected,OLD.root_id); END IF;
  IF TG_OP<>'DELETE' THEN affected:=array_append(affected,NEW.root_id); END IF;
 ELSIF TG_TABLE_NAME='xp_receiving_check_origins' THEN
  IF TG_OP<>'INSERT' THEN affected:=affected||ARRAY(SELECT root_id FROM public.xp_root_checks WHERE id=OLD.check_id); END IF;
  IF TG_OP<>'DELETE' THEN affected:=affected||ARRAY(SELECT root_id FROM public.xp_root_checks WHERE id=NEW.check_id); END IF;
 ELSE
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CHECK_PROOF_TRIGGER_INVALID';
 END IF;
 FOR rid IN SELECT DISTINCT v FROM unnest(affected) v WHERE v IS NOT NULL ORDER BY v LOOP
  SELECT * INTO r FROM public.xp_delivery_roots WHERE id=rid FOR UPDATE NOWAIT;
  IF NOT FOUND THEN CONTINUE; END IF;
  -- Newly inserted proofs cannot attach to a historical or held root.
  IF TG_TABLE_NAME='xp_root_checks' AND TG_OP='INSERT' THEN
   IF NEW.root_version<>r.version OR r.status<>'CHECKED' THEN
    RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CHECK_PROOF_INCOMPLETE';
   END IF;
  END IF;
  IF r.status<>'CHECKED' THEN
   IF EXISTS(SELECT 1 FROM public.xp_root_checks x WHERE x.root_id=rid AND x.root_version=r.version)
      OR EXISTS(SELECT 1 FROM public.receiving_deliveries d WHERE d.xp_root_id=rid AND d.status='CHECKED') THEN
    RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CHECK_PROOF_INCOMPLETE';
   END IF;
   CONTINUE;
  END IF;
  SELECT * INTO c FROM public.xp_root_checks x WHERE x.root_id=rid AND x.root_version=r.version;
  IF NOT FOUND OR c.company_id<>r.company_id OR c.revision_id<>r.purchase_order_id
     OR c.checker_user_id=r.created_by_user_id
     OR NOT EXISTS(SELECT 1 FROM public.xp_receiving_check_origins o
       WHERE o.check_id=c.id AND o.company_id=r.company_id AND o.revision_id=c.revision_id
         AND o.checker_user_id=c.checker_user_id
         AND o.project_ids=ARRAY(SELECT DISTINCT l.allocation_project_id FROM public.purchase_order_lines l
           WHERE l.purchase_order_id=r.purchase_order_id AND l.allocation_project_id IS NOT NULL ORDER BY l.allocation_project_id))
     OR NOT EXISTS(SELECT 1 FROM public.receiving_deliveries d WHERE d.xp_root_id=rid AND d.status<>'VOID')
     OR NOT EXISTS(SELECT 1 FROM public.xp_delivery_root_lines l WHERE l.root_id=rid)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CHECK_PROOF_INCOMPLETE'; END IF;
  IF EXISTS(
   SELECT 1 FROM public.receiving_deliveries d WHERE d.xp_root_id=rid AND d.status<>'VOID' AND (
      d.company_id<>r.company_id OR d.purchase_order_id IS DISTINCT FROM r.purchase_order_id
      OR d.status<>'CHECKED' OR d.created_by_user_id=c.checker_user_id
      OR d.checked_by_user_id IS DISTINCT FROM c.checker_user_id OR d.checked_at IS DISTINCT FROM c.checked_at
      OR NOT EXISTS(SELECT 1 FROM public.xp_child_verified_bindings b WHERE b.root_check_id=c.id
          AND b.company_id=r.company_id AND b.root_id=rid AND b.child_id=d.id AND b.child_version=d.version AND b.project_id=d.project_id)
      OR NOT EXISTS(SELECT 1 FROM public.receiving_delivery_lines l WHERE l.delivery_id=d.id AND l.xp_root_id=rid)
      OR NOT EXISTS(SELECT 1 FROM public.receiving_delivery_events e WHERE e.delivery_id=d.id AND e.company_id=r.company_id
          AND e.version=d.version AND e.action='CHECK' AND e.actor_user_id=c.checker_user_id
          AND e.facts=public.erp_receiving_snapshot(d.id))
    )) OR EXISTS(
     SELECT 1 FROM public.xp_child_verified_bindings b WHERE b.root_check_id=c.id AND NOT EXISTS(
       SELECT 1 FROM public.receiving_deliveries d WHERE d.id=b.child_id AND d.xp_root_id=rid AND d.company_id=b.company_id
        AND d.project_id=b.project_id AND d.version=b.child_version AND d.status='CHECKED')
    ) THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CHECK_PROOF_INCOMPLETE'; END IF;
  -- Every physical quantity must be conserved across active children; no
  -- rootless line, unrelated source allocation or duplicated PO source.
  IF EXISTS(SELECT 1 FROM public.xp_delivery_root_lines l WHERE l.root_id=rid AND
    (l.observed_quantity IS DISTINCT FROM (SELECT sum(x.observed_quantity) FROM public.receiving_delivery_lines x
      JOIN public.receiving_deliveries d ON d.id=x.delivery_id WHERE x.xp_root_line_id=l.id AND x.xp_root_id=rid AND d.status<>'VOID')
     OR l.good_quantity IS DISTINCT FROM (SELECT sum(x.good_quantity) FROM public.receiving_delivery_lines x
      JOIN public.receiving_deliveries d ON d.id=x.delivery_id WHERE x.xp_root_line_id=l.id AND x.xp_root_id=rid AND d.status<>'VOID')))
   OR EXISTS(SELECT 1 FROM public.receiving_delivery_lines x JOIN public.receiving_deliveries d ON d.id=x.delivery_id
      LEFT JOIN public.xp_delivery_root_lines l ON l.id=x.xp_root_line_id AND l.root_id=rid
      LEFT JOIN public.purchase_order_lines p ON p.id=x.purchase_order_line_id
      WHERE d.xp_root_id=rid AND d.status<>'VOID' AND (x.xp_root_id IS DISTINCT FROM rid OR l.id IS NULL OR p.id IS NULL
       OR p.purchase_order_id<>r.purchase_order_id OR p.allocation_company_id IS DISTINCT FROM r.company_id
       OR p.allocation_project_id IS DISTINCT FROM d.project_id OR p.line_type<>'MATERIAL'
       OR x.material_id IS DISTINCT FROM p.material_id OR x.material_id<>l.material_id
       OR x.uom_id<>l.uom_id OR x.uom_id<>p.uom_id OR x.good_quantity>p.quantity))
   OR EXISTS(SELECT x.purchase_order_line_id FROM public.receiving_delivery_lines x
      JOIN public.receiving_deliveries d ON d.id=x.delivery_id WHERE d.xp_root_id=rid AND d.status<>'VOID'
      GROUP BY x.purchase_order_line_id HAVING count(*)>1)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CHECK_ALLOCATION_INCOMPLETE'; END IF;
 END LOOP;
 RETURN NULL;
END $xp$;
DO $xp$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['xp_delivery_roots','xp_delivery_root_lines','xp_root_checks',
  'xp_child_verified_bindings','xp_receiving_check_origins','receiving_deliveries','receiving_delivery_lines'] LOOP
  EXECUTE format('CREATE CONSTRAINT TRIGGER xp_root_check_final_proof AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_root_check_final_proof()',t);
 END LOOP;
END $xp$;
REVOKE ALL ON FUNCTION public.xp_root_check_final_proof() FROM PUBLIC;
COMMIT;
