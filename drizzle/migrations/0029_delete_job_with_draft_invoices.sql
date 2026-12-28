-- Aufträge mit ausschliesslich nicht freigegebenen Rechnungen lassen sich wieder löschen.
-- Die Entwurfsrechnungen werden erst nach dem Auftrag über den Fremdschlüssel entfernt,
-- damit touch_job die zu löschende Auftragszeile nicht mehr verändert.
-- Aufträge mit freigegebener Rechnung bleiben gesperrt; freigegebene Rechnungen bleiben unlöschbar.

CREATE OR REPLACE FUNCTION public.protect_job_invoices()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.customer_invoices
    WHERE job_id = OLD.id AND released_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Auftrag mit freigegebener Rechnung kann nicht gelöscht werden';
  END IF;
  RETURN OLD;
END;
$$;

ALTER TABLE public.customer_invoices DROP CONSTRAINT IF EXISTS customer_invoices_job_id_fkey;
ALTER TABLE public.customer_invoices
  ADD CONSTRAINT customer_invoices_job_id_fkey
  FOREIGN KEY (job_id) REFERENCES public.jobs(id) ON DELETE CASCADE;