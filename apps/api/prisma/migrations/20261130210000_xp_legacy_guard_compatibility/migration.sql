-- Forward-only scoped legacy guard compatibility. No header nullability or allocation/root stage hold changes.
-- Exact predecessor function body gates prevent overwriting unexpected intervening definitions.
BEGIN;
DO $xp$
BEGIN
 IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.validate_purchase_order_scope()'::regprocedure) IS DISTINCT FROM $original$
DECLARE
  project_company UUID;
  supplier_company UUID;
  creator_company UUID;
  submitter_company UUID;
  canceller_company UUID;
  approval_company UUID;
  approval_entity_type VARCHAR(100);
  approval_entity_id UUID;
  prev_company UUID;
  prev_project UUID;
  prev_supplier UUID;
  prev_number VARCHAR(120);
  prev_revision INTEGER;
  prev_cancelled TIMESTAMPTZ;
  prev_approval_state VARCHAR(30);
BEGIN
  SELECT "company_id" INTO project_company FROM "projects" WHERE "id" = NEW."project_id";
  SELECT "company_id" INTO supplier_company FROM "suppliers" WHERE "id" = NEW."supplier_id";
  SELECT "company_id" INTO creator_company FROM "users" WHERE "id" = NEW."created_by_user_id";

  IF project_company IS NULL OR project_company <> NEW."company_id" THEN
    RAISE EXCEPTION 'Purchase Order Company must match Project Company';
  END IF;
  IF supplier_company IS NULL OR supplier_company <> NEW."company_id" THEN
    RAISE EXCEPTION 'Purchase Order Supplier must belong to the same Company';
  END IF;
  IF creator_company IS NULL OR creator_company <> NEW."company_id" THEN
    RAISE EXCEPTION 'Purchase Order creator must belong to the same Company';
  END IF;

  IF NEW."submitted_by_user_id" IS NOT NULL THEN
    SELECT "company_id" INTO submitter_company FROM "users" WHERE "id" = NEW."submitted_by_user_id";
    IF submitter_company IS NULL OR submitter_company <> NEW."company_id" THEN
      RAISE EXCEPTION 'Purchase Order submitter must belong to the same Company';
    END IF;
  END IF;

  IF NEW."cancelled_by_user_id" IS NOT NULL THEN
    SELECT "company_id" INTO canceller_company FROM "users" WHERE "id" = NEW."cancelled_by_user_id";
    IF canceller_company IS NULL OR canceller_company <> NEW."company_id" THEN
      RAISE EXCEPTION 'Purchase Order canceller must belong to the same Company';
    END IF;
  END IF;

  IF NEW."approval_instance_id" IS NOT NULL THEN
    SELECT "company_id","entity_type","entity_id"
      INTO approval_company,approval_entity_type,approval_entity_id
    FROM "approval_instances"
    WHERE "id" = NEW."approval_instance_id";

    IF approval_company IS NULL
       OR approval_company <> NEW."company_id"
       OR approval_entity_type <> 'PURCHASE_ORDER'
       OR approval_entity_id <> NEW."id" THEN
      RAISE EXCEPTION 'Purchase Order approval instance is inconsistent';
    END IF;
  END IF;

  IF NEW."revision_no" = 0 THEN
    IF NEW."previous_revision_id" IS NOT NULL THEN
      RAISE EXCEPTION 'Initial Purchase Order revision cannot reference a previous revision';
    END IF;
  ELSE
    IF NEW."previous_revision_id" IS NULL THEN
      RAISE EXCEPTION 'Purchase Order revision must reference the previous approved revision';
    END IF;

    SELECT po."company_id",po."project_id",po."supplier_id",po."po_number",
           po."revision_no",po."cancelled_at",ai."approval_state"
      INTO prev_company,prev_project,prev_supplier,prev_number,
           prev_revision,prev_cancelled,prev_approval_state
    FROM "purchase_orders" po
    LEFT JOIN "approval_instances" ai ON ai."id" = po."approval_instance_id"
    WHERE po."id" = NEW."previous_revision_id";

    IF prev_company IS NULL
       OR prev_company <> NEW."company_id"
       OR prev_project <> NEW."project_id"
       OR prev_supplier <> NEW."supplier_id"
       OR prev_number <> NEW."po_number"
       OR NEW."revision_no" <> prev_revision + 1 THEN
      RAISE EXCEPTION 'Purchase Order revision chain is inconsistent';
    END IF;
    IF prev_approval_state NOT IN ('APPROVED','REJECTED')
       OR prev_cancelled IS NOT NULL THEN
      RAISE EXCEPTION 'Purchase Order revision must originate from an active approved or retained rejected revision';
    END IF;
  END IF;

  RETURN NEW;
END;
$original$
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_LEGACY_GUARD_CHANGED_VALIDATE_PURCHASE_ORDER_SCOPE'; END IF;
END $xp$;
CREATE OR REPLACE FUNCTION validate_purchase_order_scope()
RETURNS trigger AS $$
DECLARE
  project_company UUID;
  supplier_company UUID;
  creator_company UUID;
  submitter_company UUID;
  canceller_company UUID;
  approval_company UUID;
  approval_entity_type VARCHAR(100);
  approval_entity_id UUID;
  prev_company UUID;
  prev_project UUID;
  prev_supplier UUID;
  prev_number VARCHAR(120);
  prev_revision INTEGER;
  prev_cancelled TIMESTAMPTZ;
  prev_approval_state VARCHAR(30);
