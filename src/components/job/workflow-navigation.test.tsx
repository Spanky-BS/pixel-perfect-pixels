import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "@/lib/app";

const db = vi.hoisted(() => ({ insert: vi.fn(), update: vi.fn(), invalidate: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: () => {
    const chain = { select: () => chain, eq: () => chain, order: () => chain,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
      insert: db.insert, update: db.update };
    return chain;
  } },
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (opts?: { queryKey?: unknown[] }) => (
    opts?.queryKey?.[0] === "settings"
      ? { data: { default_hourly_rate: 130, vat_rate: 8.1, default_material_markup: 0, offer_valid_days: 30 }, isLoading: false }
      : { data: [], isLoading: false }
  ),
  useQueryClient: () => ({ invalidateQueries: db.invalidate }),
}));
vi.mock("@/lib/queries", () => ({
  settingsQuery: () => ({ queryKey: ["settings"] }),
  quotationsQuery: (jobId: string) => ({ queryKey: ["quotations", jobId] }),
  customerInvoicesQuery: (jobId: string) => ({ queryKey: ["customer_invoices", jobId] }),
  categoriesQuery: () => ({ queryKey: ["categories"] }),
  invalidateJobDocuments: vi.fn(),
}));
vi.mock("@/components/job/LabourList", () => ({ useLabour: () => ({ data: [], isLoading: false }) }));
vi.mock("@/components/job/MaterialList", () => ({ useMaterials: () => ({ data: [] }) }));
vi.mock("@/components/job/OfferRubrics", () => ({ OfferRubrics: () => null, ExclusionsSection: () => null }));
vi.mock("@/components/job/ProductSearch", () => ({ ProductSearch: () => null }));
vi.mock("@/components/job/JobHints", () => ({ JobHints: () => null }));
vi.mock("@/lib/pdf", () => ({ elementToPdf: vi.fn(), downloadFile: vi.fn() }));
vi.mock("@/lib/mail", () => ({ greeting: () => "", signature: () => "", sendPdfByMail: vi.fn() }));

import { OfferteWorkspace } from "./Offerte";
import { StatusStepper } from "./StatusStepper";
import { WorkflowGuide } from "./WorkflowGuide";
import { projectGuidance } from "@/lib/workflow-guidance";

beforeEach(() => {
  vi.clearAllMocks();
  db.insert.mockResolvedValue({ error: null });
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

function offer() {
  const confirmed = vi.fn();
  const job = { id: "test-job", created_at: "2026-12-26T10:00:00Z", status: "Begehung", job_type: "project" } as Job;
  return { confirmed, node: <OfferteWorkspace job={job} jobId={job.id} onEditLabour={vi.fn()} onEditMaterial={vi.fn()} onViewSources={vi.fn()} onConfirmed={confirmed} onDeclined={vi.fn()} /> };
}

describe("Navigation ist keine fachliche Bestätigung", () => {
  it("legt beim Öffnen und erneuten Anzeigen einer leeren Offerte nichts an", async () => {
    const { node, confirmed } = offer();
    const view = render(node);
    await screen.findByRole("button", { name: "Standard-Arbeiten hinzufügen" });
    view.rerender(node);
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(confirmed).not.toHaveBeenCalled();
  });

  it("fügt Standard-Arbeiten nur auf ausdrücklichen Wunsch hinzu, ohne Statuswechsel", async () => {
    render(offer().node);
    fireEvent.click(screen.getByRole("button", { name: "Standard-Arbeiten hinzufügen" }));
    await waitFor(() => expect(db.insert).toHaveBeenCalledTimes(1));
    expect(db.insert.mock.calls[0]?.[0]).toEqual(expect.arrayContaining([expect.objectContaining({ hours: 0, hourly_rate: 130, job_id: "test-job" })]));
    expect(db.update).not.toHaveBeenCalled();
  });

  it("wechselt von Grobkosten direkt zur Offerte, ohne etwas zu bestätigen", () => {
    const select = vi.fn();
    render(<WorkflowGuide step="Grobkosten" action={projectGuidance("Grobkosten", false, false)} previous="Begehung" onSelect={select} />);
    fireEvent.click(screen.getByRole("button", { name: "Weiter zur Offerte" }));
    expect(select).toHaveBeenCalledWith("Offerte");
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  });

  it("wählt beim Durchklicken nur die Ansicht und speichert keine Bestätigung", () => {
    const select = vi.fn();
    const view = render(<StatusStepper type="project" status="Begehung" selected="Begehung" onSelect={select} />);
    const nav = screen.getByRole("navigation", { name: "Projektphasen" });
    for (const step of ["Grobkosten", "Offerte", "Ausführung", "Rechnung", "Abgeschlossen", "Begehung"]) {
      view.rerender(<StatusStepper type="project" status="Begehung" selected={step} onSelect={select} />);
      fireEvent.click(nav.querySelector('[aria-current="step"]')!);
      expect(select).toHaveBeenLastCalledWith(step);
    }
    expect(db.update).not.toHaveBeenCalled();
    expect(nav.querySelectorAll('svg')).toHaveLength(0);
  });
});
