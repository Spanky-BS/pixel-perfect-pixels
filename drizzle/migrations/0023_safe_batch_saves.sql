-- Auftrag 09: Zusammengehörige Speichervorgänge laufen in einer Transaktion.
-- Eine stabile Vorgangs-ID verhindert doppelte Einträge bei Wiederholungen.
-- Alle Funktionen laufen mit den Rechten des angemeldeten Benutzers (RLS bleibt aktiv).
-- Bestehende Daten werden nicht verändert.

CREATE TABLE IF NOT EXISTS public.save_operations (
  user_id uuid NOT NULL DEFAULT auth.uid(),
  operation_id uuid NOT NULL,
  job_id uuid NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
  kind text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, operation_id)
);
CREATE INDEX IF NOT EXISTS save_operations_job_idx ON public.save_operations(job_id);
GRANT SELECT, INSERT ON public.save_operations TO authenticated;
GRANT ALL ON public.save_operations TO service_role;
ALTER TABLE public.save_operations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "own save operations" ON public.save_operations;
CREATE POLICY "own save operations" ON public.save_operations
  FOR ALL TO authenticated USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- Locks the job and records the operation. Returns true when this operation was already saved.
CREATE OR REPLACE FUNCTION public.begin_save_operation(p_job_id uuid, p_operation_id uuid, p_kind text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  done public.save_operations%ROWTYPE;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Nicht angemeldet';
  END IF;
  IF p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Vorgangs-ID fehlt';
  END IF;
  PERFORM 1 FROM public.jobs WHERE id = p_job_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auftrag nicht gefunden';
  END IF;
  INSERT INTO public.save_operations (user_id, operation_id, job_id, kind)
  VALUES (uid, p_operation_id, p_job_id, p_kind)
  ON CONFLICT (user_id, operation_id) DO NOTHING;
  IF FOUND THEN
    RETURN false;
  END IF;
  SELECT * INTO done FROM public.save_operations WHERE user_id = uid AND operation_id = p_operation_id;
  IF done.job_id IS DISTINCT FROM p_job_id OR done.kind IS DISTINCT FROM p_kind THEN
    RAISE EXCEPTION 'Vorgangs-ID gehört zu einem anderen Vorgang';
  END IF;
  RETURN true;
END;
$$;

-- Regie: KI-Übernahme und Spracheingabe.
CREATE OR REPLACE FUNCTION public.save_service_capture(p_job_id uuid, p_operation_id uuid, p_payload jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  vehicle numeric := (p_payload->>'vehicle')::numeric;
  vehicle_id uuid;
  job_notes text := p_payload->>'notes';
BEGIN
  IF public.begin_save_operation(p_job_id, p_operation_id, 'service') THEN
    RETURN true;
  END IF;

  INSERT INTO public.service_labour_entries (user_id, job_id, description, hours, hourly_rate, technician, start_at, created_at)
  SELECT uid, p_job_id, COALESCE(e->>'description', ''), (e->>'hours')::numeric, (e->>'hourly_rate')::numeric,
         e->>'technician', (e->>'start_at')::timestamptz, now() + i * interval '1 microsecond'
  FROM jsonb_array_elements(COALESCE(p_payload->'labour', '[]'::jsonb)) WITH ORDINALITY AS t(e, i);

  INSERT INTO public.service_material_entries (user_id, job_id, description, quantity, unit, sales_price, created_at)
  SELECT uid, p_job_id, COALESCE(e->>'description', ''), (e->>'quantity')::numeric, COALESCE(e->>'unit', 'Stk'),
         (e->>'sales_price')::numeric, now() + i * interval '1 microsecond'
  FROM jsonb_array_elements(COALESCE(p_payload->'material', '[]'::jsonb)) WITH ORDINALITY AS t(e, i);

  INSERT INTO public.service_additional_costs (user_id, job_id, kind, description, quantity, price, created_at)
  SELECT uid, p_job_id, COALESCE(e->>'kind', 'Sonstiges'), COALESCE(e->>'description', ''), 1,
         (e->>'price')::numeric, now() + i * interval '1 microsecond'
  FROM jsonb_array_elements(COALESCE(p_payload->'extras', '[]'::jsonb)) WITH ORDINALITY AS t(e, i);

  IF vehicle IS NOT NULL THEN
    SELECT id INTO vehicle_id FROM public.service_additional_costs
    WHERE job_id = p_job_id AND user_id = uid AND kind IN ('Fahrzeugpauschale', 'Anfahrt')
    ORDER BY (kind = 'Fahrzeugpauschale') DESC, created_at, id
    LIMIT 1;
    IF vehicle_id IS NOT NULL THEN
      UPDATE public.service_additional_costs
      SET kind = 'Fahrzeugpauschale', description = 'Fahrzeugpauschale', quantity = 1, price = vehicle
      WHERE id = vehicle_id AND job_id = p_job_id AND user_id = uid;
    ELSE
      INSERT INTO public.service_additional_costs (user_id, job_id, kind, description, quantity, price, created_at)
      VALUES (uid, p_job_id, 'Fahrzeugpauschale', 'Fahrzeugpauschale', 1, vehicle, now() + interval '1 millisecond');
    END IF;
  END IF;

  IF job_notes IS NOT NULL THEN
    UPDATE public.jobs SET completion_notes = job_notes WHERE id = p_job_id AND user_id = uid;
  END IF;
  RETURN false;
END;
$$;

-- Projekt: Arbeitszeit, Zusatzarbeit und Ist-Material.
CREATE OR REPLACE FUNCTION public.save_execution_entries(p_job_id uuid, p_operation_id uuid, p_payload jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  e jsonb;
  x jsonb;
  i integer := 0;
  labour_id uuid;
  material_id uuid;
BEGIN
  IF public.begin_save_operation(p_job_id, p_operation_id, 'execution') THEN
    RETURN true;
  END IF;

  FOR e IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'entries', '[]'::jsonb)) LOOP
    i := i + 1;
    labour_id := (e->>'labour_item_id')::uuid;
    x := e->'extra';
    IF x IS NOT NULL AND jsonb_typeof(x) = 'object' THEN
      INSERT INTO public.labour_items (user_id, job_id, description, hours, hourly_rate, notes, source, sort_order)
      VALUES (uid, p_job_id, COALESCE(x->>'description', ''), 0, (x->>'hourly_rate')::numeric, x->>'notes', 'execution',
              COALESCE((x->>'sort_order')::integer, 0))
      RETURNING id INTO labour_id;
    ELSIF labour_id IS NOT NULL THEN
      PERFORM 1 FROM public.labour_items WHERE id = labour_id AND job_id = p_job_id AND user_id = uid;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Arbeitsposition nicht gefunden';
      END IF;
    END IF;
    INSERT INTO public.labour_time_entries (user_id, job_id, labour_item_id, hours, notes, technician, worked_on, created_at)
    VALUES (uid, p_job_id, labour_id, (e->>'hours')::numeric, e->>'notes', e->>'technician', (e->>'worked_on')::date,
            now() + i * interval '1 microsecond');
  END LOOP;

  FOR e IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'materials', '[]'::jsonb)) LOOP
    material_id := (e->>'material_id')::uuid;
    IF material_id IS NOT NULL THEN
      UPDATE public.material_requirements SET actual_quantity = (e->>'quantity')::numeric
      WHERE id = material_id AND job_id = p_job_id AND user_id = uid;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Materialposition nicht gefunden';
      END IF;
    ELSE
      INSERT INTO public.material_requirements (user_id, job_id, description, quantity, actual_quantity, unit, source, status, sort_order)
      VALUES (uid, p_job_id, COALESCE(e->>'description', ''), 0, (e->>'quantity')::numeric, COALESCE(e->>'unit', 'Stk'),
              'execution', 'Offen', COALESCE((e->>'sort_order')::integer, 0));
    END IF;
  END LOOP;
  RETURN false;