BEGIN
  SELECT "company_id" INTO project_company FROM "projects" WHERE "id" = NEW."project_id";
  SELECT "company_id" INTO supplier_company FROM "suppliers" WHERE "id" = NEW."supplier_id";
  SELECT "company_id" INTO creator_company FROM "users" WHERE "id" = NEW."created_by_user_id";

  IF (NEW.scope_kind = 'SINGLE_PROJECT' AND (project_company IS NULL OR project_company <> NEW."company_id"))
     OR (NEW.scope_kind = 'CONSOLIDATED' AND (NEW.project_id IS NOT NULL OR NEW.currency_code IS DISTINCT FROM 'THB'))
     OR NEW.scope_kind NOT IN ('SINGLE_PROJECT','CONSOLIDATED') THEN
    RAISE EXCEPTION 'Purchase Order Company must match Project Company';
  END IF;
  IF supplier_company IS NULL OR supplier_company <> NEW."company_id" THEN
    RAISE EXCEPTION 'Purchase Order Supplier must belong to the same Company';
  END IF;
  IF creator_company IS NULL OR creator_company <> NEW."company_id" THEN
    RAISE EXCEPTION 'Purchase Order creator must belong to the same Company';
  END IF;

  IF NEW."submitted_by_user_id" IS NOT NULL THEN
    SELECT "company_id" INTO submitter_company FROM "users" WHERE "id" = NEW."submitted_by_user_id";
    IF submitter_company IS NULL OR submitter_company <> NEW."company_id" THEN
      RAISE EXCEPTION 'Purchase Order submitter must belong to the same Company';
    END IF;
  END IF;

  IF NEW."cancelled_by_user_id" IS NOT NULL THEN
    SELECT "company_id" INTO canceller_company FROM "users" WHERE "id" = NEW."cancelled_by_user_id";
    IF canceller_company IS NULL OR canceller_company <> NEW."company_id" THEN
      RAISE EXCEPTION 'Purchase Order canceller must belong to the same Company';
    END IF;
  END IF;

  IF NEW."approval_instance_id" IS NOT NULL THEN
    SELECT "company_id","entity_type","entity_id"
      INTO approval_company,approval_entity_type,approval_entity_id
    FROM "approval_instances"
    WHERE "id" = NEW."approval_instance_id";

    IF approval_company IS NULL
       OR approval_company <> NEW."company_id"
       OR approval_entity_type <> 'PURCHASE_ORDER'
       OR approval_entity_id <> NEW."id" THEN
      RAISE EXCEPTION 'Purchase Order approval instance is inconsistent';
    END IF;
  END IF;

  IF NEW."revision_no" = 0 THEN
    IF NEW."previous_revision_id" IS NOT NULL THEN
      RAISE EXCEPTION 'Initial Purchase Order revision cannot reference a previous revision';
    END IF;
  ELSE
    IF NEW."previous_revision_id" IS NULL THEN
      RAISE EXCEPTION 'Purchase Order revision must reference the previous approved revision';
    END IF;

    SELECT po."company_id",po."project_id",po."supplier_id",po."po_number",
           po."revision_no",po."cancelled_at",ai."approval_state"
      INTO prev_company,prev_project,prev_supplier,prev_number,
           prev_revision,prev_cancelled,prev_approval_state
    FROM "purchase_orders" po
    LEFT JOIN "approval_instances" ai ON ai."id" = po."approval_instance_id"
    WHERE po."id" = NEW."previous_revision_id";

    IF prev_company IS NULL
       OR prev_company <> NEW."company_id"
       OR prev_project IS DISTINCT FROM NEW."project_id"
       OR NOT EXISTS(SELECT 1 FROM public.purchase_orders prior WHERE prior.id=NEW.previous_revision_id AND prior.scope_kind=NEW.scope_kind)
       OR prev_supplier <> NEW."supplier_id"
       OR prev_number <> NEW."po_number"
       OR NEW."revision_no" <> prev_revision + 1 THEN
      RAISE EXCEPTION 'Purchase Order revision chain is inconsistent';
    END IF;
    IF prev_approval_state IS NULL OR prev_approval_state NOT IN ('APPROVED','REJECTED')
       OR prev_cancelled IS NOT NULL THEN
      RAISE EXCEPTION 'Purchase Order revision must originate from an active approved or retained rejected revision';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $xp$
BEGIN
 IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.protect_purchase_order_history()'::regprocedure) IS DISTINCT FROM $original$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Purchase Orders are retained history and cannot be deleted';
  END IF;

  IF NEW."company_id" <> OLD."company_id"
     OR NEW."project_id" <> OLD."project_id"
     OR NEW."supplier_id" <> OLD."supplier_id"
     OR NEW."po_number" <> OLD."po_number"
     OR NEW."revision_no" <> OLD."revision_no"
     OR NEW."previous_revision_id" IS DISTINCT FROM OLD."previous_revision_id"
     OR NEW."created_by_user_id" <> OLD."created_by_user_id"
     OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'Purchase Order business identity is immutable';
  END IF;

  IF OLD."cancelled_at" IS NOT NULL THEN
    RAISE EXCEPTION 'Cancelled Purchase Order revision is immutable';
  END IF;

  IF OLD."approval_instance_id" IS NOT NULL OR OLD."submitted_at" IS NOT NULL THEN
    IF NEW."revision_reason" IS DISTINCT FROM OLD."revision_reason"
       OR NEW."remarks" IS DISTINCT FROM OLD."remarks"
       OR NEW."approval_instance_id" IS DISTINCT FROM OLD."approval_instance_id"
       OR NEW."submitted_by_user_id" IS DISTINCT FROM OLD."submitted_by_user_id"
       OR NEW."submitted_at" IS DISTINCT FROM OLD."submitted_at" THEN
      RAISE EXCEPTION 'Submitted Purchase Order revision is immutable';
    END IF;
  ELSIF NEW."approval_instance_id" IS NOT NULL OR NEW."submitted_at" IS NOT NULL THEN
    IF NEW."revision_reason" IS DISTINCT FROM OLD."revision_reason"
       OR NEW."remarks" IS DISTINCT FROM OLD."remarks" THEN
      RAISE EXCEPTION 'Purchase Order header cannot change during submission';
    END IF;
  END IF;

  IF OLD."cancelled_at" IS NULL AND NEW."cancelled_at" IS NOT NULL THEN
    IF NEW."cancelled_by_user_id" IS NULL
       OR NEW."cancellation_reason" IS NULL
       OR length(trim(NEW."cancellation_reason")) = 0 THEN
      RAISE EXCEPTION 'Purchase Order cancellation actor and reason are required';
    END IF;
  ELSIF NEW."cancelled_at" IS DISTINCT FROM OLD."cancelled_at"
     OR NEW."cancelled_by_user_id" IS DISTINCT FROM OLD."cancelled_by_user_id"
     OR NEW."cancellation_reason" IS DISTINCT FROM OLD."cancellation_reason" THEN
    RAISE EXCEPTION 'Purchase Order cancellation metadata is immutable';
  END IF;

  RETURN NEW;
END;
$original$
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_LEGACY_GUARD_CHANGED_PROTECT_PURCHASE_ORDER_HISTORY'; END IF;
END $xp$;
CREATE OR REPLACE FUNCTION protect_purchase_order_history()
RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Purchase Orders are retained history and cannot be deleted';
  END IF;

  IF NEW."company_id" <> OLD."company_id"
     OR NEW."project_id" IS DISTINCT FROM OLD."project_id"
     OR NEW."supplier_id" <> OLD."supplier_id"
     OR NEW."po_number" <> OLD."po_number"
     OR NEW."revision_no" <> OLD."revision_no"
     OR NEW."previous_revision_id" IS DISTINCT FROM OLD."previous_revision_id"
     OR NEW."created_by_user_id" <> OLD."created_by_user_id"
     OR NEW."created_at" <> OLD."created_at" THEN
    RAISE EXCEPTION 'Purchase Order business identity is immutable';
  END IF;

  IF OLD."cancelled_at" IS NOT NULL THEN
    RAISE EXCEPTION 'Cancelled Purchase Order revision is immutable';
  END IF;

  IF OLD."approval_instance_id" IS NOT NULL OR OLD."submitted_at" IS NOT NULL THEN
    IF NEW."revision_reason" IS DISTINCT FROM OLD."revision_reason"
       OR NEW."remarks" IS DISTINCT FROM OLD."remarks"
       OR NEW."approval_instance_id" IS DISTINCT FROM OLD."approval_instance_id"
       OR NEW."submitted_by_user_id" IS DISTINCT FROM OLD."submitted_by_user_id"
       OR NEW."submitted_at" IS DISTINCT FROM OLD."submitted_at" THEN
      RAISE EXCEPTION 'Submitted Purchase Order revision is immutable';
    END IF;
  ELSIF NEW."approval_instance_id" IS NOT NULL OR NEW."submitted_at" IS NOT NULL THEN
    IF NEW."revision_reason" IS DISTINCT FROM OLD."revision_reason"
       OR NEW."remarks" IS DISTINCT FROM OLD."remarks" THEN
      RAISE EXCEPTION 'Purchase Order header cannot change during submission';
    END IF;
  END IF;

  IF OLD."cancelled_at" IS NULL AND NEW."cancelled_at" IS NOT NULL THEN
    IF NEW."cancelled_by_user_id" IS NULL
       OR NEW."cancellation_reason" IS NULL
       OR length(trim(NEW."cancellation_reason")) = 0 THEN
      RAISE EXCEPTION 'Purchase Order cancellation actor and reason are required';
    END IF;
  ELSIF NEW."cancelled_at" IS DISTINCT FROM OLD."cancelled_at"
     OR NEW."cancelled_by_user_id" IS DISTINCT FROM OLD."cancelled_by_user_id"
     OR NEW."cancellation_reason" IS DISTINCT FROM OLD."cancellation_reason" THEN
    RAISE EXCEPTION 'Purchase Order cancellation metadata is immutable';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $xp$
