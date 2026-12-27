/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: null as any, chat: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const b: any = { middleware: () => b, inputValidator: () => b, handler: (fn: any) => (args: any) => fn({ ...args, context: { supabase: h.db.client, userId: "u" } }) };
    return b;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/ai/provider", async (orig) => ({ ...(await orig<object>()), completeChat: h.chat }));

import { createBatchDb } from "@/test/batch-db";
import { extractSupplierInvoice } from "./invoice.functions";
const INVOICE_SAVE_FAILED = "Rechnungsdaten konnten nicht gespeichert werden. Bitte erneut versuchen.";

const invoiceId = "11111111-1111-4111-8111-111111111111";
const answer = {
  lieferant: "Richner", rechnungsnummer: "R-1", rechnungsdatum: "2026-12-01", waehrung: "CHF", netto: 100, mwst: 8.1, brutto: 108.1, sicherheit: "hoch",
  positionen: [{ beschreibung: "Siphon", menge: 2, einheit: "Stk", einzelpreis: 50, netto: 100, sicherheit: "hoch" }],
};
const db = () => h.db as ReturnType<typeof createBatchDb>;
const operationId = "22222222-2222-4222-8222-222222222222";
const extract = () => (extractSupplierInvoice as any)({ data: { invoiceId, operationId } });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.db = createBatchDb();
  h.chat.mockReset();
  h.chat.mockResolvedValue({ toolArguments: JSON.stringify(answer) });
  db().reset({
    supplier_invoices: [{ id: invoiceId, job_id: "job-1", file_type: "image", file_name: "r.jpg", storage_path: "u/job-1/r.jpg", extraction_status: "ausstehend", supplier_name: null, net_total: null }],
  });
});

describe("Lieferantenrechnung auslesen", () => {
  it("hinterlässt keine Positionen, wenn der Rechnungskopf nicht gespeichert werden kann", async () => {
    h.chat.mockImplementation(async () => {
      db().faults.push({ table: "supplier_invoices", op: "update" });
      return { toolArguments: JSON.stringify(answer) };
    });
    await expect(extract()).rejects.toThrow(INVOICE_SAVE_FAILED);
    expect(db().rows("supplier_invoices")[0].extraction_status).toBe("fehlgeschlagen");
    expect(db().rows("supplier_invoice_items")).toHaveLength(0);
    h.chat.mockResolvedValue({ toolArguments: JSON.stringify(answer) });
    await expect(extract()).resolves.toMatchObject({ ok: true, lines: 1 });
    expect(db().rows("supplier_invoice_items")).toHaveLength(1);
    expect(db().rows("supplier_invoices")[0]).toMatchObject({ supplier_name: "Richner", extraction_status: "ausgelesen" });
  });

  it("behält bestehende Positionen, wenn das Ersetzen scheitert", async () => {
    Object.assign(db().rows("supplier_invoices")[0], { extraction_status: "ausgelesen", supplier_name: "Alt" });
    db().tables.supplier_invoice_items = [{ id: "old", invoice_id: invoiceId, description: "Alt" }];
    db().faults.push({ table: "supplier_invoice_items", op: "insert" });
    await expect(extract()).rejects.toThrow(INVOICE_SAVE_FAILED);
    expect(db().rows("supplier_invoice_items").map((r) => r.id)).toEqual(["old"]);
    expect(db().rows("supplier_invoices")[0]).toMatchObject({ supplier_name: "Alt", extraction_status: "ausgelesen" });
  });

  it("erkennt eine gespeicherte Rechnung trotz verlorener Antwort und liest sie nicht erneut", async () => {
    db().faults.push({ table: "supplier_invoice_items", op: "insert", lostResponse: true });
    await expect(extract()).resolves.toMatchObject({ ok: true, lines: 1 });
    await expect(extract()).resolves.toMatchObject({ ok: true, lines: 1 });
    expect(h.chat).toHaveBeenCalledTimes(1);
    expect(db().rows("supplier_invoice_items")).toHaveLength(1);
    expect(db().rows("supplier_invoices")[0].extraction_status).toBe("ausgelesen");
  });
});