END;
$$;

-- Shared writer for labour and material positions of Grobkosten and Offerte.
CREATE OR REPLACE FUNCTION public.write_job_positions(p_job_id uuid, p_source text, p_payload jsonb, p_only_source boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  e jsonb;
  cat uuid;
BEGIN
  PERFORM 1 FROM public.jobs WHERE id = p_job_id AND user_id = uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auftrag nicht gefunden';
  END IF;
  INSERT INTO public.labour_items (user_id, job_id, description, hours, hourly_rate, notes, rubric, source, sort_order)
  SELECT uid, p_job_id, r.description, r.hours, r.hourly_rate, r.notes, r.rubric, p_source, COALESCE(r.sort_order, 0)
  FROM jsonb_to_recordset(COALESCE(p_payload->'labour_inserts', '[]'::jsonb))
    AS r(description text, hours numeric, hourly_rate numeric, notes text, rubric text, sort_order integer);

  FOR e IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'material_inserts', '[]'::jsonb)) LOOP
    cat := (e->>'category_id')::uuid;
    IF cat IS NOT NULL THEN
      PERFORM 1 FROM public.material_categories WHERE id = cat AND user_id = uid;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Materialkategorie nicht gefunden';
      END IF;
    END IF;
    INSERT INTO public.material_requirements (user_id, job_id, description, quantity, unit, notes, rubric, category_id,
      preferred_brand, dimensions, finish, status, source, sort_order)
    VALUES (uid, p_job_id, e->>'description', (e->>'quantity')::numeric, COALESCE(e->>'unit', 'Stk'), e->>'notes', e->>'rubric', cat,
      e->>'preferred_brand', e->>'dimensions', e->>'finish', 'Offen', p_source, COALESCE((e->>'sort_order')::integer, 0));
  END LOOP;

  FOR e IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'labour_updates', '[]'::jsonb)) LOOP
    UPDATE public.labour_items SET hours = (e->>'hours')::numeric
    WHERE id = (e->>'id')::uuid AND job_id = p_job_id AND user_id = uid AND (NOT p_only_source OR source = p_source);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Arbeitsposition nicht gefunden';
    END IF;
  END LOOP;

  FOR e IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'material_updates', '[]'::jsonb)) LOOP
    UPDATE public.material_requirements SET quantity = (e->>'quantity')::numeric, unit = e->>'unit'
    WHERE id = (e->>'id')::uuid AND job_id = p_job_id AND user_id = uid AND (NOT p_only_source OR source = p_source);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Materialposition nicht gefunden';
    END IF;
  END LOOP;
