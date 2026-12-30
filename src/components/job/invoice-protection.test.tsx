/* eslint-disable @typescript-eslint/no-explicit-any */
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

import { RechnungWorkspace, invoiceDraft } from "./Rechnung";
import { ServiceBilling } from "./ServiceJob";
import { invoiceTotals } from "@/lib/customer-invoice";
import { buildOfferSnapshot } from "@/lib/offer-snapshot";
import { OFFER_BILLING_TEXT } from "@/lib/offer-editor";
import { deleteJobIfAllowed } from "@/lib/invoice-release";
import { INVOICE_AKONTO_DRAFTS, JOB_DELETE_BLOCKED, invoicePdfPath } from "@/lib/invoice-snapshot";
import { invoiceOverviewRows, openInvoiceTotals } from "@/lib/invoice-overview";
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
async function createSchluss() {
  await openInvoice();
  fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung" }));
  fireEvent.click(await screen.findByRole("button", { name: "Schlussrechnung erstellen" }));
    await waitFor(() => expect(invoices().some((i) => i.kind === "schluss")).toBe(true));
    await settle();
    await screen.findAllByRole("button", { name: "PDF" });
}
async function releasePdf(index = 0) {
  const id = invoices()[index]?.id;
  fireEvent.click(screen.getAllByRole("button", { name: "PDF" })[index]!);
  await waitFor(() => expect(invoices().find((i) => i.id === id)?.released_at).toBeTruthy());
  await screen.findByRole("button", { name: "Stornieren" });
}
function invoiceCard(number: string) {
  const hit = screen.getAllByText(number).find((el) => el.closest(".list-group .px-4"));
  return hit!.closest(".px-4") as HTMLElement;
}
const pdfText = () => h.pdf.mock.calls.at(-1)?.[0].textContent as string;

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

