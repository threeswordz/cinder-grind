-- Additional append-only custody guards; the existing admission hold stays.
-- Bound roots are permanently frozen even after a GR reversal.
-- No new grants, no historical mutation or change to legacy null-root rows.
BEGIN;
CREATE FUNCTION public.xp_root_capture_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE rid uuid; r public.xp_delivery_roots; child public.receiving_deliveries;
BEGIN
 IF TG_TABLE_NAME='xp_delivery_roots' THEN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_IMMUTABLE'; END IF;
  IF TG_OP='INSERT' THEN
   IF NEW.status<>'HELD' OR NEW.version<>1 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_INVALID'; END IF;
   IF NEW.supersedes_id IS NOT NULL THEN
    SELECT * INTO r FROM public.xp_delivery_roots WHERE id=NEW.supersedes_id FOR UPDATE NOWAIT;
    IF NOT FOUND OR r.status<>'VOID' OR r.company_id<>NEW.company_id OR r.purchase_order_id<>NEW.purchase_order_id
      OR r.supplier_id<>NEW.supplier_id OR r.warehouse_id<>NEW.warehouse_id
      OR r.received_at<>NEW.received_at OR r.po_link_due_at<>NEW.po_link_due_at
      OR EXISTS(SELECT 1 FROM public.goods_receipts g JOIN public.receiving_deliveries d ON d.id=g.delivery_id WHERE d.xp_root_id=r.id)
    THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_INVALID'; END IF;
   END IF;
   RETURN NEW;
  END IF;
  IF (to_jsonb(NEW)-'status'-'version') IS DISTINCT FROM (to_jsonb(OLD)-'status'-'version')
     OR OLD.status='VOID' OR NEW.version::bigint<>OLD.version::bigint+1
     OR (OLD.status='CHECKED' AND NEW.status NOT IN ('HELD','VOID'))
     OR (OLD.status='HELD' AND NEW.status NOT IN ('HELD','CHECKED','VOID'))
     OR EXISTS(SELECT 1 FROM public.goods_receipts g JOIN public.receiving_deliveries d ON d.id=g.delivery_id WHERE d.xp_root_id=OLD.id)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_IMMUTABLE'; END IF;
  RETURN NEW;
 END IF;
 IF TG_TABLE_NAME='receiving_deliveries' THEN
  IF TG_OP<>'INSERT' AND OLD.xp_root_id IS NOT NULL THEN
   IF TG_OP='DELETE' THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_IMMUTABLE'; END IF;
   IF NEW.xp_root_id IS DISTINCT FROM OLD.xp_root_id OR NEW.company_id<>OLD.company_id OR NEW.project_id<>OLD.project_id
      OR NEW.purchase_order_id IS DISTINCT FROM OLD.purchase_order_id OR NEW.warehouse_id<>OLD.warehouse_id
      OR NEW.supplier_id<>OLD.supplier_id OR NEW.received_at<>OLD.received_at OR NEW.po_link_due_at<>OLD.po_link_due_at
      OR NEW.created_by_user_id<>OLD.created_by_user_id OR NEW.supersedes_id IS DISTINCT FROM OLD.supersedes_id
      OR OLD.status='VOID' OR NEW.version::bigint<>OLD.version::bigint+1
      OR EXISTS(SELECT 1 FROM public.goods_receipts g WHERE g.delivery_id=OLD.id)
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_IMMUTABLE'; END IF;
   SELECT * INTO r FROM public.xp_delivery_roots WHERE id=OLD.xp_root_id FOR UPDATE NOWAIT;
   IF NOT FOUND OR (OLD.status='CHECKED' AND (
        NEW.status NOT IN ('HELD','VOID') OR r.status NOT IN ('HELD','VOID')
        OR (to_jsonb(NEW)-'status'-'version'-'checked_by_user_id'-'checked_at'-'check_note'-'void_reason'-'updated_at')
           IS DISTINCT FROM (to_jsonb(OLD)-'status'-'version'-'checked_by_user_id'-'checked_at'-'check_note'-'void_reason'-'updated_at')
        OR NEW.checked_by_user_id IS NOT NULL OR NEW.checked_at IS NOT NULL))
      OR (NEW.status='CHECKED' AND (OLD.status<>'HELD' OR r.status<>'CHECKED'
          OR EXISTS(SELECT 1 FROM public.xp_root_checks c WHERE c.root_id=r.id AND c.root_version=r.version)))
   THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_INVALID'; END IF;
   RETURN NEW;
  END IF;
  IF TG_OP<>'DELETE' AND NEW.xp_root_id IS NOT NULL THEN
   IF TG_OP<>'INSERT' OR NEW.status<>'HELD' OR NEW.version<>1 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_INVALID'; END IF;
   rid:=NEW.xp_root_id;
  END IF;
 ELSIF TG_TABLE_NAME='receiving_delivery_lines' THEN
  IF TG_OP<>'INSERT' AND OLD.xp_root_id IS NOT NULL THEN
   RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_IMMUTABLE';
  END IF;
  IF TG_OP<>'DELETE' AND NEW.xp_root_id IS NOT NULL THEN
   IF TG_OP<>'INSERT' THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_INVALID'; END IF;
   SELECT * INTO child FROM public.receiving_deliveries WHERE id=NEW.delivery_id;
   IF NOT FOUND OR child.xp_root_id IS DISTINCT FROM NEW.xp_root_id OR child.status<>'HELD' THEN
    RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_INVALID';
   END IF;
   rid:=NEW.xp_root_id;
  END IF;
 ELSIF TG_TABLE_NAME IN ('xp_delivery_root_lines','xp_root_document_owners','xp_delivery_root_evidence') THEN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_IMMUTABLE'; END IF;
  rid:=NEW.root_id;
 ELSE
  RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_TRIGGER_INVALID';
 END IF;
 IF rid IS NOT NULL THEN
  SELECT * INTO r FROM public.xp_delivery_roots WHERE id=rid FOR UPDATE NOWAIT;
  IF NOT FOUND OR r.status<>'HELD'
     OR EXISTS(SELECT 1 FROM public.goods_receipts g JOIN public.receiving_deliveries d ON d.id=g.delivery_id WHERE d.xp_root_id=rid)
  THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_ROOT_CAPTURE_IMMUTABLE'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $xp$;
DO $xp$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['xp_delivery_roots','xp_delivery_root_lines','xp_root_document_owners',
  'xp_delivery_root_evidence','receiving_deliveries','receiving_delivery_lines'] LOOP
  EXECUTE format('CREATE TRIGGER xp_root_z_capture_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_root_capture_guard()',t);
 END LOOP;
END $xp$;
REVOKE ALL ON FUNCTION public.xp_root_capture_guard() FROM PUBLIC;
COMMIT;
