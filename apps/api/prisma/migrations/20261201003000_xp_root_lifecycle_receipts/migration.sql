-- Forward-only held lifecycle extension. Existing admission holds remain.
BEGIN;
CREATE UNIQUE INDEX xp_root_lifecycle_request_key ON public.audit_logs(company_id,actor_user_id,(new_values->>'requestKey'))
 WHERE entity_type='XP_DELIVERY_ROOT' AND action IN ('RETURN','VOID');
CREATE UNIQUE INDEX xp_root_lifecycle_version_key ON public.audit_logs(company_id,entity_id,(new_values->>'rootVersion'))
 WHERE entity_type='XP_DELIVERY_ROOT' AND action IN ('RETURN','VOID');
DO $xp$
DECLARE ddl text; anchor text:=$anchor$WHERE b.child_id=d.id AND b.root_id=d.xp_root_id AND b.child_version=e.version AND c.checker_user_id=e.actor_user_id))))$anchor$;
BEGIN
 SELECT pg_catalog.pg_get_functiondef('public.erp_receiving_history_proof()'::regprocedure) INTO ddl;
 IF (length(ddl)-length(replace(ddl,anchor,'')))<>length(anchor) OR position('XP_ROOT_LIFECYCLE_RECEIPT' in ddl)>0 THEN
  RAISE EXCEPTION 'XP_RECEIVING_HISTORY_DEFINITION_CHANGED';
 END IF;
 EXECUTE replace(ddl,anchor,$replacement$WHERE b.child_id=d.id AND b.root_id=d.xp_root_id AND b.child_version=e.version AND c.checker_user_id=e.actor_user_id))
    OR (e.action IN ('RETURN','VOID') AND EXISTS(SELECT 1 FROM public.audit_logs a
      WHERE a.company_id=d.company_id AND a.entity_type='XP_DELIVERY_ROOT' AND a.entity_id=d.xp_root_id
      AND a.action=e.action AND a.actor_user_id=e.actor_user_id AND a.new_values->>'reason'=e.note
      AND a.new_values->'children' @> jsonb_build_array(jsonb_build_object('id',d.id,'version',e.version)))))) /* XP_ROOT_LIFECYCLE_RECEIPT */$replacement$);
END $xp$;
-- Receipt is append-only via existing audit protection. Validate the entire
-- root-wide transition at commit, not one selected child.
CREATE FUNCTION public.xp_root_lifecycle_receipt_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE r public.xp_delivery_roots; payload jsonb; expected_status text; children jsonb;
BEGIN
 IF NEW.entity_type<>'XP_DELIVERY_ROOT' OR NEW.action NOT IN ('RETURN','VOID') THEN RETURN NULL; END IF;
 payload:=NEW.new_values;
 expected_status:=CASE WHEN NEW.action='RETURN' THEN 'HELD' ELSE 'VOID' END;
 SELECT * INTO r FROM public.xp_delivery_roots WHERE id=NEW.entity_id AND company_id=NEW.company_id FOR UPDATE NOWAIT;
 IF NOT FOUND OR r.status<>expected_status OR payload IS NULL OR payload->>'schemaVersion' IS DISTINCT FROM '1'
   OR payload->>'status' IS DISTINCT FROM expected_status OR payload->>'rootVersion' IS DISTINCT FROM r.version::text
   OR payload->>'previousRootVersion' IS DISTINCT FROM (r.version-1)::text
   OR coalesce(payload->>'requestKey','')!~'^[0-9a-f-]{36}$' OR coalesce(payload->>'originSessionId','')!~'^[0-9a-f-]{36}$'
   OR coalesce(payload->>'operationDigest','')!~'^[0-9a-f]{64}$' OR length(coalesce(payload->>'reason','')) NOT BETWEEN 1 AND 1000
   OR NOT EXISTS(SELECT 1 FROM public.xp_delivery_roots x WHERE x.id=r.id AND x.xmin=pg_current_xact_id()::xid)
   OR EXISTS(SELECT 1 FROM public.goods_receipts g JOIN public.receiving_deliveries d ON d.id=g.delivery_id WHERE d.xp_root_id=r.id)
   OR (NEW.action='RETURN' AND (r.created_by_user_id=NEW.actor_user_id OR EXISTS(SELECT 1 FROM public.receiving_deliveries d WHERE d.xp_root_id=r.id AND d.created_by_user_id=NEW.actor_user_id)))
   OR (NEW.action='VOID' AND (r.created_by_user_id<>NEW.actor_user_id OR EXISTS(SELECT 1 FROM public.receiving_deliveries d WHERE d.xp_root_id=r.id AND d.created_by_user_id<>NEW.actor_user_id)))
 THEN RAISE EXCEPTION 'XP_ROOT_LIFECYCLE_RECEIPT_INVALID'; END IF;
 SELECT jsonb_agg(jsonb_build_object('id',d.id,'version',d.version) ORDER BY d.id) INTO children FROM public.receiving_deliveries d WHERE d.xp_root_id=r.id;
 IF children IS NULL OR children IS DISTINCT FROM payload->'children' OR EXISTS(
  SELECT 1 FROM public.receiving_deliveries d WHERE d.xp_root_id=r.id AND
   (d.status<>expected_status OR d.checked_by_user_id IS NOT NULL OR d.checked_at IS NOT NULL
    OR NOT EXISTS(SELECT 1 FROM public.receiving_delivery_events e WHERE e.delivery_id=d.id AND e.version=d.version
       AND e.company_id=r.company_id AND e.actor_user_id=NEW.actor_user_id AND e.action=NEW.action
       AND e.note=payload->>'reason' AND e.xmin=pg_current_xact_id()::xid)))
 THEN RAISE EXCEPTION 'XP_ROOT_LIFECYCLE_RECEIPT_INCOMPLETE'; END IF;
 RETURN NULL;
END $xp$;
CREATE CONSTRAINT TRIGGER xp_root_lifecycle_receipt_proof AFTER INSERT ON public.audit_logs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
 WHEN (NEW.entity_type='XP_DELIVERY_ROOT' AND NEW.action IN ('RETURN','VOID')) EXECUTE FUNCTION public.xp_root_lifecycle_receipt_proof();
-- Require an atomic receipt for a checked-to-held or any void transition.
-- HELD-to-HELD evidence append remains governed by its existing proof.
CREATE FUNCTION public.xp_root_lifecycle_transition_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
BEGIN
 IF (OLD.status='CHECKED' AND NEW.status='HELD') OR NEW.status='VOID' THEN
  IF NOT EXISTS(SELECT 1 FROM public.audit_logs a WHERE a.company_id=NEW.company_id AND a.entity_type='XP_DELIVERY_ROOT'
    AND a.entity_id=NEW.id AND a.action=CASE WHEN NEW.status='VOID' THEN 'VOID' ELSE 'RETURN' END
    AND a.new_values->>'rootVersion'=NEW.version::text AND a.new_values->>'previousRootVersion'=OLD.version::text
    AND a.xmin=pg_current_xact_id()::xid) THEN
   RAISE EXCEPTION 'XP_ROOT_LIFECYCLE_RECEIPT_REQUIRED';
  END IF;
 END IF;
 RETURN NULL;
END $xp$;
CREATE CONSTRAINT TRIGGER xp_root_lifecycle_transition_proof AFTER UPDATE ON public.xp_delivery_roots
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_root_lifecycle_transition_proof();
REVOKE ALL ON FUNCTION public.xp_root_lifecycle_receipt_proof(),public.xp_root_lifecycle_transition_proof() FROM PUBLIC;
COMMIT;
