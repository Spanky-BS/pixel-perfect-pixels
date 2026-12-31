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
vi.mock("@/components/job/ProductSearch", () => ({ ProductSearch: ({ materialId, position }: any) => <p>Produktsuche {materialId} {position?.source} {position?.quantity}</p> }));
vi.mock("@/components/job/JobHints", () => ({ JobHints: () => null }));
vi.mock("@/components/job/EstimateSuggestions", () => ({ EstimateSuggestions: () => null }));
vi.mock("@/components/job/AiAnalysis", () => ({ useAnalyzeAndApply: () => ({ busy: false, analyze: vi.fn() }) }));
vi.mock("@/components/job/VoiceRecorder", () => ({ VoiceRecorder: () => null }));
vi.mock("@/lib/pdf", () => ({ elementToPdf: h.pdf, downloadFile: h.download, appendQrBillPage: vi.fn() }));
vi.mock("@/lib/mail", () => ({ greeting: () => "", signature: () => "", sendPdfByMail: h.mail }));
vi.mock("@/components/job/PdfPreview", () => ({
  PdfPreview: ({ makeFile, onMail, onDownload, disabled }: any) => (
    <>
      <button disabled={disabled} onClick={async () => { h.preview = await makeFile(); }}>Vorschau</button>
      {onDownload && <button disabled={disabled} onClick={async () => onDownload(h.preview ?? await makeFile())}>Aus Vorschau speichern</button>}
      {onMail && <button disabled={disabled} onClick={async () => onMail(h.preview ?? await makeFile())}>Aus Vorschau senden</button>}
    </>
  ),
}));

import { OfferteWorkspace, OFFER_PREVIEW_STALE } from "./Offerte";
import { AusfuehrungWorkspace } from "./Ausfuehrung";
import { RechnungWorkspace } from "./Rechnung";
import { invoiceLinesFromActuals, invoiceTotals, sumLines } from "@/lib/customer-invoice";
import { OFFER_BILLING_TEXT } from "@/lib/offer-editor";
import { agreedMaterialChange, storedMaterialChange, withMaterialChange } from "@/lib/material-change";
import { saveMaterialChange } from "@/lib/queries";
import { buildOfferSnapshot, confirmedOffer, confirmedPositions, offerDocumentNumber, offerVersions } from "@/lib/offer-snapshot";
import { OFFER_RELEASE_CONFLICT, OFFER_RELEASE_FAILED, releaseOffer } from "@/lib/offer-release";
import { formatCHF, formatDate } from "@/lib/app";
import { supabase } from "@/integrations/supabase/client";
import type { createBatchDb } from "@/test/batch-db";

const db = () => h.db as ReturnType<typeof createBatchDb>;
const job = () => db().rows("jobs")[0];
const settings = () => db().rows("settings")[0];
const mat = () => db().rows("material_requirements")[0];
const quotes = () => db().rows("quotations");
const versions = () => offerVersions(quotes());

