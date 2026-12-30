import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "@/lib/app";

const mocks = vi.hoisted(() => ({ insert: vi.fn(), update: vi.fn(), rpc: vi.fn(), pdf: vi.fn(), invalidate: vi.fn(), single: vi.fn(), download: vi.fn(), store: vi.fn(async () => ({})), original: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => {
  const chain = { insert: mocks.insert, update: mocks.update, select: () => chain, eq: () => chain, single: mocks.single, maybeSingle: async () => ({ data: { signature_path: null }, error: null }) };
  return chain;
}, rpc: mocks.rpc } }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: [], isLoading: false }), useQueryClient: () => ({ invalidateQueries: mocks.invalidate }) }));
vi.mock("@/lib/queries", () => ({ settingsQuery: () => ({}), customerInvoicesQuery: () => ({}), quotationsQuery: () => ({}) }));
vi.mock("@/components/job/LabourList", () => ({ useLabour: () => ({ data: [] }) }));
vi.mock("@/components/job/MaterialList", () => ({ useMaterials: () => ({ data: [] }) }));
vi.mock("@/components/job/Ausfuehrung", () => ({ useTimeEntries: () => ({ data: [] }) }));
vi.mock("@/components/job/Offerte", () => ({ offerNumber: () => "OF-TEST" }));
vi.mock("@/components/job/ServiceSections", () => ({ useServiceTotals: () => ({ lab: { data: [{ description: "Ventil ersetzt", hours: 2, hourly_rate: 130 }], isLoading: false }, mat: { data: [], isLoading: false }, ext: { data: [], isLoading: false } }) }));
vi.mock("@/lib/pdf", () => ({ elementToPdf: mocks.pdf, appendQrBillPage: vi.fn(), downloadFile: mocks.download, stampServiceReportPages: vi.fn() }));
vi.mock("@/lib/service-defaults", () => ({
  confirmMissingServiceDefaults: vi.fn(async () => false),
  extrasForServiceDocuments: (rows: unknown[]) => rows,
}));
vi.mock("@/lib/service-report-issue", () => ({
  downloadServiceReportOriginal: mocks.original,
  storeServiceReportOriginal: mocks.store,
  invalidateServiceSignature: vi.fn(),
}));
vi.mock("@/components/job/PdfPreview", () => ({ PdfPreview: ({ makeFile, draft, open, onDownload, onPrint }: { makeFile: () => Promise<File>; draft?: boolean; open?: boolean; onDownload?: (file: File) => Promise<void>; onPrint?: () => Promise<void> }) => open === false ? null : <>
  <button onClick={() => void makeFile()}>{draft ? "Entwurf prüfen" : "PDF prüfen"}</button>
  {onDownload && <button onClick={() => void onDownload(new File([], "test.pdf"))}>Rapport speichern</button>}
  {onPrint && <button onClick={() => void onPrint()}>Rapport drucken</button>}
</> }));
import { InvoiceRow, invoiceDraft } from "./Rechnung";
import { ServiceReportAction } from "./ServiceReport";
import { issuedServiceReportHash, serviceReportPerformanceHash } from "@/lib/service-report-state";

beforeEach(() => { vi.clearAllMocks(); mocks.pdf.mockResolvedValue(new File(["pdf"], "test.pdf")); mocks.original.mockResolvedValue(new File(["original-pdf"], "Regierapport-original.pdf", { type: "application/pdf" })); });
afterEach(cleanup);
const job = { id: "test-job", title: "Boiler", created_at: "2026-12-26T10:00:00Z", job_type: "service", report_number: null, report_created_at: null, signature_path: null } as Job;