END;
$$;

-- Grobkosten: Arbeitszeilen und Schätzbeträge gemeinsam.
CREATE OR REPLACE FUNCTION public.save_cost_estimate(p_job_id uuid, p_operation_id uuid, p_payload jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  expected jsonb := p_payload->'expected';
  est jsonb := p_payload->'estimate';
  est_id uuid;
  item_id uuid;
  s record;
BEGIN
  IF public.begin_save_operation(p_job_id, p_operation_id, 'estimate') THEN
    RETURN true;
  END IF;

  -- The amounts were calculated from these rows; a change in between must not be overwritten.
  IF expected IS NOT NULL AND jsonb_typeof(expected) = 'object' THEN
    IF (SELECT count(*) FROM public.labour_items WHERE job_id = p_job_id AND user_id = uid)
         <> jsonb_array_length(COALESCE(expected->'labour', '[]'::jsonb))
       OR EXISTS (
         SELECT 1 FROM jsonb_to_recordset(COALESCE(expected->'labour', '[]'::jsonb))
           AS x(id uuid, description text, hours numeric, hourly_rate numeric, source text)
         LEFT JOIN public.labour_items l ON l.id = x.id AND l.job_id = p_job_id AND l.user_id = uid
         WHERE l.id IS NULL OR l.description IS DISTINCT FROM x.description OR x.hours IS NULL OR abs(l.hours - x.hours) > 0.000001
            OR x.hourly_rate IS NULL OR abs(l.hourly_rate - x.hourly_rate) > 0.000001 OR l.source IS DISTINCT FROM x.source)
       OR (SELECT count(*) FROM public.material_requirements WHERE job_id = p_job_id AND user_id = uid)
         <> jsonb_array_length(COALESCE(expected->'material', '[]'::jsonb))
       OR EXISTS (
         SELECT 1 FROM jsonb_to_recordset(COALESCE(expected->'material', '[]'::jsonb))
           AS x(id uuid, description text, quantity numeric, source text, category_id uuid, product_id uuid)
         LEFT JOIN public.material_requirements m ON m.id = x.id AND m.job_id = p_job_id AND m.user_id = uid
         WHERE m.id IS NULL OR m.description IS DISTINCT FROM x.description OR x.quantity IS NULL OR abs(m.quantity - x.quantity) > 0.000001
            OR m.source IS DISTINCT FROM x.source OR m.category_id IS DISTINCT FROM x.category_id
            OR m.product_id IS DISTINCT FROM x.product_id)
    THEN
      RAISE EXCEPTION 'Positionen wurden inzwischen geändert';
    END IF;
  END IF;

  PERFORM public.write_job_positions(p_job_id, 'estimate', p_payload, true);

  DELETE FROM public.labour_items
  WHERE job_id = p_job_id AND user_id = uid AND source = 'estimate'
    AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(p_payload->'labour_deletes', '[]'::jsonb)));
  DELETE FROM public.material_requirements
  WHERE job_id = p_job_id AND user_id = uid AND source = 'estimate'
    AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(p_payload->'material_deletes', '[]'::jsonb)));

  SELECT id INTO est_id FROM public.cost_estimates
  WHERE job_id = p_job_id AND user_id = uid
  ORDER BY version DESC, created_at DESC
  LIMIT 1;
  IF est_id IS NULL THEN
    INSERT INTO public.cost_estimates (user_id, job_id, version, tolerance, notes)
    VALUES (uid, p_job_id, 1, COALESCE((est->>'tolerance')::numeric, 20), est->>'notes')
    RETURNING id INTO est_id;
  ELSE
    UPDATE public.cost_estimates SET notes = est->>'notes' WHERE id = est_id AND user_id = uid;
  END IF;

  FOR s IN
    SELECT value->>'section' AS section, (value->>'amount')::numeric AS amount, (ordinality - 1)::integer AS sort_order
    FROM jsonb_array_elements(COALESCE(est->'sections', '[]'::jsonb)) WITH ORDINALITY
  LOOP
    item_id := NULL;
    SELECT id INTO item_id FROM public.cost_estimate_items
    WHERE estimate_id = est_id AND user_id = uid AND section = s.section AND description = s.section
    ORDER BY sort_order, created_at
    LIMIT 1;
    IF item_id IS NOT NULL THEN
      UPDATE public.cost_estimate_items SET amount = s.amount WHERE id = item_id AND user_id = uid;
    ELSE
      INSERT INTO public.cost_estimate_items (user_id, estimate_id, section, description, amount, sort_order)
      VALUES (uid, est_id, s.section, s.section, s.amount, s.sort_order);
    END IF;
  END LOOP;
  RETURN false;
