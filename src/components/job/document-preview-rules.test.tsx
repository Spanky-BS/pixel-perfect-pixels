import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "@/lib/app";

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  update: vi.fn(),
  rpc: vi.fn(),
  pdf: vi.fn(),
  invalidate: vi.fn(),
  single: vi.fn(),
  maybeSingle: vi.fn(),
  download: vi.fn(),
  upload: vi.fn(),
  storageDownload: vi.fn(),
  queryError: false,
  row: {} as Record<string, unknown>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: "u" } } }) },
    from: (table: string) => {
      const chain: Record<string, unknown> = {
        insert: mocks.insert,
        update: mocks.update,
        select: () => chain,
        eq: () => chain,
        single: mocks.single,
        maybeSingle: mocks.maybeSingle,
        then: (resolve: (v: unknown) => unknown) => resolve(mocks.queryError ? { data: null, error: { message: "connection reset" } } : {
          data: table === "service_labour_entries" ? [{ description: "Ventil ersetzt", hours: 2, hourly_rate: 130 }] : [],
          error: null,
        }),
      };
      return chain;
    },
    rpc: mocks.rpc,
    storage: {
      from: () => ({
        upload: mocks.upload,
        download: mocks.storageDownload,
      }),
    },
  },
}));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: [], isLoading: false }), useQueryClient: () => ({ invalidateQueries: mocks.invalidate }) }));
vi.mock("@/lib/queries", () => ({ settingsQuery: () => ({}), customerInvoicesQuery: () => ({}), quotationsQuery: () => ({}) }));
vi.mock("@/components/job/LabourList", () => ({ useLabour: () => ({ data: [] }) }));
vi.mock("@/components/job/MaterialList", () => ({ useMaterials: () => ({ data: [] }) }));
vi.mock("@/components/job/Ausfuehrung", () => ({ useTimeEntries: () => ({ data: [] }) }));
vi.mock("@/components/job/Offerte", () => ({ offerNumber: () => "OF-TEST" }));
vi.mock("@/components/job/ServiceSections", () => ({ useServiceTotals: () => ({ lab: { data: [{ description: "Ventil ersetzt", hours: 2, hourly_rate: 130 }], isLoading: false }, mat: { data: [], isLoading: false }, ext: { data: [], isLoading: false } }) }));
vi.mock("@/lib/pdf", () => ({ elementToPdf: mocks.pdf, appendQrBillPage: vi.fn(), downloadFile: mocks.download }));
vi.mock("@/components/job/PdfPreview", () => ({ PdfPreview: ({ makeFile, draft, open, onDownload }: { makeFile: () => Promise<File>; draft?: boolean; open?: boolean; onDownload?: (file: File) => Promise<void> }) => open === false ? null : <>
  <button onClick={() => void makeFile()}>{draft ? "Entwurf prüfen" : "PDF prüfen"}</button>
  {onDownload && <button onClick={() => void onDownload(new File([], "test.pdf"))}>Rapport speichern</button>}
</> }));
import { InvoiceRow, invoiceDraft } from "./Rechnung";
import { ServiceReportAction } from "./ServiceReport";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.queryError = false;
  mocks.row = { id: "test-job", job_type: "service", status: "Erledigt", lifecycle_status: "active", report_number: null, report_created_at: null, report_issued_at: null, report_pdf_path: null, report_content_hash: null, signature_path: null, title: "Boiler" };
  mocks.pdf.mockResolvedValue(new File(["pdf"], "test.pdf"));
  mocks.upload.mockResolvedValue({ data: { path: "ok" }, error: null });
  mocks.storageDownload.mockResolvedValue({ data: new Blob(["original"]), error: null });
  mocks.maybeSingle.mockImplementation(async () => ({ data: { ...mocks.row }, error: null }));
  mocks.single.mockImplementation(async () => ({ data: { ...mocks.row }, error: null }));
  mocks.rpc.mockImplementation(async (name: string, args: { p_pdf_path?: string; p_content_hash?: string }) => {
    if (name === "assign_service_report_number") {
      mocks.row["report_number"] = "RA-2026-007";
      mocks.row["report_created_at"] = "2026-12-26T10:00:00Z";
      mocks.row["report_issued_at"] = "2026-12-26T10:00:00Z";
      return { data: "RA-2026-007", error: null };
    }
    if (name === "issue_service_report_original") {
      mocks.row["report_pdf_path"] = args.p_pdf_path;
      mocks.row["report_content_hash"] = args.p_content_hash;
      return { data: { ...mocks.row }, error: null };
    }
    return { data: null, error: { message: name } };
  });
});
afterEach(cleanup);
const job = { id: "test-job", title: "Boiler", created_at: "2026-12-26T10:00:00Z", job_type: "service", status: "Erledigt", report_number: null, report_created_at: null, signature_path: null } as Job;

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
    expect(mocks.rpc).not.toHaveBeenCalled(); expect(mocks.insert).not.toHaveBeenCalled(); expect(mocks.update).not.toHaveBeenCalled(); expect(mocks.upload).not.toHaveBeenCalled();
  });

  it("vergibt die Rapportnummer erst beim Speichern und exportiert das nummerierte Dokument", async () => {
    render(<ServiceReportAction job={job} />);
    fireEvent.click(screen.getByRole("button", { name: "Regierapport · PDF-Vorschau" }));
    expect(mocks.rpc).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Rapport speichern" }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    expect(mocks.rpc).toHaveBeenCalledWith("assign_service_report_number", { p_job_id: job.id });
    expect(mocks.pdf.mock.calls[0]?.[1]).toBe("Regierapport-RA-2026-007");
    expect(mocks.pdf.mock.calls[0]?.[0].textContent).toContain("RA-2026-007");
    expect(mocks.upload).toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith("issue_service_report_original", expect.objectContaining({ p_job_id: job.id }));
  });

  it("speichert bei fehlgeschlagener Datenabfrage kein Rapport-Original", async () => {
    mocks.queryError = true;
    render(<ServiceReportAction job={job} />);
    fireEvent.click(screen.getByRole("button", { name: "Regierapport · PDF-Vorschau" }));
    fireEvent.click(await screen.findByRole("button", { name: "Rapport speichern" }));
    await waitFor(() => expect(mocks.maybeSingle).toHaveBeenCalled());
    expect(mocks.upload).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalledWith("issue_service_report_original", expect.anything());
  });

  it("gibt bei fehlgeschlagener Rapportsicherung keine ungesicherte Datei aus", async () => {
    mocks.upload.mockResolvedValue({ data: null, error: { message: "upload failed" } });
    render(<ServiceReportAction job={job} />);
    fireEvent.click(screen.getByRole("button", { name: "Regierapport · PDF-Vorschau" }));
    fireEvent.click(await screen.findByRole("button", { name: "Rapport speichern" }));
    await waitFor(() => expect(mocks.upload).toHaveBeenCalled());
    expect(mocks.download).not.toHaveBeenCalled();
  });
});
