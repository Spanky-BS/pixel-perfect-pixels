-- Auftrag 17: Nur freigegebene, nicht stornierte Akontorechnungen werden abgezogen.
-- Die Schlussrechnung wird erst freigegeben, wenn keine Akontoentwürfe mehr bestehen.
-- Bestehende Rechnungen bleiben unverändert.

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

  IF j.job_type = 'service' AND inv_kind = 'schluss' THEN
    UPDATE public.jobs SET status = 'Verrechnet', completed_at = COALESCE(completed_at, now())
    WHERE id = p_job_id AND user_id = uid;
  ELSIF j.status = ANY (ARRAY['Begehung', 'Grobkosten', 'Offerte', 'Ausführung',
      'Neu', 'Aufnahme', 'Analyse', 'Materialauswahl', 'Produktauswahl', 'Kalkulation', 'Auftrag'])
    AND EXISTS (SELECT 1 FROM public.quotations q WHERE q.job_id = p_job_id AND q.user_id = uid AND q.status = 'Bestätigt') THEN
    UPDATE public.jobs SET status = 'Rechnung' WHERE id = p_job_id AND user_id = uid;
  END IF;

  RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_customer_invoice(
  p_invoice_id uuid,
  p_snapshot jsonb,
  p_pdf_path text
)
RETURNS public.customer_invoices
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  inv public.customer_invoices%ROWTYPE;
  akonto_sum numeric;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Nicht angemeldet';
  END IF;
  SELECT * INTO inv FROM public.customer_invoices WHERE id = p_invoice_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rechnung nicht gefunden';
  END IF;
  IF inv.released_at IS NOT NULL THEN
    RETURN inv;
  END IF;
  IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object'
    OR COALESCE(p_snapshot->>'number', '') <> inv.number
    OR COALESCE(p_snapshot->>'kind', '') <> inv.kind
    OR (p_snapshot->>'invoice_date')::date IS DISTINCT FROM inv.invoice_date
    OR (p_snapshot->>'due_date')::date IS DISTINCT FROM inv.due_date
    OR COALESCE(p_snapshot->>'title', '') IS DISTINCT FROM COALESCE(inv.title, '')
    OR p_snapshot->'lines' IS DISTINCT FROM inv.lines
    OR (p_snapshot->>'net')::numeric IS DISTINCT FROM inv.net
    OR (p_snapshot->>'vat_rate')::numeric IS DISTINCT FROM inv.vat_rate
    OR (p_snapshot->>'vat')::numeric IS DISTINCT FROM inv.vat
    OR (p_snapshot->>'total')::numeric IS DISTINCT FROM inv.total
    OR (p_snapshot->>'akonto_deducted')::numeric IS DISTINCT FROM inv.akonto_deducted
    OR (p_snapshot->>'amount_due')::numeric IS DISTINCT FROM inv.amount_due
    OR (COALESCE(inv.billing_address, '') <> '' AND COALESCE(p_snapshot->>'billing_address', '') IS DISTINCT FROM inv.billing_address)
    OR COALESCE(p_snapshot->>'terms_text', '') IS DISTINCT FROM COALESCE(inv.terms_text, '')
    OR COALESCE(p_snapshot->'rubric_texts', '{}'::jsonb) IS DISTINCT FROM COALESCE(inv.rubric_texts, '{}'::jsonb) THEN
    RAISE EXCEPTION 'Rechnung wurde inzwischen geändert';
  END IF;
  IF inv.kind = 'schluss' THEN
    IF EXISTS (
      SELECT 1 FROM public.customer_invoices
      WHERE job_id = inv.job_id AND user_id = uid AND kind = 'akonto' AND status <> 'storniert' AND released_at IS NULL
    ) THEN
      RAISE EXCEPTION 'Es gibt noch nicht freigegebene Akontorechnungen';
    END IF;
    SELECT COALESCE(SUM(total), 0) INTO akonto_sum
    FROM public.customer_invoices
    WHERE job_id = inv.job_id AND user_id = uid AND kind = 'akonto' AND status <> 'storniert' AND released_at IS NOT NULL;
    IF akonto_sum IS DISTINCT FROM inv.akonto_deducted THEN
      RAISE EXCEPTION 'Die Akontorechnungen haben sich geändert';
    END IF;
  END IF;
  IF NOT public.invoice_pdf_ready(inv, p_pdf_path) THEN
    RAISE EXCEPTION 'Original-PDF fehlt oder ist der Rechnung nicht zugeordnet';
  END IF;
  PERFORM set_config('app.invoice_guard', 'release', true);
  UPDATE public.customer_invoices SET
    snapshot = p_snapshot,
    pdf_path = p_pdf_path,
    released_at = now()
  WHERE id = inv.id
  RETURNING * INTO inv;
  RETURN inv;
END;
$$;