END;
$$;

-- KI-Vorschläge: Positionen und Entscheide gemeinsam.
CREATE OR REPLACE FUNCTION public.save_proposal_decisions(p_job_id uuid, p_operation_id uuid, p_payload jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  stage text := p_payload->>'stage';
  field text;
  d jsonb;
  k text;
  meta_id uuid;
  meta jsonb;
  decided jsonb;
  changes jsonb := '{}'::jsonb;
BEGIN
  IF stage IS NULL OR stage NOT IN ('offerte', 'grobkosten') THEN
    RAISE EXCEPTION 'Unbekannte Stufe';
  END IF;
  field := 'entscheid_' || stage;
  IF public.begin_save_operation(p_job_id, p_operation_id, 'proposal_' || stage) THEN
    RETURN true;
  END IF;

  IF stage = 'offerte' AND EXISTS (
    SELECT 1 FROM public.quotations WHERE job_id = p_job_id AND user_id = uid AND status IN ('Versendet', 'Bestätigt')
  ) THEN
    RAISE EXCEPTION 'Offerte ist versendet oder bestätigt';
  END IF;

  SELECT id, payload INTO meta_id, meta FROM public.ai_suggestions
  WHERE job_id = p_job_id AND user_id = uid AND kind = 'meta'
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;
  IF meta IS NULL OR jsonb_typeof(meta) <> 'object' THEN
    meta := '{}'::jsonb;
  END IF;
  SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb) INTO decided
  FROM jsonb_each(CASE WHEN jsonb_typeof(meta->stage) = 'object' THEN meta->stage ELSE '{}'::jsonb END)
  WHERE value IN ('"uebernommen"'::jsonb, '"verworfen"'::jsonb);

  FOR k IN SELECT value FROM jsonb_array_elements_text(COALESCE(p_payload->'open_keys', '[]'::jsonb)) LOOP
    IF decided ? k THEN
      RAISE EXCEPTION 'Vorschlag wurde bereits entschieden';
    END IF;
  END LOOP;

  PERFORM public.write_job_positions(p_job_id, CASE WHEN stage = 'grobkosten' THEN 'estimate' ELSE 'ai' END, p_payload, false);

  INSERT INTO public.ai_suggestions (user_id, job_id, kind, state, payload)
  SELECT uid, p_job_id, r.kind, 'pending', r.payload
  FROM jsonb_to_recordset(COALESCE(p_payload->'revisions', '[]'::jsonb)) AS r(kind text, payload jsonb);

  FOR d IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'decisions', '[]'::jsonb)) LOOP
    IF d->>'decision' NOT IN ('uebernommen', 'verworfen') THEN
      RAISE EXCEPTION 'Unbekannter Entscheid';
    END IF;
    UPDATE public.ai_suggestions
    SET payload = (CASE WHEN jsonb_typeof(payload) = 'object' THEN payload ELSE '{}'::jsonb END)
                  || jsonb_build_object(field, d->>'decision')
    WHERE job_id = p_job_id AND user_id = uid AND kind IN ('labour', 'material')
      AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(COALESCE(d->'row_ids', '[]'::jsonb)));
    FOR k IN SELECT value FROM jsonb_array_elements_text(COALESCE(d->'keys', '[]'::jsonb)) LOOP
      changes := changes || jsonb_build_object(k, d->>'decision');
    END LOOP;
  END LOOP;

  IF changes <> '{}'::jsonb THEN
    meta := meta || jsonb_build_object(stage, decided || changes);
    IF meta_id IS NOT NULL THEN
      UPDATE public.ai_suggestions SET payload = meta WHERE id = meta_id AND user_id = uid;
    ELSE
      INSERT INTO public.ai_suggestions (user_id, job_id, kind, state, payload)
      VALUES (uid, p_job_id, 'meta', 'accepted', meta);
    END IF;
  END IF;
  RETURN false;