BEGIN
 IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.validate_purchase_order_line()'::regprocedure) IS DISTINCT FROM $original$
DECLARE
  po_company UUID;
  po_project UUID;
  po_supplier UUID;
  po_number_value VARCHAR(120);
  po_approval UUID;
  po_submitted TIMESTAMPTZ;
  po_cancelled TIMESTAMPTZ;
  award_rfq UUID;
  award_rfq_line UUID;
  award_quote UUID;
  award_quote_line UUID;
  award_supplier UUID;
  award_quantity DECIMAL(18,4);
  source_pr_line UUID;
  source_project UUID;
  source_company UUID;
  source_line_type VARCHAR(20);
  source_material UUID;
  source_material_code VARCHAR(80);
  source_description VARCHAR(500);
  source_uom UUID;
  source_uom_code VARCHAR(30);
  wbs_project UUID;
  cost_company UUID;
  material_company UUID;
  uom_company UUID;
BEGIN
  -- Serialize award-to-PO assignment even for direct database writers so two
  -- concurrent PO identities cannot both pass the historical-use check.
  PERFORM pg_advisory_xact_lock(
    hashtext('po-award:' || NEW."quotation_award_id"::text)
  );

  SELECT "company_id","project_id","supplier_id","po_number",
         "approval_instance_id","submitted_at","cancelled_at"
    INTO po_company,po_project,po_supplier,po_number_value,
         po_approval,po_submitted,po_cancelled
  FROM "purchase_orders"
  WHERE "id" = NEW."purchase_order_id";

  IF po_company IS NULL THEN
    RAISE EXCEPTION 'Purchase Order not found for line';
  END IF;
  IF po_approval IS NOT NULL OR po_submitted IS NOT NULL OR po_cancelled IS NOT NULL THEN
    RAISE EXCEPTION 'Only Draft Purchase Order lines are editable';
  END IF;

  SELECT qa."rfq_id",qa."rfq_line_id",qa."supplier_quotation_id",
         qa."supplier_quotation_line_id",qa."supplier_id",qa."quantity",
         rfl."purchase_request_line_id",r."project_id",r."company_id",
         prl."line_type",prl."material_id",prl."material_code_snapshot",
         prl."description",qa."uom_id",qa."uom_code_snapshot"
    INTO award_rfq,award_rfq_line,award_quote,award_quote_line,award_supplier,award_quantity,
         source_pr_line,source_project,source_company,
         source_line_type,source_material,source_material_code,
         source_description,source_uom,source_uom_code
  FROM "quotation_awards" qa
  JOIN "rfq_lines" rfl ON rfl."id" = qa."rfq_line_id"
  JOIN "rfqs" r ON r."id" = qa."rfq_id"
  JOIN "purchase_request_lines" prl ON prl."id" = rfl."purchase_request_line_id"
  WHERE qa."id" = NEW."quotation_award_id";

  IF award_rfq IS NULL THEN
    RAISE EXCEPTION 'Purchase Order source award not found';
  END IF;
  IF source_company <> po_company OR source_project <> po_project OR award_supplier <> po_supplier THEN
    RAISE EXCEPTION 'Purchase Order source award must match the PO Company, Project and Supplier';
  END IF;
  IF NEW."purchase_request_line_id" <> source_pr_line
     OR NEW."rfq_id" <> award_rfq
     OR NEW."rfq_line_id" <> award_rfq_line
     OR NEW."supplier_quotation_id" <> award_quote
     OR NEW."supplier_quotation_line_id" <> award_quote_line THEN
    RAISE EXCEPTION 'Purchase Order source traceability is inconsistent with the selected award';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."line_type" <> source_line_type
       OR NEW."material_id" IS DISTINCT FROM source_material
       OR NEW."material_code_snapshot" IS DISTINCT FROM source_material_code
       OR NEW."description" <> source_description
       OR NEW."uom_id" <> source_uom
       OR NEW."uom_code_snapshot" <> source_uom_code THEN
      RAISE EXCEPTION 'Initial Purchase Order line snapshots must match the awarded source';
    END IF;
  ELSE
    IF NEW."purchase_order_id" <> OLD."purchase_order_id"
       OR NEW."line_no" <> OLD."line_no"
       OR NEW."quotation_award_id" <> OLD."quotation_award_id"
       OR NEW."purchase_request_line_id" <> OLD."purchase_request_line_id"
       OR NEW."rfq_id" <> OLD."rfq_id"
       OR NEW."rfq_line_id" <> OLD."rfq_line_id"
       OR NEW."supplier_quotation_id" <> OLD."supplier_quotation_id"
       OR NEW."supplier_quotation_line_id" <> OLD."supplier_quotation_line_id"
       OR NEW."line_type" <> OLD."line_type"
       OR NEW."material_id" IS DISTINCT FROM OLD."material_id"
       OR NEW."material_code_snapshot" IS DISTINCT FROM OLD."material_code_snapshot"
       OR NEW."description" <> OLD."description"
       OR NEW."uom_id" <> OLD."uom_id"
       OR NEW."uom_code_snapshot" <> OLD."uom_code_snapshot" THEN
      RAISE EXCEPTION 'Purchase Order line source identity is immutable';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "purchase_order_lines" existing_line
    JOIN "purchase_orders" existing_po
      ON existing_po."id" = existing_line."purchase_order_id"
    WHERE existing_line."quotation_award_id" = NEW."quotation_award_id"
      AND existing_po."company_id" = po_company
      AND existing_po."po_number" <> po_number_value
  ) THEN
    RAISE EXCEPTION 'Quotation Award is already assigned to a different Purchase Order';
  END IF;

  IF NEW."wbs_id" IS NOT NULL THEN
    SELECT "project_id" INTO wbs_project FROM "wbs_elements" WHERE "id" = NEW."wbs_id";
    IF wbs_project IS NULL OR wbs_project <> po_project THEN
      RAISE EXCEPTION 'Purchase Order WBS must belong to the same Project';
    END IF;
  END IF;

  IF NEW."cost_code_id" IS NOT NULL THEN
    SELECT "company_id" INTO cost_company FROM "cost_codes" WHERE "id" = NEW."cost_code_id";
    IF cost_company IS NULL OR cost_company <> po_company THEN
      RAISE EXCEPTION 'Purchase Order Cost Code must belong to the same Company';
    END IF;
  END IF;

  IF NEW."material_id" IS NOT NULL THEN
    SELECT "company_id" INTO material_company FROM "materials" WHERE "id" = NEW."material_id";
    IF material_company IS NULL OR material_company <> po_company THEN
      RAISE EXCEPTION 'Purchase Order Material must belong to the same Company';
    END IF;
  END IF;

  SELECT "company_id" INTO uom_company FROM "units_of_measure" WHERE "id" = NEW."uom_id";
  IF uom_company IS NULL OR uom_company <> po_company THEN
    RAISE EXCEPTION 'Purchase Order UOM must belong to the same Company';
  END IF;

  IF NEW."quantity" > award_quantity THEN
    RAISE EXCEPTION 'Purchase Order quantity cannot exceed the selected Supplier Award quantity';
  END IF;

  IF NEW."amount" <> NEW."quantity" * NEW."unit_price" THEN
    RAISE EXCEPTION 'Purchase Order amount must equal quantity multiplied by unit price';
  END IF;

  RETURN NEW;
