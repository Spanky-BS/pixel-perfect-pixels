-- Auftrag 16: Rechnungserstellung absichern.
-- Rechnungs- und Stornonummern vergibt die Datenbank pro Benutzer und Jahr.
-- Rechnung, Nummer und Statuswechsel werden in einer Transaktion gespeichert.
-- Eine Vorgangs-ID (save_operations, Migration 0023) verhindert doppelte Belege bei Wiederholungen.
-- Bestehende Rechnungen und Nummern werden nicht verändert.

-- Laufnummern bleiben erhalten, auch wenn eine Entwurfsrechnung gelöscht wird.
CREATE TABLE IF NOT EXISTS public.customer_invoice_counters (
  user_id uuid NOT NULL DEFAULT auth.uid(),
  prefix text NOT NULL CHECK (prefix IN ('RE', 'GS')),
  year integer NOT NULL,
  last_seq integer NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, prefix, year)
);
REVOKE ALL ON public.customer_invoice_counters FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.customer_invoice_counters TO authenticated;
GRANT ALL ON public.customer_invoice_counters TO service_role;
ALTER TABLE public.customer_invoice_counters ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "own invoice counters" ON public.customer_invoice_counters;
CREATE POLICY "own invoice counters" ON public.customer_invoice_counters
  FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

INSERT INTO public.customer_invoice_counters (user_id, prefix, year, last_seq)
SELECT user_id, parts[1], parts[2]::integer, max(parts[3]::integer)
FROM (
  SELECT user_id, regexp_match(number, '^(RE|GS)-([0-9]{4})-([0-9]{1,9})$') AS parts
  FROM public.customer_invoices
) existing
WHERE parts IS NOT NULL
GROUP BY user_id, parts[1], parts[2]
ON CONFLICT (user_id, prefix, year) DO UPDATE
SET last_seq = GREATEST(public.customer_invoice_counters.last_seq, EXCLUDED.last_seq);

-- Bestehende Doppelbelege nur melden.
DO $$
DECLARE
  dup record;
BEGIN
  FOR dup IN
    SELECT job_id, string_agg(number, ', ' ORDER BY created_at) AS numbers
    FROM public.customer_invoices
    WHERE kind = 'schluss' AND status <> 'storniert'
    GROUP BY user_id, job_id
    HAVING count(*) > 1
  LOOP
    RAISE NOTICE 'Mehrere aktive Schlussrechnungen für Auftrag %: %', dup.job_id, dup.numbers;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.allocate_customer_invoice_number(p_user_id uuid, p_prefix text, p_year integer)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  seq integer;
BEGIN
  INSERT INTO public.customer_invoice_counters AS c (user_id, prefix, year, last_seq)
  VALUES (p_user_id, p_prefix, p_year, 1)
  ON CONFLICT (user_id, prefix, year) DO UPDATE SET last_seq = c.last_seq + 1
  RETURNING last_seq INTO seq;
  RETURN p_prefix || '-' || p_year::text || '-' || lpad(seq::text, GREATEST(3, length(seq::text)), '0');
END;
$$;

-- Gilt für jede neue Rechnung, auch bei direktem Einfügen einer älteren App-Version.
CREATE OR REPLACE FUNCTION public.guard_customer_invoice_create()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  parts text[];
BEGIN
  IF NEW.kind = 'storno' THEN
    NEW.number := public.allocate_customer_invoice_number(NEW.user_id, 'GS', EXTRACT(YEAR FROM NEW.invoice_date)::integer);
    NEW.snapshot := jsonb_set(NEW.snapshot, '{number}', to_jsonb(NEW.number));
    RETURN NEW;
  END IF;

  IF NEW.kind = 'schluss' AND EXISTS (
    SELECT 1 FROM public.customer_invoices s
    WHERE s.job_id = NEW.job_id AND s.user_id = NEW.user_id AND s.kind = 'schluss' AND s.status <> 'storniert'
  ) THEN
    RAISE EXCEPTION 'Es gibt bereits eine Schlussrechnung.';
  END IF;
  IF public.invoice_akonto_locked(NEW) THEN
    RAISE EXCEPTION 'Nach einer freigegebenen Schlussrechnung kann keine Akontorechnung mehr erstellt werden.';
  END IF;

  parts := regexp_match(NEW.number, '^(RE|GS)-([0-9]{4})-([0-9]{1,9})$');
  IF parts IS NOT NULL THEN
    INSERT INTO public.customer_invoice_counters AS c (user_id, prefix, year, last_seq)
    VALUES (NEW.user_id, parts[1], parts[2]::integer, parts[3]::integer)
    ON CONFLICT (user_id, prefix, year) DO UPDATE SET last_seq = GREATEST(c.last_seq, EXCLUDED.last_seq);
  END IF;
  RETURN NEW;
END;
$$;

-- Der Name sorgt dafür, dass diese Prüfung nach t_protect_customer_invoice läuft.
DROP TRIGGER IF EXISTS t_z_guard_customer_invoice_create ON public.customer_invoices;
CREATE TRIGGER t_z_guard_customer_invoice_create BEFORE INSERT ON public.customer_invoices
  FOR EACH ROW EXECUTE FUNCTION public.guard_customer_invoice_create();

-- Liefert true, wenn dieser Vorgang bereits gespeichert war.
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
    WHERE job_id = p_job_id AND user_id = uid AND kind = 'akonto' AND status <> 'storniert';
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

REVOKE EXECUTE ON FUNCTION public.allocate_customer_invoice_number(uuid, text, integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.guard_customer_invoice_create() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.create_customer_invoice(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.allocate_customer_invoice_number(uuid, text, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_customer_invoice(uuid, uuid, jsonb) TO authenticated, service_role;