END;
$$;

-- Lieferantenrechnung: ausgelesener Kopf und Positionen gemeinsam.
CREATE OR REPLACE FUNCTION public.save_supplier_invoice_extraction(p_invoice_id uuid, p_operation_id uuid, p_header jsonb, p_items jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  jid uuid;
  inv public.supplier_invoices%ROWTYPE;
BEGIN
  SELECT job_id INTO jid FROM public.supplier_invoices WHERE id = p_invoice_id AND user_id = uid;
  IF jid IS NULL THEN
    RAISE EXCEPTION 'Rechnung nicht gefunden';
  END IF;
  IF public.begin_save_operation(jid, p_operation_id, 'invoice_extraction:' || p_invoice_id::text) THEN
    RETURN true;
  END IF;
  SELECT * INTO inv FROM public.supplier_invoices WHERE id = p_invoice_id AND user_id = uid FOR UPDATE;
  IF inv.id IS NULL THEN
    RAISE EXCEPTION 'Rechnung nicht gefunden';
  END IF;
  -- A late AI result must never replace a confirmed or costed invoice.
  IF inv.review_status = 'bestaetigt' OR inv.included_in_costs THEN
    RAISE EXCEPTION 'Rechnung bereits bestätigt';
  END IF;

  DELETE FROM public.supplier_invoice_items WHERE invoice_id = p_invoice_id AND user_id = uid;
  INSERT INTO public.supplier_invoice_items (user_id, invoice_id, sort_order, supplier_article_no, manufacturer,
    manufacturer_article_no, description, quantity, unit, unit_price, discount, net_total, confidence, review_status)
  SELECT uid, p_invoice_id, (ordinality - 1)::integer, value->>'supplier_article_no', value->>'manufacturer',
    value->>'manufacturer_article_no', COALESCE(value->>'description', ''), COALESCE((value->>'quantity')::numeric, 1),
    COALESCE(value->>'unit', 'Stk'), (value->>'unit_price')::numeric, (value->>'discount')::numeric,
    (value->>'net_total')::numeric, value->>'confidence', 'offen'
  FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) WITH ORDINALITY;

  UPDATE public.supplier_invoices SET
    supplier_name = p_header->>'supplier_name',
    invoice_number = p_header->>'invoice_number',
    invoice_date = (p_header->>'invoice_date')::date,
    currency = COALESCE(p_header->>'currency', 'CHF'),
    net_total = (p_header->>'net_total')::numeric,
    vat_amount = (p_header->>'vat_amount')::numeric,
    gross_total = (p_header->>'gross_total')::numeric,
    extraction_confidence = p_header->>'extraction_confidence',
    extraction_status = p_header->>'extraction_status',
    notes = p_header->>'notes'
  WHERE id = p_invoice_id AND user_id = uid;
  RETURN false;
