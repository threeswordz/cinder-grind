BEGIN;
CREATE TABLE public.xp_po_dispatch_attachments(
 event_id uuid PRIMARY KEY, company_id uuid NOT NULL, purchase_order_id uuid NOT NULL,
 document_id uuid NOT NULL UNIQUE REFERENCES public.documents(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 checksum varchar(64) NOT NULL CHECK(checksum~'^[0-9a-f]{64}$'),
 FOREIGN KEY(company_id,purchase_order_id,event_id) REFERENCES public.xp_po_dispatch_events(company_id,purchase_order_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
REVOKE ALL ON TABLE public.xp_po_dispatch_attachments FROM PUBLIC;
CREATE TRIGGER xp_root_stage_hold BEFORE INSERT OR UPDATE OR DELETE ON public.xp_po_dispatch_attachments FOR EACH ROW EXECUTE FUNCTION public.xp_root_stage_hold();
CREATE TRIGGER xp_root_stage_no_truncate BEFORE TRUNCATE ON public.xp_po_dispatch_attachments FOR EACH STATEMENT EXECUTE FUNCTION public.xp_root_stage_hold();
CREATE TRIGGER xp_root_proof_immutable BEFORE UPDATE OR DELETE ON public.xp_po_dispatch_attachments FOR EACH ROW EXECUTE FUNCTION public.xp_root_proof_immutable();
CREATE TRIGGER xp_root_proof_no_truncate BEFORE TRUNCATE ON public.xp_po_dispatch_attachments FOR EACH STATEMENT EXECUTE FUNCTION public.xp_root_proof_immutable();

CREATE FUNCTION public.xp_po_attachment_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE a public.xp_po_dispatch_attachments; d public.documents;
BEGIN
 IF TG_TABLE_NAME='xp_po_dispatch_attachments' THEN
  SELECT * INTO d FROM public.documents WHERE id=NEW.document_id FOR UPDATE NOWAIT;
  IF NOT FOUND OR d.company_id<>NEW.company_id OR NOT d.is_active OR d.storage_provider<>'LOCAL'
    OR d.mime_type NOT IN ('application/pdf','image/png','image/jpeg') OR d.checksum IS DISTINCT FROM NEW.checksum
    OR NOT EXISTS(SELECT 1 FROM public.documents WHERE id=d.id AND xmin=pg_current_xact_id()::xid)
    OR EXISTS(SELECT 1 FROM public.document_links WHERE document_id=d.id)
    OR EXISTS(SELECT 1 FROM public.xp_root_document_owners WHERE document_id=d.id)
    OR NOT EXISTS(SELECT 1 FROM public.xp_po_dispatch_events e WHERE e.id=NEW.event_id AND e.company_id=NEW.company_id AND e.purchase_order_id=NEW.purchase_order_id AND e.actor_user_id=d.uploaded_by_user_id AND e.xmin=pg_current_xact_id()::xid)
  THEN RAISE EXCEPTION 'XP_PO_ATTACHMENT_INVALID'; END IF;
 ELSIF TG_TABLE_NAME='documents' THEN
  IF EXISTS(SELECT 1 FROM public.xp_po_dispatch_attachments WHERE document_id=OLD.id) THEN RAISE EXCEPTION 'XP_PO_ATTACHMENT_IMMUTABLE'; END IF;
 ELSIF TG_TABLE_NAME='document_links' THEN
  IF TG_OP<>'INSERT' AND (upper(OLD.entity_type)='XP_PO_DISPATCH_EVIDENCE' OR EXISTS(SELECT 1 FROM public.xp_po_dispatch_attachments WHERE document_id=OLD.document_id)) THEN RAISE EXCEPTION 'XP_PO_ATTACHMENT_IMMUTABLE'; END IF;
  IF TG_OP<>'DELETE' THEN
   SELECT * INTO a FROM public.xp_po_dispatch_attachments WHERE document_id=NEW.document_id;
   IF FOUND THEN
    IF NEW.entity_type<>'XP_PO_DISPATCH_EVIDENCE' OR NEW.entity_id<>a.purchase_order_id THEN RAISE EXCEPTION 'XP_PO_ATTACHMENT_ALIAS_DENIED'; END IF;
   ELSIF upper(NEW.entity_type)='XP_PO_DISPATCH_EVIDENCE' THEN RAISE EXCEPTION 'XP_PO_ATTACHMENT_INVALID'; END IF;
  END IF;
 ELSE RAISE EXCEPTION 'XP_PO_ATTACHMENT_INVALID';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $xp$;
CREATE FUNCTION public.xp_po_attachment_link_hold() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
 IF TG_OP<>'INSERT' AND upper(OLD.entity_type)='XP_PO_DISPATCH_EVIDENCE' THEN RAISE EXCEPTION 'XP_ROOT_STAGE_NOT_ADMITTED'; END IF;
 IF TG_OP<>'DELETE' AND upper(NEW.entity_type)='XP_PO_DISPATCH_EVIDENCE' THEN RAISE EXCEPTION 'XP_ROOT_STAGE_NOT_ADMITTED'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $xp$;
CREATE FUNCTION public.xp_po_attachment_final_proof() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE a public.xp_po_dispatch_attachments;
BEGIN
 SELECT * INTO a FROM public.xp_po_dispatch_attachments WHERE document_id=NEW.document_id;
 IF NOT FOUND THEN
  IF TG_TABLE_NAME='document_links' THEN RETURN NULL; END IF;
  RAISE EXCEPTION 'XP_PO_ATTACHMENT_INVALID';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.documents d JOIN public.xp_po_dispatch_events e ON e.id=a.event_id
   WHERE d.id=a.document_id AND d.company_id=a.company_id AND d.is_active AND d.checksum=a.checksum
    AND d.uploaded_by_user_id=e.actor_user_id)
   OR (SELECT count(*) FROM public.document_links WHERE document_id=a.document_id)<>1
   OR NOT EXISTS(SELECT 1 FROM public.document_links l JOIN public.xp_po_dispatch_events e ON e.id=a.event_id
     WHERE l.document_id=a.document_id AND l.entity_type='XP_PO_DISPATCH_EVIDENCE' AND l.entity_id=a.purchase_order_id AND l.linked_by_user_id=e.actor_user_id)
 THEN RAISE EXCEPTION 'XP_PO_ATTACHMENT_PROOF_INVALID'; END IF;
 RETURN NULL;
END $xp$;
CREATE TRIGGER xp_root_z_po_attachment_guard BEFORE INSERT ON public.xp_po_dispatch_attachments FOR EACH ROW EXECUTE FUNCTION public.xp_po_attachment_guard();
CREATE TRIGGER xp_po_attachment_document_guard BEFORE UPDATE OR DELETE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.xp_po_attachment_guard();
CREATE TRIGGER xp_po_attachment_link_guard BEFORE INSERT OR UPDATE OR DELETE ON public.document_links FOR EACH ROW EXECUTE FUNCTION public.xp_po_attachment_guard();
CREATE TRIGGER xp_po_attachment_link_hold BEFORE INSERT OR UPDATE OR DELETE ON public.document_links FOR EACH ROW EXECUTE FUNCTION public.xp_po_attachment_link_hold();
CREATE CONSTRAINT TRIGGER xp_po_attachment_final_proof AFTER INSERT ON public.xp_po_dispatch_attachments DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_po_attachment_final_proof();
CREATE CONSTRAINT TRIGGER xp_po_attachment_final_proof AFTER INSERT OR UPDATE ON public.document_links DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.xp_po_attachment_final_proof();
REVOKE ALL ON FUNCTION public.xp_po_attachment_guard(),public.xp_po_attachment_final_proof(),public.xp_po_attachment_link_hold() FROM PUBLIC;
DO $xp$
DECLARE ddl text; anchor text:=$anchor$  IF NEW."entity_type" = 'PROJECT' THEN$anchor$;
BEGIN
 SELECT pg_catalog.pg_get_functiondef('public.validate_document_link_scope()'::regprocedure) INTO ddl;
 IF (length(ddl)-length(replace(ddl,anchor,'')))<>length(anchor) OR position('XP_PO_DISPATCH_EVIDENCE' in ddl)>0 THEN RAISE EXCEPTION 'XP_DOCUMENT_LINK_DEFINITION_CHANGED'; END IF;
 EXECUTE replace(ddl,anchor,$replacement$  IF NEW."entity_type" = 'XP_PO_DISPATCH_EVIDENCE' THEN
    IF NOT EXISTS(SELECT 1 FROM public.xp_po_dispatch_attachments a JOIN public.xp_po_dispatch_events e ON e.id=a.event_id
      WHERE a.document_id=NEW.document_id AND a.company_id=document_company AND a.purchase_order_id=NEW.entity_id AND e.actor_user_id=NEW.linked_by_user_id)
      OR EXISTS(SELECT 1 FROM public.document_links WHERE document_id=NEW.document_id)
    THEN RAISE EXCEPTION 'XP_PO_ATTACHMENT_INVALID'; END IF;
    RETURN NEW;
  END IF;
  IF NEW."entity_type" = 'PROJECT' THEN$replacement$);
END $xp$;
COMMIT;
