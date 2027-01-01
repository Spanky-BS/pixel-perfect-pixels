/* eslint-disable @typescript-eslint/no-explicit-any */
/** In-memory Supabase stand-in for batch-save tests, with injectable write failures. */
import { releaseOfferInDb } from "./offer-release-db";

const BEFORE_RECHNUNG = ["Begehung", "Grobkosten", "Offerte", "Ausführung", "Neu", "Aufnahme", "Analyse", "Materialauswahl", "Produktauswahl", "Kalkulation", "Auftrag"];

const INVOICE_CONTENT = ["number", "kind", "job_id", "invoice_date", "due_date", "title", "lines", "net", "vat_rate", "vat", "total", "akonto_deducted", "amount_due", "billing_address", "terms_text", "rubric_texts", "snapshot", "released_at"] as const;

function invoiceLocked(row: Row) {
  if (row.released_at) return true;
  return row.released_at === undefined && !!row.number && row.number !== "ENTWURF";
}

function akontoLocked(db: { rows(table: string): Row[] }, row: Row) {
  return row.kind === "akonto" && db.rows("customer_invoices").some((inv) => inv.job_id === row.job_id && inv.kind === "schluss" && invoiceLocked(inv) && inv.status !== "storniert");
}

function invoicePdfReady(db: { files: Record<string, Blob> }, row: Row, path: string) {
  const prefix = `u/${row.job_id}/${row.id}/`;
  return !!path && path.startsWith(prefix) && path.endsWith(".pdf") && !path.slice(prefix.length, -4).includes("/") && !!db.files[`invoice-pdfs:${path}`];
}

function offerPdfReady(db: { files: Record<string, Blob> }, row: Row, path: string) {
  const prefix = `u/${row.job_id}/${row.id}/`;
  return !!path && path.startsWith(prefix) && path.endsWith(".pdf") && !path.slice(prefix.length, -4).includes("/") && !!db.files[`offer-pdfs:${path}`];
}

function reportPdfReady(db: { files: Record<string, Blob> }, jobId: string, path: string) {
  const prefix = `u/${jobId}/`;
  return !!path && path.startsWith(prefix) && path.endsWith(".pdf") && !path.slice(prefix.length, -4).includes("/") && !!db.files[`report-pdfs:${path}`];
}

function jobClosed(row: Row) {
  return row.lifecycle_status === "cancelled" || ["Abgesagt", "Abgeschlossen", "Verrechnet"].includes(row.status)
    || (row.job_type !== "service" && row.lifecycle_status === "completed");
}

function sameStand(row: Row, snapshot: Row) {
  return snapshot?.number === row.number && snapshot?.kind === row.kind
    && snapshot?.invoice_date === row.invoice_date && snapshot?.due_date === row.due_date
    && String(snapshot?.title ?? "") === String(row.title ?? "")
    && Number(snapshot?.net) === Number(row.net) && Number(snapshot?.vat_rate) === Number(row.vat_rate)
    && Number(snapshot?.vat) === Number(row.vat) && Number(snapshot?.total) === Number(row.total)
    && Number(snapshot?.akonto_deducted) === Number(row.akonto_deducted) && Number(snapshot?.amount_due) === Number(row.amount_due)
    && (!String(row.billing_address ?? "") || String(snapshot?.billing_address ?? "") === String(row.billing_address ?? ""))
    && String(snapshot?.terms_text ?? "") === String(row.terms_text ?? "")
    && JSON.stringify(snapshot?.lines ?? null) === JSON.stringify(row.lines ?? null)
    && JSON.stringify(snapshot?.rubric_texts ?? {}) === JSON.stringify(row.rubric_texts ?? {});
}

function negateLines(lines: unknown) {
  return Array.isArray(lines) ? lines.map((line) => line && typeof line === "object" ? { ...line, price: -Number((line as Row).price ?? 0), amount: -Number((line as Row).amount ?? 0) } : line) : [];
}

