-- Consolidated terminal replay evidence, no historical hash inference.
BEGIN;
ALTER TABLE public.goods_receipts ADD COLUMN post_payload_hash varchar(64), ADD COLUMN reversal_payload_hash varchar(64);
ALTER TABLE public.goods_receipts ADD CONSTRAINT xp_gr_payload_hash_shape CHECK(
 (post_payload_hash IS NULL OR post_payload_hash ~ '^[0-9a-f]{64}$') AND
 (reversal_payload_hash IS NULL OR reversal_payload_hash ~ '^[0-9a-f]{64}$'));
CREATE FUNCTION public.xp_gr_terminal_hash_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
DECLARE k text;
BEGIN
 SELECT scope_kind INTO k FROM public.purchase_orders WHERE id=NEW.purchase_order_id;
 IF k='SINGLE_PROJECT' THEN
  IF NEW.post_payload_hash IS NOT NULL OR NEW.reversal_payload_hash IS NOT NULL
  THEN RAISE EXCEPTION 'XP_GR_LEGACY_HASH_DENIED'; END IF;
 ELSIF k='CONSOLIDATED' THEN
  IF (NEW.posted_at IS NULL) IS DISTINCT FROM (NEW.post_payload_hash IS NULL)
    OR (NEW.reversed_at IS NULL) IS DISTINCT FROM (NEW.reversal_payload_hash IS NULL)
  THEN RAISE EXCEPTION 'XP_GR_TERMINAL_HASH_REQUIRED'; END IF;
 ELSE RAISE EXCEPTION 'XP_GR_SCOPE_INVALID'; END IF;
 IF TG_OP='UPDATE' THEN
  IF (OLD.post_payload_hash IS NOT NULL AND NEW.post_payload_hash IS DISTINCT FROM OLD.post_payload_hash)
    OR (OLD.reversal_payload_hash IS NOT NULL AND NEW.reversal_payload_hash IS DISTINCT FROM OLD.reversal_payload_hash)
  THEN RAISE EXCEPTION 'XP_GR_TERMINAL_HASH_IMMUTABLE'; END IF;
 END IF;
 RETURN NEW;
END $xp$;
CREATE TRIGGER xp_gr_terminal_hash_guard BEFORE INSERT OR UPDATE ON public.goods_receipts
FOR EACH ROW EXECUTE FUNCTION public.xp_gr_terminal_hash_guard();
REVOKE ALL ON FUNCTION public.xp_gr_terminal_hash_guard() FROM PUBLIC;
COMMIT;
