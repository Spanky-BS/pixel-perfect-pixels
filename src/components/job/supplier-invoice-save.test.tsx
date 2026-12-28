/* eslint-disable @typescript-eslint/no-explicit-any */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: null as any, run: vi.fn(), toast: { message: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn(), loading: vi.fn(() => "t") } }));
vi.mock("@/integrations/supabase/client", async () => {
  const { createBatchDb } = await import("@/test/batch-db");
  h.db = createBatchDb();
  h.db.client.auth = { getUser: async () => ({ data: { user: { id: "u" } } }) };
  const storage = h.db.client.storage.from();
  h.db.client.storage = { from: () => ({ ...storage, upload: async () => ({ error: null }) }) };
  return { supabase: h.db.client };
});
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => h.run }));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/lib/invoice.functions", () => ({ extractSupplierInvoice: {} }));
vi.mock("@/components/ImageSourceChooser", () => ({
  useImageSourceChooser: ({ onImage }: { onImage: (f: File[], s: string) => void }) => ({
    openChooser: () => onImage([new File(["x"], "neu.jpg", { type: "image/jpeg" })], "camera"),
    chooser: null,
  }),
}));

import { SupplierInvoices } from "./SupplierInvoices";
import { ALREADY_SAVED, SAVE_FAILED } from "@/lib/batch-save";
import type { createBatchDb } from "@/test/batch-db";

const db = () => h.db as ReturnType<typeof createBatchDb>;
const item = (id: string, extra: Record<string, unknown> = {}) => ({
  id, invoice_id: "inv", sort_order: 0, description: "Spülkasten", manufacturer: "Geberit", manufacturer_article_no: "111.300.00.5",
  supplier_article_no: null, quantity: 1, unit: "Stk", unit_price: 400, discount: null, net_total: 400, confidence: "hoch",
  review_status: "offen", match_kind: null, product_id: null, matched_product_id: null, ...extra,
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.run.mockReset();
  Object.values(h.toast).forEach((f) => f.mockClear());
  db().reset({
    supplier_invoices: [{
      id: "inv", job_id: "job", supplier_name: "Richner", invoice_number: "R-1", invoice_date: "2026-12-01", currency: "CHF",
      net_total: 400, vat_amount: null, gross_total: null, review_status: "offen", included_in_costs: false,
      extraction_status: "ausgelesen", extraction_confidence: "hoch", file_name: "r.jpg", file_type: "image", storage_path: "u/job/r.jpg", created_at: "2026-12-01",
    }],
    supplier_invoice_items: [item("i1")],
    products: [{ id: "p1", name: "Sigma", manufacturer: "Geberit", manufacturer_article_no: "111.300.00.5", purchase_price: 400, active: true, unit: "Stk" }],
  });
});
afterEach(cleanup);

async function openInvoice() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SupplierInvoices jobId="job" /></QueryClientProvider>);
  fireEvent.click(await screen.findByText("Richner"));
  return screen.findByRole("button", { name: "Rechnung bestätigen" });
}

describe("Lieferantenrechnung übernehmen", () => {
  it("bestätigt bei einem Fehler im Produktabgleich nichts und beim zweiten Versuch vollständig", async () => {
    const button = await openInvoice();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    db().faults.push({ table: "product_price_history", op: "insert" });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    expect(db().rows("supplier_invoices")[0].review_status).toBe("offen");
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledTimes(1));
    expect(db().rows("supplier_invoices")[0]).toMatchObject({ review_status: "bestaetigt", included_in_costs: true });
    expect(db().rows("product_price_history")).toHaveLength(1);
  });

  it("bestätigt nach verlorener Antwort ohne doppelten Preiseintrag", async () => {
    const button = await openInvoice();
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    db().faults.push({ table: "product_price_history", op: "insert", lostResponse: true });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith(ALREADY_SAVED));
    expect(db().rows("product_price_history")).toHaveLength(1);
  });

  it("legt ein neues Produkt nach verlorener Antwort nicht doppelt an", async () => {
    db().tables.products = [];
    db().tables.supplier_invoice_items = [item("i1", { manufacturer_article_no: null })];
    fireEvent.click(await openInvoice());
    const create = await screen.findByRole("button", { name: "Als neues Produkt übernehmen" });
    db().faults.push({ table: "products", op: "insert", lostResponse: true });
    fireEvent.click(create);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    fireEvent.click(create);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith(ALREADY_SAVED));
    expect(db().rows("products")).toHaveLength(1);
    expect(db().rows("supplier_invoice_items")[0].review_status).toBe("erledigt");
  });

  it.each([
    ["Dichtung Pack à 10", "Dichtung Pack à 100"],
    ["WC-Sitz schwarz", "WC-Sitz weiss"],
  ])("speichert keine Preisbeobachtung für %s gegen %s", async (billed, stored) => {
    db().tables.supplier_invoice_items = [item("i1", { description: billed })];
    db().tables.products[0].name = stored;
    fireEvent.click(await openInvoice());
    const link = await screen.findByRole("button", { name: "Mit bestehendem Produkt verknüpfen" });
    expect(db().rows("supplier_invoices")[0]).toMatchObject({ review_status: "bestaetigt", included_in_costs: true });
    fireEvent.click(link);
    await waitFor(() => expect(db().rows("supplier_invoice_items")[0].review_status).toBe("erledigt"));
    expect(db().rows("product_price_history")).toHaveLength(0);
    expect(db().rows("products")[0].last_purchase_date).toBeUndefined();
  });

  it("wiederholt das Auslesen mit derselben Vorgangs-ID", async () => {
    h.run.mockRejectedValueOnce(new Error("Rechnungsdaten konnten nicht gespeichert werden. Bitte erneut versuchen."));
    h.run.mockResolvedValueOnce({ ok: true, manual: false, lines: 1 });
    render(<QueryClientProvider client={new QueryClient()}><SupplierInvoices jobId="job" /></QueryClientProvider>);
    await screen.findByText("Richner");
    fireEvent.click(screen.getByRole("button", { name: "Rechnung fotografieren" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(await screen.findByText("neu.jpg")).toBeTruthy();
    const action = h.toast.error.mock.calls[0]![1].action as { onClick: () => void };
    await act(async () => { action.onClick(); });
    await waitFor(() => expect(h.run).toHaveBeenCalledTimes(2));
    expect(h.run.mock.calls[1]![0]).toEqual(h.run.mock.calls[0]![0]);
    expect(db().rows("supplier_invoices")).toHaveLength(2);
  });
});
