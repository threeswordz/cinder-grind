-- Additive immutable actual-time evidence. No payroll/entitlement/approval activation or grants.
CREATE TABLE hr_actual_overtime_evidence (
 id uuid PRIMARY KEY, company_id uuid NOT NULL, revision_id uuid NOT NULL, work_date date NOT NULL,
 actor_user_id uuid NOT NULL, requested_minutes integer NOT NULL, actual_minutes integer NOT NULL,
 excess_reason varchar(1000), attendance_pins jsonb NOT NULL, selected_intervals jsonb NOT NULL,
 created_at timestamptz(6) NOT NULL DEFAULT now(),
 CONSTRAINT hr_actual_ot_revision_fkey FOREIGN KEY(company_id,revision_id) REFERENCES hr_work_request_revisions(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT hr_actual_ot_day_fkey FOREIGN KEY(revision_id,work_date) REFERENCES hr_work_request_days(revision_id,work_date) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT hr_actual_ot_actor_fkey FOREIGN KEY(company_id,actor_user_id) REFERENCES users(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CHECK(requested_minutes BETWEEN 1 AND 1440 AND actual_minutes BETWEEN 0 AND 1440),
 CHECK((excess_reason IS NULL OR length(btrim(excess_reason))>0) AND (actual_minutes<=requested_minutes OR excess_reason IS NOT NULL)),
 CHECK(jsonb_typeof(attendance_pins)='array' AND jsonb_array_length(attendance_pins)>0 AND jsonb_typeof(selected_intervals)='array')
);
CREATE UNIQUE INDEX hr_actual_ot_revision_day_key ON hr_actual_overtime_evidence(revision_id,work_date);
CREATE TRIGGER hr_actual_ot_immutable BEFORE UPDATE OR DELETE ON hr_actual_overtime_evidence FOR EACH ROW EXECUTE FUNCTION hr_history_immutable();

-- The application still reauthorizes the live actor before any read/replay.
-- Database independently constrains current approved request, canonical current
-- submitted source, same-company/unallocated intervals and exact total.
CREATE FUNCTION hr_actual_ot_guard() RETURNS trigger LANGUAGE plpgsql AS $hr_actual_ot$
DECLARE request_row record; pins jsonb; interval_row record; prior_end integer := -1; total integer := 0;
BEGIN
 SELECT p.employee_id,p.current_version,r.version,r.employment_revision_id,r.project_id,r.operation,
        r.maker_user_id,d.requested_overtime_minutes,ai.approval_state,p.kind
 INTO request_row
 FROM hr_work_request_revisions r JOIN hr_work_requests p ON p.id=r.request_id AND p.company_id=r.company_id
 JOIN hr_work_request_days d ON d.revision_id=r.id AND d.company_id=r.company_id
 JOIN approval_instances ai ON ai.id=r.approval_instance_id AND ai.company_id=r.company_id
 WHERE r.id=NEW.revision_id AND r.company_id=NEW.company_id AND d.work_date=NEW.work_date
 FOR UPDATE OF p;
 IF NOT FOUND OR request_row.kind<>'OVERTIME' OR request_row.operation='CANCELLATION'
 OR request_row.approval_state<>'APPROVED' OR request_row.version<>request_row.current_version
 OR request_row.project_id IS NULL OR request_row.maker_user_id<>NEW.actor_user_id
 OR request_row.requested_overtime_minutes IS DISTINCT FROM NEW.requested_minutes
 THEN RAISE EXCEPTION 'HR_ACTUAL_OT_REQUEST_SCOPE' USING ERRCODE='23514'; END IF;
 -- Lock the period pointer so a concurrent correction cannot commit a mixed snapshot.
 PERFORM 1 FROM hr_attendance_batches b
 WHERE b.company_id=NEW.company_id AND b.project_id=request_row.project_id
 AND b.period_start=(CASE WHEN extract(day from NEW.work_date)<=15 THEN date_trunc('month',NEW.work_date)::date ELSE date_trunc('month',NEW.work_date)::date+15 END)
 FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'HR_ACTUAL_OT_SOURCE' USING ERRCODE='23514'; END IF;
 SELECT jsonb_agg(jsonb_build_object('batchId',b.id,'revisionId',r.id,'version',r.version,'lineId',l.id) ORDER BY l.start_minute,l.end_minute,l.id)
 INTO pins
 FROM hr_attendance_batches b JOIN hr_attendance_revisions r ON r.company_id=b.company_id AND r.batch_id=b.id AND r.version=b.current_version AND r.state='SUBMITTED'
 JOIN hr_attendance_lines l ON l.company_id=r.company_id AND l.revision_id=r.id
 WHERE b.company_id=NEW.company_id AND b.project_id=request_row.project_id
 AND b.period_start=(CASE WHEN extract(day from NEW.work_date)<=15 THEN date_trunc('month',NEW.work_date)::date ELSE date_trunc('month',NEW.work_date)::date+15 END)
 AND l.employee_id=request_row.employee_id AND l.work_date=NEW.work_date;
 IF pins IS NULL OR pins IS DISTINCT FROM NEW.attendance_pins OR EXISTS(
  SELECT 1 FROM jsonb_array_elements(pins) pin JOIN hr_attendance_lines l ON l.id=(pin->>'lineId')::uuid
  WHERE l.allocation_id IS NOT NULL OR l.employment_revision_id<>request_row.employment_revision_id
 ) THEN RAISE EXCEPTION 'HR_ACTUAL_OT_SOURCE' USING ERRCODE='23514'; END IF;
 FOR interval_row IN
  SELECT value AS facts,(value->>'startMinute')::integer AS start_minute,(value->>'endMinute')::integer AS end_minute
  FROM jsonb_array_elements(NEW.selected_intervals) ORDER BY (value->>'startMinute')::integer,(value->>'endMinute')::integer
 LOOP
  IF interval_row.start_minute IS NULL OR interval_row.end_minute IS NULL OR interval_row.start_minute<prior_end
  OR interval_row.start_minute<0 OR interval_row.end_minute>1440 OR interval_row.start_minute>=interval_row.end_minute
  OR NOT EXISTS (
   SELECT 1 FROM jsonb_array_elements(pins) pin JOIN hr_attendance_lines l ON l.id=(pin->>'lineId')::uuid
   WHERE pin=(interval_row.facts-'startMinute'-'endMinute')
    AND interval_row.start_minute>=l.start_minute AND interval_row.end_minute<=l.end_minute
  ) THEN RAISE EXCEPTION 'HR_ACTUAL_OT_INTERVAL' USING ERRCODE='23514'; END IF;
  total:=total+interval_row.end_minute-interval_row.start_minute;
  prior_end:=interval_row.end_minute;
 END LOOP;
 IF total<>NEW.actual_minutes THEN RAISE EXCEPTION 'HR_ACTUAL_OT_TOTAL' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $hr_actual_ot$;
CREATE TRIGGER hr_actual_ot_guard BEFORE INSERT ON hr_actual_overtime_evidence FOR EACH ROW EXECUTE FUNCTION hr_actual_ot_guard();
