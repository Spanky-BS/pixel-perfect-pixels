/* eslint-disable @typescript-eslint/no-explicit-any */
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  db: null as any,
  pdf: vi.fn(),
  download: vi.fn(),
  mail: vi.fn(),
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
vi.mock("@/lib/mail", () => ({ greeting: () => "Guten Tag", signature: () => "Freundliche Grüsse", sendPdfByMail: h.mail }));
vi.mock("@/components/job/PdfPreview", () => ({
  PdfPreview: ({ makeFile }: any) => <button onClick={async () => { await makeFile(); }}>Vorschau</button>,
}));

import { RechnungWorkspace } from "./Rechnung";
import { ServiceBilling } from "./ServiceJob";
import { OfferteWorkspace } from "./Offerte";
import { JobCloseBar } from "./JobCloseBar";
import { ProjectWorkflowGuide } from "./ProjectWorkflowGuide";
import { ServiceJobView } from "./ServiceJob";
import { buildOfferSnapshot } from "@/lib/offer-snapshot";
import { OFFER_BILLING_TEXT } from "@/lib/offer-editor";
import { isActiveJob } from "@/lib/lifecycle";
import { invoiceOverviewRows, openInvoiceTotals } from "@/lib/invoice-overview";
import { supabase } from "@/integrations/supabase/client";
import { customerInvoicesQuery } from "@/lib/queries";
import type { createBatchDb } from "@/test/batch-db";

const db = () => h.db as ReturnType<typeof createBatchDb>;
const job = () => db().rows("jobs")[0];
const invoices = () => db().rows("customer_invoices");
const quotes = () => db().rows("quotations");
function mount(node: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
}
function LiveInvoice() {
  const q = useQuery({ queryKey: ["job", "job"], queryFn: async () => (await supabase.from("jobs").select("*").eq("id", "job").maybeSingle()).data });
  const inv = useQuery(customerInvoicesQuery("job"));
  return q.data ? <><RechnungWorkspace job={q.data} /><JobCloseBar job={q.data} invoices={inv.data} /></> : null;
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });

