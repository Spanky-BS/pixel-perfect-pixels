-- Auftrag 15: Erstellte Rechnungen bleiben bis zur Freigabe bearbeitbar.
-- Freigabe (Download oder E-Mail) sichert Snapshot und Original-PDF.
-- Historische nummerierte Rechnungen gelten als freigegeben.
-- Bestehende Beträge, Positionen, Daten und Nummern bleiben unverändert.

ALTER TABLE public.customer_invoices
  ADD COLUMN IF NOT EXISTS snapshot jsonb,
  ADD COLUMN IF NOT EXISTS pdf_path text,
  ADD COLUMN IF NOT EXISTS released_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_reason text,
  ADD COLUMN IF NOT EXISTS cancels_invoice_id uuid REFERENCES public.customer_invoices(id);

ALTER TABLE public.customer_invoices DROP CONSTRAINT IF EXISTS customer_invoices_kind_check;
ALTER TABLE public.customer_invoices ADD CONSTRAINT customer_invoices_kind_check
  CHECK (kind IN ('akonto', 'schluss', 'storno'));

UPDATE public.customer_invoices
SET released_at = COALESCE(sent_at, created_at)
WHERE released_at IS NULL;

ALTER TABLE public.customer_invoices DROP CONSTRAINT IF EXISTS customer_invoices_job_id_fkey;
ALTER TABLE public.customer_invoices
  ADD CONSTRAINT customer_invoices_job_id_fkey
  FOREIGN KEY (job_id) REFERENCES public.jobs(id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX IF NOT EXISTS customer_invoices_one_storno_idx
  ON public.customer_invoices (cancels_invoice_id)
  WHERE cancels_invoice_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS customer_invoices_released_idx
  ON public.customer_invoices (job_id)
  WHERE released_at IS NOT NULL;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('invoice-pdfs', 'invoice-pdfs', false, 15728640, ARRAY['application/pdf'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 15728640, allowed_mime_types = ARRAY['application/pdf'];

DROP POLICY IF EXISTS "own invoice pdf read" ON storage.objects;
DROP POLICY IF EXISTS "own invoice pdf insert" ON storage.objects;
CREATE POLICY "own invoice pdf read" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'invoice-pdfs' AND (storage.foldername(name))[1] = auth.uid()::text);
CREATE POLICY "own invoice pdf insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'invoice-pdfs' AND (storage.foldername(name))[1] = auth.uid()::text);

CREATE OR REPLACE FUNCTION public.protect_customer_invoice()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.released_at IS NOT NULL THEN
      RAISE EXCEPTION 'Freigegebene Rechnungen können nicht gelöscht werden';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.job_id IS DISTINCT FROM OLD.job_id
    OR NEW.number IS DISTINCT FROM OLD.number OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.cancels_invoice_id IS DISTINCT FROM OLD.cancels_invoice_id THEN
    RAISE EXCEPTION 'Rechnungsnummer und Zuordnung können nicht verändert werden';
  END IF;

  IF OLD.released_at IS NULL THEN
    IF NEW.released_at IS NOT NULL THEN
      IF NEW.snapshot IS NULL OR COALESCE(NEW.pdf_path, '') = '' THEN
        RAISE EXCEPTION 'Die Freigabe braucht Stand und Original-PDF';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.snapshot IS NOT NULL OR NEW.pdf_path IS NOT NULL THEN
      RAISE EXCEPTION 'Die Freigabe erfolgt nur über die vorgesehene Funktion';
    END IF;
    IF NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at OR NEW.cancel_reason IS DISTINCT FROM OLD.cancel_reason THEN
      RAISE EXCEPTION 'Eine nicht freigegebene Rechnung wird nicht storniert';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.snapshot IS DISTINCT FROM OLD.snapshot
    OR NEW.invoice_date IS DISTINCT FROM OLD.invoice_date OR NEW.due_date IS DISTINCT FROM OLD.due_date
    OR NEW.title IS DISTINCT FROM OLD.title OR NEW.lines IS DISTINCT FROM OLD.lines
    OR NEW.net IS DISTINCT FROM OLD.net OR NEW.vat_rate IS DISTINCT FROM OLD.vat_rate
    OR NEW.vat IS DISTINCT FROM OLD.vat OR NEW.total IS DISTINCT FROM OLD.total
    OR NEW.akonto_deducted IS DISTINCT FROM OLD.akonto_deducted OR NEW.amount_due IS DISTINCT FROM OLD.amount_due
    OR NEW.billing_address IS DISTINCT FROM OLD.billing_address OR NEW.terms_text IS DISTINCT FROM OLD.terms_text
    OR NEW.rubric_texts IS DISTINCT FROM OLD.rubric_texts OR NEW.released_at IS DISTINCT FROM OLD.released_at THEN
    RAISE EXCEPTION 'Freigegebene Rechnungen können nicht verändert werden';
  END IF;

  IF NEW.pdf_path IS DISTINCT FROM OLD.pdf_path THEN
    IF OLD.pdf_path IS NOT NULL OR NEW.pdf_path IS NULL THEN
      RAISE EXCEPTION 'Das Original-PDF kann nicht überschrieben oder gelöscht werden';
    END IF;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF OLD.status = 'storniert' OR NEW.status NOT IN ('offen', 'bezahlt', 'storniert') THEN
      RAISE EXCEPTION 'Ungültiger Statuswechsel der Rechnung';
    END IF;
    IF NEW.status = 'storniert' AND (NEW.cancelled_at IS NULL OR COALESCE(NEW.cancel_reason, '') = '') THEN
      RAISE EXCEPTION 'Stornierung braucht Zeitpunkt und Grund';
    END IF;
  END IF;

  IF OLD.status = 'storniert' AND (NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at OR NEW.cancel_reason IS DISTINCT FROM OLD.cancel_reason) THEN
    RAISE EXCEPTION 'Eine stornierte Rechnung bleibt unverändert';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS t_protect_customer_invoice ON public.customer_invoices;
CREATE TRIGGER t_protect_customer_invoice BEFORE UPDATE OR DELETE ON public.customer_invoices
  FOR EACH ROW EXECUTE FUNCTION public.protect_customer_invoice();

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
  DELETE FROM public.customer_invoices WHERE job_id = OLD.id AND released_at IS NULL;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS t_protect_job_invoices ON public.jobs;
CREATE TRIGGER t_protect_job_invoices BEFORE DELETE ON public.jobs
  FOR EACH ROW EXECUTE FUNCTION public.protect_job_invoices();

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
    OR COALESCE(p_pdf_path, '') = '' THEN
    RAISE EXCEPTION 'Rechnungsstand unvollständig';
  END IF;
  UPDATE public.customer_invoices SET
    snapshot = p_snapshot,
    pdf_path = p_pdf_path,
    released_at = now(),
    title = COALESCE(p_snapshot->>'title', title),
    invoice_date = COALESCE((p_snapshot->>'invoice_date')::date, invoice_date),
    due_date = COALESCE((p_snapshot->>'due_date')::date, due_date),
    billing_address = COALESCE(p_snapshot->>'billing_address', billing_address),
    terms_text = p_snapshot->>'terms_text',
    lines = COALESCE(p_snapshot->'lines', lines),
    rubric_texts = COALESCE(p_snapshot->'rubric_texts', rubric_texts),
    net = COALESCE((p_snapshot->>'net')::numeric, net),
    vat_rate = COALESCE((p_snapshot->>'vat_rate')::numeric, vat_rate),
    vat = COALESCE((p_snapshot->>'vat')::numeric, vat),
    total = COALESCE((p_snapshot->>'total')::numeric, total),
    akonto_deducted = COALESCE((p_snapshot->>'akonto_deducted')::numeric, akonto_deducted),
    amount_due = COALESCE((p_snapshot->>'amount_due')::numeric, amount_due)
  WHERE id = inv.id
  RETURNING * INTO inv;
  RETURN inv;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_invoice_pdf(p_invoice_id uuid, p_pdf_path text)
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
  IF inv.pdf_path IS NOT NULL THEN
    RETURN inv;
  END IF;
  IF inv.released_at IS NULL OR COALESCE(p_pdf_path, '') = '' THEN
    RAISE EXCEPTION 'Original-PDF fehlt';
  END IF;
  UPDATE public.customer_invoices SET pdf_path = p_pdf_path WHERE id = inv.id RETURNING * INTO inv;
  RETURN inv;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_customer_invoice(
  p_invoice_id uuid,
  p_reason text,
  p_credit_number text,
  p_snapshot jsonb
)
RETURNS public.customer_invoices
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  inv public.customer_invoices%ROWTYPE;
  credit public.customer_invoices%ROWTYPE;
  reason text := btrim(COALESCE(p_reason, ''));
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Nicht angemeldet';
  END IF;
  IF reason = '' THEN
    RAISE EXCEPTION 'Stornogrund fehlt';
  END IF;
  SELECT * INTO inv FROM public.customer_invoices WHERE id = p_invoice_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rechnung nicht gefunden';
  END IF;
  IF inv.released_at IS NULL THEN
    RAISE EXCEPTION 'Nur freigegebene Rechnungen können storniert werden';
  END IF;
  IF inv.status = 'storniert' OR inv.kind = 'storno' THEN
    RAISE EXCEPTION 'Rechnung ist bereits storniert';
  END IF;
  IF EXISTS (SELECT 1 FROM public.customer_invoices WHERE cancels_invoice_id = inv.id) THEN
    RAISE EXCEPTION 'Rechnung ist bereits storniert';
  END IF;
  IF inv.kind = 'akonto' AND EXISTS (
    SELECT 1 FROM public.customer_invoices
    WHERE job_id = inv.job_id AND user_id = uid AND kind = 'schluss'
      AND released_at IS NOT NULL AND status <> 'storniert'
  ) THEN
    RAISE EXCEPTION 'Akonto zuerst über die Schlussrechnung klären';
  END IF;
  IF p_snapshot IS NULL OR jsonb_typeof(p_snapshot) <> 'object'
    OR COALESCE(p_credit_number, '') = ''
    OR COALESCE(p_snapshot->>'number', '') <> p_credit_number THEN
    RAISE EXCEPTION 'Stornobeleg unvollständig';
  END IF;

  INSERT INTO public.customer_invoices (
    user_id, job_id, kind, number, invoice_date, due_date, title, lines, net, vat_rate, vat, total,
    akonto_deducted, amount_due, status, billing_address, terms_text, rubric_texts,
    snapshot, released_at, cancels_invoice_id, cancel_reason
  ) VALUES (
    uid, inv.job_id, 'storno', p_credit_number, COALESCE((p_snapshot->>'invoice_date')::date, current_date),
    COALESCE((p_snapshot->>'due_date')::date, current_date), COALESCE(p_snapshot->>'title', 'Storno ' || inv.number),
    COALESCE(p_snapshot->'lines', '[]'::jsonb), COALESCE((p_snapshot->>'net')::numeric, inv.net),
    COALESCE((p_snapshot->>'vat_rate')::numeric, inv.vat_rate), COALESCE((p_snapshot->>'vat')::numeric, inv.vat),
    COALESCE((p_snapshot->>'total')::numeric, inv.total), 0, COALESCE((p_snapshot->>'amount_due')::numeric, inv.amount_due),
    'offen', p_snapshot->>'billing_address', p_snapshot->>'terms_text', COALESCE(p_snapshot->'rubric_texts', '{}'::jsonb),
    p_snapshot, now(), inv.id, reason
  )
  RETURNING * INTO credit;

  UPDATE public.customer_invoices SET
    status = 'storniert',
    cancelled_at = now(),
    cancel_reason = reason
  WHERE id = inv.id;

  RETURN credit;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.protect_customer_invoice() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.protect_job_invoices() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.release_customer_invoice(uuid, jsonb, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.complete_invoice_pdf(uuid, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.cancel_customer_invoice(uuid, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.release_customer_invoice(uuid, jsonb, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.complete_invoice_pdf(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_customer_invoice(uuid, text, text, jsonb) TO authenticated, service_role;
