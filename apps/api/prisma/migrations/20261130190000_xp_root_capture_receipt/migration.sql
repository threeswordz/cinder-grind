-- Held physical capture receipt. No historical inference or root activation.
BEGIN;
ALTER TABLE public.xp_delivery_roots ADD COLUMN capture_request_key uuid NOT NULL,
 ADD COLUMN capture_session_id uuid NOT NULL;
ALTER TABLE public.xp_delivery_roots ADD CONSTRAINT xp_root_capture_request_key
 UNIQUE(company_id,created_by_user_id,capture_request_key);
COMMIT;
