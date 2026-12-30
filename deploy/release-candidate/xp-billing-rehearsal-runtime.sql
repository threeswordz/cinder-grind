-- Disposable release rehearsal login only. The existing runtime acceptance
-- journey on the protected predecessor witnesses these legacy operations.
-- Round 16 adds held billing reads and the XP preflight's shared-path minimum.
-- The migration owner retains all DDL. There are no root, signer, or billing
-- evidence writes, audit mutation, grant options, or wildcard object grants.
BEGIN;
GRANT USAGE ON SCHEMA public TO :"runtime_login";
GRANT EXECUTE ON FUNCTION
  public.xp_authority_epoch_shared(uuid),
  public.xp_authority_epoch_advance(uuid),
  public.xp_check_security_invalidate(uuid,uuid,uuid,uuid,public.xp_check_security_scope)
TO :"runtime_login";
GRANT EXECUTE ON FUNCTION public.xp_session_effective_expiry(uuid,uuid,uuid) TO :"runtime_login";
GRANT EXECUTE ON FUNCTION public.xp_access_cutoff_bind(uuid,uuid,uuid) TO :"runtime_login";
GRANT INSERT ON
  public.activities, public.activity_dependencies, public.activity_progress,
  public.activity_types, public.approval_actions, public.approval_instances,
  public.approval_step_roles, public.approval_steps, public.approval_workflows, public.audit_logs,
  public.boq_items, public.boq_sections, public.boqs, public.budget_revision_lines,
  public.budget_revisions, public.client_invoice_items, public.client_invoices,
  public.client_receipt_allocations, public.cost_action_replays, public.cost_codes,
  public.cost_forecast_lines, public.cost_forecasts, public.customers,
  public.daily_site_report_corrections, public.daily_site_report_delays,
  public.daily_site_report_equipment_usage, public.daily_site_report_inspections,
  public.daily_site_report_issues, public.daily_site_report_manpower,
  public.daily_site_report_material_usage, public.daily_site_report_progress_lines,
  public.daily_site_reports, public.direct_cost_postings, public.document_links,
  public.document_types, public.documents, public.employees, public.equipment,
  public.equipment_assignments, public.equipment_types, public.equipment_usage,
  public.finance_action_replays, public.goods_receipt_items, public.goods_receipts,
  public.login_rate_limit_buckets, public.material_issue_items, public.material_issues,
  public.material_reservations, public.material_return_items, public.material_returns,
  public.materials, public.movement_correction_requests, public.number_sequences, public.payments,
  public.project_members, public.project_variations, public.projects, public.purchase_order_lines,
  public.purchase_orders, public.purchase_request_lines, public.purchase_requests,
  public.quotation_awards, public.rfq_lines, public.rfq_suppliers, public.rfqs,
  public.role_permissions, public.roles, public.schedule_baseline_activities,
  public.schedule_baselines, public.status_definitions, public.stock_transactions,
  public.stock_transfer_items, public.stock_transfers, public.subcontract_action_replays,
  public.subcontract_agreement_versions, public.subcontract_agreements,
  public.subcontract_certifications, public.subcontract_claim_assessments,
  public.subcontract_claim_lines, public.subcontract_claims,
  public.subcontract_payment_allocations, public.subcontract_variations,
  public.subcontract_work_orders, public.subcontractors, public.supplier_invoice_items,
  public.supplier_invoices, public.supplier_payment_allocations, public.supplier_quotation_lines,
  public.supplier_quotations, public.suppliers, public.units_of_measure, public.user_roles,
  public.user_sessions, public.users, public.warehouses, public.wbs_elements,
  public.working_calendar_exceptions, public.working_calendar_weekdays, public.working_calendars,
  public.material_uom_effect_pins, public.retention_ledger_entries
TO :"runtime_login";
GRANT UPDATE ON
  public.activities, public.approval_instances, public.boq_items, public.budget_revisions,
  public.client_invoice_items, public.client_invoices, public.cost_codes, public.cost_forecasts,
  public.daily_site_report_equipment_usage, public.daily_site_report_progress_lines,
  public.daily_site_reports, public.direct_cost_postings, public.documents, public.equipment,
  public.goods_receipt_items, public.goods_receipts, public.material_issues,
  public.material_reservations, public.material_returns, public.number_sequences, public.payments,
  public.project_variations, public.projects, public.purchase_order_lines, public.purchase_orders,
  public.purchase_requests, public.receiving_deliveries, public.schedule_baselines,
  public.status_definitions, public.stock_transfers, public.subcontract_agreement_versions,
  public.subcontract_agreements, public.subcontract_certifications,
  public.subcontract_claim_assessments, public.subcontract_claims, public.subcontract_variations,
  public.subcontract_work_orders, public.subcontractors, public.supplier_invoices,
  public.supplier_quotations, public.transfer_custodies, public.user_sessions, public.users,
  public.warehouses,
  public.login_rate_limit_buckets
TO :"runtime_login";
GRANT DELETE ON
  public.login_rate_limit_buckets, public.role_permissions, public.working_calendar_exceptions,
  public.working_calendar_weekdays
