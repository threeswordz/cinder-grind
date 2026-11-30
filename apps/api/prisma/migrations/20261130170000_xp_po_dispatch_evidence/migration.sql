-- Separate dormant consolidated PUR07 text evidence. Legacy history untouched.
BEGIN;
CREATE TABLE public.xp_po_dispatch_events(
 id uuid PRIMARY KEY, company_id uuid NOT NULL, purchase_order_id uuid NOT NULL,
 project_ids uuid[] NOT NULL, kind varchar(30) NOT NULL, channel varchar(20) NOT NULL,
 recipient varchar(320) NOT NULL, evidence_reference varchar(1200) NOT NULL,
 pdf_file_name varchar(255), acknowledges_event_id uuid, actor_user_id uuid NOT NULL,
 origin_session_id uuid NOT NULL, request_key uuid NOT NULL, body_digest varchar(64) NOT NULL,
 recorded_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT xp_dispatch_order_event_key UNIQUE(company_id,purchase_order_id,id),
 CONSTRAINT xp_dispatch_request_key UNIQUE(company_id,actor_user_id,request_key),
 CONSTRAINT xp_dispatch_order_fk FOREIGN KEY(company_id,purchase_order_id) REFERENCES public.purchase_orders(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT xp_dispatch_actor_fk FOREIGN KEY(company_id,actor_user_id) REFERENCES public.users(company_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT xp_dispatch_ack_fk FOREIGN KEY(company_id,purchase_order_id,acknowledges_event_id)
 REFERENCES public.xp_po_dispatch_events(company_id,purchase_order_id,id) ON DELETE RESTRICT ON UPDATE RESTRICT,
 CONSTRAINT xp_dispatch_shape_ck CHECK(cardinality(project_ids)>=2 AND array_position(project_ids,NULL) IS NULL
 AND channel IN ('EMAIL','LINE') AND length(btrim(recipient))>=3 AND length(btrim(evidence_reference))>=3
 AND body_digest ~ '^[0-9a-f]{64}$' AND (
 (kind='DISPATCH' AND acknowledges_event_id IS NULL AND pdf_file_name IS NOT NULL) OR
 (kind='ACKNOWLEDGMENT' AND acknowledges_event_id IS NOT NULL AND acknowledges_event_id<>id AND pdf_file_name IS NULL)))
);
CREATE INDEX xp_dispatch_order_time_idx ON public.xp_po_dispatch_events(company_id,purchase_order_id,recorded_at);
REVOKE ALL ON TABLE public.xp_po_dispatch_events FROM PUBLIC;
CREATE TRIGGER xp_root_stage_hold BEFORE INSERT OR UPDATE OR DELETE ON public.xp_po_dispatch_events FOR EACH ROW EXECUTE FUNCTION public.xp_root_stage_hold();
CREATE TRIGGER xp_root_stage_no_truncate BEFORE TRUNCATE ON public.xp_po_dispatch_events FOR EACH STATEMENT EXECUTE FUNCTION public.xp_root_stage_hold();
CREATE TRIGGER xp_root_proof_immutable BEFORE UPDATE OR DELETE ON public.xp_po_dispatch_events FOR EACH ROW EXECUTE FUNCTION public.xp_root_proof_immutable();
CREATE TRIGGER xp_root_proof_no_truncate BEFORE TRUNCATE ON public.xp_po_dispatch_events FOR EACH STATEMENT EXECUTE FUNCTION public.xp_root_proof_immutable();
COMMIT;
