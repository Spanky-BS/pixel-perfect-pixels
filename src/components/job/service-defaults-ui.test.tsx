import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock("@/integrations/supabase/client", async () => {
  const { createBatchDb } = await import("@/test/batch-db");
  h.db = createBatchDb();
  return { supabase: h.db.client };
});
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { ServiceExtras, ServiceVehicleFee } from "./ServiceSections";
import type { createBatchDb } from "@/test/batch-db";

const db = () => h.db as ReturnType<typeof createBatchDb>;

beforeEach(() => {
  db().reset({
    settings: [{ user_id: "u", vehicle_fee: 45, vat_rate: 8.1 }],
    jobs: [{ id: "job", status: "Offen", lifecycle_status: "active", job_type: "service" }],
    service_additional_costs: [],
    customer_invoices: [],
  });
});
afterEach(cleanup);

describe("Pauschalen beim Öffnen", () => {
  it("legt beim Anzeigen von Vor Ort keine Kosten an und zeigt die Vorschläge", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ServiceVehicleFee jobId="job" />
        <ServiceExtras jobId="job" hideQuickActions />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(document.body.textContent).toContain("Kleinmaterial"));
    expect(document.body.textContent).toContain("Fahrzeugpauschale");
    expect(document.body.textContent).toContain("Entsorgung");
    expect(db().rows("service_additional_costs")).toHaveLength(0);
  });

  it("legt eine bewusst auf CHF 0 gesetzte Pauschale nach erneutem Öffnen nicht neu an", async () => {
    db().reset({
      settings: [{ user_id: "u", vehicle_fee: 45 }],
      jobs: [{ id: "job", status: "Offen", lifecycle_status: "active" }],
      service_additional_costs: [
        { id: "v", job_id: "job", kind: "Fahrzeugpauschale", description: "Fahrzeugpauschale", quantity: 1, price: 0 },
        { id: "k", job_id: "job", kind: "Kleinmaterial", description: "Kleinmaterial", quantity: 1, price: 0 },
        { id: "e", job_id: "job", kind: "Entsorgung", description: "Entsorgung", quantity: 1, price: 25 },
      ],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(<QueryClientProvider client={client}><ServiceExtras jobId="job" hideQuickActions /><ServiceVehicleFee jobId="job" /></QueryClientProvider>);
    await waitFor(() => expect(document.body.textContent).toContain("CHF"));
    view.unmount();
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ServiceExtras jobId="job" hideQuickActions /><ServiceVehicleFee jobId="job" /></QueryClientProvider>);
    await waitFor(() => expect(db().rows("service_additional_costs")).toHaveLength(3));
    expect(db().rows("service_additional_costs").map((row) => Number(row.price)).sort((a, b) => a - b)).toEqual([0, 0, 25]);
  });
});
