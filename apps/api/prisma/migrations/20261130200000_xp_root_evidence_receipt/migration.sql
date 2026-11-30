-- New-upload receipt identity on dormant root evidence; no backfill or grants.
BEGIN;
ALTER TABLE public.xp_delivery_root_evidence ADD COLUMN request_key uuid NOT NULL,
 ADD COLUMN origin_session_id uuid NOT NULL, ADD COLUMN operation_digest varchar(64) NOT NULL,
 ADD CONSTRAINT xp_root_evidence_request_key UNIQUE(company_id,recorded_by_user_id,request_key),
 ADD CONSTRAINT xp_root_evidence_operation_digest_ck CHECK(operation_digest ~ '^[0-9a-f]{64}$');
COMMIT;
