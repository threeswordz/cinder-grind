-- Preserve the exact legacy receiving facts format. Newly added nullable
-- root columns must not retrospectively change immutable event/operation proof.
-- Refuse to replace an unexpected intervening definition.
BEGIN;
DO $xp$
BEGIN
  IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.erp_receiving_snapshot(uuid)'::regprocedure)
     IS DISTINCT FROM $original$
 SELECT jsonb_build_object('delivery',to_jsonb(d),'lines',COALESCE((SELECT jsonb_agg((to_jsonb(l)-'observed_quantity'-'good_quantity')||jsonb_build_object('observed_quantity',l.observed_quantity::text,'good_quantity',l.good_quantity::text) ORDER BY l.line_no) FROM receiving_delivery_lines l WHERE l.delivery_id=did),'[]'::jsonb),
 'evidence',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM receiving_delivery_evidence e WHERE e.delivery_id=did),'[]'::jsonb)) FROM receiving_deliveries d WHERE d.id=did
$original$ THEN
    RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_LEGACY_SNAPSHOT_DEFINITION_CHANGED';
  END IF;
END;
$xp$;
CREATE OR REPLACE FUNCTION public.erp_receiving_snapshot(did uuid)
RETURNS jsonb LANGUAGE sql STABLE AS $legacy$
 SELECT jsonb_build_object('delivery',(to_jsonb(d)-'xp_root_id'),'lines',COALESCE((SELECT jsonb_agg((to_jsonb(l)-'xp_root_id'-'xp_root_line_id'-'observed_quantity'-'good_quantity')||jsonb_build_object('observed_quantity',l.observed_quantity::text,'good_quantity',l.good_quantity::text) ORDER BY l.line_no) FROM receiving_delivery_lines l WHERE l.delivery_id=did),'[]'::jsonb),
 'evidence',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.id) FROM receiving_delivery_evidence e WHERE e.delivery_id=did),'[]'::jsonb)) FROM receiving_deliveries d WHERE d.id=did
$legacy$;
-- Existing roots are dormant and no historical record may be rewritten.
-- Check current legacy final event facts against the unchanged logical snapshot.
DO $xp$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.receiving_deliveries d
    LEFT JOIN public.receiving_delivery_events e ON e.delivery_id=d.id AND e.version=d.version
    WHERE d.xp_root_id IS NULL AND e.facts IS DISTINCT FROM public.erp_receiving_snapshot(d.id)
  ) THEN
    RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_LEGACY_RECEIVING_HISTORY_MISMATCH';
  END IF;
END;
$xp$;
COMMIT;
