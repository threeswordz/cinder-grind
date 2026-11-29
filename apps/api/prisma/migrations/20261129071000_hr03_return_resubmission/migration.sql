-- Forward-only HR03 return/resubmission; all predecessor migrations remain unchanged.
ALTER TABLE hr_work_request_revisions ADD COLUMN resubmitted_from_revision_id uuid;
ALTER TABLE hr_work_request_revisions ADD CONSTRAINT hr_work_request_resubmitted_from_fkey
 FOREIGN KEY(resubmitted_from_revision_id) REFERENCES hr_work_request_revisions(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE UNIQUE INDEX hr_work_request_revisions_resubmitted_from_revision_id_key ON hr_work_request_revisions(resubmitted_from_revision_id);
CREATE OR REPLACE FUNCTION hr_work_request_revision_guard() RETURNS trigger LANGUAGE plpgsql AS $hr03$
DECLARE parent hr_work_requests%ROWTYPE; prior_state text; effective_operation text; prior_id uuid; prior_operation text;
BEGIN
 SELECT * INTO parent FROM hr_work_requests WHERE id=NEW.request_id AND company_id=NEW.company_id FOR UPDATE;
 IF NOT FOUND OR NEW.version<>parent.current_version+1 THEN RAISE EXCEPTION 'HR_REQUEST_VERSION' USING ERRCODE='23514'; END IF;
 IF (parent.kind='LEAVE' AND NEW.leave_type IS NULL) OR (parent.kind='OVERTIME' AND NEW.leave_type IS NOT NULL)
 THEN RAISE EXCEPTION 'HR_REQUEST_KIND' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(
  SELECT 1 FROM hr_employment_revisions er JOIN hr_employments e ON e.id=er.employment_id AND e.company_id=er.company_id
  WHERE er.id=NEW.employment_revision_id AND er.company_id=NEW.company_id AND e.employee_id=parent.employee_id
  AND ((er.site_kind='OFFICE' AND NEW.project_id IS NULL) OR (er.site_kind='SITE' AND NEW.project_id IS NOT NULL))
 ) THEN RAISE EXCEPTION 'HR_REQUEST_EMPLOYMENT_SCOPE' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(
  SELECT 1 FROM approval_instances ai JOIN approval_workflows aw ON aw.id=ai.approval_workflow_id
  WHERE ai.id=NEW.approval_instance_id AND ai.company_id=NEW.company_id AND aw.company_id=NEW.company_id
   AND ai.entity_type='HR_WORK_REQUEST_REVISION' AND aw.entity_type=ai.entity_type
   AND ai.entity_id=NEW.id AND ai.approval_state='SUBMITTED'
 ) THEN RAISE EXCEPTION 'HR_REQUEST_APPROVAL_BINDING' USING ERRCODE='23514'; END IF;
 IF parent.current_version=0 THEN
  IF NEW.operation<>'REQUEST' OR NEW.resubmitted_from_revision_id IS NOT NULL THEN RAISE EXCEPTION 'HR_REQUEST_OPERATION' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT ai.approval_state,r.id,r.operation INTO prior_state,prior_id,prior_operation
  FROM hr_work_request_revisions r JOIN approval_instances ai ON ai.id=r.approval_instance_id
  WHERE r.request_id=parent.id AND r.version=parent.current_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'HR_REQUEST_OPERATION' USING ERRCODE='23514'; END IF;
  SELECT r.operation INTO effective_operation FROM hr_work_request_revisions r
  JOIN approval_instances ai ON ai.id=r.approval_instance_id
  WHERE r.request_id=parent.id AND ai.approval_state='APPROVED'
  ORDER BY r.version DESC LIMIT 1;
  IF (prior_state='RETURNED' AND (NEW.resubmitted_from_revision_id IS DISTINCT FROM prior_id OR NEW.operation<>prior_operation))
   OR (prior_state<>'RETURNED' AND (NEW.resubmitted_from_revision_id IS NOT NULL OR NEW.operation='REQUEST' OR prior_state NOT IN ('APPROVED','REJECTED','CANCELLED')))
   OR effective_operation='CANCELLATION'
   OR (NEW.operation='CANCELLATION' AND effective_operation IS NULL)
  THEN RAISE EXCEPTION 'HR_REQUEST_OPERATION' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $hr03$;
CREATE FUNCTION hr_request_approval_action_guard() RETURNS trigger LANGUAGE plpgsql AS $hr03$
DECLARE ai approval_instances%ROWTYPE; maker uuid;
BEGIN
 IF TG_OP IN ('UPDATE','DELETE') AND EXISTS(SELECT 1 FROM approval_instances WHERE id=OLD.approval_instance_id AND entity_type='HR_WORK_REQUEST_REVISION')
 THEN RAISE EXCEPTION 'HR_REQUEST_APPROVAL_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 SELECT * INTO ai FROM approval_instances WHERE id=NEW.approval_instance_id;
 IF ai.entity_type IS DISTINCT FROM 'HR_WORK_REQUEST_REVISION' THEN RETURN NEW; END IF;
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'HR_REQUEST_APPROVAL_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 SELECT * INTO ai FROM approval_instances WHERE id=NEW.approval_instance_id FOR UPDATE;
 SELECT r.maker_user_id INTO maker FROM hr_work_request_revisions r JOIN hr_work_requests p ON p.id=r.request_id
 WHERE r.id=ai.entity_id AND r.company_id=ai.company_id AND r.approval_instance_id=ai.id AND p.current_version=r.version;
 IF maker IS NULL OR ai.approval_state<>'SUBMITTED' OR maker=NEW.action_by_user_id
 OR NEW.action NOT IN ('APPROVE','REJECT','RETURN')
 OR (NEW.action IN ('REJECT','RETURN') AND (NEW.comment IS NULL OR length(btrim(NEW.comment))=0 OR length(NEW.comment)>1000))
 OR NOT EXISTS(SELECT 1 FROM approval_steps s JOIN approval_step_roles sr ON sr.approval_step_id=s.id
 JOIN roles ro ON ro.id=sr.role_id AND ro.company_id=ai.company_id AND ro.is_active
 JOIN user_roles ur ON ur.role_id=ro.id AND ur.company_id=ai.company_id
 JOIN users u ON u.id=ur.user_id AND u.company_id=ai.company_id AND u.is_active
 WHERE s.id=NEW.approval_step_id AND s.approval_workflow_id=ai.approval_workflow_id AND s.step_no=ai.current_step_no AND u.id=NEW.action_by_user_id)
 OR EXISTS(SELECT 1 FROM approval_actions WHERE approval_instance_id=ai.id AND action_by_user_id=NEW.action_by_user_id)
 THEN RAISE EXCEPTION 'HR_REQUEST_APPROVAL_ACTION_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $hr03$;
CREATE TRIGGER hr_request_approval_action_guard BEFORE INSERT OR UPDATE OR DELETE ON approval_actions
 FOR EACH ROW EXECUTE FUNCTION hr_request_approval_action_guard();
CREATE FUNCTION hr_request_approval_instance_guard() RETURNS trigger LANGUAGE plpgsql AS $hr03$
DECLARE step_id uuid; required_count integer; next_step integer; action_count integer;
BEGIN
 IF OLD.entity_type<>'HR_WORK_REQUEST_REVISION' THEN
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  IF NEW.entity_type='HR_WORK_REQUEST_REVISION' THEN RAISE EXCEPTION 'HR_REQUEST_APPROVAL_IDENTITY' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'HR_REQUEST_APPROVAL_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.approval_state<>'SUBMITTED' OR (to_jsonb(NEW)-ARRAY['approval_state','current_step_no','completed_at']) IS DISTINCT FROM
 (to_jsonb(OLD)-ARRAY['approval_state','current_step_no','completed_at'])
 THEN RAISE EXCEPTION 'HR_REQUEST_APPROVAL_HISTORY_IMMUTABLE' USING ERRCODE='23514'; END IF;
 SELECT id,required_approvals INTO step_id,required_count FROM approval_steps WHERE approval_workflow_id=OLD.approval_workflow_id AND step_no=OLD.current_step_no;
 SELECT min(step_no) INTO next_step FROM approval_steps WHERE approval_workflow_id=OLD.approval_workflow_id AND step_no>OLD.current_step_no;
 SELECT count(*) INTO action_count FROM approval_actions WHERE approval_instance_id=OLD.id AND approval_step_id=step_id AND action='APPROVE';
 IF step_id IS NULL OR NOT (
 (NEW.approval_state='SUBMITTED' AND next_step IS NOT NULL AND NEW.current_step_no=next_step AND NEW.completed_at IS NULL AND action_count>=required_count)
 OR (NEW.approval_state='APPROVED' AND next_step IS NULL AND NEW.current_step_no=OLD.current_step_no AND NEW.completed_at IS NOT NULL AND action_count>=required_count)
 OR (NEW.approval_state IN ('RETURNED','REJECTED') AND NEW.current_step_no=OLD.current_step_no AND NEW.completed_at IS NOT NULL
 AND EXISTS(SELECT 1 FROM approval_actions WHERE approval_instance_id=OLD.id AND approval_step_id=step_id
 AND action=CASE NEW.approval_state WHEN 'RETURNED' THEN 'RETURN' ELSE 'REJECT' END))
 ) THEN RAISE EXCEPTION 'HR_REQUEST_APPROVAL_TRANSITION_INVALID' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $hr03$;
CREATE TRIGGER hr_request_approval_instance_guard BEFORE UPDATE OR DELETE ON approval_instances
 FOR EACH ROW EXECUTE FUNCTION hr_request_approval_instance_guard();