TO :"runtime_login";
GRANT SELECT ON
  public.activities, public.activity_dependencies, public.activity_progress,
  public.activity_types, public.approval_actions, public.approval_instances,
  public.approval_step_roles, public.approval_steps, public.approval_workflows, public.audit_logs,
  public.boq_items, public.boq_sections, public.boqs, public.budget_revision_lines,
  public.budget_revisions, public.client_billing_confirmations, public.client_billing_issuances,
  public.client_invoice_items, public.client_invoices, public.client_receipt_allocations,
  public.companies, public.cost_action_replays, public.cost_codes, public.cost_forecast_lines,
  public.cost_forecasts, public.customers, public.daily_site_report_corrections,
  public.daily_site_report_delays, public.daily_site_report_equipment_usage,
  public.daily_site_report_inspections, public.daily_site_report_issues,
  public.daily_site_report_manpower, public.daily_site_report_material_usage,
  public.daily_site_report_progress_lines, public.daily_site_reports, public.direct_cost_postings,
  public.document_links, public.document_types, public.documents, public.employees,
  public.equipment, public.equipment_assignments, public.equipment_types, public.equipment_usage,
  public.finance_action_replays, public.goods_receipt_items, public.goods_receipts,
  public.login_rate_limit_buckets, public.material_issue_items, public.material_issues,
  public.material_plan_issue_authorizations, public.material_plan_issue_allocations,
  public.material_plan_project_policies, public.material_uom_plan_allocation_pins,
  public.material_uom_plan_line_pins, public.subcontract_physical_policies,
  public.material_plan_issue_bindings, public.material_reservations, public.material_return_items,
  public.material_returns, public.material_uom_activations, public.material_uom_bases,
  public.material_uom_effect_pins, public.material_uom_issue_source_pins,
  public.material_uom_receipt_source_pins, public.material_uom_reservation_pins,
  public.material_uom_revisions, public.material_uom_transfer_source_pins, public.materials,
  public.movement_correction_requests, public.number_sequences, public.payments,
  public.permissions, public.project_members, public.project_variations, public.projects,
  public.purchase_order_lines, public.purchase_orders, public.purchase_request_lines,
  public.purchase_requests, public.quotation_awards, public.receiving_deliveries,
  public.receiving_delivery_evidence, public.receiving_delivery_lines,
  public.receiving_project_policies, public.retention_ledger_entries, public.rfq_lines,
  public.rfq_suppliers, public.rfqs, public.role_permissions, public.roles,
  public.schedule_baseline_activities, public.schedule_baselines, public.status_definitions,
  public.stock_transactions, public.stock_transfer_items, public.stock_transfers,
  public.subcontract_action_replays, public.subcontract_agreement_versions,
  public.subcontract_agreements, public.subcontract_certifications,
  public.subcontract_claim_assessments, public.subcontract_claim_lines, public.subcontract_claims,
  public.subcontract_payment_allocations, public.subcontract_physical_claims,
  public.subcontract_variations, public.subcontract_work_orders, public.subcontractors,
  public.supplier_invoice_items, public.supplier_invoices, public.supplier_payment_allocations,
  public.supplier_quotation_lines, public.supplier_quotations, public.suppliers,
  public.transfer_custodies, public.transfer_project_policies, public.units_of_measure,
  public.user_roles, public.user_sessions, public.users, public.warehouses, public.wbs_elements,
  public.working_calendar_exceptions, public.working_calendar_weekdays, public.working_calendars,
  public.xp_receiving_check_invalidations, public.xp_receiving_check_origins
TO :"runtime_login";
-- Ordinary payments first check for a live cheque, a deposit, an instalment plan
-- and a posted ledger entry; every login checks for a confirmed departure.
-- Read only: this journey does not use those functions.
GRANT SELECT ON
  public.hr_departures, public.ledger_entries, public.payment_cheques, public.payment_plan_instalments,
  public.payment_plans, public.supplier_advance_events, public.supplier_advances
TO :"runtime_login";
-- The legacy THB guards take share locks on these source rows.
-- PostgreSQL needs UPDATE privilege on one column to take the lock.
GRANT UPDATE (updated_at) ON public.companies, public.boqs TO :"runtime_login";
GRANT UPDATE (selected_at) ON public.quotation_awards TO :"runtime_login";
-- Legacy document custody guards use these links/evidence only.
GRANT SELECT (document_id, employee_id) ON public.hr_document_attachments TO :"runtime_login";
GRANT SELECT (document_id) ON public.material_request_receipts TO :"runtime_login";
GRANT SELECT (document_id, posted_at) ON public.transfer_receipts TO :"runtime_login";
GRANT SELECT (claim_id, evidence) ON public.subcontract_physical_submissions TO :"runtime_login";
-- The assignment guard checks whether equipment has an open loan.
GRANT SELECT (equipment_id, returned_on) ON public.equipment_custody_loans TO :"runtime_login";
-- Existing approval triggers assign serialization evidence via nextval().
GRANT USAGE ON SEQUENCE
  public.client_invoice_approval_action_order_seq, public.cost_forecast_approval_action_order_seq,
  public.direct_cost_approval_action_order_seq, public.payment_approval_action_order_seq,
  public.project_variation_approval_action_order_seq
TO :"runtime_login";
COMMIT;
