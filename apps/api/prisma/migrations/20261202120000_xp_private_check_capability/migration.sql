-- Dormant isolated CHECK capability verifier. No runtime grants, keys, route
-- admission, stage-hold relaxation or modification to existing migrations.
BEGIN;
CREATE SCHEMA xp_check_private;
REVOKE ALL ON SCHEMA xp_check_private FROM PUBLIC;
-- Bundled PostgreSQL extension; preserve an existing installation's schema.
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA xp_check_private;

CREATE TABLE xp_check_private.signing_keys (
 key_id uuid PRIMARY KEY,
 target_id uuid NOT NULL,
 writer_role name NOT NULL,
 key_bytes bytea NOT NULL CHECK(octet_length(key_bytes)=32),
 active boolean NOT NULL DEFAULT false
);
REVOKE ALL ON TABLE xp_check_private.signing_keys FROM PUBLIC;

-- Internal verifier only. Never grant to the ordinary runtime or signer login.
-- Keys are provisioned outside migrations and must be rotated on target restore.
CREATE FUNCTION xp_check_private.assert_mac(kid uuid, wire text, signature text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE secret bytea; actual bytea; supplied bytea; mismatch integer:=0;
 ext_schema name; ext_oid oid; hmac_oid oid; i integer;
BEGIN
 IF kid IS NULL OR wire IS NULL OR signature IS NULL OR length(signature)<>64
    OR signature COLLATE "C" !~ '^[0-9a-f]{64}$' THEN
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP_CHECK_CAPABILITY_DENIED';
 END IF;
 SELECT key_bytes INTO secret FROM xp_check_private.signing_keys
 WHERE key_id=kid AND active AND writer_role=session_user FOR SHARE NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP_CHECK_CAPABILITY_DENIED'; END IF;
 SELECT n.nspname,e.oid INTO ext_schema,ext_oid FROM pg_extension e
 JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pgcrypto';
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP_CHECK_CAPABILITY_DENIED'; END IF;
 hmac_oid:=to_regprocedure(format('%I.hmac(bytea,bytea,text)',ext_schema));
 IF hmac_oid IS NULL OR NOT EXISTS(SELECT 1 FROM pg_depend d
  WHERE d.classid='pg_proc'::regclass AND d.objid=hmac_oid
    AND d.refclassid='pg_extension'::regclass AND d.refobjid=ext_oid AND d.deptype='e') THEN
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP_CHECK_CAPABILITY_DENIED';
 END IF;
 EXECUTE format('SELECT %I.hmac($1,$2,''sha256'')',ext_schema)
  INTO actual USING convert_to(wire,'UTF8'),secret;
 supplied:=decode(signature,'hex');
 IF actual IS NULL OR octet_length(actual)<>32 THEN
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP_CHECK_CAPABILITY_DENIED';
 END IF;
 FOR i IN 0..31 LOOP
  mismatch:=mismatch | (get_byte(actual,i) # get_byte(supplied,i));
 END LOOP;
 IF mismatch<>0 THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP_CHECK_CAPABILITY_DENIED'; END IF;
END;
$xp$;
REVOKE ALL ON FUNCTION xp_check_private.assert_mac(uuid,text,text) FROM PUBLIC;

-- Only the isolated CHECK executor will eventually receive access to this
-- entry. It must own the transaction from the first Company-fence statement
-- and independently verify session, scope and real evidence bytes. This
-- function derives the MAC claims from the current DB transaction and CHECK
-- row, then delegates to the existing stronger relational provenance guard.
CREATE FUNCTION xp_check_private.record_signed(
 cid uuid, uid uuid, sid uuid, check_key uuid, revision_key uuid,
 roles text[], permissions text[], projects uuid[],
 kid uuid, issued bigint, expires bigint, signature text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $xp$
DECLARE target uuid; epoch_value bigint; checked public.xp_root_checks%ROWTYPE; wire text; now_s bigint;
BEGIN
 IF current_setting('transaction_isolation')<>'serializable' OR
    cid IS NULL OR uid IS NULL OR sid IS NULL OR check_key IS NULL OR revision_key IS NULL OR kid IS NULL
    OR roles IS NULL OR permissions IS NULL OR projects IS NULL
    OR cardinality(roles)<1 OR cardinality(permissions)<1 OR cardinality(projects)<2
    OR array_position(roles,NULL) IS NOT NULL OR array_position(permissions,NULL) IS NOT NULL OR array_position(projects,NULL) IS NOT NULL
    OR roles IS DISTINCT FROM ARRAY(SELECT DISTINCT v COLLATE "C" FROM unnest(roles) v ORDER BY 1)
    OR permissions IS DISTINCT FROM ARRAY(SELECT DISTINCT v COLLATE "C" FROM unnest(permissions) v ORDER BY 1)
    OR projects IS DISTINCT FROM ARRAY(SELECT DISTINCT v FROM unnest(projects) v ORDER BY 1)
    OR EXISTS(SELECT 1 FROM unnest(roles) v WHERE v COLLATE "C" !~ '^[A-Z][A-Z0-9_]{0,79}$')
    OR EXISTS(SELECT 1 FROM unnest(permissions) v WHERE v COLLATE "C" !~ '^[a-z][a-z0-9_.]{0,119}$')
    OR issued IS NULL OR expires IS NULL OR issued<0 OR expires<=issued OR expires-issued>60
 THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP_CHECK_CAPABILITY_DENIED'; END IF;
 SELECT epoch INTO epoch_value FROM public.xp_company_authority_epoch WHERE company_id=cid FOR SHARE NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP_CHECK_CAPABILITY_DENIED'; END IF;
 SELECT * INTO checked FROM public.xp_root_checks c WHERE c.id=check_key AND c.company_id=cid
  AND c.checker_user_id=uid AND c.revision_id=revision_key AND c.xmin=pg_current_xact_id()::xid;
 IF NOT FOUND OR checked.root_version<2
    OR checked.facts_digest COLLATE "C" !~ '^[0-9a-f]{64}$'
    OR checked.evidence_digest COLLATE "C" !~ '^[0-9a-f]{64}$'
    OR checked.operation_digest COLLATE "C" !~ '^[0-9a-f]{64}$'
 THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP_CHECK_CAPABILITY_DENIED'; END IF;
 SELECT target_id INTO target FROM xp_check_private.signing_keys
 WHERE key_id=kid AND active AND writer_role=session_user FOR SHARE NOWAIT;
 IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP_CHECK_CAPABILITY_DENIED'; END IF;
 now_s:=floor(extract(epoch FROM clock_timestamp()))::bigint;
 IF now_s<issued OR now_s>=expires THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='XP_CHECK_CAPABILITY_DENIED'; END IF;
 wire:=array_to_string(ARRAY['XP_CHECK_CAPABILITY_V1',target::text,kid::text,pg_current_xact_id()::text,
  epoch_value::text,cid::text,uid::text,sid::text,checked.root_id::text,revision_key::text,check_key::text,
  checked.request_key::text,checked.root_version::text,checked.facts_digest,checked.evidence_digest,
  checked.operation_digest,array_to_string(roles,','),array_to_string(permissions,','),
  array_to_string(projects,','),issued::text,expires::text],chr(10));
 PERFORM xp_check_private.assert_mac(kid,wire,signature);
 -- Existing relational guard repeats fresh session, Project and authority
 -- provenance and inserts the unique origin; no duplicate proof is possible.
 PERFORM public.xp_check_origin_record(cid,uid,sid,check_key,revision_key,roles,permissions,projects);
END;
$xp$;
REVOKE ALL ON FUNCTION xp_check_private.record_signed(uuid,uuid,uuid,uuid,uuid,text[],text[],uuid[],uuid,bigint,bigint,text) FROM PUBLIC;
COMMIT;