describe("Dokumente anschauen ist keine Erstellung", () => {
  it("zeigt Rechnungszahlen im Entwurf ohne Nummernvergabe oder Schreibzugriff", async () => {
    const inv = invoiceDraft({ job_id: job.id, title: job.title, lines: [], net: 260, vat_rate: 8.1, vat: 21.06, total: 281.05, amount_due: 281.05 });
    expect(inv.number).toBe("ENTWURF");
    const change = vi.fn();
    render(<InvoiceRow inv={inv} job={job} onChange={change} draft />);
    fireEvent.click(screen.getByRole("button", { name: "Entwurf prüfen" }));
    await waitFor(() => expect(mocks.pdf).toHaveBeenCalledTimes(1));
    expect(mocks.pdf.mock.calls[0]?.[0].textContent).toContain("281.05");
    expect(mocks.insert).not.toHaveBeenCalled(); expect(mocks.update).not.toHaveBeenCalled(); expect(mocks.rpc).not.toHaveBeenCalled(); expect(change).not.toHaveBeenCalled();
  });

  it("öffnet und rendert den Regierapport ohne eine Rapportnummer anzufordern", async () => {
    render(<ServiceReportAction job={job} />);
    fireEvent.click(screen.getByRole("button", { name: "Regierapport · PDF-Vorschau" }));
    fireEvent.click(await screen.findByRole("button", { name: "PDF prüfen" }));
    await waitFor(() => expect(mocks.pdf).toHaveBeenCalledTimes(1));
    expect(mocks.pdf.mock.calls[0]?.[0].textContent).toContain("ENTWURF");
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.insert).not.toHaveBeenCalled(); expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.store).not.toHaveBeenCalled();
  });

  it("vergibt die Rapportnummer erst beim Speichern und exportiert das nummerierte Dokument", async () => {
    mocks.rpc.mockResolvedValue({ data: "RA-2026-007", error: null });
    mocks.single.mockResolvedValue({ data: { report_number: "RA-2026-007", report_created_at: "2026-12-26T10:00:00Z" }, error: null });
    render(<ServiceReportAction job={job} />);
    fireEvent.click(screen.getByRole("button", { name: "Regierapport · PDF-Vorschau" }));
    expect(mocks.rpc).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Rapport speichern" }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    expect(mocks.rpc).toHaveBeenCalledWith("assign_service_report_number", { p_job_id: job.id });
    expect(mocks.pdf.mock.calls[0]?.[1]).toBe("Regierapport-RA-2026-007");
    expect(mocks.pdf.mock.calls[0]?.[0].textContent).toContain("RA-2026-007");
    expect(mocks.store).toHaveBeenCalledTimes(1);
  });

  it("gibt einen historischen Rapport ohne Original nicht nachträglich als Original aus", async () => {
    const historical = { ...job, report_number: "RR-2026-10-01", report_created_at: "2026-12-26T10:00:00Z", report_pdf_path: null, report_issued_at: null } as Job;
    render(<ServiceReportAction job={historical} />);
    fireEvent.click(screen.getByRole("button", { name: "Regierapport · PDF-Vorschau" }));
    fireEvent.click(await screen.findByRole("button", { name: "Rapport speichern" }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.store).not.toHaveBeenCalled();
  });

  it("wiederholt die PDF-Sicherung nach erneutem Öffnen, wenn die erste Ausgabe keine Datei gespeichert hat", async () => {
    const pending = { ...job, report_number: "RR-2026-12-02", report_created_at: "2026-12-26T10:00:00Z", report_pdf_path: null, report_issued_at: "2026-12-26T11:00:00Z" } as Job;
    const first = render(<ServiceReportAction job={pending} />);
    first.unmount();
    render(<ServiceReportAction job={pending} />);
    fireEvent.click(screen.getByRole("button", { name: "Regierapport · PDF-Vorschau" }));
    fireEvent.click(await screen.findByRole("button", { name: "Rapport speichern" }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.store).toHaveBeenCalledTimes(1);
  });

  it("druckt ein gesichertes Original-PDF und erzeugt den Rapport nicht neu", async () => {
    const labour = [{ description: "Ventil ersetzt", hours: 2, hourly_rate: 130 }];
    const secured = {
      ...job,
      report_number: "RR-2026-12-03",
      report_created_at: "2026-12-26T10:00:00Z",
      report_pdf_path: "u/test-job/original.pdf",
      report_content_hash: issuedServiceReportHash(serviceReportPerformanceHash({ job, customer: null, labour, material: [], extras: [] }), "RR-2026-12-03", null),
      report_issued_at: "2026-12-26T11:00:00Z",
    } as Job;
    const print = vi.spyOn(HTMLIFrameElement.prototype, "contentWindow", "get").mockReturnValue({ focus: vi.fn(), print: vi.fn() } as unknown as Window);
    render(<ServiceReportAction job={secured} />);
    fireEvent.click(screen.getByRole("button", { name: "Regierapport · PDF-Vorschau" }));
    fireEvent.click(await screen.findByRole("button", { name: "Rapport drucken" }));
    await waitFor(() => expect(mocks.original).toHaveBeenCalledWith("u/test-job/original.pdf", "Regierapport-RR-2026-12-03.pdf"));
    expect(mocks.pdf).not.toHaveBeenCalled();
    expect(mocks.store).not.toHaveBeenCalled();
    print.mockRestore();
  });
});
