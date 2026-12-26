import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "@/lib/app";

const mocks = vi.hoisted(() => ({ update: vi.fn(), insert: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span> }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({ update: mocks.update, insert: mocks.insert }) } }));
vi.mock("@tanstack/react-query", () => ({ useQuery: () => ({ data: null }), useQueryClient: () => ({ invalidateQueries: vi.fn() }) }));
vi.mock("@/lib/queries", () => ({ settingsQuery: () => ({}) }));
vi.mock("@/components/job/ServiceSections", () => ({
  ServiceOrder: () => null, ServiceLabour: () => null, ServiceMaterial: () => null,
  ServiceVehicleFee: () => null, ServiceExtras: () => null, SignaturePad: () => <p>Unterschrift zeichnen</p>,
  useServiceTotals: () => ({ lab: { data: [{ description: "Ventil ersetzt", hours: 2, hourly_rate: 130 }] }, mat: { data: [] }, ext: { data: [] } }),
}));
vi.mock("@/components/job/CaptureSection", () => ({ PhotoGallery: () => null, DocumentList: () => null, NotesList: () => null }));
vi.mock("@/components/job/ServiceAiCapture", () => ({ ServiceAiCapture: () => null }));
vi.mock("@/components/job/JobHints", () => ({ JobHints: () => null }));
vi.mock("@/components/job/ServiceReport", () => ({ ServiceReportAction: () => <button>Regierapport · PDF-Vorschau</button> }));
vi.mock("@/components/job/Rechnung", () => ({ useCustomerInvoices: () => ({ data: [] }), invoiceDraft: () => ({}), InvoiceRow: () => <p>PDF-Entwurf anschauen</p> }));
import { ServiceJobView } from "./ServiceJob";

function view(status = "Offen") {
  const job = { id: "test", title: "Ventil", job_type: "service", status, problem_description: "Ventil ersetzen" } as Job;
  return render(<ServiceJobView job={job} onUpload={vi.fn()} onCamera={vi.fn()} onVoice={vi.fn()} onText={vi.fn()} onPhotoFiles={vi.fn()} onDeleted={vi.fn()} />);
}
beforeEach(() => { vi.clearAllMocks(); HTMLElement.prototype.scrollIntoView = vi.fn(); window.scrollTo = vi.fn(); });
afterEach(cleanup);

describe("Regie in drei Phasen", () => {
  it("zeigt Rapport und optionale Unterschrift vor der Abrechnung, ohne Navigation zu speichern", () => {
    view();
    const nav = screen.getByRole("navigation", { name: "Service-Phasen" });
    expect(within(nav).getAllByRole("button")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Weiter zu Vor Ort" }));
    expect(screen.getByRole("heading", { name: "Rapport & Unterschrift" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Regierapport · PDF-Vorschau" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unterschrift erfassen" }));
    expect(screen.getByRole("dialog", { name: "Unterschrift" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("button", { name: "Weiter zur Abrechnung" }));
    expect(screen.getByRole("heading", { name: "Abrechnung" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Regierapport · PDF-Vorschau" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Vorheriger Schritt" }));
    expect(screen.getByRole("heading", { name: "Rapport & Unterschrift" })).toBeTruthy();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.insert).not.toHaveBeenCalled();
  });
  it("hakt Vor Ort trotz erfasster Arbeit nicht beim blossen Durchklicken ab", () => {
    view();
    const nav = screen.getByRole("navigation", { name: "Service-Phasen" });
    fireEvent.click(within(nav).getByRole("button", { name: "3 Abrechnung" }));
    expect(within(nav).getByRole("button", { name: "2 Vor Ort" })).toBeTruthy();
    fireEvent.click(within(nav).getByRole("button", { name: "Auftrag" }));
    expect(within(nav).getByRole("button", { name: "2 Vor Ort" })).toBeTruthy();
    expect(mocks.update).not.toHaveBeenCalled();
  });
  it("hakt Vor Ort nur mit ausdrücklich erledigtem Auftrag ab", () => {
    view("Erledigt");
    const nav = screen.getByRole("navigation", { name: "Service-Phasen" });
    expect(within(nav).getByRole("button", { name: "Vor Ort" }).querySelector("svg")).not.toBeNull();
    expect(within(nav).getByRole("button", { name: "3 Abrechnung" })).toBeTruthy();
  });
});