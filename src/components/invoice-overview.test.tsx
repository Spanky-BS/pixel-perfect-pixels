/* eslint-disable @typescript-eslint/no-explicit-any */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  db: null as any,
  toast: { message: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn(), loading: vi.fn(() => "t"), dismiss: vi.fn() },
}));
vi.mock("@/integrations/supabase/client", async () => {
  const { createBatchDb } = await import("@/test/batch-db");
  h.db = createBatchDb();
  h.db.client.auth = { getUser: async () => ({ data: { user: { id: "u" } } }) };
  return { supabase: h.db.client };
});
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, params, search, ...rest }: any) => <a href={`${to}/${params?.id ?? ""}${search?.ansicht ? `?ansicht=${search.ansicht}` : ""}`} {...rest}>{children}</a>,
}));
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
vi.mock("@/lib/pdf", () => ({ elementToPdf: vi.fn(), downloadFile: vi.fn(), appendQrBillPage: vi.fn() }));
vi.mock("@/lib/mail", () => ({ greeting: () => "", signature: () => "", sendPdfByMail: vi.fn() }));
vi.mock("@/components/job/PdfPreview", () => ({ PdfPreview: () => null }));

import { InvoiceOverview } from "./InvoiceOverview";
import { InvoiceRow, RechnungWorkspace, invoiceDraft, useCustomerInvoices } from "./job/Rechnung";
import { formatCHF } from "@/lib/app";
import { addDays, invoiceTotals, todayISO } from "@/lib/customer-invoice";
import { PAYMENT_CONFLICT, PAYMENT_NOT_ALLOWED, PAYMENT_SAVE_FAILED, saveInvoicePayment } from "@/lib/invoice-payment";
import { buildOfferSnapshot } from "@/lib/offer-snapshot";
import { OFFER_BILLING_TEXT } from "@/lib/offer-editor";
import { customerInvoicesQueryKey, invoiceOverviewQuery, invoiceOverviewQueryKey } from "@/lib/queries";
import type { createBatchDb } from "@/test/batch-db";

const db = () => h.db as ReturnType<typeof createBatchDb>;
const stored = (id: string) => db().rows("customer_invoices").find((i) => i.id === id)!;
const today = todayISO();

function invoice(id: string, extra: Record<string, unknown> = {}) {
  return invoiceDraft({
    id, user_id: "u", job_id: "job", number: `RE-${id}`, title: "Bad", lines: [], net: 1000, vat_rate: 8.1, vat: 81, total: 1081, amount_due: 1081,
    invoice_date: addDays(today, -10), due_date: addDays(today, 20), released_at: "2026-12-01T10:00:00Z", pdf_path: `u/job/${id}/a.pdf`,
    created_at: "2026-12-01T10:00:00Z", ...extra,
  });
}

function JobInvoices() {
  const list = useCustomerInvoices("job");
  return <div data-testid="job">{(list.data ?? []).map((i) => <InvoiceRow key={i.id} inv={i} job={db().rows("jobs")[0]} onChange={() => {}} />)}</div>;
}

let qc: QueryClient;
function mount(node: React.ReactNode = <InvoiceOverview />) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}
const row = (id: string) => document.querySelector(`[data-invoice="RE-${id}"]`) as HTMLElement;
const box = (id: string) => screen.getByRole("checkbox", { name: `RE-${id} bezahlt` });
const openTotal = () => screen.getByTestId("open-total").textContent;
const overdueTotal = () => screen.getByTestId("overdue-total").textContent;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });

