import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ download: vi.fn(), destroy: vi.fn(), render: vi.fn(), getDocument: vi.fn() }));
vi.mock("pdfjs-dist", () => ({ GlobalWorkerOptions: {}, getDocument: mocks.getDocument }));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "/pdf-worker.mjs" }));
vi.mock("@/lib/pdf", () => ({ downloadFile: mocks.download }));
import { PdfPreview } from "./PdfPreview";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  mocks.render.mockReturnValue({ promise: Promise.resolve(), cancel: vi.fn() });
  mocks.getDocument.mockReturnValue({ destroy: mocks.destroy, promise: Promise.resolve({ numPages: 2, destroy: mocks.destroy, getPage: async () => ({ getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }), render: mocks.render }) }) });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function file() {
  const result = new File(["test-pdf"], "Offerte.pdf", { type: "application/pdf" });
  Object.defineProperty(result, "arrayBuffer", { value: async () => new ArrayBuffer(8) });
  return result;
}

describe("PDF-Vorschau ohne endgültige Ausgabe", () => {
  it("zeigt Seiten, lädt beim Anschauen nichts herunter und gibt auf Wunsch genau die Vorschau-Datei aus", async () => {
    const pdf = file(); const make = vi.fn().mockResolvedValue(pdf); const mail = vi.fn().mockResolvedValue(undefined);
    render(<PdfPreview title="Offerte" makeFile={make} onMail={mail} />);
    expect(make).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "PDF-Vorschau" }));
    await screen.findByText("Seite 1 / 2");
    expect(mocks.download).not.toHaveBeenCalled(); expect(mail).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Nächste PDF-Seite" }));
    await screen.findByText("Seite 2 / 2");
    fireEvent.click(screen.getByRole("button", { name: "PDF speichern" }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledWith(pdf));
    fireEvent.click(screen.getByRole("button", { name: "E-Mail / Teilen" }));
    await waitFor(() => expect(mail).toHaveBeenCalledWith(pdf));
    expect(make).toHaveBeenCalledTimes(1);
  });

  it("bietet für Entwürfe nur die Rückkehr zum Bearbeiten an", async () => {
    render(<PdfPreview title="Schlussrechnung" makeFile={vi.fn().mockResolvedValue(file())} draft />);
    fireEvent.click(screen.getByRole("button", { name: "PDF-Entwurf anschauen" }));
    await screen.findByText("Seite 1 / 2");
    expect(screen.queryByRole("button", { name: "PDF speichern" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "E-Mail / Teilen" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Zurück zum Bearbeiten" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it("erstellt beim erneuten Öffnen einen frischen Stand", async () => {
    const make = vi.fn().mockResolvedValue(file());
    render(<PdfPreview title="Offerte" makeFile={make} />);
    fireEvent.click(screen.getByRole("button", { name: "PDF-Vorschau" }));
    await screen.findByText("Seite 1 / 2");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "PDF-Vorschau" }));
    await waitFor(() => expect(make).toHaveBeenCalledTimes(2));
  });
});