END;
$original$
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_LEGACY_GUARD_CHANGED_VALIDATE_PURCHASE_ORDER_LINE'; END IF;
END $xp$;
CREATE OR REPLACE FUNCTION validate_purchase_order_line()
RETURNS trigger AS $$
DECLARE
  po_company UUID;
  po_scope varchar(20);
  po_project UUID;
  po_supplier UUID;
  po_number_value VARCHAR(120);
  po_approval UUID;
  po_submitted TIMESTAMPTZ;
  po_cancelled TIMESTAMPTZ;
  award_rfq UUID;
  award_rfq_line UUID;
  award_quote UUID;
  award_quote_line UUID;
  award_supplier UUID;
  award_quantity DECIMAL(18,4);
  source_pr_line UUID;
  source_project UUID;
  source_company UUID;
  source_line_type VARCHAR(20);
  source_material UUID;
  source_material_code VARCHAR(80);
  source_description VARCHAR(500);
  source_uom UUID;
  source_uom_code VARCHAR(30);
  wbs_project UUID;
  cost_company UUID;
  material_company UUID;
  uom_company UUID;
BEGIN
  -- Serialize award-to-PO assignment even for direct database writers so two
  -- concurrent PO identities cannot both pass the historical-use check.
  PERFORM pg_advisory_xact_lock(
    hashtext('po-award:' || NEW."quotation_award_id"::text)
  );

  SELECT "company_id","project_id","supplier_id","po_number",scope_kind,
         "approval_instance_id","submitted_at","cancelled_at"
    INTO po_company,po_project,po_supplier,po_number_value,po_scope,
         po_approval,po_submitted,po_cancelled
  FROM "purchase_orders"
  WHERE "id" = NEW."purchase_order_id";

  IF po_company IS NULL THEN
    RAISE EXCEPTION 'Purchase Order not found for line';
  END IF;
  IF po_scope='CONSOLIDATED' THEN
    IF po_project IS NOT NULL OR NEW.allocation_company_id IS DISTINCT FROM po_company OR NEW.allocation_project_id IS NULL THEN
      RAISE EXCEPTION 'XP_PO_ALLOCATION_SOURCE_INVALID' USING ERRCODE='23514';
    END IF;
    po_project:=NEW.allocation_project_id;
  ELSIF po_scope IS DISTINCT FROM 'SINGLE_PROJECT' OR po_project IS NULL OR NEW.allocation_company_id IS NOT NULL OR NEW.allocation_project_id IS NOT NULL THEN
    RAISE EXCEPTION 'XP_PO_ALLOCATION_SOURCE_INVALID' USING ERRCODE='23514';
  END IF;
  IF po_approval IS NOT NULL OR po_submitted IS NOT NULL OR po_cancelled IS NOT NULL THEN
    RAISE EXCEPTION 'Only Draft Purchase Order lines are editable';
  END IF;

  SELECT qa."rfq_id",qa."rfq_line_id",qa."supplier_quotation_id",
         qa."supplier_quotation_line_id",qa."supplier_id",qa."quantity",
         rfl."purchase_request_line_id",r."project_id",r."company_id",
         prl."line_type",prl."material_id",prl."material_code_snapshot",
         prl."description",qa."uom_id",qa."uom_code_snapshot"
    INTO award_rfq,award_rfq_line,award_quote,award_quote_line,award_supplier,award_quantity,
         source_pr_line,source_project,source_company,
         source_line_type,source_material,source_material_code,
         source_description,source_uom,source_uom_code
  FROM "quotation_awards" qa
  JOIN "rfq_lines" rfl ON rfl."id" = qa."rfq_line_id"
  JOIN "rfqs" r ON r."id" = qa."rfq_id"
  JOIN "purchase_request_lines" prl ON prl."id" = rfl."purchase_request_line_id"
  WHERE qa."id" = NEW."quotation_award_id";

  IF award_rfq IS NULL THEN
    RAISE EXCEPTION 'Purchase Order source award not found';
  END IF;
  IF source_company <> po_company OR source_project IS DISTINCT FROM po_project OR award_supplier <> po_supplier THEN
    RAISE EXCEPTION 'Purchase Order source award must match the PO Company, Project and Supplier';
  END IF;
  IF NEW."purchase_request_line_id" <> source_pr_line
     OR NEW."rfq_id" <> award_rfq
     OR NEW."rfq_line_id" <> award_rfq_line
     OR NEW."supplier_quotation_id" <> award_quote
     OR NEW."supplier_quotation_line_id" <> award_quote_line THEN
    RAISE EXCEPTION 'Purchase Order source traceability is inconsistent with the selected award';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW."line_type" <> source_line_type
       OR NEW."material_id" IS DISTINCT FROM source_material
       OR NEW."material_code_snapshot" IS DISTINCT FROM source_material_code
       OR NEW."description" <> source_description
       OR NEW."uom_id" <> source_uom
       OR NEW."uom_code_snapshot" <> source_uom_code THEN
      RAISE EXCEPTION 'Initial Purchase Order line snapshots must match the awarded source';
    END IF;
  ELSE
    IF NEW."purchase_order_id" <> OLD."purchase_order_id"
       OR NEW."line_no" <> OLD."line_no"
       OR NEW."quotation_award_id" <> OLD."quotation_award_id"
       OR NEW."purchase_request_line_id" <> OLD."purchase_request_line_id"
       OR NEW."rfq_id" <> OLD."rfq_id"
       OR NEW."rfq_line_id" <> OLD."rfq_line_id"
       OR NEW."supplier_quotation_id" <> OLD."supplier_quotation_id"
       OR NEW."supplier_quotation_line_id" <> OLD."supplier_quotation_line_id"
       OR NEW."line_type" <> OLD."line_type"
       OR NEW."material_id" IS DISTINCT FROM OLD."material_id"
       OR NEW."material_code_snapshot" IS DISTINCT FROM OLD."material_code_snapshot"
       OR NEW."description" <> OLD."description"
       OR NEW."uom_id" <> OLD."uom_id"
       OR NEW."uom_code_snapshot" <> OLD."uom_code_snapshot" THEN
      RAISE EXCEPTION 'Purchase Order line source identity is immutable';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "purchase_order_lines" existing_line
    JOIN "purchase_orders" existing_po
      ON existing_po."id" = existing_line."purchase_order_id"
    WHERE existing_line."quotation_award_id" = NEW."quotation_award_id"
      AND existing_po."company_id" = po_company
      AND existing_po."po_number" <> po_number_value
  ) THEN
    RAISE EXCEPTION 'Quotation Award is already assigned to a different Purchase Order';
  END IF;

  IF NEW."wbs_id" IS NOT NULL THEN
    SELECT "project_id" INTO wbs_project FROM "wbs_elements" WHERE "id" = NEW."wbs_id";
    IF wbs_project IS NULL OR wbs_project <> po_project THEN
      RAISE EXCEPTION 'Purchase Order WBS must belong to the same Project';
    END IF;
  END IF;

  IF NEW."cost_code_id" IS NOT NULL THEN
    SELECT "company_id" INTO cost_company FROM "cost_codes" WHERE "id" = NEW."cost_code_id";
    IF cost_company IS NULL OR cost_company <> po_company THEN
      RAISE EXCEPTION 'Purchase Order Cost Code must belong to the same Company';
    END IF;
  END IF;

  IF NEW."material_id" IS NOT NULL THEN
    SELECT "company_id" INTO material_company FROM "materials" WHERE "id" = NEW."material_id";
    IF material_company IS NULL OR material_company <> po_company THEN
      RAISE EXCEPTION 'Purchase Order Material must belong to the same Company';
    END IF;
  END IF;

  SELECT "company_id" INTO uom_company FROM "units_of_measure" WHERE "id" = NEW."uom_id";
  IF uom_company IS NULL OR uom_company <> po_company THEN
    RAISE EXCEPTION 'Purchase Order UOM must belong to the same Company';
  END IF;

  IF NEW."quantity" > award_quantity THEN
    RAISE EXCEPTION 'Purchase Order quantity cannot exceed the selected Supplier Award quantity';
  END IF;

  IF NEW."amount" <> NEW."quantity" * NEW."unit_price" THEN
    RAISE EXCEPTION 'Purchase Order amount must equal quantity multiplied by unit price';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $xp$
