-- Credential-bound, bounded read access to the immutable rule review queue.
-- No new permission, role/table grant, mapping, or financial activation.
BEGIN;
CREATE INDEX gl_operational_rule_review_queue
 ON gl_operational_private.rule_proposals(company_id,project_id,id);

CREATE FUNCTION gl_operational_private.list_rule_reviews(
 cid uuid,pid uuid,uid uuid,sid uuid,bearer text,csrf text,
 review_state text,after_id uuid,page_size integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $gl$
DECLARE result jsonb;
BEGIN
 PERFORM gl_operational_private.assert_actor(cid,pid,uid,sid,bearer,csrf,ARRAY['accounting.operational.rule.review']);
 IF review_state IS NULL OR review_state NOT IN ('PREPARED','APPROVED')
 OR page_size IS NULL OR page_size NOT BETWEEN 1 AND 50
 THEN PERFORM gl_operational_private.hold(); END IF;
 -- The cursor is only a sort boundary, never an authority or a lookup.
 -- Return the extra row only as a continuation signal, not as data.
 WITH candidates AS (
  SELECT r.* FROM gl_operational_private.rule_proposals r
  WHERE r.company_id=cid AND r.project_id=pid
    AND (r.approved_by IS NULL)=(review_state='PREPARED')
    AND (after_id IS NULL OR r.id>after_id)
  ORDER BY r.id LIMIT page_size+1
 ), page AS (
  SELECT * FROM candidates ORDER BY id LIMIT page_size
 )
 SELECT jsonb_build_object('rows',coalesce(jsonb_agg(jsonb_build_object(
  'revisionId',p.id,'proposalPin',p.proposal_pin,'companyId',p.company_id,'projectId',p.project_id,
  'direction',p.direction,'ruleCode',p.rule_code,'version',p.version,
  'effectiveFrom',to_char(p.effective_from,'YYYY-MM-DD'),'effectiveThrough',to_char(p.effective_through,'YYYY-MM-DD'),
  'debitAccountId',p.debit_account_id,'creditAccountId',p.credit_account_id,
  'preparedByUserId',p.prepared_by,'state',review_state) ORDER BY p.id),'[]'::jsonb),
  'nextCursor',CASE WHEN (SELECT count(*) FROM candidates)>page_size THEN (array_agg(p.id ORDER BY p.id DESC))[1] ELSE NULL END)
 INTO result FROM page p;
 RETURN result;
END $gl$;
REVOKE ALL ON FUNCTION gl_operational_private.list_rule_reviews(uuid,uuid,uuid,uuid,text,text,text,uuid,integer) FROM PUBLIC;
COMMIT;
