-- #561: Project Team access ends after the member's last day, also in the database.
-- Owner decision: issue 414, comment 8091201039. The API already decides this way.
-- Every guard that asks "is this person on the Project team?" now also asks whether
-- the last day has passed (Thailand date; the last day itself still counts).
-- The current time is used, not the start of the transaction, so work begun before
-- midnight on the last day cannot be saved after it.
-- Two more guards stop a Material Issue being written for, or posted to, someone who
-- has left the Project team: that person could no longer acknowledge the receipt.
-- An employee who was never on the team is treated as before.
-- Nothing else in these functions changes: same owner, grants, security mode and settings.
-- No table, column, row, permission or role grant changes. Team rows stay active, so
-- HR can still save attendance and leave for the final days.
-- Not changed: guard_equipment_custody_loan already compares the borrower's dates with
-- the issue date, and xp_authority_row_company only reads which Company a row belongs to.
BEGIN;
DO $project_access$
DECLARE
  item record;
  definition text;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('gl_operational_private.assert_actor(uuid,uuid,uuid,uuid,text,text,text[])', 'f770b184c67ca1dc1ca2fa327d0d9772',
     'pm.is_active',
     '(pm.is_active AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.client_billing_issuance_guard()', '2d78be0df5b98349dd207dfe73199c63',
     'pm.is_active',
     '(pm.is_active AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_client_invoice_approval_action_guard()', 'b4b0ca8645fd3354205884d059d341cb',
     'pm."is_active" = TRUE',
     '(pm."is_active" = TRUE AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_cost_forecast_actor_authorized(uuid,uuid,uuid,uuid,uuid)', 'da297009e54fecead1e681a4ac112870',
     'pm."is_active" = TRUE',
     '(pm."is_active" = TRUE AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_cost_forecast_manage_authorized(uuid,uuid,uuid)', '2f8aba5eed245f124dee0d8acff87a51',
     'pm."is_active" = TRUE',
     '(pm."is_active" = TRUE AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_direct_cost_actor_authorized(uuid,uuid,uuid,uuid,uuid)', 'e363b81fc1b7744e24881df8bf153ae9',
     'pm."is_active" = TRUE',
     '(pm."is_active" = TRUE AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_material_request_scope()', '1eff699985c9ac406108bb36a6e8592c',
     'm.is_active',
     '(m.is_active AND (m.end_date IS NULL OR m.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 2),
    ('public.erp_mpi_scope(uuid,uuid,uuid,text)', '41feb05cf39336ec668de2cc6ccd0339',
     'm.is_active',
     '(m.is_active AND (m.end_date IS NULL OR m.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_payment_approval_action_guard()', 'c7a53dac94a6b7e363306d3ea5d4e37a',
     'pm."is_active" = TRUE',
     '(pm."is_active" = TRUE AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_payment_approval_link_guard()', 'fcb90c3ebb459fe5b6b6ec92e57dd575',
     'pm."is_active" = TRUE',
     '(pm."is_active" = TRUE AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_payment_insert_guard()', 'c58e2b969b0d7d0e596bda5113191c90',
     'pm."is_active" = TRUE',
     '(pm."is_active" = TRUE AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_project_variation_actor_authorized(uuid,uuid,uuid,uuid,uuid)', '6e98a6b3f6c0be87ea30051c8c4f9922',
     'pm."is_active" = TRUE',
     '(pm."is_active" = TRUE AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_receiving_actor(uuid,uuid,uuid,text)', '3186550bfcb9a1c0797840b0eea222f0',
     'm.is_active',
     '(m.is_active AND (m.end_date IS NULL OR m.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_receiving_assert_ready(uuid)', '0621dc657466c5356cdea07152b9eee9',
     'm.project_id=pid AND m.is_active',
     'm.project_id=pid AND (m.is_active AND (m.end_date IS NULL OR m.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_ss16_mpi_cancel_proof(uuid,uuid,uuid)', 'a8815d9a38832ae9d4920c4d0bf57aec',
     'pm.is_active',
     '(pm.is_active AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_transfer_assignment_guard()', '5e3780487d985b659dde05ff62d65ed2',
     'pm.is_active',
     '(pm.is_active AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_transfer_project_actor(uuid,uuid,uuid,text)', '4a4ad41cf7d7e276e6312d45f3fca1b6',
     'pm.is_active',
     '(pm.is_active AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.erp_transfer_receiver(uuid,uuid,uuid)', 'cd67630a2a43d3dc5937e8f499a0ad33',
     'pm.is_active',
     '(pm.is_active AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[])', 'a4891c11b7cfe63fee182c8424e18bb5',
     'pm.is_active',
     '(pm.is_active AND (pm.end_date IS NULL OR pm.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date))', 1),
    ('public.enforce_material_issue_scope()', '94507fda7ef002c6d42cc2503b57da30',
     '  RETURN NEW;',
     '  IF (SELECT bool_or(m.is_active AND (m.end_date IS NULL OR m.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date)) FROM project_members m WHERE m.project_id=NEW.project_id AND m.employee_id=NEW.issued_to_employee_id) IS FALSE THEN RAISE EXCEPTION ''Material Issue recipient has left the Project team''; END IF; RETURN NEW;', 1),
    ('public.protect_material_issue_history()', '347f1f84f7e352237e2989c060aac5ce',
     '  RETURN NEW;',
     '  IF OLD.posted_at IS NULL AND NEW.posted_at IS NOT NULL AND (SELECT bool_or(m.is_active AND (m.end_date IS NULL OR m.end_date >= (clock_timestamp() AT TIME ZONE ''Asia/Bangkok'')::date)) FROM project_members m WHERE m.project_id=NEW.project_id AND m.employee_id=NEW.issued_to_employee_id) IS FALSE THEN RAISE EXCEPTION ''Material Issue recipient has left the Project team''; END IF; RETURN NEW;', 1)
  ) AS list(routine, expected, old_text, new_text, uses) LOOP
    -- Refuse to replace a guard that is not exactly the reviewed one.
    IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc WHERE oid = item.routine::regprocedure) IS DISTINCT FROM item.expected THEN
      RAISE EXCEPTION 'PROJECT_ACCESS_GUARD_CHANGED: %', item.routine;
    END IF;
    definition := pg_catalog.pg_get_functiondef(item.routine::regprocedure);
    IF length(definition) - length(replace(definition, item.old_text, '')) <> item.uses * length(item.old_text) THEN
      RAISE EXCEPTION 'PROJECT_ACCESS_GUARD_CHANGED: %', item.routine;
    END IF;
    EXECUTE replace(definition, item.old_text, item.new_text);
  END LOOP;
END $project_access$;
COMMIT;
