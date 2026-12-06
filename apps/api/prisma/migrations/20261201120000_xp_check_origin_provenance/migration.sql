-- XP-D01: strengthen the private CHECK-origin insertion primitive.
-- No new grant, route admission, historical rewrite or modification to older migrations.
-- This validates relational provenance, not filesystem bytes or the authenticity
-- of a caller sharing the same database login. Keep EXECUTE denied to that login.
BEGIN;
CREATE OR REPLACE FUNCTION public.xp_check_origin_record(
  cid uuid, uid uuid, sid uuid, check_key uuid, revision_key uuid,
  roles text[], permissions text[], projects uuid[]
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE n bigint; employee_key uuid; check_root uuid; expected_projects uuid[];
  required_permissions constant text[] := ARRAY[
    'inventory.receiving.view','inventory.receiving.check',
    'inventory.receipt.view','documents.document.view'];
BEGIN
  IF current_setting('transaction_isolation') <> 'serializable' THEN
    RAISE EXCEPTION USING ERRCODE='25001', MESSAGE='XP check proof requires serializable';
  END IF;
  IF cid IS NULL OR uid IS NULL OR sid IS NULL OR check_key IS NULL OR revision_key IS NULL
     OR roles IS NULL OR permissions IS NULL OR projects IS NULL
     OR cardinality(roles)=0 OR cardinality(permissions)=0 OR cardinality(projects)<2
     OR array_position(roles,NULL) IS NOT NULL OR array_position(permissions,NULL) IS NOT NULL
     OR array_position(projects,NULL) IS NOT NULL
     OR cardinality(roles)<>(SELECT count(DISTINCT v) FROM unnest(roles) v)
     OR cardinality(permissions)<>(SELECT count(DISTINCT v) FROM unnest(permissions) v)
     OR NOT ('PROCUREMENT_OFFICER'=ANY(roles)) OR NOT (required_permissions <@ permissions)
  THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP check origin authority invalid'; END IF;
  BEGIN
    SELECT epoch INTO n FROM public.xp_company_authority_epoch WHERE company_id=cid FOR SHARE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='XP retry from Company authority fence';
  END;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP authority epoch missing';
  END IF;
  SELECT e.id INTO employee_key
    FROM public.user_sessions s JOIN public.users u ON u.id=s.user_id
    JOIN public.companies c ON c.id=u.company_id
    JOIN public.employees e ON e.id=u.employee_id AND e.company_id=u.company_id
    WHERE s.id=sid AND u.id=uid AND u.company_id=cid AND u.is_active
      AND c.is_active AND e.is_active AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp();
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP check origin authority invalid';
  END IF;
  -- The request intersection is retained, not expanded to all current grants.
  -- Every claimed role and permission must independently exist in live authority.
  IF EXISTS (
    SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id=ur.role_id
    WHERE ur.user_id=uid AND (ur.company_id<>cid OR r.company_id<>cid)
  ) OR EXISTS (
    SELECT 1 FROM unnest(roles) AS requested(code)
    WHERE NOT EXISTS (SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id=ur.role_id
      WHERE ur.user_id=uid AND ur.company_id=cid AND r.company_id=cid AND r.is_active
        AND r.role_code=requested.code)
  ) OR EXISTS (
    SELECT 1 FROM unnest(permissions) AS requested(code)
    WHERE NOT EXISTS (SELECT 1 FROM public.user_roles ur JOIN public.roles r ON r.id=ur.role_id
      JOIN public.role_permissions rp ON rp.role_id=r.id JOIN public.permissions p ON p.id=rp.permission_id
      WHERE ur.user_id=uid AND ur.company_id=cid AND r.company_id=cid AND r.is_active
        AND p.permission_code=requested.code)
  ) THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP check origin authority invalid'; END IF;
  -- A fresh canonical CHECK and root transition must exist in this transaction,
  -- not merely a caller-supplied check UUID or a previously committed proof.
  SELECT c.root_id INTO check_root FROM public.xp_root_checks c
    JOIN public.xp_delivery_roots r ON r.id=c.root_id
    JOIN public.purchase_orders o ON o.id=c.revision_id
    JOIN public.approval_instances a ON a.id=o.approval_instance_id
    WHERE c.id=check_key AND c.company_id=cid AND c.checker_user_id=uid
      AND c.revision_id=revision_key AND c.xmin=pg_current_xact_id()::xid
      AND r.company_id=cid AND r.purchase_order_id=revision_key
      AND r.version=c.root_version AND r.status='CHECKED'
      AND r.created_by_user_id<>uid AND r.xmin=pg_current_xact_id()::xid
      AND o.company_id=cid AND o.scope_kind='CONSOLIDATED' AND o.project_id IS NULL
      AND o.cancelled_at IS NULL AND a.company_id=cid AND a.entity_type='PURCHASE_ORDER'
      AND a.entity_id=o.id AND a.approval_state='APPROVED'
      AND NOT EXISTS(SELECT 1 FROM public.purchase_orders later
        JOIN public.approval_instances la ON la.id=later.approval_instance_id
        WHERE later.company_id=cid AND later.po_number=o.po_number
          AND later.revision_no>o.revision_no AND la.approval_state='APPROVED');
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP check origin fresh proof required';
  END IF;
  SELECT ARRAY(SELECT DISTINCT l.allocation_project_id FROM public.purchase_order_lines l
    WHERE l.purchase_order_id=revision_key ORDER BY l.allocation_project_id) INTO expected_projects;
  IF cardinality(expected_projects)<2 OR projects IS DISTINCT FROM expected_projects
     OR EXISTS(SELECT 1 FROM public.purchase_order_lines l WHERE l.purchase_order_id=revision_key
       AND (l.allocation_company_id IS DISTINCT FROM cid OR l.allocation_project_id IS NULL))
     OR EXISTS(SELECT 1 FROM unnest(expected_projects) AS requested(id)
       WHERE NOT EXISTS(SELECT 1 FROM public.projects p WHERE p.id=requested.id AND p.company_id=cid AND p.is_active
         AND ('projects.access_all'=ANY(permissions) OR EXISTS(
           SELECT 1 FROM public.project_members pm WHERE pm.project_id=p.id
             AND pm.employee_id=employee_key AND pm.is_active))))
  THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP check origin scope invalid'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.receiving_deliveries d WHERE d.xp_root_id=check_root AND d.status<>'VOID')
     OR EXISTS(SELECT 1 FROM public.receiving_deliveries d WHERE d.xp_root_id=check_root AND d.status<>'VOID'
       AND (d.company_id<>cid OR d.purchase_order_id IS DISTINCT FROM revision_key
         OR NOT (d.project_id=ANY(expected_projects)) OR d.created_by_user_id=uid
         OR d.checked_by_user_id IS DISTINCT FROM uid OR d.status<>'CHECKED'
         OR d.xmin<>pg_current_xact_id()::xid))
  THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP check origin child proof invalid'; END IF;
  INSERT INTO public.xp_receiving_check_origins(
    check_id,revision_id,company_id,checker_user_id,origin_session_id,
    role_codes,permission_codes,project_ids,authority_epoch
  ) VALUES (check_key,revision_key,cid,uid,sid,roles,permissions,projects,n);
END;
$xp$;
REVOKE ALL ON FUNCTION public.xp_check_origin_record(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[]) FROM PUBLIC;
COMMIT;
