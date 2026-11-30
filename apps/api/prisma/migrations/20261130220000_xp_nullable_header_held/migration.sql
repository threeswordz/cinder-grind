-- Represent nullable header in ORM and database without admitting consolidated writes.
-- The validated equivalent CHECK preserves the existing physical barrier.
BEGIN;
ALTER TABLE public.purchase_orders ADD CONSTRAINT xp_po_header_stage_hold CHECK(project_id IS NOT NULL);
ALTER TABLE public.purchase_orders ALTER COLUMN project_id DROP NOT NULL;
COMMIT;
