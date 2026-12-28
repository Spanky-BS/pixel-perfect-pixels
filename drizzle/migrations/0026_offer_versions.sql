-- Auftrag 14: Unveränderliche Offertstände mit automatischer Versionierung.
-- Bestehende Offerten bleiben unverändert; ohne version und snapshot gelten sie als Altbestand.

ALTER TABLE public.quotations
  ADD COLUMN IF NOT EXISTS version integer,
  ADD COLUMN IF NOT EXISTS snapshot jsonb,
  ADD COLUMN IF NOT EXISTS sent_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;

ALTER TABLE public.quotations DROP CONSTRAINT IF EXISTS quotations_version_snapshot;
ALTER TABLE public.quotations ADD CONSTRAINT quotations_version_snapshot CHECK (
  (version IS NULL AND snapshot IS NULL)
  OR (version > 0 AND job_id IS NOT NULL AND snapshot IS NOT NULL AND jsonb_typeof(snapshot) = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS quotations_job_version_idx
  ON public.quotations (job_id, version) WHERE version IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS quotations_one_confirmed_version_idx
  ON public.quotations (job_id) WHERE version IS NOT NULL AND status = 'Bestätigt';

-- Gespeicherte Stände bleiben unverändert. Erlaubt sind nur Bestätigung und Absage.
CREATE OR REPLACE FUNCTION public.protect_offer_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.version IS NOT NULL AND EXISTS (SELECT 1 FROM public.jobs WHERE id = OLD.job_id) THEN
      RAISE EXCEPTION 'Gespeicherte Offertversionen können nicht gelöscht werden';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.version IS NULL THEN
    IF NEW.version IS NOT NULL OR NEW.snapshot IS NOT NULL THEN
      RAISE EXCEPTION 'Bestehende Offerten erhalten keinen nachträglichen Stand';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.job_id IS DISTINCT FROM OLD.job_id
    OR NEW.version IS DISTINCT FROM OLD.version OR NEW.snapshot IS DISTINCT FROM OLD.snapshot
    OR NEW.total IS DISTINCT FROM OLD.total OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.sent_at IS DISTINCT FROM OLD.sent_at THEN
    RAISE EXCEPTION 'Gespeicherte Offertversionen können nicht verändert werden';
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

DROP TRIGGER IF EXISTS t_protect_offer_version ON public.quotations;
CREATE TRIGGER t_protect_offer_version BEFORE UPDATE OR DELETE ON public.quotations
  FOR EACH ROW EXECUTE FUNCTION public.protect_offer_version();

-- Inhalt ohne Ausstellungsdatum und Versionsnummer.
CREATE OR REPLACE FUNCTION public.offer_content(p_snapshot jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public
AS $$ SELECT p_snapshot - 'issued_at' - 'version' $$;

-- Eine bestätigte Version startet die Ausführung in derselben Transaktion.
CREATE OR REPLACE FUNCTION public.advance_confirmed_offer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF NEW.version IS NOT NULL AND NEW.status = 'Bestätigt' THEN
    UPDATE public.jobs SET status = 'Ausführung'
    WHERE id = NEW.job_id AND user_id = NEW.user_id
      AND status IN ('Begehung', 'Grobkosten', 'Offerte', 'Neu', 'Aufnahme', 'Analyse', 'Materialauswahl', 'Produktauswahl', 'Kalkulation');
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS t_advance_confirmed_offer ON public.quotations;
CREATE TRIGGER t_advance_confirmed_offer AFTER INSERT OR UPDATE OF status ON public.quotations
  FOR EACH ROW EXECUTE FUNCTION public.advance_confirmed_offer();

-- Gibt einen Offertstand frei oder bestätigt ihn. Wiederholungen liefern denselben Stand.
-- p_action: send | confirm | secure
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

  INSERT INTO public.quotations (user_id, job_id, status, total, version, snapshot, sent_at, confirmed_at)
  VALUES (
    uid, p_job_id,
    CASE WHEN p_action = 'send' THEN 'Versendet' ELSE 'Bestätigt' END,
    (p_snapshot->'totals'->>'total')::numeric,
    next_version,
    p_snapshot || jsonb_build_object('version', next_version),
    CASE WHEN p_action = 'send' THEN now() END,
    CASE WHEN p_action <> 'send' THEN now() END
  )
  RETURNING * INTO target;
  RETURN target;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.protect_offer_version() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.advance_confirmed_offer() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.offer_content(jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.release_offer(uuid, text, integer, jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.offer_content(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.release_offer(uuid, text, integer, jsonb, uuid) TO authenticated, service_role;
