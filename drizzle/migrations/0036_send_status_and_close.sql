-- Auftrag 19: Freigabe, tatsächlichen Versand und Zahlung trennen.
-- Offertstände entstehen weiter über release_offer, gelten aber erst mit sent_at als versendet.
-- Schlussrechnung und Auftragsabschluss werden gemeinsam gespeichert.
-- Bestehende Offerten, Rechnungen, Zahlungen und abgeschlossene Aufträge bleiben unverändert.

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
    OR NEW.total IS DISTINCT FROM OLD.total OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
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
    NULL,
    CASE WHEN p_action <> 'send' THEN now() END
  )
  RETURNING * INTO target;
  RETURN target;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_customer_invoice(p_job_id uuid, p_operation_id uuid, p_payload jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  j public.jobs%ROWTYPE;
  inv_kind text := p_payload->>'kind';
  deducted numeric := COALESCE((p_payload->>'akonto_deducted')::numeric, 0);
  akonto_sum numeric;
  issued_year integer := EXTRACT(YEAR FROM now() AT TIME ZONE 'Europe/Zurich')::integer;
BEGIN
  IF inv_kind IS NULL OR inv_kind NOT IN ('akonto', 'schluss') THEN
    RAISE EXCEPTION 'Ungültige Rechnungsart';
  END IF;
  IF public.begin_save_operation(p_job_id, p_operation_id, 'customer_invoice:' || inv_kind) THEN
    RETURN true;
  END IF;
  SELECT * INTO j FROM public.jobs WHERE id = p_job_id AND user_id = uid;

  IF jsonb_typeof(p_payload->'lines') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'lines') = 0
    OR p_payload->>'invoice_date' IS NULL OR p_payload->>'due_date' IS NULL
    OR p_payload->>'net' IS NULL OR p_payload->>'vat_rate' IS NULL OR p_payload->>'vat' IS NULL
    OR p_payload->>'total' IS NULL OR p_payload->>'amount_due' IS NULL THEN
    RAISE EXCEPTION 'Abrechnungsdaten sind unvollständig';
  END IF;

  IF inv_kind = 'schluss' THEN
    IF EXISTS (
      SELECT 1 FROM public.customer_invoices
      WHERE job_id = p_job_id AND user_id = uid AND kind = 'schluss' AND status <> 'storniert'
    ) THEN
      RAISE EXCEPTION 'Es gibt bereits eine Schlussrechnung.';
    END IF;
    SELECT COALESCE(SUM(total), 0) INTO akonto_sum
    FROM public.customer_invoices
    WHERE job_id = p_job_id AND user_id = uid AND kind = 'akonto' AND status <> 'storniert' AND released_at IS NOT NULL;
    IF round(akonto_sum, 2) IS DISTINCT FROM round(deducted, 2) THEN
      RAISE EXCEPTION 'Die Akontorechnungen haben sich geändert. Bitte erneut versuchen.';
    END IF;
  END IF;

  INSERT INTO public.customer_invoices (
    id, user_id, job_id, kind, number, invoice_date, due_date, title, lines, net, vat_rate, vat, total,
    akonto_deducted, amount_due, billing_address, terms_text, rubric_texts
  ) VALUES (
    p_operation_id, uid, p_job_id, inv_kind, public.allocate_customer_invoice_number(uid, 'RE', issued_year),
    (p_payload->>'invoice_date')::date, (p_payload->>'due_date')::date, COALESCE(p_payload->>'title', ''),
    p_payload->'lines', (p_payload->>'net')::numeric, (p_payload->>'vat_rate')::numeric, (p_payload->>'vat')::numeric,
    (p_payload->>'total')::numeric, deducted, (p_payload->>'amount_due')::numeric,
    p_payload->>'billing_address', p_payload->>'terms_text',
    COALESCE(NULLIF(p_payload->'rubric_texts', 'null'::jsonb), '{}'::jsonb)
  );

  -- Rechnungserstellung und Freigabe schliessen den Auftrag nicht.
  IF j.job_type <> 'service'
    AND j.status = ANY (ARRAY['Begehung', 'Grobkosten', 'Offerte', 'Ausführung',
      'Neu', 'Aufnahme', 'Analyse', 'Materialauswahl', 'Produktauswahl', 'Kalkulation', 'Auftrag'])
    AND EXISTS (SELECT 1 FROM public.quotations q WHERE q.job_id = p_job_id AND q.user_id = uid AND q.status = 'Bestätigt') THEN
    UPDATE public.jobs SET status = 'Rechnung' WHERE id = p_job_id AND user_id = uid;
  END IF;

  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_offer_sent(p_quotation_id uuid, p_sent boolean)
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
    RAISE EXCEPTION 'Offerte nicht gefunden';
  END IF;
  IF q.version IS NULL THEN
    RAISE EXCEPTION 'Nur gespeicherte Offertversionen können als versendet markiert werden';
  END IF;
  UPDATE public.quotations
  SET sent_at = CASE WHEN p_sent THEN COALESCE(sent_at, now()) ELSE NULL END
  WHERE id = q.id
  RETURNING * INTO q;
  RETURN q;
