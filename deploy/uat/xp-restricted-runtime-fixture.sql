-- Disposable XP HTTP proof only. The launcher owns this fresh database.
BEGIN;
DO $fixture$
BEGIN
  IF current_database() !~ '^receiving_[0-9a-f]{32}$'
     OR current_setting('xp_fixture.identity', true) IS DISTINCT FROM substring(current_database() FROM 11)
     OR EXISTS (SELECT FROM public.companies)
  THEN
    RAISE EXCEPTION 'XP_RESTRICTED_RUNTIME_FIXTURE_REQUIRED';
  END IF;
END
$fixture$;
GRANT USAGE ON SCHEMA public TO xp_fixture_runtime;
GRANT EXECUTE ON FUNCTION public.xp_authority_epoch_shared(uuid),public.xp_session_effective_expiry(uuid,uuid,uuid),public.xp_access_cutoff_bind(uuid,uuid,uuid) TO xp_fixture_runtime;
GRANT SELECT (id, company_id, approval_instance_id, source_approval_instance_id,
  source_id, source_kind, source_posted_at, source_submitted_at, requested_by_user_id)
  ON public.movement_correction_requests TO xp_fixture_runtime;
GRANT SELECT (document_id, employee_id) ON public.hr_document_attachments TO xp_fixture_runtime;
GRANT SELECT ON public.hr_departures TO xp_fixture_runtime;
GRANT SELECT (claim_id, evidence) ON public.subcontract_physical_submissions TO xp_fixture_runtime;
GRANT SELECT (id, company_id, project_id, supplier_invoice_id, goods_receipt_item_id, purchase_order_line_id)
  ON public.supplier_invoice_items TO xp_fixture_runtime;
GRANT SELECT (id, company_id, project_id, state) ON public.supplier_invoices TO xp_fixture_runtime;
GRANT SELECT ON public.companies, public.users, public.user_sessions, public.roles,
  public.user_roles, public.role_permissions, public.permissions, public.employees,
  public.projects, public.project_members, public.system_settings, public.document_types,
  public.approval_workflows, public.approval_steps, public.approval_step_roles, public.material_plan_issue_authorizations,
  public.suppliers, public.rfqs, public.rfq_lines, public.supplier_quotations,
  public.supplier_quotation_lines, public.quotation_awards, public.purchase_requests,
  public.purchase_request_lines, public.materials, public.units_of_measure, public.wbs_elements,
  public.cost_codes, public.warehouses, public.transfer_custodies,
  public.xp_root_checks, public.xp_child_verified_bindings, public.xp_receiving_check_origins,
  public.xp_receiving_check_invalidations, public.material_uom_activations, public.material_uom_bases,
  public.material_uom_revisions, public.material_reservations, public.material_uom_reservation_pins
  TO xp_fixture_runtime;

GRANT SELECT, INSERT, UPDATE ON public.purchase_orders, public.approval_instances,
  public.receiving_deliveries, public.goods_receipts, public.receiving_project_policies,
  public.number_sequences TO xp_fixture_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.purchase_order_lines TO xp_fixture_runtime;
GRANT SELECT, INSERT ON public.xp_po_operations, public.approval_actions, public.audit_logs,
  public.receiving_delivery_lines, public.receiving_delivery_events,
  public.receiving_delivery_evidence, public.receiving_operations, public.xp_delivery_roots,
  public.xp_delivery_root_lines, public.xp_root_document_owners, public.xp_delivery_root_evidence,
  public.documents, public.document_links, public.goods_receipt_items, public.stock_transactions,
  public.xp_gr_original_unit_pins, public.material_uom_receipt_source_pins, public.material_uom_effect_pins
  TO xp_fixture_runtime;

-- PostgreSQL row locks require UPDATE on at least one column of the locked table.
GRANT UPDATE (updated_at) ON public.companies, public.warehouses, public.documents,
  public.supplier_quotations TO xp_fixture_runtime;
GRANT UPDATE (selected_at) ON public.quotation_awards TO xp_fixture_runtime;
GRANT UPDATE (line_no) ON public.goods_receipt_items TO xp_fixture_runtime;
GRANT UPDATE (status, version) ON public.xp_delivery_roots TO xp_fixture_runtime;
COMMIT;