BEGIN
 IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.enforce_goods_receipt_scope()'::regprocedure) IS DISTINCT FROM $original$
DECLARE
  po RECORD;
  store RECORD;
BEGIN
  SELECT company_id, project_id, supplier_id INTO po
  FROM purchase_orders WHERE id = NEW.purchase_order_id;
  SELECT company_id, project_id, is_active INTO store
  FROM warehouses WHERE id = NEW.warehouse_id;
  IF NOT FOUND OR po.company_id IS DISTINCT FROM NEW.company_id
    OR po.project_id IS DISTINCT FROM NEW.project_id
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
END; $original$
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_LEGACY_GUARD_CHANGED_ENFORCE_GOODS_RECEIPT_SCOPE'; END IF;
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
END; $$;

DO $xp$
BEGIN
 IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.enforce_goods_receipt_item_source()'::regprocedure) IS DISTINCT FROM $original$
DECLARE
  source RECORD;
  parent_id UUID;
  parent_submitted TIMESTAMPTZ;
BEGIN
  SELECT purchase_order_id, submitted_at INTO parent_id, parent_submitted
  FROM goods_receipts WHERE id = NEW.goods_receipt_id;
  SELECT purchase_order_id, quotation_award_id, material_id, uom_id,
    material_code_snapshot, uom_code_snapshot, line_type INTO source
  FROM purchase_order_lines WHERE id = NEW.purchase_order_line_id;
  IF parent_id IS NULL OR parent_submitted IS NOT NULL
    OR source.purchase_order_id IS DISTINCT FROM parent_id
    OR source.line_type <> 'MATERIAL'
    OR source.material_id IS DISTINCT FROM NEW.material_id
    OR source.uom_id IS DISTINCT FROM NEW.uom_id
    OR source.quotation_award_id IS DISTINCT FROM NEW.quotation_award_id
    OR source.material_code_snapshot IS DISTINCT FROM NEW.material_code_snapshot
    OR source.uom_code_snapshot IS DISTINCT FROM NEW.uom_code_snapshot
  THEN
    RAISE EXCEPTION 'Goods Receipt item must match its Draft approved-PO material source';
  END IF;
  RETURN NEW;
END; $original$
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_LEGACY_GUARD_CHANGED_ENFORCE_GOODS_RECEIPT_ITEM_SOURCE'; END IF;
END $xp$;
CREATE OR REPLACE FUNCTION enforce_goods_receipt_item_source()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  source RECORD;
  parent_id UUID;
  parent_submitted TIMESTAMPTZ;
  parent_scope varchar(20);
  parent_project uuid;
  parent_company uuid;
BEGIN
  SELECT g.purchase_order_id,g.submitted_at,o.scope_kind,g.project_id,g.company_id INTO parent_id,parent_submitted,parent_scope,parent_project,parent_company
  FROM goods_receipts g JOIN purchase_orders o ON o.id=g.purchase_order_id WHERE g.id = NEW.goods_receipt_id;
  SELECT purchase_order_id, quotation_award_id, material_id, uom_id,
    material_code_snapshot, uom_code_snapshot, line_type,allocation_company_id,allocation_project_id INTO source
  FROM purchase_order_lines WHERE id = NEW.purchase_order_line_id;
  IF parent_id IS NULL OR parent_submitted IS NOT NULL
    OR source.purchase_order_id IS DISTINCT FROM parent_id
    OR (parent_scope='CONSOLIDATED' AND (source.allocation_company_id IS DISTINCT FROM parent_company OR source.allocation_project_id IS DISTINCT FROM parent_project))
    OR (parent_scope='SINGLE_PROJECT' AND (source.allocation_company_id IS NOT NULL OR source.allocation_project_id IS NOT NULL))
    OR parent_scope NOT IN ('SINGLE_PROJECT','CONSOLIDATED')
    OR source.line_type <> 'MATERIAL'
    OR source.material_id IS DISTINCT FROM NEW.material_id
    OR source.uom_id IS DISTINCT FROM NEW.uom_id
    OR source.quotation_award_id IS DISTINCT FROM NEW.quotation_award_id
    OR source.material_code_snapshot IS DISTINCT FROM NEW.material_code_snapshot
    OR source.uom_code_snapshot IS DISTINCT FROM NEW.uom_code_snapshot
  THEN
    RAISE EXCEPTION 'Goods Receipt item must match its Draft approved-PO material source';
  END IF;
  RETURN NEW;