let qc: QueryClient;
function mount(node: React.ReactNode) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}
const pdfTexts: string[] = [];
const mailedPdf = () => pdfTexts.at(-1) ?? "";
async function refreshOffer() {
  await act(async () => { await qc.invalidateQueries(); });
  await settle();
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
function Live({ view, onConfirmed }: { view: "offer" | "invoice" | "execution"; onConfirmed?: () => void }) {
  const q = useQuery({ queryKey: ["job", "job"], queryFn: async () => (await supabase.from("jobs").select("*").eq("id", "job").maybeSingle()).data });
  if (!q.data) return null;
  if (view === "invoice") return <RechnungWorkspace job={q.data} />;
  if (view === "execution") return <AusfuehrungWorkspace jobId="job" materialChanges={q.data.offer_text_rows} onAddPhoto={() => {}} onEditMaterial={() => {}} onPhotoFiles={() => {}} />;
  return <OfferteWorkspace job={q.data} jobId="job" onEditLabour={() => {}} onEditMaterial={() => {}} onViewSources={() => {}} onConfirmed={onConfirmed ?? (() => {})} onDeclined={() => {}} />;
}
async function openOffer() {
  const onConfirmed = vi.fn();
  const view = mount(<Live view="offer" onConfirmed={onConfirmed} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Per E-Mail senden" })).toBeEnabled());
  await settle();
  return { onConfirmed, pdf: () => view.container.querySelector(".sr-page")!.textContent as string };
}
async function send() {
  const before = h.mail.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Per E-Mail senden" }));
  await waitFor(() => expect(h.mail.mock.calls.length).toBe(before + 1));
  await settle();
}
const confirmButton = () => screen.getByRole("button", { name: /Kunde hat bestätigt/ });
const draft = () => buildOfferSnapshot({ job: job(), labour: db().rows("labour_items"), materials: db().rows("material_requirements"), settings: settings(), billingText: OFFER_BILLING_TEXT });
async function confirmDirect() {
  await releaseOffer({ jobId: "job", action: "confirm", expectedVersion: 0, snapshot: draft() });
  job().status = "Ausführung";
  return confirmedOffer(quotes())!.snapshot;
}
const bill = (s: ReturnType<typeof draft>) => invoiceLinesFromActuals({
  ...confirmedPositions(s, "job", db().rows("labour_items"), db().rows("material_requirements")) as any,
  times: db().rows("labour_time_entries"), defaultRate: 999, markup: settings().default_material_markup,
  discountPercent: s.discount_percent, materialChanges: job().offer_text_rows,
});
async function openInvoice() {
  mount(<Live view="invoice" />);
  await screen.findByText("Rechnungsbetrag");
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  h.preview = null;
  pdfTexts.length = 0;
  h.pdf.mockImplementation(async (el: HTMLElement) => {
    pdfTexts.push(el.textContent ?? "");
    return new File(["pdf"], "o.pdf");
  });
  h.mail.mockResolvedValue(true);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  db().reset({
    settings: [{ user_id: "u", company_name: "Firma A", default_hourly_rate: 130, vat_rate: 8.1, default_material_markup: 25, offer_valid_days: 30, default_technician: "T" }],
    jobs: [{ id: "job", title: "Bad", job_type: "project", status: "Offerte", created_at: "2026-12-01T10:00:00Z", street: "Weg 1", zip: "4051", city: "Basel", customer_id: "c",
      customers: { id: "c", company_name: "Muster AG", first_name: "Anna", last_name: "Muster", street: "Weg 1", zip: "4051", city: "Basel", email: "a@example.com" },
      offer_discount_percent: 0, offer_pricing_mode: "itemized", offer_rubric_texts: { "250": "Liefern und montieren." }, offer_text_rows: [{ id: "t", rubric: "250", text: "Freitext", style: "text", sort_order: 9 }], offer_exclusions: ["Plattenleger"] }],
    labour_items: [{ id: "l1", job_id: "job", description: "Montage WC", hours: 10, hourly_rate: 100, source: "manual", rubric: "250", sort_order: 0 }],
    material_requirements: [{ id: "m1", job_id: "job", description: "WC", quantity: 2, actual_quantity: null, unit: "Stk", source: "manual", rubric: "250", sort_order: 1, product_id: "p",
      products: { id: "p", name: "Wand-WC", unit: "Stk", sales_price: null, purchase_price: 400, markup: null } }],
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Auftrag 14: Offertversionen", () => {
  it("1: eine versendete Version bleibt nach einer Preisänderung identisch", async () => {
    const first = await openOffer();
    const shown = first.pdf();
    await send();
    const v1 = versions()[0]!;
    expect(v1.snapshot.rows.find((r) => r.id === "m1")).toMatchObject({ description: "Wand-WC", quantity: 2, unit: "Stk", unit_price: 500, amount: 1000, product_id: "p" });
    expect(v1.snapshot.rows.find((r) => r.id === "l1")).toMatchObject({ quantity: 10, unit_price: 100, amount: 1000 });
    expect(v1.snapshot).toMatchObject({ version: 1, title: "Bad", site: "Weg 1, 4051 Basel", exclusions: ["Plattenleger"], billing_text: OFFER_BILLING_TEXT, valid_days: 30, itemized: true, vat_rate: 8.1 });
    expect(h.pdf.mock.calls[0]![0].textContent).toBe(shown);
    cleanup();
    mat().products.purchase_price = 800;
    const again = await openOffer();
    expect(again.pdf()).toBe(shown);
    expect(versions()).toHaveLength(1);
  });

  it("2 und 16: eine geänderte Offerte wird zur neuen Version, beide bleiben abrufbar", async () => {
    await openOffer();
    await send();
    cleanup();
    mat().quantity = 3;
    await openOffer();
    await send();
    expect(versions().map((v) => v.version)).toEqual([2, 1]);
    expect(versions()[1]!.snapshot.totals.subtotal).toBe(2000);
    expect(versions()[0]!.snapshot.totals.subtotal).toBe(2500);
    const list = screen.getByRole("list", { name: "Offertversionen" });
    expect(list.textContent).toContain("Version 2 · aktuell");
    expect(list.textContent).toContain("Version 1 · frühere Version");
    fireEvent.click(screen.getByRole("button", { name: /Version 1/ }));
    await settle();
    const previews = screen.getAllByRole("button", { name: "Vorschau" });
    const renders = h.pdf.mock.calls.length;
    fireEvent.click(previews[0]!);
    await waitFor(() => expect(h.preview).toBeTruthy());
    expect(h.pdf.mock.calls.length).toBe(renders);
    expect(versions()[1]!.snapshot.rows.some((r) => r.kind === "material" && r.quantity === 2)).toBe(true);
    expect(h.preview!.size).toBe(db().files[`offer-pdfs:${versions()[1]!.pdfPath}`]!.size);
  });

  it("3 und 15: unverändertes erneutes Senden erzeugt keine Version und keine Übersicht", async () => {
    await openOffer();
    await send();
    await send();
    cleanup();
    await openOffer();
    await send();
    expect(quotes()).toHaveLength(1);
    expect(screen.queryByRole("list", { name: "Offertversionen" })).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("4: die Bestätigung bezieht sich eindeutig auf die gewählte Version", async () => {
    await openOffer();
    await send();
    cleanup();
    mat().quantity = 3;
    await openOffer();
    await send();
    fireEvent.click(confirmButton());
    expect(h.toast.error).toHaveBeenCalledWith(expect.stringContaining("auswählen"));
    expect(confirmedOffer(quotes())).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Version 1/ }));
    fireEvent.click(confirmButton());
    await waitFor(() => expect(confirmedOffer(quotes())?.version).toBe(1));
    await settle();
    expect(screen.getByText("Vom Kunden bestätigt")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Offertversionen" }).textContent).toContain("Version 1 · bestätigt");
    cleanup();
    mount(<Live view="execution" />);
    expect((await screen.findByLabelText("Verrechnete Menge Wand-WC") as HTMLInputElement).value).toBe("2");
  });

  it("4: Änderungen nach dem Versand gelten nicht unbemerkt als bestätigt", async () => {
    await openOffer();
    await send();
    cleanup();
    db().rows("labour_items")[0].hours = 12;
    const { onConfirmed } = await openOffer();
    fireEvent.click(confirmButton());
    await settle();
    expect(onConfirmed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: /Aktueller Entwurf/ }));
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onConfirmed).toHaveBeenCalled());
    expect(confirmedOffer(quotes())).toMatchObject({ version: 2, sentAt: null });
    expect(confirmedOffer(quotes())!.snapshot.totals.subtotal).toBe(2200);
  });

  it("5 und 14: direkte Bestätigung ohne Versand braucht nur den bisherigen Klick", async () => {
    const { onConfirmed } = await openOffer();
    fireEvent.click(screen.getByRole("button", { name: "PDF herunterladen" }));
    await waitFor(() => expect(h.download).toHaveBeenCalled());
    expect(quotes()).toHaveLength(0);
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1));
    expect(quotes()).toHaveLength(1);
    expect(quotes()[0]).toMatchObject({ status: "Bestätigt", version: 1, sent_at: null });
  });

  it("6: Preis-, Zuschlags- und Einstellungsänderungen lassen die bestätigte Offerte unverändert", async () => {
    const s = await confirmDirect();
    const before = (await openOffer()).pdf();
    cleanup();
    Object.assign(mat().products, { purchase_price: 900, sales_price: 2000, name: "Neu" });
    Object.assign(settings(), { default_material_markup: 80, default_hourly_rate: 200, offer_valid_days: 5, offer_exclusions: ["X"] });
    db().rows("labour_items")[0].hourly_rate = 200;
    const after = await openOffer();
    expect(after.pdf()).toBe(before);
    expect(screen.queryByRole("button", { name: /Kunde hat bestätigt/ })).toBeNull();
    await send();
    expect(quotes()).toHaveLength(1);
    expect(bill(s).offerNet).toBe(s.totals.subtotal);
    expect(draft().totals.subtotal).not.toBe(s.totals.subtotal);
  });

  it("7–10: die Abrechnung nutzt die bestätigten Preise, Mengenänderungen, Zusätze und den Rabatt", async () => {
    job().offer_discount_percent = 10;
    const s = await confirmDirect();
    mat().products.sales_price = 999;
    job().offer_discount_percent = 0;
    db().tables.labour_time_entries = [{ id: "e0", job_id: "job", labour_item_id: null, hours: 14 }];
    expect(bill(s).offerNet).toBe(s.totals.subtotal);
    expect(invoiceTotals(sumLines(bill(s).lines), 8.1).total).toBe(s.totals.total);

    job().offer_text_rows = withMaterialChange(job().offer_text_rows, "m1", "agreed", null, 3);
    db().rows("labour_items").push({ id: "x", job_id: "job", description: "Zusatz", hours: 0, hourly_rate: 100, source: "execution", rubric: "250", sort_order: 5 });
    db().rows("labour_time_entries").push({ id: "e1", job_id: "job", labour_item_id: "x", hours: 2 });
    db().rows("material_requirements").push({ id: "y", job_id: "job", description: "Siphon", quantity: 0, actual_quantity: 1, unit: "Stk", source: "execution", rubric: "250", sort_order: 6, products: { id: "q", name: "Siphon", sales_price: 50, purchase_price: null, markup: null } });
    const r = bill(s);
    expect(r.lines.filter((l) => !l.extra && l.kind !== "rabatt").map((l) => [l.description, l.qty, l.price])).toEqual([["Montage WC", 10, 100], ["Wand-WC", 3, 500]]);
    expect(r.lines.filter((l) => l.extra)).toHaveLength(2);
    expect(r.extraNet).toBe(250);
    expect(r.discount).toBe(250);

    await openInvoice();
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung" }));
    fireEvent.click(await screen.findByRole("button", { name: "30% der Offerte" }));
    expect((screen.getByPlaceholderText("z.B. 5000") as HTMLInputElement).value).toBe("540");
    fireEvent.click(screen.getByRole("button", { name: "Akontorechnung erstellen" }));
    await waitFor(() => expect(db().rows("customer_invoices")).toHaveLength(1));
    db().rows("customer_invoices")[0].released_at = "2026-12-28T10:00:00Z";
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung" }));
    fireEvent.click(await screen.findByRole("button", { name: "Schlussrechnung erstellen" }));
    await waitFor(() => expect(db().rows("customer_invoices")).toHaveLength(2));
    const inv = db().rows("customer_invoices")[1];
    const expected = invoiceTotals(2500, 8.1, db().rows("customer_invoices")[0].total);
    expect(inv).toMatchObject({ net: 2500, total: expected.total, amount_due: expected.amountDue, rubric_texts: { "250": "Liefern und montieren." } });
  });

  it("10: ein abweichender MWST-Satz wird bei der Rechnungsstellung angezeigt", async () => {
    await confirmDirect();
    settings().vat_rate = 9;
    await openInvoice();
    expect(screen.getByText(/mit 8.1% MWST bestätigt/)).toBeTruthy();
    vi.mocked(window.confirm).mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung" }));
    fireEvent.click(await screen.findByRole("button", { name: "Schlussrechnung erstellen" }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("MWST")));
    expect(db().rows("customer_invoices")).toHaveLength(0);
  });

  it("11: PDF und Datum bleiben nach Änderungen an Kunde, Firma und Projekt gleich", async () => {
    await releaseOffer({ jobId: "job", action: "confirm", expectedVersion: 0, snapshot: { ...draft(), issued_at: "2026-11-03T10:00:00Z" } });
    job().status = "Ausführung";
    const before = (await openOffer()).pdf();
    expect(before).toContain("03.11.2026");
    cleanup();
    Object.assign(job(), { title: "Anders", street: "Neu 9", offer_rubric_texts: {}, offer_text_rows: [], offer_exclusions: [], offer_pricing_mode: "rubric" });
    job().customers.company_name = "Andere AG";
    settings().company_name = "Firma B";
    const after = await openOffer();
    expect(after.pdf()).toBe(before);
    await send();
    expect(h.mail.mock.calls[0]![1]).toMatchObject({ to: "a@example.com", subject: expect.stringContaining("Bad") });
  });

  it("12: ältere Offerten ohne Stand werden nicht automatisch gesichert", async () => {
    job().status = "Ausführung";
    db().tables.quotations = [{ id: "old", job_id: "job", status: "Bestätigt", total: 1900, created_at: "2026-10-01T10:00:00Z" }];
    const old = structuredClone(quotes()[0]);
    await openInvoice();
    expect(screen.getByText(/ohne festen Offertstand/)).toBeTruthy();
    cleanup();
    await openOffer();
    expect(db().writes).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Angezeigten Stand sichern" }));
    await waitFor(() => expect(confirmedOffer(quotes())?.snapshot.origin).toBe("legacy"));
    expect(quotes()[0]).toEqual(old);
    await settle();
    expect(screen.queryByRole("button", { name: "Angezeigten Stand sichern" })).toBeNull();
  });

  it("13: Speicherfehler verhindern Versand und Bestätigung", async () => {
    const { onConfirmed } = await openOffer();
    db().faults.push({ table: "quotations", op: "insert" });
    fireEvent.click(screen.getByRole("button", { name: "Per E-Mail senden" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(OFFER_RELEASE_FAILED, expect.anything()));
    expect(h.mail).not.toHaveBeenCalled();
    db().faults.push({ table: "quotations", op: "insert" });
    fireEvent.click(confirmButton());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(OFFER_RELEASE_FAILED));
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(quotes()).toHaveLength(0);
    fireEvent.click(confirmButton());
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1));
    expect(quotes()).toHaveLength(1);
  });

  it("13: verlorene Antworten und parallele Freigaben erzeugen keine doppelten Versionen", async () => {
    const s = draft();
    db().faults.push({ table: "quotations", op: "insert", lostResponse: true });
    await releaseOffer({ jobId: "job", action: "send", expectedVersion: 0, snapshot: s });
    await Promise.all([1, 2].map(() => releaseOffer({ jobId: "job", action: "send", expectedVersion: 0, snapshot: { ...s, issued_at: "2027-01-01T00:00:00Z" } })));
    expect(quotes()).toHaveLength(1);
    const other = { ...s, title: "Parallel" };
    await expect(releaseOffer({ jobId: "job", action: "send", expectedVersion: 0, snapshot: other })).rejects.toThrow(OFFER_RELEASE_CONFLICT);
    await releaseOffer({ jobId: "job", action: "send", expectedVersion: 1, snapshot: other });
    const [v2, v1] = versions();
    const results = await Promise.allSettled([v1!, v2!].map((v) => releaseOffer({ jobId: "job", action: "confirm", expectedVersion: 2, quotationId: v.id })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(quotes().filter((q) => q.status === "Bestätigt")).toHaveLength(1);
  });

  it("13: inzwischen geänderte Positionen werden nicht mit veraltetem Stand freigegeben", async () => {
    const { onConfirmed } = await openOffer();
    db().rows("labour_items")[0].hours = 20;
    fireEvent.click(confirmButton());
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(OFFER_RELEASE_CONFLICT));
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(quotes()).toHaveLength(0);
  });

  it("A: eine bestätigte Vorversion verrechnet vereinbarte Mengen auch ohne Entwurfsposition", async () => {
    await openOffer();
    await send();
    cleanup();
    db().tables.material_requirements = [];
    const v1 = versions()[0]!;
    await releaseOffer({ jobId: "job", action: "confirm", expectedVersion: 1, quotationId: v1.id });
    job().status = "Ausführung";
    mount(<Live view="execution" />);
    const input = await screen.findByLabelText("Verrechnete Menge Wand-WC") as HTMLInputElement;
    expect(input.value).toBe("2");
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.blur(input);
    await waitFor(() => expect(storedMaterialChange(job().offer_text_rows, "m1")).toMatchObject({ decision: "agreed", billed: 3 }));
    expect(db().rows("material_requirements")).toHaveLength(0);
    const billedNow = bill(confirmedOffer(quotes())!.snapshot);
    expect(billedNow.lines.find((l) => l.kind === "material")).toMatchObject({ description: "Wand-WC", qty: 3, price: 500, amount: 1500 });
  });

  it("A: eine fehlende Position ausserhalb der bestätigten Offerte wird nicht gespeichert", async () => {
    await confirmDirect();
    await expect(saveMaterialChange("job", "gone", agreedMaterialChange({ id: "gone", quantity: 1, actual_quantity: null }, 2), { entry: null, actual: null }))
      .rejects.toThrow(/nicht gespeichert/);
    expect(storedMaterialChange(job().offer_text_rows, "gone")).toBeNull();
    expect(db().rows("material_requirements").some((m) => m.id === "gone")).toBe(false);
  });

  it("B: PDF, Versionsnummer und gespeicherter Snapshot stimmen überein", async () => {
    const first = await openOffer();
    expect(first.pdf()).toContain("OF-2026-JOB · Version 1");
    await send();
    await send();
    expect(versions()).toHaveLength(1);
    expect(versions()[0]!.snapshot.version).toBe(1);
    expect(first.pdf()).toContain("Version 1");
    cleanup();
    mat().quantity = 3;
    const second = await openOffer();
    await send();
    expect(versions()[0]).toMatchObject({ version: 2 });
    expect(versions()[0]!.snapshot.version).toBe(2);
    expect(second.pdf()).toContain("OF-2026-JOB · Version 2");
    fireEvent.click(screen.getByRole("button", { name: /Version 1/ }));
    await settle();
    const renders = h.pdf.mock.calls.length;
    fireEvent.click(screen.getAllByRole("button", { name: "Vorschau" })[0]!);
    await waitFor(() => expect(h.preview).toBeTruthy());
    expect(h.pdf.mock.calls.length).toBe(renders);
    expect(versions().find((v) => v.version === 1)!.snapshot.version).toBe(1);
    expect(h.preview!.name).toContain("Offerte_");
  });

  it("B: verlorene Antworten und parallele Freigaben behalten dieselbe Versionsnummer", async () => {
    const s = draft();
    db().faults.push({ table: "quotations", op: "insert", lostResponse: true });
    const stored = await releaseOffer({ jobId: "job", action: "send", expectedVersion: 0, snapshot: s });
    expect(stored.version).toBe(1);
    expect(stored.snapshot).toMatchObject({ version: 1, number: s.number });
    await Promise.all([1, 2].map(() => releaseOffer({ jobId: "job", action: "send", expectedVersion: 0, snapshot: { ...s, issued_at: "2027-01-01T00:00:00Z" } })));
    expect(quotes()).toHaveLength(1);
    job().status = "Offerte";
    const view = await openOffer();
    expect(view.pdf()).toContain("OF-2026-JOB · Version 1");
    expect(versions()[0]!.snapshot.version).toBe(1);
  });

  it("C: eine Alt-Offerte ohne Snapshot erzeugt keine Schlussrechnung aus aktuellen Preisen", async () => {
    job().status = "Ausführung";
    db().tables.quotations = [{ id: "old", job_id: "job", status: "Bestätigt", total: 1900, created_at: "2026-10-01T10:00:00Z" }];
    const old = structuredClone(quotes()[0]);
    mat().products.purchase_price = 900;
    await openInvoice();
    expect(screen.getByText(/Damals bestätigt wurden/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung" }));
    expect(h.toast.error).toHaveBeenCalledWith(expect.stringContaining("prüfen und sichern"));
    expect(screen.queryByRole("button", { name: "Schlussrechnung erstellen" })).toBeNull();
    expect(db().rows("customer_invoices")).toHaveLength(0);
    expect(quotes()[0]).toEqual(old);
    cleanup();
    await openOffer();
    expect(screen.getByText(/Damals bestätigt wurden/)).toBeTruthy();
    expect(screen.getByText(/weicht davon ab/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Angezeigten Stand sichern" }));
    await waitFor(() => expect(confirmedOffer(quotes())?.snapshot.origin).toBe("legacy"));
    expect(quotes()[0]).toEqual(old);
    cleanup();
    await openInvoice();
    fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung" }));
    fireEvent.click(await screen.findByRole("button", { name: "Schlussrechnung erstellen" }));
    await waitFor(() => expect(db().rows("customer_invoices")).toHaveLength(1));
  });

  it("C: eine bereits ausgestellte Schlussrechnung bleibt bei einer Alt-Offerte unverändert", async () => {
    job().status = "Rechnung";
    db().tables.quotations = [{ id: "old", job_id: "job", status: "Bestätigt", total: 1900, created_at: "2026-10-01T10:00:00Z" }];
    const issued = { id: "inv", job_id: "job", kind: "schluss", number: "RE-2026-001", status: "offen", title: "Bad", lines: [], net: 1900, vat_rate: 8.1, vat: 153.9, total: 2053.9, amount_due: 2053.9, akonto_deducted: 0, invoice_date: "2026-11-01", due_date: "2026-12-01", created_at: "2026-11-01T10:00:00Z" };
    db().tables.customer_invoices = [issued];
    await openInvoice();
    expect(screen.queryByRole("button", { name: "Konditionen" })).toBeNull();
    expect(screen.getByText(/kein gesichertes Original-PDF/)).toBeTruthy();
    expect(db().rows("customer_invoices")[0]).toMatchObject({ id: "inv", total: 2053.9, net: 1900 });
    expect(db().writes).toEqual([]);
  });

  it("D: ein Ladefehler der Akontos verhindert eine unvollständige Schlussrechnung", async () => {
    await confirmDirect();
    db().tables.customer_invoices = [{ id: "a1", job_id: "job", kind: "akonto", number: "RE-2026-001", status: "offen", total: 500, amount_due: 500, created_at: "2026-12-10T10:00:00Z", lines: [], net: 462, vat_rate: 8.1, vat: 38, akonto_deducted: 0, invoice_date: "2026-12-10", due_date: "2026-12-24" }];
    db().faults.push({ table: "customer_invoices", op: "select" });
    mount(<Live view="invoice" />);
    await waitFor(() => expect(screen.getByText(/nicht vollständig geladen/)).toBeTruthy());
    const button = screen.getByRole("button", { name: "Schlussrechnung" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(db().rows("customer_invoices").filter((i) => i.kind === "schluss")).toHaveLength(0);
  });

  it("D: ein Ladefehler zwischen Vorschau und Speichern erstellt keine Schlussrechnung", async () => {
    await confirmDirect();
    db().tables.customer_invoices = [{ id: "a1", job_id: "job", kind: "akonto", number: "RE-2026-001", status: "offen", total: 500, amount_due: 500, created_at: "2026-12-10T10:00:00Z", lines: [], net: 462, vat_rate: 8.1, vat: 38, akonto_deducted: 0, invoice_date: "2026-12-10", due_date: "2026-12-24" }];
    await openInvoice();
    fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung" }));
    const create = await screen.findByRole("button", { name: "Schlussrechnung erstellen" });
    db().faults.push({ table: "labour_time_entries", op: "select" });
    fireEvent.click(create);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(expect.stringContaining("nicht vollständig geladen")));
    expect(db().rows("customer_invoices").filter((i) => i.kind === "schluss")).toHaveLength(0);
  });

  it("PDF-Versand entspricht dem gespeicherten Stand inklusive Version, Datum, Positionen, Preis und Kunde", async () => {
    await openOffer();
    await send();
    const snapshot = versions()[0]!.snapshot;
    const text = mailedPdf();
    expect(text).toContain(offerDocumentNumber(snapshot));
    expect(text).toContain(formatDate(snapshot.issued_at));
    expect(text).toContain("Muster AG");
    expect(text).toContain("Anna Muster");
    expect(text).toContain("Wand-WC");
    expect(text).toContain(formatCHF(1000));
    expect(text).toContain(formatCHF(snapshot.totals.total));
    expect(h.mail.mock.calls[0]![1]).toMatchObject({ to: snapshot.customer?.email, subject: `Offerte ${snapshot.number} – ${snapshot.title}` });
    expect(snapshot).toMatchObject({ version: 1, customer: { company_name: "Muster AG", email: "a@example.com" } });
    expect(snapshot.rows.find((r) => r.id === "m1")).toMatchObject({ quantity: 2, unit_price: 500, amount: 1000 });
  });

  it("PDF-Versand folgt dem gespeicherten Snapshot bei paralleler Freigabe und verlorener Antwort", async () => {
    const view = await openOffer();
    expect(view.pdf()).not.toContain("03.11.2026");
    await releaseOffer({ jobId: "job", action: "send", expectedVersion: 0, snapshot: { ...draft(), issued_at: "2026-11-03T10:00:00Z" } });
    h.pdf.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Per E-Mail senden" }));
    await waitFor(() => expect(h.mail).toHaveBeenCalledTimes(1));
    expect(quotes()).toHaveLength(1);
    expect(versions()[0]!.snapshot.issued_at).toBe("2026-11-03T10:00:00Z");
    expect(mailedPdf()).toContain("03.11.2026");
    expect(mailedPdf()).toContain("OF-2026-JOB · Version 1");
    expect(mailedPdf()).toContain("Muster AG");
    cleanup();

    db().tables.quotations = [];
    await openOffer();
    db().faults.push({ table: "quotations", op: "insert", lostResponse: true });
    h.pdf.mockClear();
    h.mail.mockClear();
    await send();
    const stored = versions()[0]!.snapshot;
    expect(quotes()).toHaveLength(1);
    expect(mailedPdf()).toContain(offerDocumentNumber(stored));
    expect(mailedPdf()).toContain(formatDate(stored.issued_at));
    expect(mailedPdf()).toContain("Muster AG");
    expect(mailedPdf()).toContain("Wand-WC");
    expect(h.mail.mock.calls[0]![1]).toMatchObject({ to: "a@example.com" });
  });

  it("PDF-Versand: eine veraltete, nicht gespeicherte Vorschau wird nicht versendet", async () => {
    const offer = await openOffer();
    fireEvent.click(screen.getByRole("button", { name: "Vorschau" }));
    await waitFor(() => expect(h.preview).toBeTruthy());
    mat().products.purchase_price = 800;
    await refreshOffer();
    expect(offer.pdf()).toContain(formatCHF(2000));
    fireEvent.click(screen.getByRole("button", { name: "Aus Vorschau senden" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(OFFER_PREVIEW_STALE));
    expect(h.mail).not.toHaveBeenCalled();
    expect(quotes()).toHaveLength(0);

    mat().products.purchase_price = 400;
    await refreshOffer();
    h.preview = null;
    fireEvent.click(screen.getByRole("button", { name: "Vorschau" }));
    await waitFor(() => expect(h.preview).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Aus Vorschau senden" }));
    await waitFor(() => expect(h.mail).toHaveBeenCalledTimes(1));
    expect(versions()[0]!.snapshot.rows.find((r) => r.id === "m1")).toMatchObject({ unit_price: 500, amount: 1000 });
    expect(mailedPdf()).toContain(formatCHF(1000));
  });

  it("PDF-Versand: ein Speicherfehler verhindert auch den Versand aus der Vorschau", async () => {
    await openOffer();
    fireEvent.click(screen.getByRole("button", { name: "Vorschau" }));
    await waitFor(() => expect(h.preview).toBeTruthy());
    db().faults.push({ table: "quotations", op: "insert" });
    fireEvent.click(screen.getByRole("button", { name: "Aus Vorschau senden" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(OFFER_RELEASE_FAILED, expect.anything()));
    expect(h.mail).not.toHaveBeenCalled();
    expect(quotes()).toHaveLength(0);
  });

  it("speichert das Original auch beim Download aus der PDF-Vorschau einer freigegebenen Offerte", async () => {
    await confirmDirect();
    expect(quotes()[0]?.pdf_path ?? null).toBeNull();
    await openOffer();
    fireEvent.click(screen.getByRole("button", { name: "Vorschau" }));
    await waitFor(() => expect(h.preview).toBeTruthy());
    expect(quotes()[0]?.pdf_path ?? null).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Aus Vorschau speichern" }));
    await waitFor(() => expect(quotes()[0]?.pdf_path).toBeTruthy());
    const path = quotes()[0].pdf_path;
    cleanup();
    await openOffer();
    fireEvent.click(screen.getByRole("button", { name: "Vorschau" }));
    await waitFor(() => expect(h.preview).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Aus Vorschau speichern" }));
    await waitFor(() => expect(h.download).toHaveBeenCalled());
    expect(quotes()[0]?.pdf_path).toBe(path);
  });

  it("lässt den Download eines Offert-Entwurfs aus der Vorschau unverbindlich", async () => {
    await openOffer();
    fireEvent.click(screen.getByRole("button", { name: "Vorschau" }));
    await waitFor(() => expect(h.preview).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Aus Vorschau speichern" }));
    await waitFor(() => expect(h.download).toHaveBeenCalled());
    expect(quotes()).toHaveLength(0);
    expect(Object.keys(db().files).filter((k) => k.startsWith("offer-pdfs:"))).toHaveLength(0);
  });

  it("speichert das Original beim Download aus der Versionsübersicht", async () => {
    await openOffer();
    await send();
    cleanup();
    mat().quantity = 3;
    await openOffer();
    await send();
    Object.assign(quotes().find((q) => q.version === 1), { pdf_path: null });
    db().files = Object.fromEntries(Object.entries(db().files).filter(([key]) => !key.startsWith("offer-pdfs:")));
    await refreshOffer();
    fireEvent.click(screen.getByRole("button", { name: /Version 1/ }));
    await settle();
    fireEvent.click(screen.getAllByRole("button", { name: "Vorschau" })[0]!);
    await waitFor(() => expect(h.preview).toBeTruthy());
    expect(quotes().find((q) => q.version === 1)?.pdf_path ?? null).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Aus Vorschau speichern" })[0]!);
    await waitFor(() => expect(quotes().find((q) => q.version === 1)?.pdf_path).toBeTruthy());
  });

  it("sichert das ausgegebene Offert-PDF und verwendet es nach Stammdatenänderungen wieder", async () => {
    await openOffer();
    await send();
    expect(quotes()[0]?.pdf_path).toBeTruthy();
    const original = db().files[`offer-pdfs:${quotes()[0].pdf_path}`];
    expect(original).toBeTruthy();
    const renders = h.pdf.mock.calls.length;
    cleanup();
    Object.assign(settings(), { company_name: "Firma Neu", default_hourly_rate: 200 });
    await openOffer();
    fireEvent.click(screen.getByRole("button", { name: "PDF herunterladen" }));
    await waitFor(() => expect(h.download).toHaveBeenCalled());
    expect(h.pdf.mock.calls.length).toBe(renders);
    expect((h.download.mock.calls.at(-1)![0] as File).size).toBe(original!.size);
  });

  it("gibt bei fehlgeschlagener Originalsicherung keine ungesicherte Offerte aus und lässt die Wiederholung zu", async () => {
    await openOffer();
    db().faults.push({ table: "offer-pdfs", op: "insert" });
    fireEvent.click(screen.getByRole("button", { name: "Per E-Mail senden" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(h.mail).not.toHaveBeenCalled();
    expect(quotes()).toHaveLength(1);
    expect(quotes()[0]?.pdf_path ?? null).toBeNull();
    await send();
    expect(quotes()[0]?.pdf_path).toBeTruthy();
  });

  it("erzeugt für historische Offertstände ohne Ausgabebeginn kein nachträgliches Original", async () => {
    await confirmDirect();
    Object.assign(quotes()[0], { pdf_issued_at: null, pdf_path: null });
    await openOffer();
    fireEvent.click(screen.getByRole("button", { name: "PDF herunterladen" }));
    await waitFor(() => expect(h.download).toHaveBeenCalled());
    expect(quotes()[0]?.pdf_path ?? null).toBeNull();
    expect(Object.keys(db().files).filter((k) => k.startsWith("offer-pdfs:"))).toHaveLength(0);
  });

  it("D: eine neue Offerte mit Snapshot braucht keine zusätzliche Sicherung", async () => {
    await confirmDirect();
    await openInvoice();
    fireEvent.click(screen.getByRole("button", { name: "Schlussrechnung" }));
    fireEvent.click(await screen.findByRole("button", { name: "Schlussrechnung erstellen" }));
    await waitFor(() => expect(db().rows("customer_invoices")).toHaveLength(1));
    expect(db().rows("customer_invoices")[0]).toMatchObject({ kind: "schluss", akonto_deducted: 0 });
  });
});
