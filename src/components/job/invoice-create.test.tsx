/* eslint-disable @typescript-eslint/no-explicit-any */
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  db: null as any,
  pdf: vi.fn(),
  download: vi.fn(),
  mail: vi.fn(),
  preview: null as File | null,
  toast: { message: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn(), loading: vi.fn(() => "t"), dismiss: vi.fn() },
}));
vi.mock("@/integrations/supabase/client", async () => {
  const { createBatchDb } = await import("@/test/batch-db");
  h.db = createBatchDb();
  h.db.client.auth = { getUser: async () => ({ data: { user: { id: "u" } } }) };
  return { supabase: h.db.client };
});
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: any) => <a>{children}</a> }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/lib/ai.functions", () => ({ extractServiceCapture: {}, extractProjectExecution: {}, reviseOfferProposal: {}, analyzeJob: {}, generateRubricText: {} }));
vi.mock("@/components/job/CaptureSection", () => ({ DocumentList: () => null, NotesList: () => null, PhotoGallery: () => null }));
vi.mock("@/components/job/SupplierSearch", () => ({ SupplierSearch: () => null }));
vi.mock("@/components/job/ProductSearch", () => ({ ProductSearch: () => null }));
vi.mock("@/components/job/JobHints", () => ({ JobHints: () => null }));
vi.mock("@/components/job/EstimateSuggestions", () => ({ EstimateSuggestions: () => null }));
vi.mock("@/components/job/AiAnalysis", () => ({ useAnalyzeAndApply: () => ({ busy: false, analyze: vi.fn() }) }));
vi.mock("@/components/job/VoiceRecorder", () => ({ VoiceRecorder: () => null }));
vi.mock("@/components/job/ServiceAiCapture", () => ({ ServiceAiCapture: () => null }));
vi.mock("@/components/job/ServiceReport", () => ({ ServiceReportAction: () => null }));
vi.mock("@/lib/pdf", () => ({ elementToPdf: h.pdf, downloadFile: h.download, appendQrBillPage: vi.fn() }));
vi.mock("@/lib/mail", () => ({ greeting: () => "", signature: () => "", sendPdfByMail: h.mail }));
vi.mock("@/components/job/PdfPreview", () => ({
  PdfPreview: ({ makeFile, draft, description }: any) => (
    <>
      <button onClick={async () => { h.preview = await makeFile(); }}>Vorschau</button>
      <span>{draft ? "Entwurf" : "Original"}</span>
      {description && <span>{description}</span>}
    </>
  ),
}));

import { AKONTO_BASIS_CHANGED, BILLING_LOAD_FAILED, RechnungWorkspace } from "./Rechnung";
import { ServiceBilling } from "./ServiceJob";
import { invoiceTotals } from "@/lib/customer-invoice";
import { documentRateBlockReason } from "@/lib/money";
import { buildOfferSnapshot } from "@/lib/offer-snapshot";
import { OFFER_BILLING_TEXT } from "@/lib/offer-editor";
import { AKONTO_AFTER_SCHLUSS, INVOICE_ALREADY_EXISTS } from "@/lib/invoice-create";
import { ALREADY_SAVED, SAVE_FAILED } from "@/lib/batch-save";
import { supabase } from "@/integrations/supabase/client";
import type { createBatchDb } from "@/test/batch-db";

