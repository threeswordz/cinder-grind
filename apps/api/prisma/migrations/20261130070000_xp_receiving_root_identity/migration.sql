-- XP-D01 structural foundation. This is deliberately NOT root admission.
-- Keep legacy PO project_id NOT NULL and all legacy receiving constraints.
-- No grants, historical inference, backfill or activation.
BEGIN;
-- Dormant origins must not be reinterpreted as real root checks.
DO $xp$ BEGIN
  IF EXISTS (SELECT 1 FROM public.xp_receiving_check_origins) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_ORIGIN_RECONCILIATION_REQUIRED';
  END IF;
END $xp$;
ALTER TABLE public.purchase_orders ADD CONSTRAINT xp_po_company_id_key UNIQUE(company_id,id);
ALTER TABLE public.warehouses ADD CONSTRAINT xp_warehouse_company_id_key UNIQUE(company_id,id);
ALTER TABLE public.materials ADD CONSTRAINT xp_material_company_id_key UNIQUE(company_id,id);
ALTER TABLE public.units_of_measure ADD CONSTRAINT xp_uom_company_id_key UNIQUE(company_id,id);
CREATE TABLE public.xp_delivery_roots (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  warehouse_id uuid NOT NULL,
  received_at timestamptz(6) NOT NULL,
  po_link_due_at timestamptz(6) NOT NULL,
  receiver_name varchar(200) NOT NULL,
  external_reference varchar(200),
  created_by_user_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  capture_digest varchar(64) NOT NULL,
  version integer NOT NULL DEFAULT 1,
  status varchar(20) NOT NULL DEFAULT 'HELD',
  supersedes_id uuid,
  CONSTRAINT xp_root_company_id_key UNIQUE(company_id,id),
  CONSTRAINT xp_root_company_id_revision_key UNIQUE(company_id,id,purchase_order_id),
  CONSTRAINT xp_root_supersedes_key UNIQUE(supersedes_id),
  CONSTRAINT xp_root_po_fk FOREIGN KEY(company_id,purchase_order_id) REFERENCES public.purchase_orders(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_supplier_fk FOREIGN KEY(company_id,supplier_id) REFERENCES public.suppliers(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_warehouse_fk FOREIGN KEY(company_id,warehouse_id) REFERENCES public.warehouses(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_creator_fk FOREIGN KEY(company_id,created_by_user_id) REFERENCES public.users(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_supersedes_fk FOREIGN KEY(company_id,supersedes_id) REFERENCES public.xp_delivery_roots(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_shape_ck CHECK (version>0 AND status IN ('HELD','CHECKED','VOID')
    AND po_link_due_at=received_at+interval '48 hours' AND capture_digest ~ '^[0-9a-f]{64}$'
    AND (supersedes_id IS NULL OR supersedes_id<>id))
);
CREATE TABLE public.xp_delivery_root_lines (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  root_id uuid NOT NULL,
  material_id uuid NOT NULL,
  uom_id uuid NOT NULL,
  physical_line_no integer NOT NULL,
  observed_quantity numeric(18,4) NOT NULL,
  good_quantity numeric(18,4) NOT NULL,
  CONSTRAINT xp_root_line_root_id_key UNIQUE(root_id,id),
  CONSTRAINT xp_root_line_number_key UNIQUE(root_id,physical_line_no),
  CONSTRAINT xp_root_line_root_fk FOREIGN KEY(company_id,root_id) REFERENCES public.xp_delivery_roots(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_line_material_fk FOREIGN KEY(company_id,material_id) REFERENCES public.materials(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_line_uom_fk FOREIGN KEY(company_id,uom_id) REFERENCES public.units_of_measure(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_line_quantity_ck CHECK (physical_line_no>0 AND observed_quantity>0
    AND good_quantity>=0 AND good_quantity<=observed_quantity
    AND observed_quantity<>'NaN'::numeric AND good_quantity<>'NaN'::numeric)
);
CREATE TABLE public.xp_root_document_owners (
  document_id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  root_id uuid NOT NULL,
  CONSTRAINT xp_root_document_company_id_key UNIQUE(company_id,document_id),
  CONSTRAINT xp_root_document_identity_key UNIQUE(company_id,root_id,document_id),
  CONSTRAINT xp_root_document_root_fk FOREIGN KEY(company_id,root_id) REFERENCES public.xp_delivery_roots(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_document_document_fk FOREIGN KEY(company_id,document_id) REFERENCES public.documents(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TABLE public.xp_delivery_root_evidence (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  root_id uuid NOT NULL,
  document_id uuid NOT NULL,
  purpose varchar(30) NOT NULL,
  checksum varchar(64) NOT NULL,
  signature_confirmed boolean NOT NULL DEFAULT false,
  recorded_by_user_id uuid NOT NULL,
  recorded_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  supersedes_id uuid,
  CONSTRAINT xp_root_evidence_supersedes_key UNIQUE(supersedes_id),
  CONSTRAINT xp_root_evidence_purpose_id_key UNIQUE(root_id,purpose,id),
  CONSTRAINT xp_root_evidence_document_purpose_key UNIQUE(root_id,document_id,purpose),
  CONSTRAINT xp_root_evidence_owner_fk FOREIGN KEY(company_id,root_id,document_id) REFERENCES public.xp_root_document_owners(company_id,root_id,document_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_evidence_actor_fk FOREIGN KEY(company_id,recorded_by_user_id) REFERENCES public.users(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_evidence_supersedes_fk FOREIGN KEY(root_id,purpose,supersedes_id) REFERENCES public.xp_delivery_root_evidence(root_id,purpose,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_evidence_shape_ck CHECK (purpose IN ('DELIVERY_NOTE','RECEIVER_SIGNATURE','CONDITION_PHOTO','QUALITY_RESULT')
    AND checksum ~ '^[0-9a-f]{64}$' AND (supersedes_id IS NULL OR supersedes_id<>id))
);
CREATE TABLE public.xp_root_checks (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  root_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  root_version integer NOT NULL,
  checker_user_id uuid NOT NULL,
  checked_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  evidence_digest varchar(64) NOT NULL,
  facts_digest varchar(64) NOT NULL,
  CONSTRAINT xp_root_check_origin_identity_key UNIQUE(company_id,id,revision_id,checker_user_id),
  CONSTRAINT xp_root_check_root_id_key UNIQUE(company_id,root_id,id),
  CONSTRAINT xp_root_check_version_key UNIQUE(root_id,root_version),
  CONSTRAINT xp_root_check_revision_fk FOREIGN KEY(company_id,root_id,revision_id) REFERENCES public.xp_delivery_roots(company_id,id,purchase_order_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_check_checker_fk FOREIGN KEY(company_id,checker_user_id) REFERENCES public.users(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_root_check_shape_ck CHECK (root_version>0 AND evidence_digest ~ '^[0-9a-f]{64}$' AND facts_digest ~ '^[0-9a-f]{64}$')
);
ALTER TABLE public.xp_receiving_check_origins
  ADD CONSTRAINT xp_check_origin_root_fk FOREIGN KEY(company_id,check_id,revision_id,checker_user_id)
  REFERENCES public.xp_root_checks(company_id,id,revision_id,checker_user_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE public.receiving_deliveries ADD COLUMN xp_root_id uuid;
ALTER TABLE public.receiving_deliveries
  ADD CONSTRAINT xp_child_id_root_key UNIQUE(id,xp_root_id),
  ADD CONSTRAINT xp_child_company_id_project_key UNIQUE(company_id,id,project_id),
  ADD CONSTRAINT xp_child_root_fk FOREIGN KEY(company_id,xp_root_id) REFERENCES public.xp_delivery_roots(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE UNIQUE INDEX xp_child_active_project_key ON public.receiving_deliveries(xp_root_id,project_id)
  WHERE xp_root_id IS NOT NULL AND status<>'VOID';
ALTER TABLE public.receiving_delivery_lines ADD COLUMN xp_root_id uuid, ADD COLUMN xp_root_line_id uuid;
ALTER TABLE public.receiving_delivery_lines
  ADD CONSTRAINT xp_child_line_pair_ck CHECK ((xp_root_id IS NULL)=(xp_root_line_id IS NULL)),
  ADD CONSTRAINT xp_child_root_line_fk FOREIGN KEY(xp_root_id,xp_root_line_id) REFERENCES public.xp_delivery_root_lines(root_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT xp_child_line_delivery_root_fk FOREIGN KEY(delivery_id,xp_root_id) REFERENCES public.receiving_deliveries(id,xp_root_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE TABLE public.xp_child_verified_bindings (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  root_id uuid NOT NULL,
  root_check_id uuid NOT NULL,
  child_id uuid NOT NULL,
  child_version integer NOT NULL,
  project_id uuid NOT NULL,
  line_set_digest varchar(64) NOT NULL,
  CONSTRAINT xp_child_binding_version_key UNIQUE(child_id,child_version),
  CONSTRAINT xp_child_binding_check_fk FOREIGN KEY(company_id,root_id,root_check_id) REFERENCES public.xp_root_checks(company_id,root_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_child_binding_child_fk FOREIGN KEY(company_id,child_id,project_id) REFERENCES public.receiving_deliveries(company_id,id,project_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_child_binding_child_root_fk FOREIGN KEY(child_id,root_id) REFERENCES public.receiving_deliveries(id,xp_root_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_child_binding_shape_ck CHECK (child_version>0 AND line_set_digest ~ '^[0-9a-f]{64}$')
);

-- Until a later reviewed forward migration installs the complete allocation,
-- current revision, authority/lock, root/evidence and ledger guards, even
-- owner writes must fail closed. Not a caller-set flag or deployment toggle.
CREATE FUNCTION public.xp_root_stage_hold() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
  RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_STAGE_NOT_ADMITTED';
END $xp$;
DO $xp$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['xp_delivery_roots','xp_delivery_root_lines','xp_root_document_owners','xp_delivery_root_evidence','xp_root_checks','xp_child_verified_bindings'] LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',t);
    EXECUTE format('CREATE TRIGGER xp_root_stage_hold BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.xp_root_stage_hold()',t);
    EXECUTE format('CREATE TRIGGER xp_root_stage_no_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION public.xp_root_stage_hold()',t);
  END LOOP;
END $xp$;
CREATE FUNCTION public.xp_root_legacy_child_hold() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
  IF TG_OP<>'INSERT' AND OLD.xp_root_id IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_STAGE_NOT_ADMITTED';
  END IF;
  IF TG_OP<>'DELETE' AND NEW.xp_root_id IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_STAGE_NOT_ADMITTED';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $xp$;
CREATE TRIGGER xp_root_legacy_child_hold BEFORE INSERT OR UPDATE OR DELETE ON public.receiving_deliveries
FOR EACH ROW EXECUTE FUNCTION public.xp_root_legacy_child_hold();
CREATE TRIGGER xp_root_legacy_child_hold BEFORE INSERT OR UPDATE OR DELETE ON public.receiving_delivery_lines
FOR EACH ROW EXECUTE FUNCTION public.xp_root_legacy_child_hold();

-- No generic route can establish a protected root alias in the dormant stage.
-- Later activation must replace this hold with exclusive ownership + deferred
-- completeness proof, not merely remove the trigger.
CREATE FUNCTION public.xp_root_document_link_hold() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $xp$
BEGIN
  IF TG_OP<>'INSERT' AND upper(OLD.entity_type)='XP_DELIVERY_ROOT' THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_STAGE_NOT_ADMITTED';
  END IF;
  IF TG_OP<>'DELETE' AND upper(NEW.entity_type)='XP_DELIVERY_ROOT' THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_STAGE_NOT_ADMITTED';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $xp$;
CREATE TRIGGER xp_root_document_link_hold BEFORE INSERT OR UPDATE OR DELETE ON public.document_links
FOR EACH ROW EXECUTE FUNCTION public.xp_root_document_link_hold();
REVOKE ALL ON FUNCTION public.xp_root_stage_hold(),public.xp_root_legacy_child_hold(),public.xp_root_document_link_hold() FROM PUBLIC;
COMMIT;