END; $$;

DO $xp$
BEGIN
 IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.erp_receiving_assert_lines(uuid)'::regprocedure) IS DISTINCT FROM $original$
DECLARE d receiving_deliveries; l receiving_delivery_lines; p purchase_order_lines; n integer;
BEGIN
 SELECT * INTO STRICT d FROM receiving_deliveries WHERE id=did;
 SELECT count(*) INTO n FROM receiving_delivery_lines WHERE delivery_id=did;
 IF n<1 OR n>100 THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM receiving_project_policies WHERE project_id=d.project_id AND company_id=d.company_id)
 OR NOT EXISTS(SELECT 1 FROM warehouses WHERE id=d.warehouse_id AND company_id=d.company_id AND (project_id IS NULL OR project_id=d.project_id))
 OR NOT EXISTS(SELECT 1 FROM suppliers WHERE id=d.supplier_id AND company_id=d.company_id)
 THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
 IF d.purchase_order_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM purchase_orders WHERE id=d.purchase_order_id AND company_id=d.company_id AND project_id=d.project_id AND supplier_id=d.supplier_id)
 THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
 FOR l IN SELECT * FROM receiving_delivery_lines WHERE delivery_id=did LOOP
  IF NOT EXISTS(SELECT 1 FROM materials WHERE id=l.material_id AND company_id=d.company_id) OR NOT EXISTS(SELECT 1 FROM units_of_measure WHERE id=l.uom_id AND company_id=d.company_id)
  THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
  IF l.purchase_order_line_id IS NOT NULL THEN
   SELECT * INTO p FROM purchase_order_lines WHERE id=l.purchase_order_line_id;
   IF NOT FOUND OR d.purchase_order_id IS NULL OR p.purchase_order_id<>d.purchase_order_id OR p.line_type<>'MATERIAL' OR p.material_id IS DISTINCT FROM l.material_id OR p.uom_id<>l.uom_id
   THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
  END IF;
  IF d.status='CHECKED' AND l.good_quantity>0 AND (l.purchase_order_line_id IS NULL OR l.good_quantity>p.quantity)
  THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
 END LOOP;
END $original$
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_LEGACY_GUARD_CHANGED_ERP_RECEIVING_ASSERT_LINES'; END IF;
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
END $$;

DO $xp$
BEGIN
 IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.erp_receiving_assert_ready(uuid)'::regprocedure) IS DISTINCT FROM $original$
DECLARE d receiving_deliveries; e receiving_delivery_evidence; required text; p purchase_orders;
BEGIN
 SELECT * INTO STRICT d FROM receiving_deliveries WHERE id=did FOR SHARE;
 IF d.status<>'CHECKED' OR d.purchase_order_id IS NULL OR d.checked_by_user_id=d.created_by_user_id
 OR NOT erp_receiving_actor(d.checked_by_user_id,d.company_id,d.project_id,'inventory.receiving.check')
 OR NOT erp_receiving_actor(d.checked_by_user_id,d.company_id,d.project_id,'documents.document.view')
 THEN RAISE EXCEPTION 'RECEIVING_CHECK_REQUIRED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM projects WHERE id=d.project_id AND company_id=d.company_id AND is_active)
 OR NOT EXISTS(SELECT 1 FROM warehouses WHERE id=d.warehouse_id AND company_id=d.company_id AND is_active AND (project_id IS NULL OR project_id=d.project_id))
 OR NOT EXISTS(SELECT 1 FROM suppliers WHERE id=d.supplier_id AND company_id=d.company_id AND is_active)
 OR EXISTS(SELECT 1 FROM receiving_delivery_lines l JOIN materials m ON m.id=l.material_id JOIN units_of_measure u ON u.id=l.uom_id WHERE l.delivery_id=did AND (NOT m.is_active OR NOT u.is_active))
 THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
 PERFORM erp_receiving_assert_lines(did);
 SELECT po.* INTO p FROM purchase_orders po JOIN approval_instances ai ON ai.id=po.approval_instance_id WHERE po.id=d.purchase_order_id AND ai.approval_state='APPROVED' AND po.cancelled_at IS NULL;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM purchase_orders newer JOIN approval_instances ai ON ai.id=newer.approval_instance_id
 WHERE newer.company_id=p.company_id AND newer.po_number=p.po_number AND newer.revision_no>p.revision_no AND newer.cancelled_at IS NULL AND ai.approval_state='APPROVED')
 THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
 FOREACH required IN ARRAY ARRAY['DELIVERY_NOTE','RECEIVER_SIGNATURE','CONDITION_PHOTO']||(CASE WHEN d.quality_required THEN ARRAY['QUALITY_RESULT'] ELSE ARRAY[]::text[] END) LOOP
  IF NOT EXISTS(SELECT 1 FROM receiving_delivery_evidence x WHERE x.delivery_id=did AND x.purpose=required AND NOT EXISTS(SELECT 1 FROM receiving_delivery_evidence replacement WHERE replacement.supersedes_id=x.id))
  THEN RAISE EXCEPTION 'RECEIVING_EVIDENCE_INVALID'; END IF;
 END LOOP;
 FOR e IN SELECT x.* FROM receiving_delivery_evidence x WHERE x.delivery_id=did AND NOT EXISTS(SELECT 1 FROM receiving_delivery_evidence replacement WHERE replacement.supersedes_id=x.id) LOOP
  PERFORM id FROM documents WHERE id=e.document_id FOR SHARE;
  IF NOT EXISTS(SELECT 1 FROM documents doc WHERE doc.id=e.document_id AND doc.company_id=d.company_id AND doc.is_active AND doc.checksum=e.checksum AND doc.mime_type IN('application/pdf','image/png','image/jpeg')
   AND EXISTS(SELECT 1 FROM document_links dl WHERE dl.document_id=doc.id AND dl.entity_type='PROJECT' AND dl.entity_id=d.project_id)
   AND EXISTS(SELECT 1 FROM document_links dl WHERE dl.document_id=doc.id AND dl.entity_type='RECEIVING_DELIVERY' AND dl.entity_id=did)
   AND NOT EXISTS(SELECT 1 FROM document_links dl WHERE dl.document_id=doc.id AND left(upper(dl.entity_type),3)='HR_'))
  THEN RAISE EXCEPTION 'RECEIVING_EVIDENCE_INVALID'; END IF;
 END LOOP;
