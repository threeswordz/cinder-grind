-- Forward-only extension of the dormant immutable operation receipt.
-- Existing PO header and allocation/root holds remain unchanged.
BEGIN;
ALTER TABLE public.xp_po_operations DROP CONSTRAINT xp_po_operation_shape_ck;
ALTER TABLE public.xp_po_operations ADD CONSTRAINT xp_po_operation_shape_ck
 CHECK(action IN ('CREATE_DRAFT','CREATE_REVISION','SUBMIT') AND body_digest ~ '^[0-9a-f]{64}$');
COMMIT;
