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
  PdfPreview: ({ makeFile, onMail, disabled }: any) => (
    <>
      <button disabled={disabled} onClick={() => void makeFile()}>Vorschau</button>
      {onMail && <button disabled={disabled} onClick={async () => onMail(await makeFile())}>Aus Vorschau senden</button>}
    </>
  ),
}));

import { OfferteWorkspace } from "./Offerte";
import { AusfuehrungWorkspace } from "./Ausfuehrung";
import { MaterialEditor } from "./MaterialList";
import { InvoiceRow, invoiceDraft } from "./Rechnung";
import { invoiceLinesFromActuals, invoiceTotals, sumLines } from "@/lib/customer-invoice";
import { computeQuote, offerReleaseBlockReason } from "@/lib/project-quote";
import { LEGACY_OFFER_BILLING_TEXT, OFFER_BILLING_TEXT, hasOfferBillingMark, parseOfferTextRows, storedOfferTextRows, withOfferBillingMark } from "@/lib/offer-editor";
import { rememberOfferBillingText } from "@/lib/queries";
import { documentRateBlockReason } from "@/lib/money";
import { serviceBill, serviceInvoiceLines } from "@/lib/service-billing";
import { planInvoiceMatches } from "@/lib/invoices";
import { supabase } from "@/integrations/supabase/client";
import type { createBatchDb } from "@/test/batch-db";

const db = () => h.db as ReturnType<typeof createBatchDb>;
const product = (sales: number | null, extra: object = {}) => ({ id: "p", name: "WC", unit: "Stk", sales_price: sales, purchase_price: null, markup: null, ...extra });
const labour = (extra: object = {}) => ({ id: "l1", job_id: "job", description: "Montage WC", hours: 10, hourly_rate: 100, source: "manual", rubric: "250", sort_order: 0, ...extra });
const material = (extra: object = {}) => ({ id: "m1", job_id: "job", description: "WC", quantity: 2, actual_quantity: null, unit: "Stk", source: "manual", rubric: "250", sort_order: 1, products: product(500), ...extra });
const invoice = (input: { labour?: any[]; times?: any[]; materials?: any[]; discountPercent?: number }) =>
  invoiceLinesFromActuals({ labour: [], times: [], materials: [], defaultRate: 130, markup: 0, ...input });

function mount(node: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });

