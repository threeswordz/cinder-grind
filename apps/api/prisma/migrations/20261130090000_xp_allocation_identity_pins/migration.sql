-- XP-D01 canonical allocation identity. No legacy allocation is fabricated.
-- Consolidated creation remains held while header project_id is NOT NULL.
BEGIN;
ALTER TABLE public.purchase_order_lines
  ADD COLUMN allocation_company_id uuid,
  ADD COLUMN allocation_project_id uuid;
ALTER TABLE public.purchase_order_lines
  ADD CONSTRAINT xp_allocation_pair_ck CHECK ((allocation_company_id IS NULL)=(allocation_project_id IS NULL)),
  ADD CONSTRAINT xp_allocation_project_fk FOREIGN KEY(allocation_company_id,allocation_project_id)
    REFERENCES public.projects(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT xp_allocation_order_fk FOREIGN KEY(allocation_company_id,purchase_order_id)
    REFERENCES public.purchase_orders(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD CONSTRAINT xp_allocation_stage_hold CHECK (allocation_company_id IS NULL AND allocation_project_id IS NULL);
CREATE INDEX xp_allocation_project_idx
  ON public.purchase_order_lines(allocation_company_id,allocation_project_id,purchase_order_id);
-- A separately reviewed forward migration must replace this hold with the
-- scope/source/immutability/completeness guards when all consumers support
-- a nullable header Project; no existing rows or legacy source IDs changed.
COMMIT;
