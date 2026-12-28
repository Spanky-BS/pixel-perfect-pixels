/* eslint-disable @typescript-eslint/no-explicit-any */
/** In-memory Supabase stand-in for batch-save tests, with injectable write failures. */
import { releaseOfferInDb } from "./offer-release-db";

export type Row = any;

export type Fault = {
  table: string;
  op?: "insert" | "update" | "delete" | "select";
  /** Let the write land but report a lost response. */
  lostResponse?: boolean;
};

export function createBatchDb() {
  let seq = 0;
  const db = {
    tables: {} as any,
    faults: [] as Fault[],
    writes: [] as Array<{ table: string; op: string }>,
    delay: 0,
    calls: [] as Array<{ name: string; args: Row }>,
    rows(table: string): Row[] {
      return (db.tables[table] ??= []);
    },
    reset(tables: Record<string, Row[]> = {}) {
      db.tables = structuredClone(tables);
      db.faults = [];
      db.writes = [];
      db.delay = 0;
      db.calls = [];
    },
    takeFault(table: string, op: string) {
      const i = db.faults.findIndex((f) => f.table === table && (f.op ?? op) === op && (f.op || op !== "select"));
      return i < 0 ? null : db.faults.splice(i, 1)[0]!;
    },
    nextId(table: string) {
      return `${table}-${++seq}`;
    },
    stamp() {
      return new Date(Date.parse("2026-12-27T10:00:00Z") + ++seq).toISOString();
    },
    client: {} as any,
  };

  function from(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "select" | "insert" | "update" | "delete" = "select";
    let payload: any;
    let order: { col: string; asc: boolean } | null = null;
    let max = Infinity;
    let single = false;
    let cols = "*";
    const exec = () => {
      const fault = db.takeFault(table, op);
      if (fault && !fault.lostResponse) return { data: null, error: { message: "connection reset" }, count: null };
      let hit = db.rows(table).filter((r) => filters.every((f) => f(r)));
      if (op !== "select") db.writes.push({ table, op });
      if (op === "insert") {
        const list = Array.isArray(payload) ? payload : [payload];
        if (list.some((r: Row) => r.id && db.rows(table).some((x) => x.id === r.id))) {
          return { data: null, error: { code: "23505", message: "duplicate key" }, count: null };
        }
        hit = list.map((r: Row) => ({ id: db.nextId(table), created_at: db.stamp(), ...structuredClone(r) }));
        db.rows(table).push(...hit);
      } else if (op === "update") {
        for (const r of hit) {
          Object.assign(r, structuredClone(payload));
          // Mirrors the touch_updated_at trigger on jobs.
          if (table === "jobs") r.updated_at = db.stamp();
        }
      } else if (op === "delete") {
        db.tables[table] = db.rows(table).filter((r) => !hit.includes(r));
      } else {
        if (order) {
          const { col, asc } = order;
          hit = [...hit].sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (asc ? 1 : -1));
        }
        hit = hit.slice(0, max);
      }
      if (fault?.lostResponse) return { data: null, error: { message: "Failed to fetch" }, count: null };
      const data = structuredClone(hit).map((r) => {
        if (table === "cost_estimates" && cols.includes("cost_estimate_items")) {
          r.cost_estimate_items = structuredClone(db.rows("cost_estimate_items").filter((i) => i.estimate_id === r.id));
        }
        if (table === "material_requirements" && cols.includes("material_categories")) {
          r.material_categories = db.rows("material_categories").find((c) => c.id === r.category_id) ?? null;
        }
        return r;
      });
      return { data: single ? (data[0] ?? null) : data, error: null, count: data.length };
    };
    const chain: any = {
      select: (c?: string) => ((cols = c ?? "*"), chain),
      insert: (p: unknown) => ((op = "insert"), (payload = p), chain),
      update: (p: unknown) => ((op = "update"), (payload = p), chain),
      delete: () => ((op = "delete"), chain),
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), chain),
      neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), chain),
      in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), chain),
      order: (col: string, o?: { ascending?: boolean }) => ((order ??= { col, asc: o?.ascending !== false }), chain),
      limit: (n: number) => ((max = n), chain),
      maybeSingle: () => ((single = true), chain),
      single: () => ((single = true), chain),
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
        new Promise((r) => setTimeout(r, db.delay)).then(exec).then(resolve, reject),
    };
    return chain;
  }

  // Mirrors the transactional functions of migration 0023: a failure leaves every table untouched.
  async function rpc(name: string, args: Row) {
    await new Promise((r) => setTimeout(r, db.delay));
    db.calls.push({ name, args: structuredClone(args) });
    const before = structuredClone(db.tables);
    let lost = false;
    const touch = (table: string, op: "insert" | "update" | "delete") => {
      const fault = db.takeFault(table, op);
      if (fault?.lostResponse) lost = true;
      else if (fault) throw new Error("connection reset");
      db.writes.push({ table, op });
    };
    const insert = (table: string, row: Row) => {
      touch(table, "insert");
      const next = { id: db.nextId(table), created_at: db.stamp(), ...structuredClone(row) };
      db.rows(table).push(next);
      return next;
    };
    const update = (table: string, id: string, patch: Row) => {
      touch(table, "update");
      const row = db.rows(table).find((r) => r.id === id);
      if (!row) throw new Error(`${table} ${id} fehlt`);
      Object.assign(row, structuredClone(patch));
    };
    const remove = (table: string, ids: string[]) => {
      if (!ids.length) return;
      touch(table, "delete");
      db.tables[table] = db.rows(table).filter((r) => !ids.includes(r.id));
    };
    const begin = (jobId: string) => {
      if (db.rows("save_operations").some((o) => o.operation_id === args.p_operation_id)) return true;
      db.rows("save_operations").push({ operation_id: args.p_operation_id, job_id: jobId, kind: name });
      return false;
    };
    const p: Row = args.p_payload ?? {};
    const jobId: string = args.p_job_id;
    const positions = (source: string) => {
      for (const r of p.labour_inserts ?? []) insert("labour_items", { ...r, job_id: jobId, source });
      for (const r of p.material_inserts ?? []) insert("material_requirements", { ...r, job_id: jobId, source, status: "Offen", product_id: null });
      for (const r of p.labour_updates ?? []) update("labour_items", r.id, { hours: r.hours });
      for (const r of p.material_updates ?? []) update("material_requirements", r.id, { quantity: r.quantity, unit: r.unit });
    };
    const match = (itemId: string, m: Row) => {
      const item = db.rows("supplier_invoice_items").find((r) => r.id === itemId)!;
      if (item.review_status === "erledigt") return true;
      const inv = db.rows("supplier_invoices").find((r) => r.id === item.invoice_id)!;
      let pid = m.product_id;
      let pricePid = m.price_product_id;
      if (m.new_product) {
        pid = pricePid = insert("products", { name: m.new_product, purchase_price: m.price, source: "invoice", active: true }).id;
      }
      if (m.price_mode !== "none" && pricePid) {
        if (m.price_mode !== "date") insert("product_price_history", { product_id: pricePid, purchase_price: m.price, supplier_invoice_id: inv.id });
        if (m.price_mode === "apply_master") update("products", pricePid, { purchase_price: m.price, last_purchase_date: inv.invoice_date });
        else if (m.price_mode !== "history") update("products", pricePid, { last_purchase_date: inv.invoice_date });
      }
      update("supplier_invoice_items", itemId, {
        review_status: m.review_status,
        ...(pid ? { product_id: pid } : {}),
        ...("match_kind" in m ? { match_kind: m.match_kind } : {}),
        ...("matched_product_id" in m ? { matched_product_id: m.matched_product_id } : {}),
        ...(m.price_decision ? { price_decision: m.price_decision } : {}),
      });
      return false;
    };
    const handlers: Record<string, () => any> = {
      release_offer: () => structuredClone(releaseOfferInDb(db.rows("quotations"), args, {
        insert: (row) => insert("quotations", row), update: (id, patch) => update("quotations", id, patch), stamp: db.stamp,
      })),
      save_service_capture: () => {
        if (begin(jobId)) return true;
        for (const r of p.labour ?? []) insert("service_labour_entries", { ...r, job_id: jobId });
        for (const r of p.material ?? []) insert("service_material_entries", { ...r, job_id: jobId });
        for (const r of p.extras ?? []) insert("service_additional_costs", { ...r, job_id: jobId, quantity: 1 });
        if (p.vehicle != null) {
          const row = db.rows("service_additional_costs").find((r) => r.job_id === jobId && r.kind === "Fahrzeugpauschale");
          const v = { kind: "Fahrzeugpauschale", description: "Fahrzeugpauschale", quantity: 1, price: p.vehicle };
          if (row) update("service_additional_costs", row.id, v);
          else insert("service_additional_costs", { ...v, job_id: jobId });
        }
        if (p.notes != null) update("jobs", jobId, { completion_notes: p.notes });
        return false;
      },
      save_execution_entries: () => {
        if (begin(jobId)) return true;
        for (const { extra, ...r } of p.entries ?? []) {
          const labourId = extra ? insert("labour_items", { ...extra, job_id: jobId, hours: 0, source: "execution" }).id : r.labour_item_id;
          insert("labour_time_entries", { ...r, job_id: jobId, labour_item_id: labourId });
        }
        for (const m of p.materials ?? []) {
          if (m.material_id) update("material_requirements", m.material_id, { actual_quantity: m.quantity });
          else insert("material_requirements", { job_id: jobId, description: m.description, quantity: 0, actual_quantity: m.quantity, unit: m.unit, source: "execution" });
        }
        return false;
      },
      save_cost_estimate: () => {
        if (begin(jobId)) return true;
        if (p.expected) {
          const labour = db.rows("labour_items").filter((r) => r.job_id === jobId);
          const material = db.rows("material_requirements").filter((r) => r.job_id === jobId);
          const changed = labour.length !== p.expected.labour.length || material.length !== p.expected.material.length
            || p.expected.labour.some((x: Row) => !labour.some((r) => r.id === x.id && r.description === x.description && Number(r.hours) === Number(x.hours)))
            || p.expected.material.some((x: Row) => !material.some((r) => r.id === x.id && r.description === x.description && Number(r.quantity) === Number(x.quantity)));
          if (changed) throw new Error("Positionen wurden inzwischen geändert");
        }
        positions("estimate");
        remove("labour_items", p.labour_deletes ?? []);
        remove("material_requirements", p.material_deletes ?? []);
        let est = db.rows("cost_estimates").find((r) => r.job_id === jobId);
        if (est) update("cost_estimates", est.id, { notes: p.estimate.notes });
        else est = insert("cost_estimates", { job_id: jobId, version: 1, tolerance: p.estimate.tolerance, notes: p.estimate.notes, visibility: "intern" });
        p.estimate.sections.forEach((sec: Row, i: number) => {
          const item = db.rows("cost_estimate_items").find((r) => r.estimate_id === est!.id && r.section === sec.section && r.description === sec.section);
          if (item) update("cost_estimate_items", item.id, { amount: sec.amount });
          else insert("cost_estimate_items", { estimate_id: est!.id, section: sec.section, description: sec.section, amount: sec.amount, sort_order: i });
        });
        return false;
      },
      save_proposal_decisions: () => {
        if (begin(jobId)) return true;
        const meta = db.rows("ai_suggestions").filter((r) => r.job_id === jobId && r.kind === "meta").at(-1);
        const decided = { ...(meta?.payload?.[p.stage] ?? {}) };
        if ((p.open_keys ?? []).some((k: string) => decided[k])) throw new Error("Vorschlag wurde bereits entschieden");
        positions(p.stage === "grobkosten" ? "estimate" : "ai");
        for (const r of p.revisions ?? []) insert("ai_suggestions", { ...r, job_id: jobId, state: "pending" });
        let changed = false;
        for (const d of p.decisions ?? []) {
          for (const id of d.row_ids) {
            const row = db.rows("ai_suggestions").find((r) => r.id === id)!;
            update("ai_suggestions", id, { payload: { ...row.payload, [`entscheid_${p.stage}`]: d.decision } });
          }
          for (const k of d.keys) { decided[k] = d.decision; changed = true; }
        }
        if (changed) {
          if (meta) update("ai_suggestions", meta.id, { payload: { ...meta.payload, [p.stage]: decided } });
          else insert("ai_suggestions", { job_id: jobId, kind: "meta", state: "accepted", payload: { [p.stage]: decided } });
        }
        return false;
      },
      save_supplier_invoice_extraction: () => {
        const inv = db.rows("supplier_invoices").find((r) => r.id === args.p_invoice_id)!;
        if (begin(inv.job_id)) return true;
        if (inv.review_status === "bestaetigt" || inv.included_in_costs) throw new Error("Rechnung bereits bestätigt");
        remove("supplier_invoice_items", db.rows("supplier_invoice_items").filter((r) => r.invoice_id === inv.id).map((r) => r.id));
        args.p_items.forEach((r: Row, i: number) => insert("supplier_invoice_items", { ...r, invoice_id: inv.id, sort_order: i, review_status: "offen" }));
        update("supplier_invoices", inv.id, args.p_header);
        return false;
      },
      save_supplier_invoice_review: () => {
        const inv = db.rows("supplier_invoices").find((r) => r.id === args.p_invoice_id)!;
        if (begin(inv.job_id)) return true;
        if (p.confirm && inv.review_status === "bestaetigt") throw new Error("Rechnung bereits bestätigt");
        update("supplier_invoices", inv.id, p.header);
        for (const { id, ...r } of p.items ?? []) update("supplier_invoice_items", id, r);
        if (p.confirm) {
          update("supplier_invoices", inv.id, { review_status: "bestaetigt", included_in_costs: true, ...(inv.extraction_status === "wird_gelesen" ? { extraction_status: "manuelle_pruefung" } : {}) });
          for (const m of p.matches ?? []) match(m.id, m);
        }
        return false;
      },
      apply_supplier_invoice_match: () => match(args.p_item_id, p),
    };
    try {
      const data = handlers[name]!();
      if (lost) return { data: null, error: { message: "Failed to fetch" } };
      return { data, error: null };
    } catch (e) {
      db.tables = before;
      const message = (e as Error).message;
      return { data: null, error: message === "connection reset" ? { message } : { message, code: "P0001" } };
    }
  }

  db.client = {
    from,
    rpc,
    storage: {
      from: () => ({
        createSignedUrl: async () => ({ data: { signedUrl: "https://example.test/x" }, error: null }),
        createSignedUrls: async () => ({ data: [], error: null }),
        download: async () => ({ data: null, error: { message: "none" } }),
      }),
    },
  };
  return db;
}