END;
$$;

-- One product decision for an invoice line. A finished line is never applied twice.
CREATE OR REPLACE FUNCTION public.apply_supplier_invoice_match(p_item_id uuid, p_payload jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  it public.supplier_invoice_items%ROWTYPE;
  inv public.supplier_invoices%ROWTYPE;
  prod public.products%ROWTYPE;
  pid uuid := (p_payload->>'product_id')::uuid;
  price_pid uuid := (p_payload->>'price_product_id')::uuid;
  mode text := COALESCE(p_payload->>'price_mode', 'none');
  ek numeric := (p_payload->>'price')::numeric;
  next_status text := COALESCE(p_payload->>'review_status', 'erledigt');
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Nicht angemeldet';
  END IF;
  SELECT i.* INTO inv FROM public.supplier_invoices i
  JOIN public.supplier_invoice_items x ON x.invoice_id = i.id
  WHERE x.id = p_item_id AND i.user_id = uid AND x.user_id = uid;
  IF inv.id IS NULL THEN
    RAISE EXCEPTION 'Rechnungsposition nicht gefunden';
  END IF;
  PERFORM 1 FROM public.jobs WHERE id = inv.job_id AND user_id = uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Auftrag nicht gefunden';
  END IF;
  SELECT * INTO it FROM public.supplier_invoice_items WHERE id = p_item_id AND user_id = uid FOR UPDATE;
  IF it.review_status = 'erledigt' THEN
    RETURN true;
  END IF;

  IF p_payload ? 'new_product' THEN
    INSERT INTO public.products (user_id, name, manufacturer, manufacturer_article_no, supplier_name, supplier_article_no,
      unit, purchase_price, last_purchase_date, source)
    VALUES (uid, p_payload->>'new_product', it.manufacturer, it.manufacturer_article_no, inv.supplier_name, it.supplier_article_no,
      COALESCE(NULLIF(it.unit, ''), 'Stk'), ek, inv.invoice_date, 'invoice')
    RETURNING id INTO pid;
    price_pid := pid;
  END IF;

  IF pid IS NOT NULL THEN
    PERFORM 1 FROM public.products WHERE id = pid AND user_id = uid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Produkt nicht gefunden';
    END IF;
  END IF;

  IF (p_payload->>'matched_product_id') IS NOT NULL THEN
    PERFORM 1 FROM public.products WHERE id = (p_payload->>'matched_product_id')::uuid AND user_id = uid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Produkt nicht gefunden';
    END IF;
  END IF;

  IF mode <> 'none' AND price_pid IS NOT NULL THEN
    SELECT * INTO prod FROM public.products WHERE id = price_pid AND user_id = uid FOR UPDATE;
    IF prod.id IS NULL THEN
      RAISE EXCEPTION 'Produkt nicht gefunden';
    END IF;
    IF mode = 'apply_master' AND prod.purchase_price IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.product_price_history h
      WHERE h.product_id = prod.id AND h.user_id = uid AND abs(h.purchase_price - prod.purchase_price) < 0.005
    ) THEN
      INSERT INTO public.product_price_history (user_id, product_id, supplier_name, purchase_price)
      VALUES (uid, prod.id, prod.supplier_name, prod.purchase_price);
    END IF;
    IF mode IN ('history', 'observe', 'apply_master') THEN
      INSERT INTO public.product_price_history (user_id, product_id, supplier_name, purchase_price, invoice_date, supplier_invoice_id, created_at)
      VALUES (uid, prod.id, inv.supplier_name, ek, inv.invoice_date, inv.id, now() + interval '1 microsecond');
    END IF;
    IF mode IN ('observe', 'date') THEN
      UPDATE public.products SET last_purchase_date = inv.invoice_date WHERE id = prod.id AND user_id = uid;
    ELSIF mode = 'apply_master' THEN
      UPDATE public.products SET last_purchase_date = inv.invoice_date, purchase_price = ek,
        supplier_name = COALESCE(NULLIF(inv.supplier_name, ''), supplier_name)
      WHERE id = prod.id AND user_id = uid;
    END IF;
  END IF;

  UPDATE public.supplier_invoice_items SET
    product_id = COALESCE(pid, product_id),
    match_kind = CASE WHEN p_payload ? 'match_kind' THEN p_payload->>'match_kind' ELSE match_kind END,
    matched_product_id = CASE WHEN p_payload ? 'matched_product_id' THEN (p_payload->>'matched_product_id')::uuid ELSE matched_product_id END,
    price_decision = COALESCE(p_payload->>'price_decision', price_decision),
    review_status = next_status
  WHERE id = p_item_id AND user_id = uid;
  RETURN false;