END $original$
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_LEGACY_GUARD_CHANGED_ERP_RECEIVING_ASSERT_READY'; END IF;
END $xp$;
CREATE OR REPLACE FUNCTION erp_receiving_assert_ready(did uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d receiving_deliveries; e receiving_delivery_evidence; required text; p purchase_orders;
 root_proof RECORD; pid uuid; cap text;
BEGIN
 SELECT * INTO STRICT d FROM receiving_deliveries WHERE id=did FOR SHARE;
 IF d.status<>'CHECKED' OR d.purchase_order_id IS NULL OR d.checked_by_user_id=d.created_by_user_id
 OR NOT erp_receiving_actor(d.checked_by_user_id,d.company_id,d.project_id,'inventory.receiving.check')
 OR NOT erp_receiving_actor(d.checked_by_user_id,d.company_id,d.project_id,'documents.document.view')
 THEN RAISE EXCEPTION 'RECEIVING_CHECK_REQUIRED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM projects WHERE id=d.project_id AND company_id=d.company_id AND is_active)
 OR NOT EXISTS(SELECT 1 FROM warehouses WHERE id=d.warehouse_id AND company_id=d.company_id AND is_active AND (project_id IS NULL OR project_id=d.project_id))
 OR NOT EXISTS(SELECT 1 FROM suppliers WHERE id=d.supplier_id AND company_id=d.company_id AND is_active)
 OR EXISTS(SELECT 1 FROM receiving_delivery_lines l JOIN materials m ON m.id=l.material_id JOIN units_of_measure u ON u.id=l.uom_id WHERE l.delivery_id=did AND (NOT m.is_active OR NOT u.is_active))
 THEN RAISE EXCEPTION 'RECEIVING_DIMENSION_INVALID'; END IF;
 PERFORM erp_receiving_assert_lines(did);
 SELECT po.* INTO p FROM purchase_orders po JOIN approval_instances ai ON ai.id=po.approval_instance_id WHERE po.id=d.purchase_order_id AND ai.approval_state='APPROVED' AND po.cancelled_at IS NULL;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM purchase_orders newer JOIN approval_instances ai ON ai.id=newer.approval_instance_id
 WHERE newer.company_id=p.company_id AND newer.po_number=p.po_number AND newer.revision_no>p.revision_no AND newer.cancelled_at IS NULL AND ai.approval_state='APPROVED')
 THEN RAISE EXCEPTION 'RECEIVING_PO_INVALID'; END IF;
 IF d.xp_root_id IS NOT NULL THEN
  SELECT r.id AS root_id,c.id AS check_id,c.checker_user_id,c.checked_at,o.role_codes,o.permission_codes,o.project_ids
    INTO root_proof FROM public.xp_delivery_roots r
    JOIN public.xp_root_checks c ON c.root_id=r.id AND c.root_version=r.version AND c.company_id=r.company_id AND c.revision_id=r.purchase_order_id
    JOIN public.xp_receiving_check_origins o ON o.check_id=c.id AND o.company_id=r.company_id AND o.revision_id=r.purchase_order_id AND o.checker_user_id=c.checker_user_id
    JOIN public.xp_child_verified_bindings b ON b.root_check_id=c.id AND b.root_id=r.id AND b.child_id=d.id AND b.child_version=d.version AND b.project_id=d.project_id
    WHERE r.id=d.xp_root_id AND r.status='CHECKED' AND r.company_id=d.company_id AND r.purchase_order_id=d.purchase_order_id
      AND NOT EXISTS(SELECT 1 FROM public.xp_receiving_check_invalidations i WHERE i.check_id=c.id);
  IF NOT FOUND OR root_proof.checker_user_id IS DISTINCT FROM d.checked_by_user_id OR root_proof.checked_at IS DISTINCT FROM d.checked_at
    OR NOT ('PROCUREMENT_OFFICER'=ANY(root_proof.role_codes)) OR NOT EXISTS(SELECT 1 FROM public.user_roles ur JOIN public.roles ro ON ro.id=ur.role_id
      WHERE ur.user_id=root_proof.checker_user_id AND ur.company_id=d.company_id AND ro.company_id=d.company_id AND ro.is_active AND ro.role_code='PROCUREMENT_OFFICER')
    OR root_proof.project_ids IS DISTINCT FROM ARRAY(SELECT DISTINCT allocation_project_id FROM public.purchase_order_lines WHERE purchase_order_id=p.id ORDER BY allocation_project_id)
  THEN RAISE EXCEPTION 'XP_ROOT_CHECK_REQUIRED'; END IF;
  FOREACH pid IN ARRAY root_proof.project_ids LOOP
   FOREACH cap IN ARRAY ARRAY['inventory.receiving.view','inventory.receiving.check','inventory.receipt.view','documents.document.view'] LOOP
    IF NOT (cap=ANY(root_proof.permission_codes)) OR NOT erp_receiving_actor(root_proof.checker_user_id,d.company_id,pid,cap)
    THEN RAISE EXCEPTION 'XP_ROOT_CHECK_REQUIRED'; END IF;
   END LOOP;
   IF NOT ('projects.access_all'=ANY(root_proof.permission_codes)) AND NOT EXISTS(
    SELECT 1 FROM public.users u JOIN public.project_members m ON m.employee_id=u.employee_id
     WHERE u.id=root_proof.checker_user_id AND u.company_id=d.company_id AND m.project_id=pid AND m.is_active)
   THEN RAISE EXCEPTION 'XP_ROOT_CHECK_REQUIRED'; END IF;
  END LOOP;
  FOREACH required IN ARRAY ARRAY['DELIVERY_NOTE','RECEIVER_SIGNATURE','CONDITION_PHOTO']||(CASE WHEN EXISTS(SELECT 1 FROM public.receiving_deliveries child WHERE child.xp_root_id=d.xp_root_id AND child.status<>'VOID' AND child.quality_required) THEN ARRAY['QUALITY_RESULT'] ELSE ARRAY[]::text[] END) LOOP
   IF NOT EXISTS(SELECT 1 FROM public.xp_delivery_root_evidence e JOIN public.documents doc ON doc.id=e.document_id
     JOIN public.xp_root_document_owners own ON own.document_id=e.document_id AND own.company_id=e.company_id AND own.root_id=e.root_id
     WHERE e.root_id=d.xp_root_id AND e.company_id=d.company_id AND e.purpose=required
       AND (required<>'RECEIVER_SIGNATURE' OR e.signature_confirmed) AND doc.is_active AND doc.checksum=e.checksum
       AND NOT EXISTS(SELECT 1 FROM public.xp_delivery_root_evidence newer WHERE newer.supersedes_id=e.id)
       AND (SELECT count(*) FROM public.document_links dl WHERE dl.document_id=doc.id)=1
       AND EXISTS(SELECT 1 FROM public.document_links dl WHERE dl.document_id=doc.id AND dl.entity_type='XP_DELIVERY_ROOT' AND dl.entity_id=d.xp_root_id))
   THEN RAISE EXCEPTION 'XP_ROOT_EVIDENCE_INVALID'; END IF;
  END LOOP;
  RETURN;
 END IF;
 FOREACH required IN ARRAY ARRAY['DELIVERY_NOTE','RECEIVER_SIGNATURE','CONDITION_PHOTO']||(CASE WHEN d.quality_required THEN ARRAY['QUALITY_RESULT'] ELSE ARRAY[]::text[] END) LOOP
  IF NOT EXISTS(SELECT 1 FROM receiving_delivery_evidence x WHERE x.delivery_id=did AND x.purpose=required AND NOT EXISTS(SELECT 1 FROM receiving_delivery_evidence replacement WHERE replacement.supersedes_id=x.id))
  THEN RAISE EXCEPTION 'RECEIVING_EVIDENCE_INVALID'; END IF;
 END LOOP;
 FOR e IN SELECT x.* FROM receiving_delivery_evidence x WHERE x.delivery_id=did AND NOT EXISTS(SELECT 1 FROM receiving_delivery_evidence replacement WHERE replacement.supersedes_id=x.id) LOOP
  PERFORM id FROM documents WHERE id=e.document_id FOR SHARE;
  IF NOT EXISTS(SELECT 1 FROM documents doc WHERE doc.id=e.document_id AND doc.company_id=d.company_id AND doc.is_active AND doc.checksum=e.checksum AND doc.mime_type IN('application/pdf','image/png','image/jpeg')
   AND EXISTS(SELECT 1 FROM document_links dl WHERE dl.document_id=doc.id AND dl.entity_type='PROJECT' AND dl.entity_id=d.project_id)
   AND EXISTS(SELECT 1 FROM document_links dl WHERE dl.document_id=doc.id AND dl.entity_type='RECEIVING_DELIVERY' AND dl.entity_id=did)
   AND NOT EXISTS(SELECT 1 FROM document_links dl WHERE dl.document_id=doc.id AND left(upper(dl.entity_type),3)='HR_'))
  THEN RAISE EXCEPTION 'RECEIVING_EVIDENCE_INVALID'; END IF;
 END LOOP;