function LiveOffer({ onConfirmed }: { onConfirmed: () => void }) {
  const job = useQuery({ queryKey: ["job", "job"], queryFn: async () => (await supabase.from("jobs").select("*").eq("id", "job").maybeSingle()).data });
  if (!job.data) return null;
  return <OfferteWorkspace job={job.data} jobId="job" onEditLabour={() => {}} onEditMaterial={() => {}} onViewSources={() => {}} onConfirmed={onConfirmed} onDeclined={() => {}} />;
}
async function openOffer() {
  const onConfirmed = vi.fn();
  const view = mount(<LiveOffer onConfirmed={onConfirmed} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Per E-Mail senden" })).toBeEnabled());
  await settle();
  return { onConfirmed, page: () => view.container.querySelector(".sr-page") as HTMLElement, view };
}
const pdfText = () => h.pdf.mock.calls.at(-1)?.[0].textContent as string;

beforeEach(() => {
  vi.clearAllMocks();
  h.pdf.mockResolvedValue(new File(["pdf"], "o.pdf"));
  h.mail.mockResolvedValue(true);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  db().reset({
    settings: [{ user_id: "u", default_hourly_rate: 130, vat_rate: 8.1, default_material_markup: 0, offer_valid_days: 30, default_technician: "T" }],
    jobs: [{ id: "job", title: "Bad", job_type: "project", status: "Offerte", created_at: "2026-12-01T10:00:00Z", offer_discount_percent: 0, offer_pricing_mode: "rubric", offer_rubric_texts: {}, offer_text_rows: [], offer_exclusions: [] }],
    labour_items: [labour()],
    material_requirements: [material()],
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("Auftrag 13: Projektabrechnung", () => {
  it("A: verrechnet 10 offerierte Stunden, wenn 8 gearbeitet wurden", () => {
    const r = invoice({ labour: [labour()], times: [{ labour_item_id: null, hours: 8 }] });
    expect(r.hours).toBe(10);
    expect(sumLines(r.lines)).toBe(1000);
  });

  it("B: verrechnet 10 offerierte Stunden, wenn 12 ohne Zusatzarbeit gearbeitet wurden", () => {
    const r = invoice({ labour: [labour()], times: [{ labour_item_id: null, hours: 8 }, { labour_item_id: "l1", hours: 4 }] });
    expect(r.lines).toHaveLength(1);
    expect(r.hours).toBe(10);
    expect(sumLines(r.lines)).toBe(1000);
  });

  it("C: verrechnet bewusst erfasste Zusatzarbeit genau einmal", async () => {
    mount(<AusfuehrungWorkspace jobId="job" onAddPhoto={() => {}} onEditMaterial={() => {}} onPhotoFiles={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Arbeitszeit erfassen" }));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(db().rows("labour_time_entries")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Speichern" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Zusatzarbeit" }));
    fireEvent.change(screen.getByPlaceholderText(/Zusatzanschluss/), { target: { value: "Anschluss Keller" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(db().rows("labour_time_entries")).toHaveLength(2));
    const r = invoice({ labour: db().rows("labour_items"), times: db().rows("labour_time_entries") });
    expect(r.lines.map((l) => [l.description, l.qty, !!l.extra])).toEqual([["Montage WC", 10, false], ["Anschluss Keller", 1, true]]);
    expect(sumLines(r.lines)).toBe(1130);
    expect(computeQuote(db().rows("labour_items"), [], 8.1, 0).labourTotal).toBe(1000);
  });

  it("D: Ist-Materialerfassung verändert die vereinbarte Offerte nicht", async () => {
    const p = product(null, { purchase_price: 400, supplier_article_no: "123456", supplier_name: "Richner" });
    const item = { id: "i1", description: "WC", supplier_article_no: "123456", quantity: 7, unit: "Stk", unit_price: 400, net_total: 2800, review_status: "offen" };
    const plan = planInvoiceMatches({ supplier_name: "Richner" } as any, [item as any], [p as any]);
    expect(plan.matches.every((m) => m.price_mode !== "apply_master")).toBe(true);

    const r = invoice({ materials: [material(), material({ id: "e", source: "estimate", quantity: 9 })] });
    expect(r.lines.map((l) => l.qty)).toEqual([2]);

    mount(<AusfuehrungWorkspace jobId="job" onAddPhoto={() => {}} onEditMaterial={() => {}} onPhotoFiles={() => {}} />);
    const input = await screen.findByLabelText("Verrechnete Menge WC");
    vi.mocked(window.confirm).mockReturnValue(false);
    fireEvent.change(input, { target: { value: "5" } });
    fireEvent.blur(input);
    await settle();
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("Vereinbarte Änderung"));
    expect(db().rows("material_requirements")[0].actual_quantity).toBeNull();
    expect((input as HTMLInputElement).value).toBe("2");
  });

  it("E: berücksichtigt vereinbarte Materialänderungen und Nachträge", async () => {
    db().rows("material_requirements").push(material({ id: "x", description: "Siphon", source: "execution", quantity: 0, actual_quantity: 3, products: product(20, { name: "Siphon" }) }));
    mount(<AusfuehrungWorkspace jobId="job" onAddPhoto={() => {}} onEditMaterial={() => {}} onPhotoFiles={() => {}} />);
    const input = await screen.findByLabelText("Verrechnete Menge WC");
    fireEvent.change(input, { target: { value: "1" } });
    fireEvent.blur(input);
    await waitFor(() => expect(db().rows("material_requirements")[0].actual_quantity).toBe(1));
    expect(db().rows("material_requirements")[0].quantity).toBe(2);
    const r = invoice({ materials: db().rows("material_requirements") });
    expect(r.offerGross).toBe(500);
    expect(r.extraNet).toBe(60);
    expect(computeQuote([], db().rows("material_requirements"), 8.1, 0).materialTotal).toBe(1000);

    await settle();
    fireEvent.change(input, { target: { value: "2" } });
    fireEvent.blur(input);
    await waitFor(() => expect(db().rows("material_requirements")[0].actual_quantity).toBeNull());
  });

  it("E: manuelles Zusatzmaterial speichert die verrechnete Menge und kann bepreist werden", async () => {
    const close = vi.fn();
    mount(<MaterialEditor draft={{ job_id: "job", description: "Schelle", quantity: 0, actual_quantity: 1, unit: "Stk", source: "execution" }} onClose={close} />);
    const qty = screen.getByText("Menge", { selector: "label" }).nextElementSibling as HTMLInputElement;
    expect(qty.value).toBe("1");
    fireEvent.change(qty, { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    const saved = db().rows("material_requirements")[1];
    expect(saved).toMatchObject({ quantity: 0, actual_quantity: 4, source: "execution" });
    cleanup();
    mount(<AusfuehrungWorkspace jobId="job" onAddPhoto={() => {}} onEditMaterial={() => {}} onPhotoFiles={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /Preis fehlt/ }));
    expect(screen.getByText(`Produktsuche ${saved.id} execution 4`)).toBeTruthy();
  });

  it("H: Rabatt, MWST, Rundung und Akonto bleiben korrekt", () => {
    const r = invoice({
      labour: [labour(), labour({ id: "x", description: "Zusatz", hours: 0, source: "execution" })],
      times: [{ labour_item_id: "x", hours: 1.5 }],
      materials: [material({ quantity: 1, products: product(333.33) })],
      discountPercent: 10,
    });
    expect(r.offerGross).toBe(1333.33);
    expect(r.discount).toBe(133.33);
    expect(r.extraNet).toBe(150);
    const t = invoiceTotals(sumLines(r.lines), 8.1, 500);
    expect(t).toMatchObject({ net: 1350, vat: 109.35, gross: 1459.35, roundingDiff: 0, total: 1459.35, akontoDeducted: 500, amountDue: 959.35 });
    expect(invoiceTotals(100.01, 8.1, 50)).toMatchObject({ total: 108.1, roundingDiff: -0.01, amountDue: 58.1 });
  });

  it("J: Regie rechnet weiter nach effektivem Aufwand ab", () => {
    const lab = [{ description: "Siphon ersetzt", hours: 1.5, hourly_rate: 130 }];
    const mat = [{ description: "Siphon", quantity: 2, unit: "Stk", sales_price: 25 }];
    const ext = [{ kind: "Fahrzeugpauschale", description: "Fahrzeugpauschale", quantity: 1, price: 50 }];
    const bill = serviceBill(lab, mat, ext, 8.1);
    expect(bill).toMatchObject({ workHours: 1.5, workCHF: 195, materialCHF: 50, vehicleCHF: 50, subtotal: 295 });
    expect(sumLines(serviceInvoiceLines(lab, mat, ext))).toBe(295);
    expect(documentRateBlockReason(0, 0)).toBeNull();
  });
});

describe("Auftrag 13: Offertfreigabe und Dokumente", () => {
  it("F: fehlende Materialpreise verhindern Versand und Bestätigung, Vorschau bleibt möglich", async () => {
    db().tables.material_requirements = [material({ products: null })];
    const { onConfirmed } = await openOffer();
    expect(screen.getByText(/1 Materialposition ohne Preis: «WC»/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Per E-Mail senden" }));
    fireEvent.click(screen.getByRole("button", { name: "Aus Vorschau senden" }));
    fireEvent.click(screen.getByRole("button", { name: /Kunde hat bestätigt/ }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledTimes(3));
    expect(h.mail).not.toHaveBeenCalled();
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(db().writes).toEqual([]);

    h.pdf.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Vorschau" }));
    await waitFor(() => expect(h.pdf).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "PDF herunterladen" }));
    await waitFor(() => expect(h.download).toHaveBeenCalledTimes(1));
    expect(db().writes).toEqual([]);

    expect(offerReleaseBlockReason(computeQuote([], [material({ products: product(null) }) as any], 8.1, 0))).toMatch(/ohne Preis/);
    expect(offerReleaseBlockReason(computeQuote([], [material({ products: null, source: "estimate" }) as any], 8.1, 0))).toBeNull();
  });

  it("G: bewusst erfasste CHF 0 bleiben zulässig", async () => {
    db().tables.labour_items = [labour({ hourly_rate: 0 })];
    db().tables.material_requirements = [material({ products: product(0) })];
    const { onConfirmed } = await openOffer();
    fireEvent.click(screen.getByRole("button", { name: /Kunde hat bestätigt/ }));
    expect(onConfirmed).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Per E-Mail senden" }));
    await waitFor(() => expect(db().rows("quotations")).toHaveLength(1));
    expect(h.toast.error).not.toHaveBeenCalled();
  });

  it("I: pauschale und detaillierte Darstellung ergeben dieselben Gesamtkosten", async () => {
    db().rows("jobs")[0].offer_discount_percent = 5;
    db().rows("jobs")[0].offer_rubric_texts = { "250": "Liefern und Montieren." };
    const read = (page: HTMLElement) => [page.querySelector(".sr-tot")!.textContent, ...[...page.querySelectorAll(".of-sum")].map((e) => e.textContent)];
    const first = await openOffer();
    const flat = read(first.page());
    expect(first.page().querySelectorAll(".of-items")).toHaveLength(0);
    cleanup();
    db().rows("jobs")[0].offer_pricing_mode = "itemized";
    const second = await openOffer();
    expect(second.page().querySelectorAll(".of-items")).toHaveLength(2);
    expect(read(second.page())).toEqual(flat);
  });

  it("neue Offerten verwenden den neuen Abrechnungstext und behalten ihn nach Versand und Bestätigung", async () => {
    const row = { id: "t1", rubric: "250", text: "Hinweis", style: "text", sort_order: 5 };
    db().rows("jobs")[0].offer_text_rows = [row];
    const { page } = await openOffer();
    expect(page().textContent).toContain(OFFER_BILLING_TEXT);
    expect(db().writes).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Per E-Mail senden" }));
    await waitFor(() => expect(db().rows("quotations")).toHaveLength(1));
    await settle();
    const stored = db().rows("jobs")[0].offer_text_rows;
    expect(hasOfferBillingMark(stored)).toBe(true);
    expect(parseOfferTextRows(stored)).toEqual([row]);
    expect(hasOfferBillingMark(storedOfferTextRows([], stored))).toBe(true);
    expect(page().textContent).toContain(OFFER_BILLING_TEXT);
    cleanup();
    db().rows("jobs")[0].status = "Ausführung";
    const again = await openOffer();
    expect(again.page().textContent).toContain(OFFER_BILLING_TEXT);
  });

  it.each([
    ["Offerte", "Versendet"],
    ["Offerte", "Abgelehnt"],
    ["Ausführung", "Bestätigt"],
    ["Auftrag", null],
  ])("K: bereits ausgestellte Offerten (%s, %s) behalten ihren Text und bleiben unverändert", async (status, quote) => {
    db().rows("jobs")[0].status = status;
    if (quote) db().tables.quotations = [{ id: "q1", job_id: "job", status: quote, total: 2162, created_at: "2026-11-01T10:00:00Z" }];
    const before = structuredClone(db().tables);
    const { page } = await openOffer();
    expect(page().textContent).toContain(LEGACY_OFFER_BILLING_TEXT);
    expect(page().textContent).not.toContain(OFFER_BILLING_TEXT);
    await rememberOfferBillingText("job");
    expect(db().writes).toEqual([]);
    expect(db().tables.jobs).toEqual(before.jobs);
    expect(db().tables.material_requirements).toEqual(before.material_requirements);
  });

  it("K: eine ausgestellte Rechnung zeigt ihren gespeicherten Stand", async () => {
    const inv = invoiceDraft({ id: "inv", number: "RE-2026-001", job_id: "job", title: "Bad", lines: [{ kind: "material", rubric: "250", description: "Alt", qty: 3, unit: "Stk", price: 10, amount: 30 }], net: 30, vat_rate: 8.1, vat: 2.43, total: 32.45, amount_due: 32.45 });
    mount(<InvoiceRow inv={inv} job={db().rows("jobs")[0]} onChange={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Vorschau" }));
    await waitFor(() => expect(h.pdf).toHaveBeenCalled());
    expect(pdfText()).toContain("Alt");
    expect(pdfText()).toContain("32.45");
    expect(db().writes).toEqual([]);
  });

  it("speichert die Kennzeichnung nur einmal", () => {
    expect(withOfferBillingMark(withOfferBillingMark([]))).toHaveLength(1);
  });
});
