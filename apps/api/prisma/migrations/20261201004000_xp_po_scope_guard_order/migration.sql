-- Reject a scope-kind change before any validation of the proposed PO scope.
BEGIN;
ALTER TRIGGER xp_po_scope_kind_immutable ON public.purchase_orders
 RENAME TO a_xp_po_scope_kind_immutable;
COMMIT;
