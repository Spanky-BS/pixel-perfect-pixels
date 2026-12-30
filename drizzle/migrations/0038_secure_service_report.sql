-- Auftrag 20: Unterschrift an den Leistungsstand binden und ausgegebene Rapport-Originale sichern.
-- Historische Rapporte ohne Original erhalten kein nachträgliches Original.
-- Bestehende Beträge, Rapportnummern, Unterschriftspfade und Geschäftsdaten bleiben unverändert.

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS signature_content_hash text,
  ADD COLUMN IF NOT EXISTS report_pdf_path text,
  ADD COLUMN IF NOT EXISTS report_content_hash text,
  ADD COLUMN IF NOT EXISTS report_issued_at timestamptz;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('report-pdfs', 'report-pdfs', false, 15728640, ARRAY['application/pdf'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 15728640, allowed_mime_types = ARRAY['application/pdf'];

DROP POLICY IF EXISTS "own report pdf read" ON storage.objects;
DROP POLICY IF EXISTS "own report pdf insert" ON storage.objects;
CREATE POLICY "own report pdf read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'report-pdfs' AND (storage.foldername(name))[1] = auth.uid()::text);
CREATE POLICY "own report pdf insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'report-pdfs' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE OR REPLACE FUNCTION public.report_pdf_ready(p_user_id uuid, p_job_id uuid, path text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, storage
AS $$
  SELECT COALESCE(path, '') <> ''
    AND path ~ ('^' || p_user_id::text || '/' || p_job_id::text || '/[^/]+\.pdf$')
    AND EXISTS (
      SELECT 1 FROM storage.objects o
      WHERE o.bucket_id = 'report-pdfs' AND o.name = path
    );
$$;

CREATE OR REPLACE FUNCTION public.protect_service_report_original()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.report_number IS NOT NULL AND NEW.report_number IS DISTINCT FROM OLD.report_number THEN
    RAISE EXCEPTION 'Rapportnummer kann nicht verändert werden';
  END IF;
  IF OLD.report_pdf_path IS NOT NULL AND NEW.report_pdf_path IS NULL THEN
    RAISE EXCEPTION 'Gesichertes Rapport-Original kann nicht gelöscht werden';
  END IF;
  IF OLD.report_pdf_path IS NOT NULL
    AND NEW.report_pdf_path IS DISTINCT FROM OLD.report_pdf_path
    AND NEW.report_content_hash IS NOT DISTINCT FROM OLD.report_content_hash THEN
    RAISE EXCEPTION 'Gesichertes Rapport-Original kann nicht überschrieben werden';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_service_report_original ON public.jobs;
CREATE TRIGGER protect_service_report_original
  BEFORE UPDATE ON public.jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_service_report_original();

CREATE OR REPLACE FUNCTION public.issue_service_report_original(p_job_id uuid, p_pdf_path text, p_content_hash text)
RETURNS public.jobs
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  j public.jobs%ROWTYPE;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Nicht angemeldet';
  END IF;
  IF COALESCE(p_content_hash, '') = '' THEN
    RAISE EXCEPTION 'Rapportstand fehlt';
  END IF;

  SELECT * INTO j FROM public.jobs WHERE id = p_job_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auftrag nicht gefunden';
  END IF;
  IF j.job_type IS DISTINCT FROM 'service' THEN
    RAISE EXCEPTION 'Nur für Regie / Service';
  END IF;
  IF j.report_number IS NULL THEN
    RAISE EXCEPTION 'Rapportnummer fehlt';
  END IF;
  IF NOT public.report_pdf_ready(uid, p_job_id, p_pdf_path) THEN
    RAISE EXCEPTION 'Original-PDF fehlt';
  END IF;

  -- Unveränderter Stand: dasselbe Original behalten, auch wenn parallel ein zweiter Upload ankam.
  IF j.report_pdf_path IS NOT NULL AND j.report_content_hash IS NOT DISTINCT FROM p_content_hash THEN
    RETURN j;
  END IF;

  UPDATE public.jobs
  SET report_pdf_path = p_pdf_path,
      report_content_hash = p_content_hash,
      report_issued_at = now()
  WHERE id = p_job_id AND user_id = uid
  RETURNING * INTO j;

  RETURN j;
END;
$$;

GRANT EXECUTE ON FUNCTION public.issue_service_report_original(uuid, text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.issue_service_report_original(uuid, text, text) FROM public;

CREATE OR REPLACE FUNCTION public.clear_service_signature_on_content_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  jid uuid;
BEGIN
  jid := COALESCE(NEW.job_id, OLD.job_id);
  UPDATE public.jobs
  SET signature_path = NULL,
      signature_content_hash = NULL
  WHERE id = jid
    AND signature_path IS NOT NULL;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION public.clear_service_signature_on_labour_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  old_travel boolean := TG_OP <> 'INSERT' AND COALESCE(OLD.description, '') ~* 'fahrt|anfahr|reise';
  new_travel boolean := TG_OP <> 'DELETE' AND COALESCE(NEW.description, '') ~* 'fahrt|anfahr|reise';
BEGIN
  -- Anfahrt gehört nicht zum unterschriebenen Leistungsstand.
  IF (TG_OP = 'INSERT' AND new_travel)
    OR (TG_OP = 'DELETE' AND old_travel)
    OR (TG_OP = 'UPDATE' AND old_travel AND new_travel) THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  UPDATE public.jobs
  SET signature_path = NULL,
      signature_content_hash = NULL
  WHERE id = COALESCE(NEW.job_id, OLD.job_id)
    AND signature_path IS NOT NULL;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS clear_signature_on_labour ON public.service_labour_entries;
CREATE TRIGGER clear_signature_on_labour
  AFTER INSERT OR UPDATE OR DELETE ON public.service_labour_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.clear_service_signature_on_labour_change();

DROP TRIGGER IF EXISTS clear_signature_on_material ON public.service_material_entries;
CREATE TRIGGER clear_signature_on_material
  AFTER INSERT OR UPDATE OR DELETE ON public.service_material_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.clear_service_signature_on_content_change();

DROP TRIGGER IF EXISTS clear_signature_on_extras ON public.service_additional_costs;
CREATE TRIGGER clear_signature_on_extras
  AFTER INSERT OR UPDATE OR DELETE ON public.service_additional_costs
  FOR EACH ROW
  EXECUTE FUNCTION public.clear_service_signature_on_content_change();

CREATE OR REPLACE FUNCTION public.clear_service_signature_on_job_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.signature_path IS NOT DISTINCT FROM OLD.signature_path
    AND NEW.signature_content_hash IS NOT DISTINCT FROM OLD.signature_content_hash
    AND (
      NEW.problem_description IS DISTINCT FROM OLD.problem_description
      OR NEW.customer_request IS DISTINCT FROM OLD.customer_request
      OR NEW.completion_notes IS DISTINCT FROM OLD.completion_notes
      OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
      OR NEW.street IS DISTINCT FROM OLD.street
      OR NEW.zip IS DISTINCT FROM OLD.zip
      OR NEW.city IS DISTINCT FROM OLD.city
      OR NEW.title IS DISTINCT FROM OLD.title
    ) THEN
    NEW.signature_path := NULL;
    NEW.signature_content_hash := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS clear_signature_on_job_change ON public.jobs;
CREATE TRIGGER clear_signature_on_job_change
  BEFORE UPDATE ON public.jobs
  FOR EACH ROW
  EXECUTE FUNCTION public.clear_service_signature_on_job_change();

-- Neue Rapportnummern merken den Ausgabebeginn. Historische Nummern bleiben ohne report_issued_at.
CREATE OR REPLACE FUNCTION public.assign_service_report_number(p_job_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  uid uuid := auth.uid();
  j public.jobs%ROWTYPE;
  y integer;
  mo integer;
  seq integer;
  num text;
  created timestamptz := now();
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Nicht angemeldet';
  END IF;

  SELECT * INTO j FROM public.jobs WHERE id = p_job_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auftrag nicht gefunden';
  END IF;
  IF j.job_type IS DISTINCT FROM 'service' THEN
    RAISE EXCEPTION 'Nur für Regie / Service';
  END IF;
  IF j.report_number IS NOT NULL THEN
    RETURN j.report_number;
  END IF;

  y := EXTRACT(YEAR FROM created)::integer;
  mo := EXTRACT(MONTH FROM created)::integer;

  INSERT INTO public.service_report_counters (user_id, year, month, last_seq)
  VALUES (uid, y, mo, 0)
  ON CONFLICT (user_id, year, month) DO NOTHING;

  UPDATE public.service_report_counters
  SET last_seq = last_seq + 1
  WHERE user_id = uid AND year = y AND month = mo
  RETURNING last_seq INTO seq;

  num := 'RR-' || y::text || '-' || lpad(mo::text, 2, '0') || '-'
      || lpad(seq::text, GREATEST(2, length(seq::text)), '0');

  UPDATE public.jobs
  SET report_number = num, report_created_at = created, report_issued_at = created
  WHERE id = p_job_id AND user_id = uid AND report_number IS NULL;

  SELECT report_number INTO num FROM public.jobs WHERE id = p_job_id AND user_id = uid;
  RETURN num;
END;
$function$;
