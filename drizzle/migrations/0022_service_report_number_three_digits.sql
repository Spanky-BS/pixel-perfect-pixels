-- Auftrag 04: Rapportnummern ab 100 nicht mehr abschneiden.
-- Einzige fachliche Änderung gegenüber 0009: lpad-Breite der Laufnummer ist
-- mindestens 2, wächst aber mit der Stellenzahl (lpad kürzt sonst '100' auf '10').
-- Keine Datenänderung: bestehende Nummern und Zähler bleiben unberührt.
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
  SET report_number = num, report_created_at = created
  WHERE id = p_job_id AND user_id = uid AND report_number IS NULL;

  SELECT report_number INTO num FROM public.jobs WHERE id = p_job_id AND user_id = uid;
  RETURN num;
END;
$function$;