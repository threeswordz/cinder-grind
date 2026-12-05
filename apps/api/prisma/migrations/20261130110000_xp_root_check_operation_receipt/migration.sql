-- Forward-only immutable CHECK receipt on already held root-check table.
-- No historical backfill, permission grant or stage activation.
BEGIN;
DO $xp$ BEGIN
 IF EXISTS(SELECT 1 FROM public.xp_root_checks) THEN
  RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='XP_ROOT_CHECK_OPERATION_RECONCILIATION_REQUIRED';
 END IF;
END $xp$;
ALTER TABLE public.xp_root_checks
 ADD COLUMN request_key uuid NOT NULL,
 ADD COLUMN operation_digest varchar(64) NOT NULL,
 ADD CONSTRAINT xp_root_check_operation_key UNIQUE(company_id,checker_user_id,request_key),
 ADD CONSTRAINT xp_root_check_operation_digest_ck CHECK(operation_digest ~ '^[0-9a-f]{64}$');
COMMIT;