END $$;

DO $xp$
BEGIN
 IF (SELECT prosrc FROM pg_catalog.pg_proc WHERE oid='public.erp_receiving_history_proof()'::regprocedure) IS DISTINCT FROM $original$
DECLARE did uuid; d receiving_deliveries; n integer; last_facts jsonb;
BEGIN
 IF TG_TABLE_NAME='receiving_deliveries' THEN did:=NEW.id; ELSE did:=NEW.delivery_id; END IF;
 SELECT * INTO STRICT d FROM receiving_deliveries WHERE id=did;
 PERFORM erp_receiving_assert_lines(did);
 SELECT count(*) INTO n FROM receiving_delivery_events WHERE delivery_id=did;
 SELECT facts INTO last_facts FROM receiving_delivery_events WHERE delivery_id=did AND version=d.version;
 IF EXISTS(SELECT 1 FROM receiving_delivery_events e WHERE e.delivery_id=did AND NOT EXISTS(SELECT 1 FROM receiving_operations o WHERE o.delivery_id=did AND o.actor_user_id=e.actor_user_id AND o.action=e.action AND o.outcome->>'id'=did::text AND (o.outcome->>'version')::integer=e.version)) THEN RAISE EXCEPTION 'RECEIVING_VERSION_EVENT_REQUIRED'; END IF;
 IF n<>d.version OR last_facts IS DISTINCT FROM erp_receiving_snapshot(did) THEN RAISE EXCEPTION 'RECEIVING_VERSION_EVENT_REQUIRED'; END IF;
 IF d.status='CHECKED' THEN PERFORM erp_receiving_assert_ready(did); END IF;
 RETURN NULL;
END $original$
 THEN RAISE EXCEPTION USING ERRCODE='55000',MESSAGE='XP_LEGACY_GUARD_CHANGED_ERP_RECEIVING_HISTORY_PROOF'; END IF;
END $xp$;
CREATE OR REPLACE FUNCTION erp_receiving_history_proof() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE did uuid; d receiving_deliveries; n integer; last_facts jsonb;
BEGIN
 IF TG_TABLE_NAME='receiving_deliveries' THEN did:=NEW.id; ELSE did:=NEW.delivery_id; END IF;
 SELECT * INTO STRICT d FROM receiving_deliveries WHERE id=did;
 PERFORM erp_receiving_assert_lines(did);
 SELECT count(*) INTO n FROM receiving_delivery_events WHERE delivery_id=did;
 SELECT facts INTO last_facts FROM receiving_delivery_events WHERE delivery_id=did AND version=d.version;
 IF d.xp_root_id IS NOT NULL THEN
  IF EXISTS(SELECT 1 FROM public.receiving_delivery_events e WHERE e.delivery_id=did AND NOT (
    (e.action='CAPTURE' AND e.version=1 AND EXISTS(SELECT 1 FROM public.xp_delivery_roots r WHERE r.id=d.xp_root_id AND r.company_id=d.company_id AND r.created_by_user_id=e.actor_user_id))
    OR (e.action='CHECK' AND EXISTS(SELECT 1 FROM public.xp_child_verified_bindings b JOIN public.xp_root_checks c ON c.id=b.root_check_id
      WHERE b.child_id=d.id AND b.root_id=d.xp_root_id AND b.child_version=e.version AND c.checker_user_id=e.actor_user_id))))
  THEN RAISE EXCEPTION 'XP_ROOT_CHILD_EVENT_INVALID'; END IF;
 ELSIF EXISTS(SELECT 1 FROM receiving_delivery_events e WHERE e.delivery_id=did AND NOT EXISTS(SELECT 1 FROM receiving_operations o WHERE o.delivery_id=did AND o.actor_user_id=e.actor_user_id AND o.action=e.action AND o.outcome->>'id'=did::text AND (o.outcome->>'version')::integer=e.version)) THEN RAISE EXCEPTION 'RECEIVING_VERSION_EVENT_REQUIRED'; END IF;
 IF n<>d.version OR last_facts IS DISTINCT FROM erp_receiving_snapshot(did) THEN RAISE EXCEPTION 'RECEIVING_VERSION_EVENT_REQUIRED'; END IF;
 IF d.status='CHECKED' THEN PERFORM erp_receiving_assert_ready(did); END IF;
 RETURN NULL;
END $$;
DO $xp$
DECLARE ddl text; anchor text:=$anchor$  IF NEW."entity_type" = 'PROJECT' THEN$anchor$;
BEGIN
 SELECT pg_catalog.pg_get_functiondef('public.validate_document_link_scope()'::regprocedure) INTO ddl;
 IF (length(ddl)-length(replace(ddl,anchor,'')))<>length(anchor) OR position('XP_DELIVERY_ROOT' in ddl)>0
 THEN RAISE EXCEPTION 'XP_DOCUMENT_LINK_DEFINITION_CHANGED'; END IF;
 EXECUTE replace(ddl,anchor,$replacement$  IF NEW."entity_type" = 'XP_DELIVERY_ROOT' THEN
    IF NOT EXISTS(SELECT 1 FROM public.xp_root_document_owners own JOIN public.xp_delivery_roots r ON r.id=own.root_id
      WHERE own.document_id=NEW.document_id AND own.company_id=document_company AND own.root_id=NEW.entity_id
        AND r.company_id=document_company AND r.status='HELD' AND r.created_by_user_id=NEW.linked_by_user_id)
      OR EXISTS(SELECT 1 FROM public.document_links dl WHERE dl.document_id=NEW.document_id)
    THEN RAISE EXCEPTION 'XP_ROOT_DOCUMENT_OWNERSHIP_INVALID' USING ERRCODE='23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW."entity_type" = 'PROJECT' THEN$replacement$);
END $xp$;
COMMIT;