END;
$$;

CREATE OR REPLACE FUNCTION public.reopen_job_after_send_correction(p_job_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  j public.jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM public.jobs WHERE id = p_job_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auftrag nicht gefunden';
  END IF;
  IF j.lifecycle_status = 'cancelled' OR j.status = 'Abgesagt' THEN
    RETURN;
  END IF;
  IF j.job_type = 'service' AND j.status = 'Verrechnet' THEN
    UPDATE public.jobs SET status = 'Erledigt', lifecycle_status = 'active', completed_at = NULL WHERE id = j.id AND user_id = uid;
  ELSIF j.job_type <> 'service' AND (j.lifecycle_status = 'completed' OR j.status = 'Abgeschlossen') THEN
    UPDATE public.jobs
    SET lifecycle_status = 'active',
        completed_at = NULL,
        status = CASE WHEN status = 'Abgeschlossen' THEN 'Rechnung' ELSE status END
    WHERE id = j.id AND user_id = uid;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_invoice_sent(p_invoice_id uuid, p_sent boolean)
RETURNS public.customer_invoices
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  inv public.customer_invoices%ROWTYPE;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Nicht angemeldet';
  END IF;
  SELECT * INTO inv FROM public.customer_invoices WHERE id = p_invoice_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rechnung nicht gefunden';
  END IF;
  IF inv.kind = 'storno' OR inv.status = 'storniert' THEN
    RAISE EXCEPTION 'Stornierte Rechnungen werden nicht als versendet markiert';
  END IF;
  IF inv.released_at IS NULL THEN
    RAISE EXCEPTION 'Rechnung zuerst freigeben';
  END IF;
  UPDATE public.customer_invoices
  SET sent_at = CASE WHEN p_sent THEN COALESCE(sent_at, now()) ELSE NULL END
  WHERE id = inv.id
  RETURNING * INTO inv;
  -- Eine zurückgenommene Versandmarkierung der Schlussrechnung darf keinen abgeschlossenen Auftrag zurücklassen.
  IF NOT p_sent AND inv.kind = 'schluss' THEN
    PERFORM public.reopen_job_after_send_correction(inv.job_id);
  END IF;
  RETURN inv;
END;
$$;

CREATE OR REPLACE FUNCTION public.close_job_with_sent_invoice(p_invoice_id uuid)
RETURNS public.jobs
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  inv public.customer_invoices%ROWTYPE;
  j public.jobs%ROWTYPE;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Nicht angemeldet';
  END IF;
  SELECT * INTO inv FROM public.customer_invoices WHERE id = p_invoice_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rechnung nicht gefunden';
  END IF;
  IF inv.kind <> 'schluss' THEN
    RAISE EXCEPTION 'Nur die Schlussrechnung schliesst den Auftrag ab';
  END IF;
  IF inv.status = 'storniert' THEN
    RAISE EXCEPTION 'Eine stornierte Schlussrechnung schliesst den Auftrag nicht ab';
  END IF;
  IF inv.released_at IS NULL THEN
    RAISE EXCEPTION 'Schlussrechnung zuerst freigeben';
  END IF;
  SELECT * INTO j FROM public.jobs WHERE id = inv.job_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auftrag nicht gefunden';
  END IF;
  IF j.lifecycle_status = 'cancelled' OR j.status = 'Abgesagt' THEN
    RAISE EXCEPTION 'Abgesagte Aufträge werden nicht abgeschlossen';
  END IF;

  UPDATE public.customer_invoices
  SET sent_at = COALESCE(sent_at, now())
  WHERE id = inv.id;

  IF j.job_type = 'service' THEN
    UPDATE public.jobs
    SET status = 'Verrechnet',
        lifecycle_status = 'completed',
        completed_at = COALESCE(completed_at, now())
    WHERE id = j.id AND user_id = uid
    RETURNING * INTO j;
  ELSE
    UPDATE public.jobs
    SET lifecycle_status = 'completed',
        completed_at = COALESCE(completed_at, now())
    WHERE id = j.id AND user_id = uid
    RETURNING * INTO j;
  END IF;
  RETURN j;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.protect_offer_version() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.release_offer(uuid, text, integer, jsonb, uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.create_customer_invoice(uuid, uuid, jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.set_offer_sent(uuid, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.reopen_job_after_send_correction(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.set_invoice_sent(uuid, boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.close_job_with_sent_invoice(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_offer(uuid, text, integer, jsonb, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_customer_invoice(uuid, uuid, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_offer_sent(uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reopen_job_after_send_correction(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_invoice_sent(uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_job_with_sent_invoice(uuid) TO authenticated, service_role;