END;
$$;

-- Lieferantenrechnung prüfen und bestätigen, inklusive automatischem Produktabgleich.
CREATE OR REPLACE FUNCTION public.save_supplier_invoice_review(p_invoice_id uuid, p_operation_id uuid, p_payload jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  uid uuid := auth.uid();
  inv public.supplier_invoices%ROWTYPE;
  hd jsonb := p_payload->'header';
  e jsonb;
  confirming boolean := COALESCE((p_payload->>'confirm')::boolean, false);
BEGIN
  SELECT * INTO inv FROM public.supplier_invoices WHERE id = p_invoice_id AND user_id = uid;
  IF inv.id IS NULL THEN
    RAISE EXCEPTION 'Rechnung nicht gefunden';
  END IF;
  IF public.begin_save_operation(inv.job_id, p_operation_id, 'invoice_review:' || p_invoice_id::text) THEN
    RETURN true;
  END IF;
  SELECT * INTO inv FROM public.supplier_invoices WHERE id = p_invoice_id AND user_id = uid FOR UPDATE;
  IF confirming AND (inv.review_status = 'bestaetigt' OR inv.included_in_costs) THEN
    RAISE EXCEPTION 'Rechnung bereits bestätigt';
  END IF;

  UPDATE public.supplier_invoices SET
    supplier_name = hd->>'supplier_name',
    invoice_number = hd->>'invoice_number',
    invoice_date = (hd->>'invoice_date')::date,
    currency = COALESCE(NULLIF(hd->>'currency', ''), 'CHF'),
    net_total = (hd->>'net_total')::numeric,
    vat_amount = (hd->>'vat_amount')::numeric,
    gross_total = (hd->>'gross_total')::numeric
  WHERE id = p_invoice_id AND user_id = uid;

  FOR e IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'items', '[]'::jsonb)) LOOP
    UPDATE public.supplier_invoice_items SET
      description = e->>'description',
      manufacturer = e->>'manufacturer',
      manufacturer_article_no = e->>'manufacturer_article_no',
      supplier_article_no = e->>'supplier_article_no',
      quantity = (e->>'quantity')::numeric,
      unit = e->>'unit',
      unit_price = (e->>'unit_price')::numeric,
      discount = (e->>'discount')::numeric,
      net_total = (e->>'net_total')::numeric
    WHERE id = (e->>'id')::uuid AND invoice_id = p_invoice_id AND user_id = uid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Rechnungsposition nicht gefunden';
    END IF;
  END LOOP;

  IF confirming THEN
    UPDATE public.supplier_invoices SET review_status = 'bestaetigt', included_in_costs = true,
      extraction_status = CASE WHEN extraction_status = 'wird_gelesen' THEN 'manuelle_pruefung' ELSE extraction_status END
    WHERE id = p_invoice_id AND user_id = uid;
    FOR e IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'matches', '[]'::jsonb)) LOOP
      PERFORM 1 FROM public.supplier_invoice_items WHERE id = (e->>'id')::uuid AND invoice_id = p_invoice_id AND user_id = uid;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Rechnungsposition nicht gefunden';
      END IF;
      PERFORM public.apply_supplier_invoice_match((e->>'id')::uuid, e);
    END LOOP;
  END IF;
  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.begin_save_operation(uuid, uuid, text) FROM public;