function protectInvoiceInsert(row: Row) {
  if (row.kind === "storno" || row.released_at || row.snapshot || row.pdf_path || row.cancels_invoice_id || row.status === "storniert" || row.status === "bezahlt") {
    return "Neue Rechnungen werden unfreigegeben und offen angelegt";
  }
  return null;
}

function protectInvoiceUpdate(db: { rows(table: string): Row[] }, row: Row, patch: Row) {
  if (invoiceLocked(row)) {
    if (INVOICE_CONTENT.some((key) => key in patch && JSON.stringify(patch[key]) !== JSON.stringify(row[key]))) {
      return "Freigegebene Rechnungen können nicht verändert werden";
    }
    if ("pdf_path" in patch && patch.pdf_path !== row.pdf_path) return "Das Original-PDF kann nicht überschrieben oder gelöscht werden";
    if (patch.status === "storniert") return "Stornierung nur zusammen mit dem Korrekturbeleg";
    if (patch.status && patch.status !== row.status && !["offen", "bezahlt"].includes(patch.status)) return "Ungültiger Statuswechsel der Rechnung";
    if (row.status === "storniert" && patch.status && patch.status !== "storniert") return "Ungültiger Statuswechsel der Rechnung";
    return null;
  }
  if (patch.released_at || patch.snapshot || patch.pdf_path) return "Die Freigabe erfolgt nur über die vorgesehene Funktion";
  if (patch.status === "storniert" || patch.cancelled_at || patch.cancel_reason) return "Eine nicht freigegebene Rechnung wird nicht storniert";
  if (patch.status === "bezahlt" || (patch.paid_at && !row.paid_at)) return "Zahlung erst nach Freigabe der Rechnung";
  if (patch.number && patch.number !== row.number) return "Rechnungsnummer und Zuordnung können nicht verändert werden";
  if (akontoLocked(db, row) && INVOICE_CONTENT.some((key) => key !== "snapshot" && key !== "released_at" && key in patch && JSON.stringify(patch[key]) !== JSON.stringify(row[key]))) {
    return "In der Schlussrechnung berücksichtigte Akontorechnungen können nicht verändert oder gelöscht werden";
  }
  return null;
}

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
    files: {} as Record<string, Blob>,
    faults: [] as Fault[],
    writes: [] as Array<{ table: string; op: string }>,
    delay: 0,
    calls: [] as Array<{ name: string; args: Row }>,
    rows(table: string): Row[] {
      return (db.tables[table] ??= []);
    },
    reset(tables: Record<string, Row[]> = {}) {
      db.tables = structuredClone(tables);
      db.files = {};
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
    let start = 0;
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
        hit = list.map((r: Row) => ({
          id: r.id ?? db.nextId(table), created_at: db.stamp(),
          ...(table === "customer_invoices" ? { user_id: "u", released_at: null, snapshot: null, pdf_path: null, cancelled_at: null, cancel_reason: null, cancels_invoice_id: null, status: "offen", akonto_deducted: 0, rubric_texts: {}, terms_text: null } : {}),
          ...structuredClone(r),
        }));
        if (table === "customer_invoices") {
          const blocked = hit.map((r: Row) => protectInvoiceInsert(r)).find(Boolean);
          if (blocked) return { data: null, error: { message: blocked }, count: null };
        }
        db.rows(table).push(...hit);
      } else if (op === "update") {
        for (const r of hit) {
          if (table === "customer_invoices") {
            const blocked = protectInvoiceUpdate(db, r, payload);
            if (blocked) return { data: null, error: { message: blocked }, count: null };
          }
          Object.assign(r, structuredClone(payload));
          // Mirrors the touch_updated_at trigger on jobs.
          if (table === "jobs") r.updated_at = db.stamp();
        }
      } else if (op === "delete") {
        if (table === "customer_invoices" && hit.some((r) => invoiceLocked(r))) {
          return { data: null, error: { message: "Freigegebene Rechnungen können nicht gelöscht werden" }, count: null };
        }
        if (table === "customer_invoices" && hit.some((r) => akontoLocked(db, r))) {
          return { data: null, error: { message: "In der Schlussrechnung berücksichtigte Akontorechnungen können nicht verändert oder gelöscht werden" }, count: null };
        }
        if (table === "jobs") {
          const ids = hit.map((r) => r.id);
          if (hit.some((r) => jobClosed(r))) {
            return { data: null, error: { message: "Abgeschlossene Aufträge können nicht gelöscht werden" }, count: null };
          }
          if (db.rows("customer_invoices").some((inv) => ids.includes(inv.job_id) && invoiceLocked(inv))) {
            return { data: null, error: { message: "Auftrag mit freigegebener Rechnung kann nicht gelöscht werden" }, count: null };
          }
          if (hit.some((r) => r.report_pdf_path || (r.report_pdf_history ?? []).length > 0) || db.rows("quotations").some((q) => ids.includes(q.job_id) && q.pdf_path)) {
            return { data: null, error: { message: "Ausgegebene Originaldokumente bleiben dem Auftrag zugeordnet" }, count: null };
          }
          db.tables.customer_invoices = db.rows("customer_invoices").filter((inv) => !ids.includes(inv.job_id));
        }
        if (["job_photos", "voice_notes", "job_documents"].includes(table)) {
          const jobs = db.rows("jobs");
          if (hit.some((r) => jobs.some((j) => j.id === r.job_id && jobClosed(j)))) {
            return { data: null, error: { message: "Unterlagen abgeschlossener Aufträge können nicht gelöscht werden" }, count: null };
          }
        }
        db.tables[table] = db.rows(table).filter((r) => !hit.includes(r));
      } else {
        if (order) {
          const { col, asc } = order;
          hit = [...hit].sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (asc ? 1 : -1));
        }
        hit = hit.slice(start, max);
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
      range: (from: number, to: number) => ((start = from), (max = to + 1), chain),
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
    // Mirrors the counters of migration 0030, which survive the deletion of draft invoices.
    const allocate = (prefix: "RE" | "GS") => {
      const year = new Date().getFullYear();
      const head = `${prefix}-${year}-`;
      const counters = db.rows("customer_invoice_counters");
      let counter = counters.find((c) => c.prefix === prefix && c.year === year);
      if (!counter) counters.push((counter = { prefix, year, last_seq: 0 }));
      for (const r of db.rows("customer_invoices")) {
        if (String(r.number).startsWith(head)) counter.last_seq = Math.max(counter.last_seq, Number(String(r.number).slice(head.length)) || 0);
      }
      counter.last_seq += 1;
      return `${head}${String(counter.last_seq).padStart(3, "0")}`;
    };
    const handlers: Record<string, () => any> = {
      create_customer_invoice: () => {
        const job = db.rows("jobs").find((r) => r.id === jobId);
        if (!job) throw new Error("Auftrag nicht gefunden");
        if (begin(jobId)) return true;
        const own = db.rows("customer_invoices").filter((r) => r.job_id === jobId && r.status !== "storniert");
        const schluss = own.find((r) => r.kind === "schluss");
        if (p.kind === "schluss") {
          if (schluss) throw new Error("Es gibt bereits eine Schlussrechnung.");
          const sum = own.filter((r) => r.kind === "akonto" && invoiceLocked(r)).reduce((total, r) => total + Number(r.total), 0);
          if (Math.abs(sum - Number(p.akonto_deducted ?? 0)) >= 0.01) throw new Error("Die Akontorechnungen haben sich geändert. Bitte erneut versuchen.");
        } else if (schluss && invoiceLocked(schluss)) {
          throw new Error("Nach einer freigegebenen Schlussrechnung kann keine Akontorechnung mehr erstellt werden.");
        }
        insert("customer_invoices", {
          id: args.p_operation_id, user_id: "u", job_id: jobId, status: "offen", akonto_deducted: 0, rubric_texts: {}, terms_text: null,
          sent_at: null, paid_at: null, released_at: null, snapshot: null, pdf_path: null, cancelled_at: null, cancel_reason: null, cancels_invoice_id: null,
          ...p, number: allocate("RE"),
        });
        if (job.job_type !== "service" && BEFORE_RECHNUNG.includes(job.status) && db.rows("quotations").some((q) => q.job_id === jobId && q.status === "Bestätigt")) update("jobs", jobId, { status: "Rechnung" });
        return false;
      },
      release_customer_invoice: () => {
        const inv = db.rows("customer_invoices").find((r) => r.id === args.p_invoice_id);
        if (!inv) throw new Error("Rechnung nicht gefunden");
        if (inv.released_at) return structuredClone(inv);
        if (!args.p_snapshot || !sameStand(inv, args.p_snapshot)) throw new Error("Rechnung wurde inzwischen geändert");
        if (inv.kind === "schluss") {
          const akontos = db.rows("customer_invoices").filter((r) => r.job_id === inv.job_id && r.kind === "akonto" && r.status !== "storniert");
          if (akontos.some((r) => !invoiceLocked(r))) throw new Error("Es gibt noch nicht freigegebene Akontorechnungen");
          const sum = akontos.reduce((total, r) => total + Number(r.total), 0);
          if (Math.abs(sum - Number(inv.akonto_deducted)) >= 0.01) throw new Error("Die Akontorechnungen haben sich geändert");
        }
        if (!invoicePdfReady(db, inv, args.p_pdf_path)) throw new Error("Original-PDF fehlt oder ist der Rechnung nicht zugeordnet");
        update("customer_invoices", inv.id, { snapshot: args.p_snapshot, pdf_path: args.p_pdf_path, released_at: db.stamp() });
        return structuredClone(db.rows("customer_invoices").find((r) => r.id === inv.id));
      },
      complete_offer_pdf: () => {
        const q = db.rows("quotations").find((r) => r.id === args.p_quotation_id);
        if (!q) throw new Error("Offertversion nicht gefunden");
        if (q.pdf_path) return structuredClone(q);
        if (q.version == null || !q.pdf_issued_at || !offerPdfReady(db, q, args.p_pdf_path)) {
          throw new Error("Original-PDF fehlt oder darf nicht nachträglich als Original gespeichert werden");
        }
        update("quotations", q.id, { pdf_path: args.p_pdf_path });
        return structuredClone(db.rows("quotations").find((r) => r.id === q.id));
      },
      issue_service_report_original: () => {
        const job = db.rows("jobs").find((r) => r.id === args.p_job_id);
        if (!job) throw new Error("Auftrag nicht gefunden");
        if (job.job_type !== "service") throw new Error("Nur für Regie / Service");
        if (!job.report_number) throw new Error("Rapportnummer fehlt");
        if (!job.report_issued_at && !job.report_pdf_path) throw new Error("Historische Rapporte erhalten kein nachträgliches Original");
        if (!reportPdfReady(db, job.id, args.p_pdf_path)) throw new Error("Original-PDF fehlt");
        if (job.report_pdf_path && (job.report_content_hash === args.p_content_hash || jobClosed(job))) return structuredClone(job);
        const history = [...(job.report_pdf_history ?? [])];
        if (job.report_pdf_path && job.report_pdf_path !== args.p_pdf_path) history.push(job.report_pdf_path);
        update("jobs", job.id, { report_pdf_path: args.p_pdf_path, report_pdf_history: history, report_content_hash: args.p_content_hash, report_issued_at: job.report_issued_at ?? db.stamp() });
        return structuredClone(db.rows("jobs").find((r) => r.id === job.id));
      },
      assign_service_report_number: () => {
        const job = db.rows("jobs").find((r) => r.id === args.p_job_id);
        if (!job) throw new Error("Auftrag nicht gefunden");
        if (job.report_number) return job.report_number;
        const created = db.stamp();
        update("jobs", job.id, { report_number: "RR-2026-12-01", report_created_at: created, report_issued_at: created });
        return "RR-2026-12-01";
      },
      complete_invoice_pdf: () => {
        const inv = db.rows("customer_invoices").find((r) => r.id === args.p_invoice_id);
        if (!inv) throw new Error("Rechnung nicht gefunden");
        if (inv.pdf_path) return structuredClone(inv);
        if (!inv.released_at || !invoicePdfReady(db, inv, args.p_pdf_path)) throw new Error("Original-PDF fehlt oder ist der Rechnung nicht zugeordnet");
        update("customer_invoices", inv.id, { pdf_path: args.p_pdf_path });
        return structuredClone(db.rows("customer_invoices").find((r) => r.id === inv.id));
      },
      cancel_customer_invoice: () => {
        const inv = db.rows("customer_invoices").find((r) => r.id === args.p_invoice_id);
        const reason = String(args.p_reason ?? "").trim();
        if (!inv) throw new Error("Rechnung nicht gefunden");
        if (!reason) throw new Error("Stornogrund fehlt");
        if (!inv.released_at) throw new Error("Nur freigegebene Rechnungen können storniert werden");
        if (inv.status === "storniert" || inv.kind === "storno" || db.rows("customer_invoices").some((r) => r.cancels_invoice_id === inv.id)) {
          throw new Error("Rechnung ist bereits storniert");
        }
        if (inv.kind === "akonto" && db.rows("customer_invoices").some((r) => r.job_id === inv.job_id && r.kind === "schluss" && r.released_at && r.status !== "storniert")) {
          throw new Error("Akonto zuerst über die Schlussrechnung klären");
        }
        const number = allocate("GS");
        const issued = new Date().toLocaleDateString("en-CA");
        const lines = negateLines(inv.lines);
        const base = inv.snapshot && typeof inv.snapshot === "object" ? inv.snapshot : (args.p_snapshot ?? {});
        const snapshot = {
          ...base, schema: 1, number, kind: "storno", job_id: inv.job_id,
          invoice_date: issued, due_date: issued, title: `Storno ${inv.number}`, lines,
          net: -Number(inv.net), vat_rate: Number(inv.vat_rate), vat: -Number(inv.vat),
          rounding: -Number(base.rounding ?? (Number(inv.total) - Number(inv.net) - Number(inv.vat))),
          total: -Number(inv.total), akonto_deducted: -Number(inv.akonto_deducted), amount_due: -Number(inv.amount_due),
          qr: null, cancels_number: inv.number, cancel_reason: reason,
        };
        const credit = insert("customer_invoices", {
          user_id: "u", job_id: inv.job_id, kind: "storno", number, invoice_date: issued, due_date: issued,
          title: `Storno ${inv.number}`, lines, net: -Number(inv.net), vat_rate: inv.vat_rate, vat: -Number(inv.vat),
          total: -Number(inv.total), akonto_deducted: -Number(inv.akonto_deducted), amount_due: -Number(inv.amount_due), status: "offen",
          billing_address: inv.billing_address, terms_text: inv.terms_text, rubric_texts: inv.rubric_texts ?? {},
          snapshot, released_at: db.stamp(), cancels_invoice_id: inv.id, cancel_reason: reason, pdf_path: null,
        });
        update("customer_invoices", inv.id, { status: "storniert", cancelled_at: db.stamp(), cancel_reason: reason });
        if (inv.kind === "schluss") {
          const job = db.rows("jobs").find((r) => r.id === inv.job_id);
          if (job && job.lifecycle_status !== "cancelled" && job.status !== "Abgesagt") {
            if (job.job_type === "service" && job.status === "Verrechnet") update("jobs", job.id, { status: "Erledigt", lifecycle_status: "active", completed_at: null });
            else if (job.job_type !== "service" && (job.lifecycle_status === "completed" || job.status === "Abgeschlossen")) {
              update("jobs", job.id, { lifecycle_status: "active", completed_at: null, status: job.status === "Abgeschlossen" ? "Rechnung" : job.status });
            }
          }
        }
        return structuredClone(credit);
      },
      release_offer: () => structuredClone(releaseOfferInDb(db.rows("quotations"), args, {
        insert: (row) => insert("quotations", row), update: (id, patch) => update("quotations", id, patch), stamp: db.stamp,
      })),
      set_offer_sent: () => {
        const q = db.rows("quotations").find((r) => r.id === args.p_quotation_id);
        if (!q) throw new Error("Offerte nicht gefunden");
        if (q.version == null) throw new Error("Nur gespeicherte Offertversionen können als versendet markiert werden");
        update("quotations", q.id, { sent_at: args.p_sent ? (q.sent_at ?? db.stamp()) : null });
        return structuredClone(db.rows("quotations").find((r) => r.id === q.id));
      },
      set_invoice_sent: () => {
        const inv = db.rows("customer_invoices").find((r) => r.id === args.p_invoice_id);
        if (!inv) throw new Error("Rechnung nicht gefunden");
        if (inv.kind === "storno" || inv.status === "storniert") throw new Error("Stornierte Rechnungen werden nicht als versendet markiert");
        if (!inv.released_at) throw new Error("Rechnung zuerst freigeben");
        update("customer_invoices", inv.id, { sent_at: args.p_sent ? (inv.sent_at ?? db.stamp()) : null });
        if (!args.p_sent && inv.kind === "schluss") {
          const job = db.rows("jobs").find((r) => r.id === inv.job_id);
          if (job && job.lifecycle_status !== "cancelled" && job.status !== "Abgesagt") {
            if (job.job_type === "service" && job.status === "Verrechnet") update("jobs", job.id, { status: "Erledigt", lifecycle_status: "active", completed_at: null });
            else if (job.job_type !== "service" && (job.lifecycle_status === "completed" || job.status === "Abgeschlossen")) {
              update("jobs", job.id, { lifecycle_status: "active", completed_at: null, status: job.status === "Abgeschlossen" ? "Rechnung" : job.status });
            }
          }
        }
        return structuredClone(db.rows("customer_invoices").find((r) => r.id === inv.id));
      },
      close_job_with_sent_invoice: () => {
        const inv = db.rows("customer_invoices").find((r) => r.id === args.p_invoice_id);
        if (!inv) throw new Error("Rechnung nicht gefunden");
        if (inv.kind !== "schluss") throw new Error("Nur die Schlussrechnung schliesst den Auftrag ab");
        if (inv.status === "storniert") throw new Error("Eine stornierte Schlussrechnung schliesst den Auftrag nicht ab");
        if (!inv.released_at) throw new Error("Schlussrechnung zuerst freigeben");
        const job = db.rows("jobs").find((r) => r.id === inv.job_id);
        if (!job) throw new Error("Auftrag nicht gefunden");
        if (job.lifecycle_status === "cancelled" || job.status === "Abgesagt") throw new Error("Abgesagte Aufträge werden nicht abgeschlossen");
        update("customer_invoices", inv.id, { sent_at: inv.sent_at ?? db.stamp() });
        if (job.job_type === "service") update("jobs", job.id, { status: "Verrechnet", lifecycle_status: "completed", completed_at: job.completed_at ?? db.stamp() });
        else update("jobs", job.id, { lifecycle_status: "completed", completed_at: job.completed_at ?? db.stamp() });
        return structuredClone(db.rows("jobs").find((r) => r.id === job.id));
      },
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
      from: (bucket = "job-media") => ({
        createSignedUrl: async () => ({ data: { signedUrl: "https://example.test/x" }, error: null }),
        createSignedUrls: async () => ({ data: [], error: null }),
        upload: async (path: string, file: Blob) => {
          const fault = db.takeFault(bucket, "insert");
          if (fault) return { data: null, error: { message: "upload failed" } };
          db.files[`${bucket}:${path}`] = file;
          db.writes.push({ table: bucket, op: "insert" });
          return { data: { path }, error: null };
        },
        download: async (path: string) => {
          const file = db.files[`${bucket}:${path}`] ?? db.files[path];
          return file ? { data: file, error: null } : { data: null, error: { message: "none" } };
        },
        remove: async (paths: string[]) => {
          for (const path of paths) delete db.files[`${bucket}:${path}`];
          return { data: paths, error: null };
        },
      }),
    },
  };
  return db;
}