describe("Auftrag 15: Rechnungen sichern", () => {
  it("1: Schlussrechnung bleibt nach Erstellung bearbeitbar und sichert das Original erst beim Download", async () => {
    await createSchluss();
    const inv = invoices().find((i) => i.kind === "schluss")!;
    expect(inv.number).toMatch(/^RE-/);
    expect(inv.released_at).toBeNull();
    expect(screen.getByRole("button", { name: "Konditionen" })).toBeTruthy();
    expect(screen.getAllByText("Entwurf").length).toBeGreaterThan(0);
    await releasePdf();
    expect(invoices()[0].pdf_path).toMatch(/^u\/job\//);
    expect(invoices()[0].snapshot).toMatchObject({ number: inv.number, company: { name: "Firma A" }, qr: { iban: "CH9300762011623852957" } });
    expect(h.download).toHaveBeenCalled();
    expect(invoices()[0].sent_at).toBeFalsy();
  });

  it("2: Regierechnung sichert das Original beim Versand, ohne den Versandstatus vorzuziehen", async () => {
    db().reset({
      settings: [{ user_id: "u", company_name: "Firma A", company_street: "Firmenweg 3", company_zip: "4051", company_city: "Basel", iban: "CH9300762011623852957", vat_rate: 8.1, invoice_payment_days: 30, default_technician: "T" }],
      jobs: [{ id: "job", title: "Ventil", job_type: "service", status: "Erledigt", report_number: "RR-1", created_at: "2026-12-01T10:00:00Z", street: "Weg 1", zip: "4051", city: "Basel", customers: { company_name: "Muster AG", street: "Weg 1", zip: "4051", city: "Basel", email: "a@example.com" } }],
      service_labour_entries: [{ id: "s1", job_id: "job", description: "Ventil", hours: 2, hourly_rate: 130 }],
      service_material_entries: [],
      service_additional_costs: [],
    });
    mount(<ServiceBilling job={job()} />);
    await screen.findByText("Arbeit (2 h)");
    fireEvent.click(await screen.findByRole("button", { name: /QR-Rechnung erstellen/ }));
    await waitFor(() => expect(invoices()).toHaveLength(1));
    await settle();
    expect(invoices()[0].released_at).toBeNull();
    await screen.findByRole("button", { name: "Konditionen" });
    fireEvent.click(screen.getByRole("button", { name: "Konditionen" }));
    fireEvent.change(await screen.findByLabelText("Rechnungsdatum"), { target: { value: "2026-12-18" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(invoices()[0].invoice_date).toBe("2026-12-18"));
    expect(invoices()[0].number).toMatch(/^RE-/);
    cleanup();
    mount(<ServiceBilling job={job()} />);
    await settle();
    fireEvent.click(await screen.findByRole("button", { name: "E-Mail" }));
    await waitFor(() => expect(h.mail).toHaveBeenCalled());
    expect(invoices()[0].released_at).toBeTruthy();
    expect(invoices()[0].pdf_path).toBeTruthy();
    expect(invoices()[0].snapshot.report_number).toBe("RR-1");
    expect(invoices()[0].sent_at).toBeFalsy();
  });

  it("3: Akontorechnung sichert das Original-PDF", async () => {
    await openInvoice();
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung" }));
    fireEvent.change(await screen.findByPlaceholderText("z.B. 5000"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung erstellen" }));
    await waitFor(() => expect(invoices()).toHaveLength(1));
    await settle();
    expect(invoices()[0]).toMatchObject({ kind: "akonto", released_at: null });
    fireEvent.click(await screen.findByRole("button", { name: "PDF" }));
    await waitFor(() => expect(invoices()[0].pdf_path).toBeTruthy());
    expect(invoices()[0].snapshot.kind).toBe("akonto");
  });

  it("lässt Betrag, Datum und Konditionen einer noch nicht freigegebenen Akontorechnung ändern", async () => {
    await openInvoice();
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung" }));
    fireEvent.change(await screen.findByPlaceholderText("z.B. 5000"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung erstellen" }));
    await waitFor(() => expect(invoices()).toHaveLength(1));
    await settle();
    const number = invoices()[0].number;
    fireEvent.click(await screen.findByRole("button", { name: "Konditionen" }));
    fireEvent.change(await screen.findByLabelText("Betrag netto CHF"), { target: { value: "800" } });
    fireEvent.change(screen.getByLabelText("Rechnungsdatum"), { target: { value: "2026-12-20" } });
    fireEvent.change(screen.getByLabelText("Bemerkung / Konditionen"), { target: { value: "Akonto gemäss Vereinbarung" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(Number(invoices()[0].net)).toBe(800));
    expect(invoices()[0]).toMatchObject({ number, invoice_date: "2026-12-20", terms_text: "Akonto gemäss Vereinbarung", released_at: null });
  });

  it("4 und 5: nach der Freigabe bleiben Rechnung und QR trotz Stammdatenänderung gleich", async () => {
    await createSchluss();
    await releasePdf();
    const frozen = structuredClone(invoices()[0]);
    const original = await invoices()[0].pdf_path;
    settings().company_name = "Firma B";
    settings().iban = "CH5604835012345678009";
    job().title = "Anderer Titel";
    job().customers.company_name = "Andere AG";
    db().rows("material_requirements")[0].products.sales_price = 900;
    cleanup();
    await openInvoice();
    h.pdf.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(h.download).toHaveBeenCalledTimes(2));
    expect(h.pdf).not.toHaveBeenCalled();
    expect(invoices()[0]).toMatchObject({ number: frozen.number, amount_due: frozen.amount_due, pdf_path: original, snapshot: frozen.snapshot });
    fireEvent.click(screen.getByRole("button", { name: "E-Mail" }));
    await waitFor(() => expect(h.mail).toHaveBeenCalled());
    expect(h.pdf).not.toHaveBeenCalled();
  });

  it("6: bezahlt markieren ändert weder Inhalt noch Original", async () => {
    await createSchluss();
    await releasePdf();
    const before = structuredClone(invoices()[0]);
    fireEvent.click(screen.getByRole("button", { name: "Als bezahlt markieren" }));
    await waitFor(() => expect(invoices()[0].status).toBe("bezahlt"));
    expect(invoices()[0]).toMatchObject({ lines: before.lines, amount_due: before.amount_due, pdf_path: before.pdf_path, snapshot: before.snapshot, number: before.number });
  });

  it("7: nach der Freigabe sind Konditionen, Beträge und Neuberechnung gesperrt", async () => {
    await createSchluss();
    await releasePdf();
    cleanup();
    db().rows("labour_items").push({ id: "x", job_id: "job", description: "Zusatz", hours: 0, hourly_rate: 100, source: "execution", rubric: "250", sort_order: 5 });
    db().tables.labour_time_entries = [{ id: "e1", job_id: "job", labour_item_id: "x", hours: 2 }];
    await openInvoice();
    expect(screen.queryByRole("button", { name: "Konditionen" })).toBeNull();
    expect(screen.queryByRole("button", { name: /neu berechnen/ })).toBeNull();
    const before = structuredClone(invoices()[0]);
    const { error } = await supabase.from("customer_invoices").update({ amount_due: 1, invoice_date: "2020-01-01" }).eq("id", before.id);
    expect(error?.message).toMatch(/nicht verändert/);
    expect(invoices()[0].amount_due).toBe(before.amount_due);
  });

  it("8: eine freigegebene oder bezahlte Rechnung kann nicht gelöscht werden", async () => {
    await createSchluss();
    await releasePdf();
    expect(screen.queryByRole("button", { name: "Löschen" })).toBeNull();
    const { error } = await supabase.from("customer_invoices").delete().eq("id", invoices()[0].id);
    expect(error?.message).toMatch(/nicht gelöscht/);
    invoices()[0].status = "bezahlt";
    const again = await supabase.from("customer_invoices").delete().eq("id", invoices()[0].id);
    expect(again.error?.message).toMatch(/nicht gelöscht/);
    expect(invoices()).toHaveLength(1);
  });

  it("9 und 10: Auftrag mit freigegebener Rechnung bleibt, ohne solche Rechnung geht Löschen", async () => {
    await createSchluss();
    await expect(deleteJobIfAllowed("job")).resolves.toBeUndefined();
    expect(db().rows("jobs")).toHaveLength(0);

    db().reset({
      ...db().tables,
      jobs: [{ id: "job", title: "Bad", job_type: "project", status: "Rechnung" }],
      customer_invoices: [{ id: "inv", job_id: "job", number: "RE-2026-001", kind: "schluss", status: "offen", released_at: "2026-12-02T10:00:00Z", pdf_path: "u/job/inv/a.pdf" }],
    });
    await expect(deleteJobIfAllowed("job")).rejects.toThrow(JOB_DELETE_BLOCKED);
    expect(db().rows("jobs")).toHaveLength(1);
    expect(invoices()).toHaveLength(1);
  });

  it("11 und 12: Storno erhält das Original, verknüpft den Korrekturbeleg und verhindert Doppelstorno", async () => {
    await createSchluss();
    await releasePdf();
    const original = structuredClone(invoices()[0]);
    fireEvent.click(screen.getByRole("button", { name: "Stornieren" }));
    fireEvent.change(await screen.findByPlaceholderText("z.B. falscher Betrag"), { target: { value: "Betrag falsch" } });
    fireEvent.click(screen.getByRole("button", { name: "Stornierung bestätigen" }));
    await waitFor(() => expect(invoices().find((i) => i.kind === "storno")?.pdf_path).toBeTruthy());
    expect(invoices().find((i) => i.id === original.id)).toMatchObject({ status: "storniert", pdf_path: original.pdf_path, amount_due: original.amount_due, number: original.number });
    const credit = invoices().find((i) => i.kind === "storno")!;
    expect(credit.number).toMatch(/^GS-/);
    expect(credit.cancels_invoice_id).toBe(original.id);
    expect(credit.pdf_path).toBeTruthy();
    expect(Number(credit.amount_due)).toBe(-Number(original.amount_due));
    expect(Number(credit.total)).toBe(-Number(original.total));
    expect(Number(credit.vat)).toBe(-Number(original.vat));
    expect(Number(credit.akonto_deducted)).toBe(-Number(original.akonto_deducted));
    expect(credit.snapshot.qr).toBeNull();
    expect(credit.invoice_date).toBe(new Date().toLocaleDateString("en-CA"));
    expect(pdfText()).toMatch(/Stornobetrag/);
    expect(pdfText()).not.toMatch(/Zu bezahlen|QR-Einzahlungsschein|Zahlbar innert/);
    cleanup();
    await openInvoice();
    expect(screen.getByRole("button", { name: "Schlussrechnung" })).toBeTruthy();
    const again = await supabase.rpc("cancel_customer_invoice", { p_invoice_id: original.id, p_reason: "nochmals", p_credit_number: "GS-2026-002", p_snapshot: { number: "GS-2026-002" } });
    expect(again.error?.message).toMatch(/bereits storniert/);
  });

  it("13: Storno der Schlussrechnung lässt Akontos und Zahlung unverändert", async () => {
    db().tables.customer_invoices = [{
      id: "a1", job_id: "job", kind: "akonto", number: "RE-2026-001", status: "bezahlt", paid_at: "2026-12-10T10:00:00Z",
      total: 500, amount_due: 500, net: 462, vat_rate: 8.1, vat: 38, akonto_deducted: 0, invoice_date: "2026-12-10", due_date: "2026-12-24",
      released_at: "2026-12-10T10:00:00Z", pdf_path: "u/job/a1/a.pdf", snapshot: { schema: 1, number: "RE-2026-001", lines: [], company: { name: "Firma A" } },
      title: "Akonto", lines: [], billing_address: "Muster AG",
    }];
    await createSchluss();
    const schluss = invoices().find((i) => i.kind === "schluss")!;
    fireEvent.click(within(invoiceCard(schluss.number)).getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(invoices().find((i) => i.id === schluss.id)?.released_at).toBeTruthy());
    await waitFor(() => expect(within(invoiceCard(schluss.number)).getByRole("button", { name: "Stornieren" })).toBeTruthy());
    const akontoBefore = structuredClone(invoices().find((i) => i.id === "a1"));
    const blocked = await supabase.rpc("cancel_customer_invoice", { p_invoice_id: "a1", p_reason: "Akonto", p_credit_number: "GS-2026-001", p_snapshot: { number: "GS-2026-001" } });
    expect(blocked.error?.message).toMatch(/Schlussrechnung/);
    fireEvent.click(within(invoiceCard(schluss.number)).getByRole("button", { name: "Stornieren" }));
    fireEvent.change(await screen.findByPlaceholderText("z.B. falscher Betrag"), { target: { value: "Korrektur" } });
    fireEvent.click(screen.getByRole("button", { name: "Stornierung bestätigen" }));
    await waitFor(() => expect(invoices().find((i) => i.id === schluss.id)?.status).toBe("storniert"));
    expect(invoices().find((i) => i.id === "a1")).toMatchObject({ status: akontoBefore.status, paid_at: akontoBefore.paid_at, total: akontoBefore.total, pdf_path: akontoBefore.pdf_path });
  });

  it("14: historische Rechnung ohne Original bleibt geschützt und gekennzeichnet", async () => {
    db().tables.customer_invoices = [invoiceDraft({
      id: "inv", number: "RE-2026-009", job_id: "job", title: "Bad", released_at: "2026-11-01T10:00:00Z",
      lines: [], net: 1900, vat_rate: 8.1, vat: 153.9, total: 2053.9, amount_due: 2053.9, invoice_date: "2026-11-01", due_date: "2026-12-01",
    })];
    const before = structuredClone(invoices()[0]);
    await openInvoice();
    expect((await screen.findAllByText(/kein gesichertes Original-PDF/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Löschen" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Konditionen" })).toBeNull();
    expect(screen.getByRole("button", { name: "PDF" })).toBeDisabled();
    expect(invoices()[0]).toMatchObject({ number: before.number, amount_due: before.amount_due, pdf_path: null });
  });

  it("15: Speicher- oder Uploadfehler erzeugen keine versendete unvollständige Rechnung", async () => {
    await createSchluss();
    db().faults.push({ table: "invoice-pdfs", op: "insert" });
    fireEvent.click(screen.getByRole("button", { name: "E-Mail" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(h.mail).not.toHaveBeenCalled();
    expect(invoices()[0].released_at).toBeNull();
    expect(invoices()[0].pdf_path).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "E-Mail" }));
    await waitFor(() => expect(h.mail).toHaveBeenCalled());
    expect(invoices()[0].released_at).toBeTruthy();
  });

  it("16: Originalpfad enthält die Benutzerkennung", () => {
    expect(invoicePdfPath("user-a", "job", "inv", "x")).toBe("user-a/job/inv/x.pdf");
    expect(invoicePdfPath("user-b", "job", "inv", "x")).not.toContain("user-a");
  });

  it("zeigt vor der Freigabe keine Zahlung und sperrt Akontos nach der Schlussfreigabe", async () => {
    await openInvoice();
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung" }));
    fireEvent.change(await screen.findByPlaceholderText("z.B. 5000"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung erstellen" }));
    await waitFor(() => expect(invoices()).toHaveLength(1));
    await settle();
    expect(screen.queryByRole("button", { name: "Als bezahlt markieren" })).toBeNull();
    const unpaid = await supabase.from("customer_invoices").update({ status: "bezahlt" }).eq("id", invoices()[0].id);
    expect(unpaid.error?.message).toMatch(/Freigabe/);
    expect(invoices()[0].status).toBe("offen");
    fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung" }));
    fireEvent.click(await screen.findByRole("button", { name: "Schlussrechnung erstellen" }));
    await waitFor(() => expect(invoices().some((i) => i.kind === "schluss")).toBe(true));
    await settle();
    const schluss = invoices().find((i) => i.kind === "schluss")!;
    // A final invoice released before Akonto drafts blocked its release.
    schluss.released_at = "2026-12-28T10:00:00Z";
    cleanup();
    await openInvoice();
    const akonto = invoices().find((i) => i.kind === "akonto")!;
    expect(within(invoiceCard(akonto.number)).queryByRole("button", { name: "Konditionen" })).toBeNull();
    const changed = await supabase.from("customer_invoices").update({ terms_text: "nachträglich" }).eq("id", akonto.id);
    expect(changed.error?.message).toMatch(/Schlussrechnung/);
    const removed = await supabase.from("customer_invoices").delete().eq("id", akonto.id);
    expect(removed.error?.message).toMatch(/Schlussrechnung/);
    expect(invoices().some((i) => i.id === akonto.id)).toBe(true);
  });

  it("zieht Akontoentwürfe nicht ab und gibt die Schlussrechnung erst nach deren Bereinigung frei", async () => {
    await openInvoice();
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung" }));
    fireEvent.change(await screen.findByPlaceholderText("z.B. 5000"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung erstellen" }));
    await waitFor(() => expect(invoices()).toHaveLength(1));
    await settle();
    const akontoId = invoices()[0].id;
    const akonto = () => invoices().find((i) => i.id === akontoId)!;
    expect(screen.queryByText("Bereits verrechnete Akontos")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung" }));
    fireEvent.click(await screen.findByRole("button", { name: "Schlussrechnung erstellen" }));
    await waitFor(() => expect(invoices().some((i) => i.kind === "schluss")).toBe(true));
    await settle();
    const schluss = () => invoices().find((i) => i.kind === "schluss")!;
    expect(schluss()).toMatchObject({ akonto_deducted: 0, amount_due: schluss().total });

    fireEvent.click(within(invoiceCard(schluss().number)).getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(INVOICE_AKONTO_DRAFTS, { id: "t" }));
    expect(schluss().released_at).toBeNull();
    expect(h.pdf).not.toHaveBeenCalled();
    const direct = await supabase.rpc("release_customer_invoice", { p_invoice_id: schluss().id, p_snapshot: schluss(), p_pdf_path: "x" });
    expect(direct.error?.message).toMatch(/nicht freigegebene Akontorechnungen/);

    fireEvent.click(within(invoiceCard(akonto().number)).getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(akonto().released_at).toBeTruthy());
    fireEvent.click(await screen.findByRole("button", { name: /neu berechnen/ }));
    await waitFor(() => expect(Number(schluss().akonto_deducted)).toBe(Number(akonto().total)));
    await settle();
    fireEvent.click(within(invoiceCard(schluss().number)).getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(schluss().released_at).toBeTruthy());
    expect(schluss().snapshot).toMatchObject({ akonto_deducted: akonto().total, amount_due: schluss().amount_due });
    expect(pdfText()).toMatch(/abzüglich Akontozahlungen/);
    expect(openInvoiceTotals(invoiceOverviewRows(invoices(), [job()])).open).toBe(Number(schluss().total));
  });

  it("lässt den Akontoabzug einer früher freigegebenen Schlussrechnung unverändert", async () => {
    db().tables.customer_invoices = [
      invoiceDraft({ id: "a1", job_id: "job", kind: "akonto", number: "RE-2026-001", title: "Akonto", lines: [], net: 462, vat_rate: 8.1, vat: 38, total: 500, amount_due: 500 }),
      invoiceDraft({ id: "s1", job_id: "job", number: "RE-2026-002", title: "Bad", lines: [], net: 2000, vat_rate: 8.1, vat: 162, total: 2162, akonto_deducted: 500, amount_due: 1662, released_at: "2026-12-02T10:00:00Z" }),
    ];
    const before = structuredClone(invoices());
    await openInvoice();
    expect(screen.getByText("Bereits verrechnete Akontos")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /neu berechnen/ })).toBeNull();
    expect(invoices()).toEqual(before);
  });

  it("bricht die Freigabe ab, wenn die Rechnung inzwischen geändert wurde", async () => {
    await createSchluss();
    const before = structuredClone(invoices()[0]);
    invoices()[0].invoice_date = "2026-12-20";
    invoices()[0].terms_text = "neu";
    fireEvent.click(screen.getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(invoices()[0].released_at).toBeNull();
    expect(invoices()[0]).toMatchObject({ invoice_date: "2026-12-20", terms_text: "neu", number: before.number });
  });

  it("gibt die Rechnung nicht frei, solange die Stammdaten fehlen", async () => {
    await createSchluss();
    db().tables.settings = [];
    cleanup();
    await openInvoice();
    expect(screen.getByRole("button", { name: "PDF" })).toBeDisabled();
    expect(invoices()[0].released_at).toBeNull();
  });

  it("lässt stornierte Regierechnungen und den Korrekturbeleg samt PDF-Sicherung abrufbar", async () => {
    db().reset({
      settings: [{ user_id: "u", company_name: "Firma A", company_street: "Firmenweg 3", company_zip: "4051", company_city: "Basel", iban: "CH9300762011623852957", vat_rate: 8.1, invoice_payment_days: 30, default_technician: "T" }],
      jobs: [{ id: "job", title: "Ventil", job_type: "service", status: "Erledigt", report_number: "RR-1", created_at: "2026-12-01T10:00:00Z", street: "Weg 1", zip: "4051", city: "Basel", customers: { company_name: "Muster AG", street: "Weg 1", zip: "4051", city: "Basel", email: "a@example.com" } }],
      service_labour_entries: [{ id: "s1", job_id: "job", description: "Ventil", hours: 2, hourly_rate: 130 }],
      service_material_entries: [],
      service_additional_costs: [],
      customer_invoices: [
        { id: "old", user_id: "u", job_id: "job", kind: "schluss", number: "RE-2026-010", status: "storniert", cancelled_at: "2026-12-20T10:00:00Z", cancel_reason: "falsch",
          invoice_date: "2026-12-10", due_date: "2026-12-20", title: "Ventil", lines: [], net: 260, vat_rate: 8.1, vat: 21.06, total: 281.05, akonto_deducted: 0, amount_due: 281.05,
          released_at: "2026-12-10T10:00:00Z", pdf_path: "u/job/old/a.pdf", snapshot: { schema: 1, number: "RE-2026-010", kind: "schluss", lines: [], company: { name: "Firma A", logo_url: "" }, recipient: {}, qr: null } },
        { id: "gs", user_id: "u", job_id: "job", kind: "storno", number: "GS-2026-010", status: "offen", invoice_date: "2026-12-20", due_date: "2026-12-20", title: "Storno RE-2026-010",
          lines: [], net: -260, vat_rate: 8.1, vat: -21.06, total: -281.05, akonto_deducted: 0, amount_due: -281.05, cancels_invoice_id: "old", cancel_reason: "falsch",
          released_at: "2026-12-20T10:00:00Z", pdf_path: null, snapshot: { schema: 1, number: "GS-2026-010", kind: "storno", lines: [], company: { name: "Firma A", logo_url: "" }, recipient: {}, qr: null, cancels_number: "RE-2026-010", amount_due: -281.05, net: -260, vat: -21.06, total: -281.05, vat_rate: 8.1, invoice_date: "2026-12-20", due_date: "2026-12-20", title: "Storno RE-2026-010", billing_address: "", akonto_deducted: 0, rounding: 0 } },
      ],
    });
    db().files["invoice-pdfs:u/job/old/a.pdf"] = new Blob(["pdf"], { type: "application/pdf" });
    mount(<ServiceBilling job={job()} />);
    expect(await screen.findByText("RE-2026-010")).toBeTruthy();
    expect(screen.getByText("GS-2026-010")).toBeTruthy();
    expect(screen.getByRole("button", { name: /QR-Rechnung erstellen/ })).toBeTruthy();
    fireEvent.click(within(invoiceCard("GS-2026-010")).getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(invoices().find((i) => i.id === "gs")?.pdf_path).toBeTruthy());
    fireEvent.click(within(invoiceCard("RE-2026-010")).getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(h.download).toHaveBeenCalled());
  });

  it("lässt eine noch nicht freigegebene Rechnung neu berechnen und löschen", async () => {
    await createSchluss();
    db().rows("labour_items").push({ id: "x", job_id: "job", description: "Zusatz", hours: 0, hourly_rate: 100, source: "execution", rubric: "250", sort_order: 5 });
    db().tables.labour_time_entries = [{ id: "e1", job_id: "job", labour_item_id: "x", hours: 2 }];
    cleanup();
    await openInvoice();
    fireEvent.click(screen.getByRole("button", { name: /neu berechnen/ }));
    await waitFor(() => expect(Number(invoices()[0].amount_due)).toBeGreaterThan(invoiceTotals(2000, 8.1).amountDue));
    expect(invoices()[0].number).toMatch(/^RE-/);
    fireEvent.click(screen.getByRole("button", { name: "Löschen" }));
    await waitFor(() => expect(invoices()).toHaveLength(0));
  });
});

describe("Auftrag 18: Zahlungsdaten und Absender", () => {
  it("lässt den Entwurf zu, gibt aber ohne gültige Zahlungsdaten nicht frei", async () => {
    settings().iban = null;
    await createSchluss();
    expect(await screen.findByText(/Freigabe erst nach Korrektur/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Vorschau" })[0]!);
    await waitFor(() => expect(h.preview).toBeTruthy());
    expect(h.pdf.mock.calls.at(-1)?.[2]).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "PDF" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(expect.stringMatching(/fehlt die IBAN/), expect.anything()));
    expect(invoices()[0].released_at).toBeNull();
    expect(invoices()[0].pdf_path).toBeFalsy();
    expect(h.download).not.toHaveBeenCalled();
  });

  it("übernimmt beim Freigeben die aktuellen Firmendaten und erzeugt den QR-Teil daraus", async () => {
    await createSchluss();
    Object.assign(settings(), { company_name: "Firma Neu", company_street: "Neuweg 8", account_holder: "Konto Inhaber" });
    await releasePdf();
    const stored = invoices()[0].snapshot;
    expect(stored.company).toMatchObject({ name: "Firma Neu", street: "Neuweg 8", account_holder: "Konto Inhaber" });
    expect(stored.qr).toMatchObject({ creditor_name: "Konto Inhaber", creditor: { street: "Neuweg", building_number: "8" }, amount: Number(invoices()[0].amount_due) });
    expect(pdfText()).toContain("Neuweg 8, 4051 Basel");
    const { appendQrBillPage } = await import("@/lib/pdf");
    await h.pdf.mock.calls.at(-1)![2]({});
    expect(vi.mocked(appendQrBillPage).mock.calls.at(-1)![1]).toContain("Konto Inhaber");
  });

  it("gibt eine Rechnung über CHF 0 ohne QR-Teil und mit passendem E-Mail-Text frei", async () => {
    settings().iban = null;
    db().tables.customer_invoices = [invoiceDraft({
      id: "zero", number: "RE-2026-020", job_id: "job", title: "Bad", lines: [], net: 0, vat_rate: 8.1, vat: 0, total: 0, amount_due: 0,
    })];
    await openInvoice();
    fireEvent.click(screen.getByRole("button", { name: "E-Mail" }));
    await waitFor(() => expect(h.mail).toHaveBeenCalled());
    expect(invoices()[0].released_at).toBeTruthy();
    expect(invoices()[0].snapshot.qr).toBeNull();
    expect(h.pdf.mock.calls.at(-1)?.[2]).toBeUndefined();
    expect(pdfText()).toContain("Es ist kein Betrag zu zahlen.");
    expect(h.mail.mock.calls[0]![1].body).toMatch(/kein Betrag zu zahlen/);
    expect(h.mail.mock.calls[0]![1].body).not.toMatch(/QR/);
  });

  it("stellt eine abweichende Rechnungsadresse wieder auf den Kunden zurück", async () => {
    await createSchluss();
    cleanup();
    invoices()[0].billing_address = "Verwaltung AG\nHauptstrasse 1\n3000 Bern";
    mount(<RechnungWorkspace job={job()} />);
    await settle();
    fireEvent.click(await screen.findByRole("button", { name: "Konditionen" }));
    fireEvent.click(await screen.findByRole("button", { name: "Wie Kunde" }));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(invoices()[0].billing_address).toContain("Muster AG"));
  });
});