REVOKE ALL ON FUNCTION public.save_service_capture(uuid, uuid, jsonb) FROM public;
REVOKE ALL ON FUNCTION public.save_execution_entries(uuid, uuid, jsonb) FROM public;
REVOKE ALL ON FUNCTION public.write_job_positions(uuid, text, jsonb, boolean) FROM public;
REVOKE ALL ON FUNCTION public.save_cost_estimate(uuid, uuid, jsonb) FROM public;
REVOKE ALL ON FUNCTION public.save_proposal_decisions(uuid, uuid, jsonb) FROM public;
REVOKE ALL ON FUNCTION public.save_supplier_invoice_extraction(uuid, uuid, jsonb, jsonb) FROM public;
REVOKE ALL ON FUNCTION public.apply_supplier_invoice_match(uuid, jsonb) FROM public;
REVOKE ALL ON FUNCTION public.save_supplier_invoice_review(uuid, uuid, jsonb) FROM public;

GRANT EXECUTE ON FUNCTION public.begin_save_operation(uuid, uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_service_capture(uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_execution_entries(uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.write_job_positions(uuid, text, jsonb, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_cost_estimate(uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_proposal_decisions(uuid, uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_supplier_invoice_extraction(uuid, uuid, jsonb, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.apply_supplier_invoice_match(uuid, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_supplier_invoice_review(uuid, uuid, jsonb) TO authenticated;
