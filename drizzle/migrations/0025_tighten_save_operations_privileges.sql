-- Auftrag 09, Nachbesserung: zu weit gefasste Standardrechte bereinigen.
-- Keine Datenänderung; RLS, Policy und SECURITY INVOKER bleiben unverändert.

REVOKE ALL ON public.save_operations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.save_operations TO authenticated;
GRANT ALL ON public.save_operations TO service_role;

REVOKE EXECUTE ON FUNCTION public.begin_save_operation(uuid, uuid, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.save_service_capture(uuid, uuid, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.save_execution_entries(uuid, uuid, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.write_job_positions(uuid, text, jsonb, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.save_cost_estimate(uuid, uuid, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.save_proposal_decisions(uuid, uuid, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.save_supplier_invoice_extraction(uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.apply_supplier_invoice_match(uuid, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.save_supplier_invoice_review(uuid, uuid, jsonb) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.begin_save_operation(uuid, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_service_capture(uuid, uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_execution_entries(uuid, uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.write_job_positions(uuid, text, jsonb, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_cost_estimate(uuid, uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_proposal_decisions(uuid, uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_supplier_invoice_extraction(uuid, uuid, jsonb, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.apply_supplier_invoice_match(uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.save_supplier_invoice_review(uuid, uuid, jsonb) TO authenticated, service_role;