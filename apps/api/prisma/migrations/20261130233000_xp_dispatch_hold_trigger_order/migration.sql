-- Keep the dormant barrier first; preserve the scope guard for eventual admission.
BEGIN;
ALTER TRIGGER xp_po_dispatch_scope_guard ON public.xp_po_dispatch_events
 RENAME TO xp_root_z_po_dispatch_scope_guard;
COMMIT;
