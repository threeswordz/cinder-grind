-- XP-D01 operation receipt foundation. Preserve NOT NULL PO header and
-- allocation/root stage holds. No grants, historical rows or activation.
BEGIN;
CREATE TABLE public.xp_po_operations (
  company_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  request_key uuid NOT NULL,
  origin_session_id uuid NOT NULL,
  action varchar(30) NOT NULL,
  body_digest varchar(64) NOT NULL,
  purchase_order_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT xp_po_operation_pk PRIMARY KEY(company_id,actor_user_id,request_key),
  CONSTRAINT xp_po_operation_order_action_key UNIQUE(company_id,purchase_order_id,action),
  CONSTRAINT xp_po_operation_actor_fk FOREIGN KEY(company_id,actor_user_id)
    REFERENCES public.users(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_po_operation_order_fk FOREIGN KEY(company_id,purchase_order_id)
    REFERENCES public.purchase_orders(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT xp_po_operation_shape_ck CHECK(action='CREATE_DRAFT' AND body_digest ~ '^[0-9a-f]{64}$')
);
REVOKE ALL ON TABLE public.xp_po_operations FROM PUBLIC;
CREATE TRIGGER xp_root_stage_hold BEFORE INSERT OR UPDATE OR DELETE ON public.xp_po_operations
FOR EACH ROW EXECUTE FUNCTION public.xp_root_stage_hold();
CREATE TRIGGER xp_root_stage_no_truncate BEFORE TRUNCATE ON public.xp_po_operations
FOR EACH STATEMENT EXECUTE FUNCTION public.xp_root_stage_hold();
CREATE TRIGGER xp_root_proof_immutable BEFORE UPDATE OR DELETE ON public.xp_po_operations
FOR EACH ROW EXECUTE FUNCTION public.xp_root_proof_immutable();
CREATE TRIGGER xp_root_proof_no_truncate BEFORE TRUNCATE ON public.xp_po_operations
FOR EACH STATEMENT EXECUTE FUNCTION public.xp_root_proof_immutable();
COMMIT;
