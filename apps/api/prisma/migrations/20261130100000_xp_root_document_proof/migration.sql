-- XP-D01: retain all stage holds; install independent root proof and
-- document ownership guards before any later activation. No historical DML.
BEGIN;
CREATE FUNCTION public.xp_root_proof_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
  RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_PROOF_IMMUTABLE';
END $xp$;
DO $xp$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['xp_delivery_root_lines','xp_root_document_owners',
    'xp_delivery_root_evidence','xp_root_checks','xp_child_verified_bindings'] LOOP
    EXECUTE format('CREATE TRIGGER xp_root_proof_immutable BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_root_proof_immutable()',t);
    EXECUTE format('CREATE TRIGGER xp_root_proof_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.xp_root_proof_immutable()',t);
  END LOOP;
END $xp$;

-- The ordinary runtime must not receive SELECT on protected root tables
-- merely to execute a legacy document mutation. Trigger-only definer,
-- fixed search_path, no dynamic SQL, no caller-supplied Company authority.
CREATE FUNCTION public.xp_root_bound_document_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE o public.xp_root_document_owners; d public.documents;
BEGIN
  IF TG_TABLE_NAME='xp_root_document_owners' THEN
    -- Ownership must precede its sole protected link. Never reclassify
    -- an already linked ordinary document; new-upload custody is a caller gate.
    SELECT * INTO d FROM public.documents WHERE id=NEW.document_id FOR UPDATE NOWAIT;
    IF NOT FOUND OR d.company_id<>NEW.company_id OR NOT d.is_active
      OR d.storage_provider<>'LOCAL' OR d.mime_type NOT IN ('application/pdf','image/png','image/jpeg')
      OR d.checksum IS NULL OR d.checksum !~ '^[0-9a-f]{64}$'
      OR EXISTS(SELECT 1 FROM public.document_links WHERE document_id=NEW.document_id)
    THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_DOCUMENT_OWNERSHIP_INVALID'; END IF;
    RETURN NEW;
  ELSIF TG_TABLE_NAME='documents' THEN
    IF EXISTS(SELECT 1 FROM public.xp_root_document_owners WHERE document_id=OLD.id)
    THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_DOCUMENT_IMMUTABLE'; END IF;
  ELSIF TG_TABLE_NAME='document_links' THEN
    IF TG_OP<>'INSERT' AND (upper(OLD.entity_type)='XP_DELIVERY_ROOT' OR
      EXISTS(SELECT 1 FROM public.xp_root_document_owners WHERE document_id=OLD.document_id))
    THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_DOCUMENT_IMMUTABLE'; END IF;
    IF TG_OP<>'DELETE' THEN
      SELECT * INTO o FROM public.xp_root_document_owners WHERE document_id=NEW.document_id;
      IF FOUND THEN
        IF NEW.entity_type<>'XP_DELIVERY_ROOT' OR NEW.entity_id<>o.root_id
        THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_DOCUMENT_ALIAS_DENIED'; END IF;
      ELSIF upper(NEW.entity_type)='XP_DELIVERY_ROOT' THEN
        RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_DOCUMENT_OWNERSHIP_INVALID';
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_DOCUMENT_GUARD_INVALID';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $xp$;
-- Sort after existing stage hold so dormant-stage diagnostics stay canonical.
CREATE TRIGGER xp_root_z_owner_guard BEFORE INSERT ON public.xp_root_document_owners
FOR EACH ROW EXECUTE FUNCTION public.xp_root_bound_document_guard();
CREATE TRIGGER xp_root_bound_document_guard BEFORE UPDATE OR DELETE ON public.documents
FOR EACH ROW EXECUTE FUNCTION public.xp_root_bound_document_guard();
CREATE TRIGGER xp_root_bound_link_guard BEFORE INSERT OR UPDATE OR DELETE ON public.document_links
FOR EACH ROW EXECUTE FUNCTION public.xp_root_bound_document_guard();

CREATE FUNCTION public.xp_root_document_final_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE o public.xp_root_document_owners; d public.documents;
BEGIN
  SELECT * INTO o FROM public.xp_root_document_owners WHERE document_id=NEW.document_id;
  IF NOT FOUND THEN
    IF TG_TABLE_NAME='document_links' THEN RETURN NULL; END IF;
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_DOCUMENT_OWNERSHIP_INVALID';
  END IF;
  SELECT * INTO STRICT d FROM public.documents WHERE id=o.document_id FOR UPDATE NOWAIT;
  IF d.company_id<>o.company_id OR NOT d.is_active OR d.storage_provider<>'LOCAL'
    OR d.mime_type NOT IN ('application/pdf','image/png','image/jpeg')
    OR d.checksum IS NULL OR d.checksum !~ '^[0-9a-f]{64}$'
    OR (SELECT count(*) FROM public.document_links WHERE document_id=o.document_id)<>1
    OR NOT EXISTS(SELECT 1 FROM public.document_links WHERE document_id=o.document_id AND entity_type='XP_DELIVERY_ROOT' AND entity_id=o.root_id)
    OR NOT EXISTS(SELECT 1 FROM public.xp_delivery_root_evidence WHERE document_id=o.document_id)
    OR EXISTS(SELECT 1 FROM public.xp_delivery_root_evidence WHERE document_id=o.document_id AND
       (company_id<>o.company_id OR root_id<>o.root_id OR checksum<>d.checksum))
  THEN RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_DOCUMENT_PROOF_INVALID'; END IF;
  RETURN NULL;
END $xp$;
CREATE CONSTRAINT TRIGGER xp_root_document_final_proof AFTER INSERT ON public.xp_root_document_owners
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_root_document_final_proof();
CREATE CONSTRAINT TRIGGER xp_root_document_final_proof AFTER INSERT ON public.xp_delivery_root_evidence
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_root_document_final_proof();
CREATE CONSTRAINT TRIGGER xp_root_document_final_proof AFTER INSERT OR UPDATE ON public.document_links
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_root_document_final_proof();
REVOKE ALL ON FUNCTION public.xp_root_proof_immutable(),public.xp_root_bound_document_guard(),public.xp_root_document_final_proof() FROM PUBLIC;
-- Root mutation/activation, full scope, current checker, byte validation,
-- custody operation receipts, ledger and concurrency proof remain mandatory.
COMMIT;