beforeEach(() => {
  vi.clearAllMocks();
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
    settings: [{ user_id: "u", company_name: "Firma A", company_street: "Firmenweg 3", company_zip: "4051", company_city: "Basel", iban: "CH9300762011623852957", default_hourly_rate: 130, vat_rate: 8.1, default_material_markup: 0, invoice_payment_days: 30, akonto_payment_days: 14, default_technician: "T", offer_valid_days: 30 }],
    jobs: [{ id: "job", title: "Bad", job_type: "project", status: "Ausführung", lifecycle_status: "active", created_at: "2026-12-01T10:00:00Z", street: "Weg 1", zip: "4051", city: "Basel", customer_id: "c",
      customers: { id: "c", company_name: "Muster AG", first_name: "Anna", last_name: "Muster", street: "Weg 1", zip: "4051", city: "Basel", email: "a@example.com" },
      offer_discount_percent: 0, offer_pricing_mode: "itemized", offer_rubric_texts: { "250": "Montage" }, offer_text_rows: [], offer_exclusions: [] }],
    labour_items: [{ id: "l1", job_id: "job", description: "Montage WC", hours: 10, hourly_rate: 100, source: "manual", rubric: "250", sort_order: 0 }],
    material_requirements: [{ id: "m1", job_id: "job", description: "WC", quantity: 2, unit: "Stk", source: "manual", rubric: "250", sort_order: 1, product_id: "p", products: { id: "p", name: "Wand-WC", sales_price: 500, purchase_price: null, markup: null } }],
    quotations: [{ id: "q1", job_id: "job", status: "Bestätigt", total: snapshot.totals.total, created_at: "2026-12-02", version: 1, snapshot, confirmed_at: "2026-12-02T10:00:00Z", sent_at: null }],
    labour_time_entries: [],
    open_questions: [],
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function createAndReleaseSchluss() {
  mount(<LiveInvoice />);
  await screen.findByText("Rechnungsbetrag");
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung" }));
  fireEvent.click(await screen.findByRole("button", { name: "Schlussrechnung erstellen" }));
  await waitFor(() => expect(invoices().some((i) => i.kind === "schluss")).toBe(true));
  await settle();
  fireEvent.click(await screen.findByRole("button", { name: "PDF" }));
  await waitFor(() => expect(invoices().find((i) => i.kind === "schluss")?.released_at).toBeTruthy());
}

describe("Auftrag 19: Versandstatus und Abschluss", () => {
  it("setzt nach Mail, Download oder Abbruch keinen Versandstatus", async () => {
    await createAndReleaseSchluss();
    expect(invoices()[0].sent_at).toBeFalsy();
    h.mail.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "E-Mail" }));
    await waitFor(() => expect(h.mail).toHaveBeenCalled());
    expect(invoices()[0].sent_at).toBeFalsy();
    h.mail.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: "E-Mail" }));
    await waitFor(() => expect(h.mail).toHaveBeenCalledTimes(2));
    expect(invoices()[0].sent_at).toBeFalsy();
    expect(job().lifecycle_status).toBe("active");
  });

  it("markiert ein Akonto manuell als versendet, ohne den Auftrag zu schliessen, und lässt die Markierung korrigieren", async () => {
    mount(<LiveInvoice />);
    await screen.findByText("Rechnungsbetrag");
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung" }));
    fireEvent.change(await screen.findByPlaceholderText("z.B. 5000"), { target: { value: "500" } });
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung erstellen" }));
    await waitFor(() => expect(invoices()).toHaveLength(1));
    await settle();
    fireEvent.click(await screen.findByRole("button", { name: "PDF" }));
    await waitFor(() => expect(invoices()[0].released_at).toBeTruthy());
    fireEvent.click(await screen.findByRole("button", { name: "Als versendet markieren" }));
    await waitFor(() => expect(invoices()[0].sent_at).toBeTruthy());
    expect(job().lifecycle_status).toBe("active");
    expect(isActiveJob(job())).toBe(true);
    fireEvent.click(await screen.findByRole("button", { name: "Versand zurücknehmen" }));
    await waitFor(() => expect(invoices()[0].sent_at).toBeFalsy());
  });

  it("schliesst das Projekt erst mit dem gemeinsamen Versand der freigegebenen Schlussrechnung", async () => {
    await createAndReleaseSchluss();
    expect(job().status).toBe("Rechnung");
    expect(isActiveJob(job())).toBe(true);
    const close = await screen.findByRole("button", { name: "Versendet – Projekt abschliessen" });
    await waitFor(() => expect(close).toBeEnabled());
    fireEvent.click(close);
    await waitFor(() => expect(job().lifecycle_status).toBe("completed"));
    expect(invoices().find((i) => i.kind === "schluss")?.sent_at).toBeTruthy();
    expect(isActiveJob(job())).toBe(false);
    const rows = invoiceOverviewRows(invoices() as any, [job() as any]);
    expect(openInvoiceTotals(rows).openCount).toBe(1);
  });

  it("lässt den Auftrag bei einem Speicherfehler offen und ohne Versandmarkierung", async () => {
    await createAndReleaseSchluss();
    db().faults.push({ table: "customer_invoices", op: "update" });
    const close = await screen.findByRole("button", { name: "Versendet – Projekt abschliessen" });
    await waitFor(() => expect(close).toBeEnabled());
    fireEvent.click(close);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(invoices().find((i) => i.kind === "schluss")?.sent_at).toBeFalsy();
    expect(job().lifecycle_status).toBe("active");
  });

  it("öffnet den Auftrag wieder, wenn der Versand der Schlussrechnung zurückgenommen wird", async () => {
    await createAndReleaseSchluss();
    const close = await screen.findByRole("button", { name: "Versendet – Projekt abschliessen" });
    await waitFor(() => expect(close).toBeEnabled());
    fireEvent.click(close);
    await waitFor(() => expect(job().lifecycle_status).toBe("completed"));
    cleanup();
    mount(<LiveInvoice />);
    await screen.findByText("Rechnungsbetrag");
    fireEvent.click(await screen.findByRole("button", { name: "Versand zurücknehmen" }));
    await waitFor(() => expect(invoices().find((i) => i.kind === "schluss")?.sent_at).toBeFalsy());
    expect(job().lifecycle_status).toBe("active");
    expect(isActiveJob(job())).toBe(true);
  });

  it("schliesst den Regieauftrag nicht mit der Rechnung und erst mit dem Versand", async () => {
    db().reset({
      settings: [{ user_id: "u", company_name: "Firma A", company_street: "Firmenweg 3", company_zip: "4051", company_city: "Basel", iban: "CH9300762011623852957", vat_rate: 8.1, invoice_payment_days: 30, default_technician: "T" }],
      jobs: [{ id: "job", title: "Ventil", job_type: "service", status: "Erledigt", lifecycle_status: "active", report_number: "RR-1", created_at: "2026-12-01T10:00:00Z", street: "Weg 1", zip: "4051", city: "Basel", customers: { company_name: "Muster AG", street: "Weg 1", zip: "4051", city: "Basel", email: "a@example.com" } }],
      service_labour_entries: [{ id: "s1", job_id: "job", description: "Ventil", hours: 2, hourly_rate: 130 }],
      service_material_entries: [],
      service_additional_costs: [],
    });
    mount(<ServiceBilling job={job()} />);
    fireEvent.click(await screen.findByRole("button", { name: /QR-Rechnung erstellen/ }));
    await waitFor(() => expect(invoices()).toHaveLength(1));
    expect(job().status).toBe("Erledigt");
    expect(isActiveJob(job())).toBe(true);
    fireEvent.click(await screen.findByRole("button", { name: "PDF" }));
    await waitFor(() => expect(invoices()[0].released_at).toBeTruthy());
    expect(invoices()[0].sent_at).toBeFalsy();
    const close = await screen.findByRole("button", { name: "Versendet – Auftrag abschliessen" });
    await waitFor(() => expect(close).toBeEnabled());
    fireEvent.click(close);
    await waitFor(() => expect(job().status).toBe("Verrechnet"));
    expect(invoices()[0].sent_at).toBeTruthy();
    expect(isActiveJob(job())).toBe(false);
  });

  it("lässt historisch abgeschlossene Aufträge unverändert", async () => {
    job().status = "Abgeschlossen";
    job().lifecycle_status = "completed";
    job().completed_at = "2026-11-01T10:00:00Z";
    db().tables.customer_invoices = [{
      id: "inv", job_id: "job", kind: "schluss", number: "RE-2026-009", status: "offen", title: "Bad", lines: [],
      net: 1900, vat_rate: 8.1, vat: 153.9, total: 2053.9, amount_due: 2053.9, akonto_deducted: 0,
      invoice_date: "2026-11-01", due_date: "2026-12-01", released_at: "2026-11-01T10:00:00Z", sent_at: "2026-11-02T10:00:00Z",
      snapshot: { number: "RE-2026-009" }, pdf_path: "u/job/inv/a.pdf",
    }];
    mount(<LiveInvoice />);
    await screen.findByText("Rechnungsbetrag");
    expect(screen.queryByRole("button", { name: "Versendet – Projekt abschliessen" })).toBeNull();
    expect(job()).toMatchObject({ status: "Abgeschlossen", lifecycle_status: "completed", completed_at: "2026-11-01T10:00:00Z" });
    expect(invoices()[0].sent_at).toBe("2026-11-02T10:00:00Z");
  });

  it("friert die Offerte beim Mailöffnen ein, markiert den Versand aber erst manuell", async () => {
    job().status = "Offerte";
    db().tables.quotations = [];
    mount(<OfferteWorkspace job={job()} jobId="job" onEditLabour={() => {}} onEditMaterial={() => {}} onViewSources={() => {}} onConfirmed={() => {}} onDeclined={() => {}} />);
    const mail = await screen.findByRole("button", { name: "Per E-Mail senden" });
    await waitFor(() => expect(mail).toBeEnabled());
    await settle();
    h.mail.mockResolvedValueOnce(false);
    fireEvent.click(mail);
    await waitFor(() => expect(quotes()).toHaveLength(1));
    expect(quotes()[0]).toMatchObject({ status: "Versendet", sent_at: null });
    expect(screen.getByText("Noch nicht versendet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Als versendet markieren" }));
    await waitFor(() => expect(quotes()[0].sent_at).toBeTruthy());
    fireEvent.click(await screen.findByRole("button", { name: "Versand zurücknehmen" }));
    await waitFor(() => expect(quotes()[0].sent_at).toBeFalsy());
  });

  it("lässt eine ältere versendete Offertversion die Markierung der aktuellen Version zu", async () => {
    job().status = "Offerte";
    db().tables.quotations = [];
    mount(<OfferteWorkspace job={job()} jobId="job" onEditLabour={() => {}} onEditMaterial={() => {}} onViewSources={() => {}} onConfirmed={() => {}} onDeclined={() => {}} />);
    const mail = await screen.findByRole("button", { name: "Per E-Mail senden" });
    await waitFor(() => expect(mail).toBeEnabled());
    await settle();
    fireEvent.click(mail);
    await waitFor(() => expect(quotes()).toHaveLength(1));
    fireEvent.click(await screen.findByRole("button", { name: "Als versendet markieren" }));
    await waitFor(() => expect(quotes()[0].sent_at).toBeTruthy());
    const firstSent = quotes()[0].sent_at;
    cleanup();
    db().rows("labour_items")[0].hours = 12;
    mount(<OfferteWorkspace job={job()} jobId="job" onEditLabour={() => {}} onEditMaterial={() => {}} onViewSources={() => {}} onConfirmed={() => {}} onDeclined={() => {}} />);
    const mailAgain = await screen.findByRole("button", { name: "Per E-Mail senden" });
    await waitFor(() => expect(mailAgain).toBeEnabled());
    await settle();
    fireEvent.click(mailAgain);
    await waitFor(() => expect(quotes()).toHaveLength(2));
    expect(await screen.findByText("Noch nicht versendet")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Als versendet markieren" }));
    await waitFor(() => expect(quotes().find((q) => q.version === 2)?.sent_at).toBeTruthy());
    expect(quotes().find((q) => q.version === 1)?.sent_at).toBe(firstSent);
    fireEvent.click(await screen.findByRole("button", { name: "Versand zurücknehmen" }));
    await waitFor(() => expect(quotes().find((q) => q.version === 2)?.sent_at).toBeFalsy());
    expect(quotes().find((q) => q.version === 1)?.sent_at).toBe(firstSent);
  });

  it("blockiert «Als versendet markieren» bei fehlenden Preisen wie die Offertfreigabe", async () => {
    job().status = "Offerte";
    db().tables.quotations = [];
    db().rows("material_requirements")[0].products = { id: "p", name: "Wand-WC", sales_price: null, purchase_price: null, markup: null };
    mount(<OfferteWorkspace job={job()} jobId="job" onEditLabour={() => {}} onEditMaterial={() => {}} onViewSources={() => {}} onConfirmed={() => {}} onDeclined={() => {}} />);
    const mark = await screen.findByRole("button", { name: "Als versendet markieren" });
    await waitFor(() => expect(mark).toBeEnabled());
    fireEvent.click(mark);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(quotes()).toHaveLength(0);
    expect(h.toast.error.mock.calls.some((c) => /ohne Preis/.test(String(c[0])))).toBe(true);
    cleanup();
    db().rows("material_requirements")[0].products = { id: "p", name: "Wand-WC", sales_price: 500, purchase_price: null, markup: null };
    db().rows("labour_items")[0].hours = -1;
    mount(<OfferteWorkspace job={job()} jobId="job" onEditLabour={() => {}} onEditMaterial={() => {}} onViewSources={() => {}} onConfirmed={() => {}} onDeclined={() => {}} />);
    const markInvalid = await screen.findByRole("button", { name: "Als versendet markieren" });
    await waitFor(() => expect(markInvalid).toBeEnabled());
    fireEvent.click(markInvalid);
    await waitFor(() => expect(h.toast.error.mock.calls.some((c) => /Negative|ungültig/.test(String(c[0])))).toBe(true));
    expect(quotes()).toHaveLength(0);
  });

  it("öffnet den Auftrag nach Storno der Schlussrechnung wieder, damit die Ersatzrechnung abgeschlossen werden kann", async () => {
    await createAndReleaseSchluss();
    const close = await screen.findByRole("button", { name: "Versendet – Projekt abschliessen" });
    await waitFor(() => expect(close).toBeEnabled());
    fireEvent.click(close);
    await waitFor(() => expect(job().lifecycle_status).toBe("completed"));
    cleanup();
    mount(<LiveInvoice />);
    await screen.findByText("Rechnungsbetrag");
    fireEvent.click(await screen.findByRole("button", { name: "Stornieren" }));
    fireEvent.change(await screen.findByPlaceholderText("z.B. falscher Betrag"), { target: { value: "Betrag falsch" } });
    fireEvent.click(screen.getByRole("button", { name: "Stornierung bestätigen" }));
    await waitFor(() => expect(invoices().find((i) => i.kind === "schluss")?.status).toBe("storniert"));
    expect(job().lifecycle_status).toBe("active");
    expect(isActiveJob(job())).toBe(true);
  });

  it("zeigt bei Projekt und Regie nur den echten Abschlussbutton und nach Abschluss keine erneute Aufforderung", async () => {
    await createAndReleaseSchluss();
    cleanup();
    mount(<><ProjectWorkflowGuide jobId="job" step="Rechnung" persisted="Rechnung" onSelect={() => {}} /><LiveInvoice /></>);
    expect(await screen.findAllByRole("button", { name: "Versendet – Projekt abschliessen" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Schlussrechnung prüfen" })).toBeTruthy();
    cleanup();

    db().reset({
      settings: [{ user_id: "u", company_name: "Firma A", company_street: "Firmenweg 3", company_zip: "4051", company_city: "Basel", iban: "CH9300762011623852957", vat_rate: 8.1, invoice_payment_days: 30, default_technician: "T" }],
      jobs: [{ id: "job", title: "Ventil", job_type: "service", status: "Verrechnet", lifecycle_status: "completed", report_number: "RR-1", created_at: "2026-12-01T10:00:00Z", street: "Weg 1", zip: "4051", city: "Basel", customers: { company_name: "Muster AG", street: "Weg 1", zip: "4051", city: "Basel", email: "a@example.com" } }],
      service_labour_entries: [{ id: "s1", job_id: "job", description: "Ventil", hours: 2, hourly_rate: 130 }],
      service_material_entries: [],
      service_additional_costs: [],
      customer_invoices: [{
        id: "inv", job_id: "job", kind: "schluss", number: "RE-2026-010", status: "offen", title: "Ventil", lines: [],
        net: 260, vat_rate: 8.1, vat: 21.06, total: 281.05, amount_due: 281.05, akonto_deducted: 0,
        invoice_date: "2026-12-01", due_date: "2026-12-31", released_at: "2026-12-01T10:00:00Z", sent_at: "2026-12-02T10:00:00Z",
        snapshot: { number: "RE-2026-010" }, pdf_path: "u/job/inv/a.pdf",
      }],
    });
    HTMLElement.prototype.scrollIntoView = vi.fn();
    window.scrollTo = vi.fn();
    mount(<ServiceJobView job={job()} startWithBilling onUpload={() => {}} onCamera={() => {}} onVoice={() => {}} onText={() => {}} onPhotoFiles={async () => {}} onDeleted={() => {}} />);
    await screen.findByText("Schlussrechnung versendet · Auftrag abgeschlossen");
    expect(screen.queryByRole("button", { name: "Versendet – Auftrag abschliessen" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rechnung prüfen" })).toBeNull();
  });
});