const db = () => h.db as ReturnType<typeof createBatchDb>;
const job = () => db().rows("jobs")[0];
const settings = () => db().rows("settings")[0];
const invoices = () => db().rows("customer_invoices");
function mount(node: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
}
function LiveInvoice() {
  const q = useQuery({ queryKey: ["job", "job"], queryFn: async () => (await supabase.from("jobs").select("*").eq("id", "job").maybeSingle()).data });
  return q.data ? <RechnungWorkspace job={q.data} /> : null;
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
async function openInvoice() {
  mount(<LiveInvoice />);
  await screen.findByText("Rechnungsbetrag");
  await settle();
}
beforeEach(() => {
  vi.clearAllMocks();
  h.preview = null;
  h.pdf.mockImplementation(async (el: HTMLElement) => new File([el.textContent ?? "pdf"], "r.pdf", { type: "application/pdf" }));
  h.mail.mockResolvedValue(true);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const snapshot = buildOfferSnapshot({
    job: { id: "job", title: "Bad", created_at: "2026-12-01T10:00:00Z", street: "Weg 1", zip: "4051", city: "Basel", customer_id: "c", customers: { id: "c", company_name: "Muster AG", first_name: "Anna", last_name: "Muster", street: "Weg 1", zip: "4051", city: "Basel", email: "a@example.com" } },
    labour: [{ id: "l1", job_id: "job", description: "Montage WC", hours: 10, hourly_rate: 100, source: "manual", rubric: "250", sort_order: 0 } as any],
    materials: [{ id: "m1", job_id: "job", description: "WC", quantity: 2, unit: "Stk", source: "manual", rubric: "250", sort_order: 1, products: { id: "p", name: "Wand-WC", sales_price: 500, purchase_price: null, markup: null } } as any],
    settings: { vat_rate: 8.1, default_material_markup: 0 },
    billingText: OFFER_BILLING_TEXT,
  });
  db().reset({
    settings: [{ user_id: "u", company_name: "Firma A", company_street: "Firmenweg 3", company_zip: "4051", company_city: "Basel", iban: "CH9300762011623852957", default_hourly_rate: 130, vat_rate: 8.1, default_material_markup: 0, invoice_payment_days: 30, akonto_payment_days: 14, default_technician: "T" }],
    jobs: [{ id: "job", title: "Bad", job_type: "project", status: "Ausführung", created_at: "2026-12-01T10:00:00Z", street: "Weg 1", zip: "4051", city: "Basel", customer_id: "c",
      customers: { id: "c", company_name: "Muster AG", first_name: "Anna", last_name: "Muster", street: "Weg 1", zip: "4051", city: "Basel", email: "a@example.com" },
      offer_discount_percent: 0, offer_pricing_mode: "itemized", offer_rubric_texts: { "250": "Montage" }, offer_text_rows: [], offer_exclusions: [] }],
    labour_items: [{ id: "l1", job_id: "job", description: "Montage WC", hours: 10, hourly_rate: 100, source: "manual", rubric: "250", sort_order: 0 }],
    material_requirements: [{ id: "m1", job_id: "job", description: "WC", quantity: 2, unit: "Stk", source: "manual", rubric: "250", sort_order: 1, product_id: "p", products: { id: "p", name: "Wand-WC", sales_price: 500, purchase_price: null, markup: null } }],
    quotations: [{ id: "q1", job_id: "job", status: "Bestätigt", total: snapshot.totals.total, created_at: "2026-12-02", version: 1, snapshot, confirmed_at: "2026-12-02T10:00:00Z" }],
    labour_time_entries: [],
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });


const creates = () => db().calls.filter((c) => c.name === "create_customer_invoice");
const year = new Date().getFullYear();
const re = (n: number) => `RE-${year}-${String(n).padStart(3, "0")}`;

/** Lets the save land but loses both its response and the check that follows. */
function loseConnectionAfterSave() {
  db().faults.push({ table: "customer_invoices", op: "insert", lostResponse: true }, { table: "save_operations", op: "select" });
}

async function openSchluss() {
  await openInvoice();
  fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung" }));
  return screen.findByRole("button", { name: "Schlussrechnung erstellen" });
}

async function openAkonto(amount = "500") {
  fireEvent.click(screen.getByRole("button", { name: "Akontorechnung" }));
  fireEvent.change(await screen.findByPlaceholderText("z.B. 5000"), { target: { value: amount } });
  return screen.getByRole("button", { name: "Akontorechnung erstellen" });
}

function serviceJob() {
  db().reset({
    settings: [{ user_id: "u", company_name: "Firma A", company_street: "Firmenweg 3", company_zip: "4051", company_city: "Basel", iban: "CH9300762011623852957", vat_rate: 8.1, invoice_payment_days: 30, default_technician: "T" }],
    jobs: [{ id: "job", title: "Ventil", job_type: "service", status: "Erledigt", created_at: "2026-12-01T10:00:00Z", customer_id: "c",
      customers: { id: "c", company_name: "Muster AG", street: "Weg 1", zip: "4051", city: "Basel" } }],
    service_labour_entries: [{ id: "s1", job_id: "job", description: "Ventil", hours: 2, hourly_rate: 130 }],
    service_material_entries: [{ id: "m1", job_id: "job", description: "Dichtung", quantity: 1, unit: "Stk", sales_price: 40 }],
    service_additional_costs: [],
    customer_invoices: [],
  });
}

async function openService() {
  mount(<ServiceBilling job={structuredClone(job())} />);
  await screen.findByText("Arbeit (2 h)");
  await settle();
  return screen.getByRole("button", { name: /QR-Rechnung erstellen/ });
}

function failOn(table: string) {
  db().faults.push({ table, op: "select" });
}

describe("Auftrag 16: Rechnungserstellung absichern", () => {
  it("erstellt bei Doppelklick nur eine Schlussrechnung in einem Datenbankvorgang", async () => {
    const button = await openSchluss();
    db().delay = 10;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Schlussrechnung erstellt"));
    await settle();
    expect(creates()).toHaveLength(1);
    expect(invoices()).toHaveLength(1);
    expect(invoices()[0]).toMatchObject({ number: re(1), kind: "schluss", released_at: null, billing_address: expect.stringContaining("Muster AG") });
    expect(job().status).toBe("Rechnung");
  });

  it("erstellt bei Doppelklick nur eine Akontorechnung, weitere Akontos aber auf Wunsch", async () => {
    await openInvoice();
    const button = await openAkonto();
    db().delay = 5;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(invoices()).toHaveLength(1));
    await settle();
    expect(creates()).toHaveLength(1);
    fireEvent.click(await openAkonto());
    await waitFor(() => expect(invoices()).toHaveLength(2));
    expect(invoices().map((i) => i.title)).toEqual(["Akontozahlung 1 – Bad", "Akontozahlung 2 – Bad"]);
    expect(invoices().map((i) => i.number)).toEqual([re(1), re(2)]);
  });

  it("legt nach einem Verbindungsabbruch beim erneuten Versuch kein zweites Akonto an", async () => {
    await openInvoice();
    const button = await openAkonto();
    loseConnectionAfterSave();
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    expect(invoices()).toHaveLength(1);
    await settle();
    failOn("save_operations");
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledTimes(2));
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith(ALREADY_SAVED));
    expect(invoices()).toHaveLength(1);
    expect(creates()).toHaveLength(1);
  });

  it("erkennt eine gespeicherte Schlussrechnung trotz verlorener Antwort", async () => {
    const button = await openSchluss();
    db().faults.push({ table: "customer_invoices", op: "insert", lostResponse: true });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Schlussrechnung erstellt"));
    expect(invoices()).toHaveLength(1);
  });

  it("speichert nach einem Fehler nichts und wiederholt mit derselben Vorgangs-ID", async () => {
    await openInvoice();
    const button = await openAkonto();
    db().faults.push({ table: "jobs", op: "update" });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    expect(invoices()).toHaveLength(0);
    expect(job().status).toBe("Ausführung");
    await settle();
    fireEvent.click(button);
    await waitFor(() => expect(invoices()).toHaveLength(1));
    expect(creates()).toHaveLength(2);
    expect(creates()[0]!.args.p_operation_id).toBe(creates()[1]!.args.p_operation_id);
    expect(invoices()[0].number).toBe(re(1));
  });

  it("verhindert eine zweite Schlussrechnung", async () => {
    const button = await openSchluss();
    invoices().push({ id: "other", job_id: "job", kind: "schluss", number: re(9), status: "offen", released_at: null, total: 1, amount_due: 1, lines: [], invoice_date: "2026-12-01", due_date: "2026-12-31" });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(INVOICE_ALREADY_EXISTS));
    expect(invoices()).toHaveLength(1);
    expect(creates()).toHaveLength(0);
  });

  it.each(["settings", "labour_items", "material_requirements", "quotations", "customer_invoices", "jobs"])("erstellt kein Akonto, wenn %s nicht geladen werden kann", async (table) => {
    await openInvoice();
    const button = await openAkonto();
    failOn(table);
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(BILLING_LOAD_FAILED));
    expect(creates()).toHaveLength(0);
    expect(invoices()).toHaveLength(0);
  });

  it("erstellt keine Rechnung ohne Einstellungen, Kundendaten oder lesbaren Offertstand", async () => {
    const button = await openSchluss();
    const customer = job().customers;
    job().customers = null;
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledTimes(1));
    job().customers = customer;
    await settle();
    const saved = db().rows("quotations")[0].snapshot;
    db().rows("quotations")[0].snapshot = {};
    fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung erstellen" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledTimes(2));
    db().rows("quotations")[0].snapshot = saved;
    db().tables.settings = [];
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung erstellen" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledTimes(3));
    expect(h.toast.error.mock.calls.every((c: unknown[]) => c[0] === BILLING_LOAD_FAILED)).toBe(true);
    expect(invoices()).toHaveLength(0);
  });

  it("zeigt geänderte Akonto-Grundlagen zuerst an und behält die Preisprüfung", async () => {
    await openInvoice();
    const button = await openAkonto();
    settings().vat_rate = 9;
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(AKONTO_BASIS_CHANGED));
    await settle();
    fireEvent.click(button);
    await waitFor(() => expect(invoices()).toHaveLength(1));
    expect(invoices()[0]).toMatchObject({ vat_rate: 9, total: invoiceTotals(500, 9).total });
    cleanup();

    db().tables.quotations = [];
    await openInvoice();
    const again = await openAkonto();
    db().rows("labour_items")[0].hourly_rate = null;
    fireEvent.click(again);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(documentRateBlockReason(1)));
    expect(invoices()).toHaveLength(1);
  });

  it("erlaubt keine Akontos nach der freigegebenen Schlussrechnung und nach Storno die Neuausstellung", async () => {
    fireEvent.click(await openSchluss());
    await waitFor(() => expect(invoices()).toHaveLength(1));
    await settle();
    fireEvent.click(await openAkonto());
    await waitFor(() => expect(invoices()).toHaveLength(2));
    await settle();
    const schluss = invoices().find((i) => i.kind === "schluss")!;
    const button = await openAkonto();
    schluss.released_at = "2026-12-28T10:00:00Z";
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(AKONTO_AFTER_SCHLUSS));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung" }));
    expect(screen.queryByPlaceholderText("z.B. 5000")).toBeNull();
    expect(invoices()).toHaveLength(2);

    schluss.status = "storniert";
    invoices()[1].released_at = "2026-12-28T11:00:00Z";
    cleanup();
    fireEvent.click(await openSchluss());
    await waitFor(() => expect(invoices().filter((i) => i.kind === "schluss")).toHaveLength(2));
    expect(invoices()[2]).toMatchObject({ number: re(3), status: "offen", akonto_deducted: invoices()[1].total });
  });

  it("übernimmt die Stornonummer der Datenbank auch nach verlorener Antwort", async () => {
    fireEvent.click(await openSchluss());
    await waitFor(() => expect(invoices()).toHaveLength(1));
    await settle();
    fireEvent.click(await screen.findByRole("button", { name: "PDF" }));
    fireEvent.click(await screen.findByRole("button", { name: "Stornieren" }));
    fireEvent.change(await screen.findByPlaceholderText("z.B. falscher Betrag"), { target: { value: "Korrektur" } });
    db().faults.push({ table: "customer_invoices", op: "insert", lostResponse: true });
    fireEvent.click(screen.getByRole("button", { name: "Stornierung bestätigen" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Rechnung storniert"));
    const credit = invoices().find((i) => i.kind === "storno")!;
    expect(credit.number).toBe(`GS-${year}-001`);
    expect(credit.pdf_path).toBeTruthy();
  });

  it("erstellt bei Doppelklick eine Regierechnung aus den aktuellen Daten", async () => {
    serviceJob();
    const button = await openService();
    db().rows("service_material_entries")[0].sales_price = 50;
    db().delay = 5;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Rechnung erstellt"));
    expect(creates()).toHaveLength(1);
    expect(invoices()[0]).toMatchObject({ kind: "schluss", net: 310, number: re(1) });
    expect(job().status).not.toBe("Verrechnet");
    expect(job().completed_at).toBeFalsy();
  });

  it("legt nach einem Abbruch keine zweite Regierechnung an", async () => {
    serviceJob();
    const button = await openService();
    loseConnectionAfterSave();
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    await screen.findAllByRole("button", { name: "PDF" });
    expect(screen.queryByRole("button", { name: /QR-Rechnung erstellen/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Löschen" }));
    const again = await screen.findByRole("button", { name: /QR-Rechnung erstellen/ });
    fireEvent.click(again);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Rechnung erstellt"));
    expect(invoices()).toHaveLength(1);
    expect(invoices()[0].number).toBe(re(2));
  });

  it("übernimmt bestätigte Standardpauschalen in die Regierechnung und lässt CHF 0 unverändert", async () => {
    db().reset({
      settings: [{ user_id: "u", company_name: "Firma A", company_street: "Firmenweg 3", company_zip: "4051", company_city: "Basel", iban: "CH9300762011623852957", vat_rate: 8.1, invoice_payment_days: 30, default_technician: "T", vehicle_fee: 45 }],
      jobs: [{ id: "job", title: "Ventil", job_type: "service", status: "Offen", lifecycle_status: "active", created_at: "2026-12-01T10:00:00Z", customer_id: "c",
        customers: { id: "c", company_name: "Muster AG", street: "Weg 1", zip: "4051", city: "Basel" } }],
      service_labour_entries: [{ id: "s1", job_id: "job", description: "Ventil", hours: 2, hourly_rate: 130 }],
      service_material_entries: [{ id: "m1", job_id: "job", description: "Dichtung", quantity: 1, unit: "Stk", sales_price: 40 }],
      service_additional_costs: [{ id: "k", job_id: "job", kind: "Kleinmaterial", description: "Kleinmaterial", quantity: 1, price: 0 }],
      customer_invoices: [],
    });
    const button = await openService();
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Rechnung erstellt"));
    expect(db().rows("service_additional_costs").map((row) => [row.kind, Number(row.price)]).sort()).toEqual([
      ["Entsorgung", 10],
      ["Fahrzeugpauschale", 45],
      ["Kleinmaterial", 0],
    ]);
    expect(invoices()[0]).toMatchObject({ kind: "schluss", net: 355 });
  });

  it.each(["service_labour_entries", "service_material_entries", "service_additional_costs", "settings", "customer_invoices", "jobs"])("erstellt keine Regierechnung, wenn %s fehlt", async (table) => {
    serviceJob();
    const button = await openService();
    failOn(table);
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(BILLING_LOAD_FAILED));
    expect(invoices()).toHaveLength(0);
    expect(job().status).toBe("Erledigt");
  });
});
