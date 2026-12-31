-- Auftrag: Definitive Offert- und Rapport-PDFs dauerhaft sichern.
-- Historische Belege ohne Original erhalten kein nachträgliches Original.
-- Bestehende Snapshots, Rapportnummern, Unterlagen und Rechnungsoriginale bleiben unverändert.

ALTER TABLE public.quotations
  ADD COLUMN IF NOT EXISTS pdf_path text,
  ADD COLUMN IF NOT EXISTS pdf_issued_at timestamptz;

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS report_pdf_path text,
  ADD COLUMN IF NOT EXISTS report_content_hash text,
  ADD COLUMN IF NOT EXISTS report_issued_at timestamptz,
  ADD COLUMN IF NOT EXISTS report_pdf_history text[] NOT NULL DEFAULT '{}';

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('offer-pdfs', 'offer-pdfs', false, 15728640, ARRAY['application/pdf']),
  ('report-pdfs', 'report-pdfs', false, 15728640, ARRAY['application/pdf'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 15728640, allowed_mime_types = ARRAY['application/pdf'];

DROP POLICY IF EXISTS "own offer pdf read" ON storage.objects;
DROP POLICY IF EXISTS "own offer pdf insert" ON storage.objects;
CREATE POLICY "own offer pdf read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'offer-pdfs' AND (storage.foldername(name))[1] = auth.uid()::text);
CREATE POLICY "own offer pdf insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'offer-pdfs' AND (storage.foldername(name))[1] = auth.uid()::text);

DROP POLICY IF EXISTS "own report pdf read" ON storage.objects;
DROP POLICY IF EXISTS "own report pdf insert" ON storage.objects;
CREATE POLICY "own report pdf read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'report-pdfs' AND (storage.foldername(name))[1] = auth.uid()::text);
CREATE POLICY "own report pdf insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'report-pdfs' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE OR REPLACE FUNCTION public.offer_pdf_ready(q public.quotations, path text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, storage
AS $$
  SELECT COALESCE(path, '') <> ''
    AND q.job_id IS NOT NULL
    AND path ~ ('^' || q.user_id::text || '/' || q.job_id::text || '/' || q.id::text || '/[^/]+\.pdf$')
    AND EXISTS (
      SELECT 1 FROM storage.objects o
      WHERE o.bucket_id = 'offer-pdfs' AND o.name = path
    );
$$;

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

CREATE OR REPLACE FUNCTION public.job_is_closed(j public.jobs)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$
  SELECT j.lifecycle_status = 'cancelled'
    OR j.status IN ('Abgesagt', 'Abgeschlossen', 'Verrechnet')
    OR (j.job_type IS DISTINCT FROM 'service' AND j.lifecycle_status = 'completed');
$$;

CREATE OR REPLACE FUNCTION public.protect_offer_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  guard text := COALESCE(current_setting('app.offer_guard', true), '');
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.version IS NOT NULL AND EXISTS (SELECT 1 FROM public.jobs WHERE id = OLD.job_id) THEN
      RAISE EXCEPTION 'Gespeicherte Offertversionen können nicht gelöscht werden';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.version IS NULL THEN
    IF NEW.version IS NOT NULL OR NEW.snapshot IS NOT NULL OR NEW.pdf_path IS NOT NULL OR NEW.pdf_issued_at IS NOT NULL THEN
      RAISE EXCEPTION 'Bestehende Offerten erhalten keinen nachträglichen Stand';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.job_id IS DISTINCT FROM OLD.job_id
    OR NEW.version IS DISTINCT FROM OLD.version OR NEW.snapshot IS DISTINCT FROM OLD.snapshot
    OR NEW.total IS DISTINCT FROM OLD.total OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.pdf_issued_at IS DISTINCT FROM OLD.pdf_issued_at THEN
    RAISE EXCEPTION 'Gespeicherte Offertversionen können nicht verändert werden';
  END IF;

  IF NEW.pdf_path IS DISTINCT FROM OLD.pdf_path THEN
    IF OLD.pdf_path IS NOT NULL OR NEW.pdf_path IS NULL OR guard <> 'complete'
      OR OLD.pdf_issued_at IS NULL OR NOT public.offer_pdf_ready(NEW, NEW.pdf_path) THEN
      RAISE EXCEPTION 'Das Original-PDF der Offerte kann nicht überschrieben oder nachträglich erzeugt werden';
    END IF;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'Versendet' AND NEW.status = 'Bestätigt' THEN
      NEW.confirmed_at := now();
      RETURN NEW;
    END IF;
    IF NEW.status <> 'Abgelehnt' THEN
      RAISE EXCEPTION 'Ungültiger Statuswechsel der Offertversion';
    END IF;
  END IF;
  IF NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at THEN
    RAISE EXCEPTION 'Gespeicherte Offertversionen können nicht verändert werden';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_offer_pdf(p_quotation_id uuid, p_pdf_path text)
RETURNS public.quotations
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  q public.quotations%ROWTYPE;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Nicht angemeldet';
  END IF;
  SELECT * INTO q FROM public.quotations WHERE id = p_quotation_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Offertversion nicht gefunden';
  END IF;
  IF q.pdf_path IS NOT NULL THEN
    RETURN q;
  END IF;
  IF q.version IS NULL OR q.pdf_issued_at IS NULL OR NOT public.offer_pdf_ready(q, p_pdf_path) THEN
    RAISE EXCEPTION 'Original-PDF fehlt oder darf nicht nachträglich als Original gespeichert werden';
  END IF;
  PERFORM set_config('app.offer_guard', 'complete', true);
  UPDATE public.quotations SET pdf_path = p_pdf_path WHERE id = q.id RETURNING * INTO q;
  RETURN q;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_offer(
  p_job_id uuid,
  p_action text,
  p_expected_version integer,
  p_snapshot jsonb DEFAULT NULL,
  p_quotation_id uuid DEFAULT NULL
)
RETURNS public.quotations
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  latest public.quotations%ROWTYPE;
  target public.quotations%ROWTYPE;
  confirmed public.quotations%ROWTYPE;
  legacy_confirmed boolean;
  next_version integer;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Nicht angemeldet';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('send', 'confirm', 'secure') THEN
    RAISE EXCEPTION 'Unbekannte Aktion';
  END IF;
  PERFORM 1 FROM public.jobs WHERE id = p_job_id AND user_id = uid AND job_type <> 'service' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auftrag nicht gefunden';
  END IF;

  SELECT * INTO latest FROM public.quotations
  WHERE job_id = p_job_id AND user_id = uid AND version IS NOT NULL
  ORDER BY version DESC LIMIT 1;
  SELECT * INTO confirmed FROM public.quotations
  WHERE job_id = p_job_id AND user_id = uid AND version IS NOT NULL AND status = 'Bestätigt';
  legacy_confirmed := EXISTS (
    SELECT 1 FROM public.quotations WHERE job_id = p_job_id AND user_id = uid AND version IS NULL AND status = 'Bestätigt'
  );

  IF p_quotation_id IS NOT NULL THEN
    SELECT * INTO target FROM public.quotations
    WHERE id = p_quotation_id AND job_id = p_job_id AND user_id = uid AND version IS NOT NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Offertversion nicht gefunden';
    END IF;
    IF p_action = 'send' THEN
      RETURN target;
    END IF;
    IF p_action <> 'confirm' THEN
      RAISE EXCEPTION 'Unbekannte Aktion';
    END IF;
    IF target.status = 'Bestätigt' THEN
      RETURN target;
    END IF;
    IF confirmed.id IS NOT NULL OR legacy_confirmed THEN
      RAISE EXCEPTION 'Offerte ist bereits bestätigt';
    END IF;
    IF COALESCE(latest.version, 0) <> COALESCE(p_expected_version, 0) THEN
      RAISE EXCEPTION 'Offerte wurde inzwischen geändert';
    END IF;
    UPDATE public.quotations SET status = 'Bestätigt' WHERE id = target.id RETURNING * INTO target;
    RETURN target;
  END IF;

  IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object'
    OR jsonb_typeof(p_snapshot->'rows') IS DISTINCT FROM 'array'
    OR jsonb_typeof(p_snapshot->'totals'->'total') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'Offertstand unvollständig';
  END IF;

  IF confirmed.id IS NOT NULL THEN
    IF p_action <> 'send' AND public.offer_content(confirmed.snapshot) = public.offer_content(p_snapshot) THEN
      RETURN confirmed;
    END IF;
    RAISE EXCEPTION 'Offerte ist bereits bestätigt';
  END IF;
  IF p_action = 'secure' THEN
    IF NOT legacy_confirmed OR latest.id IS NOT NULL THEN
      RAISE EXCEPTION 'Offerte wurde inzwischen geändert';
    END IF;
  ELSIF legacy_confirmed THEN
    RAISE EXCEPTION 'Offerte ist bereits bestätigt';
  END IF;

  IF latest.id IS NOT NULL AND latest.status = 'Versendet'
    AND public.offer_content(latest.snapshot) = public.offer_content(p_snapshot) THEN
    IF p_action = 'confirm' THEN
      UPDATE public.quotations SET status = 'Bestätigt' WHERE id = latest.id RETURNING * INTO latest;
    END IF;
    RETURN latest;
  END IF;

  IF COALESCE(latest.version, 0) <> COALESCE(p_expected_version, 0) THEN
    RAISE EXCEPTION 'Offerte wurde inzwischen geändert';
  END IF;
  next_version := COALESCE(latest.version, 0) + 1;

  INSERT INTO public.quotations (user_id, job_id, status, total, version, snapshot, sent_at, confirmed_at, pdf_issued_at)
  VALUES (
    uid, p_job_id,
    CASE WHEN p_action = 'send' THEN 'Versendet' ELSE 'Bestätigt' END,
    (p_snapshot->'totals'->>'total')::numeric,
    next_version,
    p_snapshot || jsonb_build_object('version', next_version),
    NULL,
    CASE WHEN p_action <> 'send' THEN now() END,
    now()
  )
  RETURNING * INTO target;
  RETURN target;
END;
$$;

CREATE OR REPLACE FUNCTION public.protect_service_report_original()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  guard text := COALESCE(current_setting('app.report_guard', true), '');
BEGIN
  IF OLD.report_number IS NOT NULL AND NEW.report_number IS DISTINCT FROM OLD.report_number THEN
    RAISE EXCEPTION 'Rapportnummer kann nicht verändert werden';
  END IF;
  IF OLD.report_issued_at IS NOT NULL AND NEW.report_issued_at IS DISTINCT FROM OLD.report_issued_at THEN
    RAISE EXCEPTION 'Ausgabebeginn des Rapports kann nicht verändert werden';
  END IF;
  IF NEW.report_pdf_path IS DISTINCT FROM OLD.report_pdf_path
    OR NEW.report_content_hash IS DISTINCT FROM OLD.report_content_hash
    OR NEW.report_pdf_history IS DISTINCT FROM OLD.report_pdf_history THEN
    IF guard <> 'issue' THEN
      RAISE EXCEPTION 'Gesichertes Rapport-Original kann nicht überschrieben werden';
    END IF;
    IF OLD.report_pdf_path IS NOT NULL AND NEW.report_pdf_path IS NULL THEN
      RAISE EXCEPTION 'Gesichertes Rapport-Original kann nicht gelöscht werden';
    END IF;
    IF EXISTS (
      SELECT 1 FROM unnest(OLD.report_pdf_history) AS kept(path)
      WHERE NOT (kept.path = ANY (NEW.report_pdf_history))
    ) THEN
      RAISE EXCEPTION 'Frühere Rapport-Originale bleiben zugeordnet';
    END IF;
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
  IF j.report_issued_at IS NULL AND j.report_pdf_path IS NULL THEN
    RAISE EXCEPTION 'Historische Rapporte erhalten kein nachträgliches Original';
  END IF;
  IF NOT public.report_pdf_ready(uid, p_job_id, p_pdf_path) THEN
    RAISE EXCEPTION 'Original-PDF fehlt';
  END IF;

  IF j.report_pdf_path IS NOT NULL AND (
    j.report_content_hash IS NOT DISTINCT FROM p_content_hash
    OR public.job_is_closed(j)
  ) THEN
    RETURN j;
  END IF;

  PERFORM set_config('app.report_guard', 'issue', true);
  UPDATE public.jobs
  SET report_pdf_history = CASE
        WHEN report_pdf_path IS NOT NULL AND report_pdf_path IS DISTINCT FROM p_pdf_path
          THEN array_append(report_pdf_history, report_pdf_path)
        ELSE report_pdf_history
      END,
      report_pdf_path = p_pdf_path,
      report_content_hash = p_content_hash,
      report_issued_at = COALESCE(report_issued_at, now())
  WHERE id = p_job_id AND user_id = uid
  RETURNING * INTO j;
  RETURN j;
END;
$$;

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

CREATE OR REPLACE FUNCTION public.protect_job_archive()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF public.job_is_closed(OLD) THEN
    RAISE EXCEPTION 'Abgeschlossene Aufträge können nicht gelöscht werden';
  END IF;
  IF OLD.report_pdf_path IS NOT NULL OR COALESCE(cardinality(OLD.report_pdf_history), 0) > 0
    OR EXISTS (SELECT 1 FROM public.quotations q WHERE q.job_id = OLD.id AND q.pdf_path IS NOT NULL) THEN
    RAISE EXCEPTION 'Ausgegebene Originaldokumente bleiben dem Auftrag zugeordnet';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS t_protect_job_archive ON public.jobs;
CREATE TRIGGER t_protect_job_archive BEFORE DELETE ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public.protect_job_archive();

CREATE OR REPLACE FUNCTION public.protect_closed_job_media()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  j public.jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM public.jobs WHERE id = OLD.job_id;
  IF FOUND AND public.job_is_closed(j) THEN
    RAISE EXCEPTION 'Unterlagen abgeschlossener Aufträge können nicht gelöscht werden';
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS t_protect_closed_job_photos ON public.job_photos;
CREATE TRIGGER t_protect_closed_job_photos BEFORE DELETE ON public.job_photos
  FOR EACH ROW EXECUTE FUNCTION public.protect_closed_job_media();

DROP TRIGGER IF EXISTS t_protect_closed_voice_notes ON public.voice_notes;
CREATE TRIGGER t_protect_closed_voice_notes BEFORE DELETE ON public.voice_notes
  FOR EACH ROW EXECUTE FUNCTION public.protect_closed_job_media();

DROP TRIGGER IF EXISTS t_protect_closed_job_documents ON public.job_documents;
CREATE TRIGGER t_protect_closed_job_documents BEFORE DELETE ON public.job_documents
  FOR EACH ROW EXECUTE FUNCTION public.protect_closed_job_media();

REVOKE EXECUTE ON FUNCTION public.offer_pdf_ready(public.quotations, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.report_pdf_ready(uuid, uuid, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.job_is_closed(public.jobs) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.protect_offer_version() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.complete_offer_pdf(uuid, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.release_offer(uuid, text, integer, jsonb, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.protect_service_report_original() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.issue_service_report_original(uuid, text, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.assign_service_report_number(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.protect_job_archive() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.protect_closed_job_media() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.offer_pdf_ready(public.quotations, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.report_pdf_ready(uuid, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.job_is_closed(public.jobs) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_offer_pdf(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_offer(uuid, text, integer, jsonb, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.issue_service_report_original(uuid, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.assign_service_report_number(uuid) TO authenticated, service_role;