const customer = { id: "c", company_name: "Muster AG", first_name: "Anna", last_name: "Muster", street: "Weg 1", zip: "4051", city: "Basel", email: "a@example.com" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  db().reset({
    settings: [{ user_id: "u", company_name: "Firma A", company_street: "Firmenweg 3", company_zip: "4051", company_city: "Basel", iban: "CH9300762011623852957", default_hourly_rate: 130, vat_rate: 8.1, default_material_markup: 0, invoice_payment_days: 30, akonto_payment_days: 14, default_technician: "T" }],
    jobs: [
      { id: "job", title: "Bad", job_type: "project", status: "Rechnung", lifecycle_status: "completed", completed_at: "2026-12-20T10:00:00Z", created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-20T10:00:00Z", street: "Weg 1", zip: "4051", city: "Basel", customer_id: "c", customers: customer, offer_discount_percent: 0, offer_rubric_texts: {}, offer_text_rows: [] },
      { id: "regie", title: "Ventil", job_type: "service", status: "Verrechnet", report_number: "RA-2026-001", created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-10T10:00:00Z", customer_id: "c", customers: customer },
    ],
    customer_invoices: [
      invoice("1", { kind: "akonto", due_date: addDays(today, -2) }),
      invoice("2", { job_id: "regie", title: "Ventil", total: 200, amount_due: 200 }),
      invoice("3", { released_at: null, pdf_path: null, akonto_deducted: 1081, total: 3000, amount_due: 1919 }),
    ],
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Rechnungsübersicht", () => {
  it("zeigt alle Rechnungen mit Summen und Sprung zum Auftrag", async () => {
    mount();
    await screen.findByTestId("open-total");
    expect(openTotal()).toBe(formatCHF(1281));
    expect(overdueTotal()).toBe(formatCHF(1081));
    expect(within(row("1")).getByText("Überfällig")).toBeTruthy();
    expect(within(row("1")).getByText("Akonto")).toBeTruthy();
    expect(within(row("2")).getByText("Regie")).toBeTruthy();
    expect(within(row("3")).getByText("Entwurf")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "RE-3 bezahlt" })).toBeNull();
    expect(within(row("1")).getByRole("link").getAttribute("href")).toBe("/baustellen/$id/job?ansicht=rechnung");
  });

  it("sucht und filtert", async () => {
    mount();
    await screen.findByTestId("open-total");
    fireEvent.change(screen.getByLabelText("Rechnungen suchen"), { target: { value: "ventil" } });
    expect(document.querySelectorAll("[data-invoice]")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Suche leeren" }));
    fireEvent.click(within(screen.getByRole("group", { name: "Status" })).getByRole("button", { name: /Entwurf/ }));
    expect(row("3")).toBeTruthy();
    expect(row("1")).toBeNull();
    fireEvent.change(screen.getByLabelText("Rechnungsart"), { target: { value: "regie" } });
    fireEvent.click(screen.getByRole("button", { name: "Filter zurücksetzen" }));
    expect(document.querySelectorAll("[data-invoice]")).toHaveLength(3);
  });

  it("zeigt einen leeren Bestand und Ladefehler", async () => {
    db().tables.customer_invoices = [];
    mount();
    expect(await screen.findByText("Noch keine Rechnungen erstellt.")).toBeTruthy();
    cleanup();
    db().faults.push({ table: "customer_invoices", op: "select" });
    mount();
    expect(await screen.findByText("Rechnungen konnten nicht geladen werden.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Erneut laden" }));
    expect(await screen.findByText("Noch keine Rechnungen erstellt.")).toBeTruthy();
  });

  it("lädt mehr als eine Seite Rechnungen", async () => {
    db().tables.customer_invoices = Array.from({ length: 501 }, (_, i) => invoice(String(i)));
    const client = new QueryClient();
    expect(await client.fetchQuery(invoiceOverviewQuery())).toHaveLength(501);
  });
});

describe("Zahlungseingang", () => {
  it("hakt ab, speichert das Zahlungsdatum und lässt sich rückgängig machen", async () => {
    const before = structuredClone(stored("1"));
    const jobBefore = structuredClone(db().rows("jobs")[0]);
    mount();
    await screen.findByTestId("open-total");
    fireEvent.click(box("1"));
    await waitFor(() => expect(box("1")).toBeChecked());
    expect(stored("1")).toEqual({ ...before, status: "bezahlt", paid_at: expect.any(String) });
    expect(Math.abs(Date.parse(stored("1").paid_at) - Date.now())).toBeLessThan(60_000);
    expect(within(row("1")).getByText("Bezahlt")).toBeTruthy();
    expect(openTotal()).toBe(formatCHF(200));
    expect(overdueTotal()).toBe(formatCHF(0));
    expect(db().rows("jobs")[0]).toEqual(jobBefore);
    expect(db().writes.every((w) => w.table === "customer_invoices")).toBe(true);

    const undo = h.toast.success.mock.calls.at(-1)![1].action;
    expect(undo.label).toBe("Rückgängig");
    await act(async () => { undo.onClick(); });
    await waitFor(() => expect(box("1")).not.toBeChecked());
    expect(stored("1")).toMatchObject({ status: "offen", paid_at: null });

    fireEvent.click(box("1"));
    await waitFor(() => expect(box("1")).toBeChecked());
    await waitFor(() => expect(box("1")).toBeEnabled());
    fireEvent.click(box("1"));
    await waitFor(() => expect(stored("1").status).toBe("offen"));
  });

  it("stellt beim Rückgängigmachen einer Wiedereröffnung das ursprüngliche Zahlungsdatum her", async () => {
    Object.assign(stored("2"), { status: "bezahlt", paid_at: "2026-12-05T10:00:00.000Z" });
    mount();
    await screen.findByTestId("open-total");
    fireEvent.click(box("2"));
    await waitFor(() => expect(box("2")).not.toBeChecked());
    await act(async () => { h.toast.success.mock.calls.at(-1)![1].action.onClick(); });
    await waitFor(() => expect(stored("2")).toMatchObject({ status: "bezahlt", paid_at: "2026-12-05T10:00:00.000Z" }));
  });

  it("hält Auftrag und Übersicht in beide Richtungen gleich", async () => {
    mount(<><InvoiceOverview /><JobInvoices /></>);
    const job = () => within(screen.getByTestId("job"));
    await screen.findByTestId("open-total");
    await job().findByText("RE-1");
    expect(job().getByText("Überfällig")).toBeTruthy();

    fireEvent.click(box("1"));
    await waitFor(() => expect(job().getByRole("button", { name: "Als offen markieren" })).toBeTruthy());
    expect(job().getByText("Bezahlt")).toBeTruthy();

    fireEvent.click(job().getByRole("button", { name: "Als offen markieren" }));
    await waitFor(() => expect(box("1")).not.toBeChecked());
    expect(within(row("1")).getByText("Überfällig")).toBeTruthy();
    await settle();
    const inJob = (qc.getQueryData(customerInvoicesQueryKey("job")) as any[]).find((i) => i.id === "1");
    const inOverview = (qc.getQueryData(invoiceOverviewQueryKey) as any[]).find((i) => i.id === "1");
    expect([inJob.status, inJob.paid_at]).toEqual([inOverview.status, inOverview.paid_at]);
  });

  it("zeigt Speicherfehler an und lässt den Status unverändert", async () => {
    mount();
    await screen.findByTestId("open-total");
    db().faults.push({ table: "customer_invoices", op: "update" });
    fireEvent.click(box("2"));
    expect(await within(row("2")).findByRole("alert")).toHaveTextContent(PAYMENT_SAVE_FAILED);
    expect(h.toast.error).toHaveBeenCalledWith(PAYMENT_SAVE_FAILED);
    expect(box("2")).not.toBeChecked();
    expect(stored("2").status).toBe("offen");
    fireEvent.click(box("2"));
    await waitFor(() => expect(box("2")).toBeChecked());
    expect(within(row("2")).queryByRole("alert")).toBeNull();
  });

  it("zeigt Speicherfehler auch im Auftrag", async () => {
    mount(<JobInvoices />);
    const toggle = await screen.findByRole("button", { name: "Als bezahlt markieren" });
    db().faults.push({ table: "customer_invoices", op: "update" });
    fireEvent.click(toggle);
    expect(await screen.findByRole("alert")).toHaveTextContent(PAYMENT_SAVE_FAILED);
    expect(screen.getByRole("button", { name: "Als bezahlt markieren" })).toBeTruthy();
  });

  it("erkennt eine trotz verlorener Antwort gespeicherte Zahlung", async () => {
    db().faults.push({ table: "customer_invoices", op: "update", lostResponse: true });
    await expect(saveInvoicePayment(structuredClone(stored("2")), true)).resolves.toMatchObject({ status: "bezahlt" });
  });

  it("überschreibt ein zwischenzeitliches Storno nicht und sperrt Entwürfe", async () => {
    const seen = structuredClone(stored("2"));
    stored("2").status = "storniert";
    await expect(saveInvoicePayment(seen, true)).rejects.toThrow(PAYMENT_CONFLICT);
    expect(stored("2")).toMatchObject({ status: "storniert", paid_at: null });
    await expect(saveInvoicePayment(stored("3"), true)).rejects.toThrow(PAYMENT_NOT_ALLOWED);
  });
});

describe("Storno und Akonto", () => {
  it("zeigt stornierte Rechnungen ohne Zahlung und bezahlte Stornos als Klärfall", async () => {
    Object.assign(stored("2"), { status: "storniert", paid_at: "2026-12-05T10:00:00Z", cancel_reason: "falsch" });
    db().rows("customer_invoices").push(invoice("gs", { job_id: "regie", kind: "storno", number: "GS-1", amount_due: -200, total: -200, cancels_invoice_id: "2" }));
    mount();
    await screen.findByTestId("open-total");
    expect(openTotal()).toBe(formatCHF(1081));
    expect(within(row("2")).getByText("Storniert")).toBeTruthy();
    expect(within(row("2")).getByText(/Stornobeleg GS-1/)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "RE-2 bezahlt" })).toBeNull();
    expect(document.querySelector('[data-invoice="GS-1"]')).toBeNull();
    expect(screen.getByRole("region", { name: "Klärfälle" })).toHaveTextContent("Vor dem Storno als bezahlt markiert");
  });

  it("zeigt zu hohe Akontos als neutralen Klärfall", async () => {
    Object.assign(stored("3"), { released_at: "2026-12-02T10:00:00Z", total: 800, amount_due: 0 });
    mount();
    await screen.findByTestId("open-total");
    const cases = screen.getByRole("region", { name: "Klärfälle" });
    expect(cases).toHaveTextContent("Die abgezogenen Akontos liegen");
    expect(cases).not.toHaveTextContent("Überzahlung");
    expect(openTotal()).toBe(formatCHF(1281));
  });

  it.each(["offen", "bezahlt"])("zieht ein Akonto mit Status %s in der Schlussrechnung ab", async (status) => {
    const job = db().rows("jobs")[0];
    Object.assign(job, { lifecycle_status: "active", completed_at: null });
    const labour = { id: "l1", job_id: "job", description: "Montage WC", hours: 20, hourly_rate: 100, source: "manual", rubric: "250", sort_order: 0 };
    const snapshot = buildOfferSnapshot({ job, labour: [labour as any], materials: [], settings: { vat_rate: 8.1, default_material_markup: 0 }, billingText: OFFER_BILLING_TEXT });
    db().tables.labour_items = [labour];
    db().tables.quotations = [{ id: "q1", job_id: "job", status: "Bestätigt", total: snapshot.totals.total, created_at: "2026-12-02", version: 1, snapshot, confirmed_at: "2026-12-02T10:00:00Z" }];
    db().tables.customer_invoices = [invoice("1", { kind: "akonto", status, paid_at: status === "bezahlt" ? "2026-12-05T10:00:00Z" : null })];
    mount(<RechnungWorkspace job={job} />);
    const create = await screen.findByRole("button", { name: "Schlussrechnung" });
    await waitFor(() => expect(create).toBeEnabled());
    fireEvent.click(create);
    fireEvent.click(await screen.findByRole("button", { name: "Schlussrechnung erstellen" }));
    await waitFor(() => expect(db().rows("customer_invoices").some((i) => i.kind === "schluss")).toBe(true));
    const final = db().rows("customer_invoices").find((i) => i.kind === "schluss")!;
    const expected = invoiceTotals(2000, 8.1, 1081);
    expect(final).toMatchObject({ akonto_deducted: 1081, amount_due: expected.amountDue, total: expected.total });
  });
});
