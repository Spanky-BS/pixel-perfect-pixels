import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatCHF } from "@/lib/app";

type InvoiceRow = {
  id: string;
  job_id: string;
  supplier_name: string;
  invoice_number: string;
  invoice_date: string | null;
  net_total: number;
  review_status: string;
  included_in_costs: boolean;
  extraction_status: string;
  file_name: string;
  file_type: string;
  storage_path: string;
  created_at: string;
};

const store = vi.hoisted(() => ({
  invoices: [] as InvoiceRow[],
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: () => vi.fn() }));
vi.mock("@/lib/invoice.functions", () => ({ extractSupplierInvoice: {} }));
vi.mock("@/lib/queries", () => ({
  settingsQuery: () => ({
    queryKey: ["settings"],
    queryFn: async () => ({ default_material_markup: 0, default_hourly_rate: 120 }),
  }),
  productsQuery: () => ({
    queryKey: ["products"],
    queryFn: async () => [],
  }),
}));
vi.mock("@/components/job/MaterialList", () => ({ useMaterials: () => ({ data: [] }) }));
vi.mock("@/components/job/LabourList", () => ({ useLabour: () => ({ data: [] }) }));
vi.mock("@/components/job/Ausfuehrung", () => ({ useTimeEntries: () => ({ data: [] }) }));
vi.mock("@/components/job/Rechnung", () => ({ useCustomerInvoices: () => ({ data: [] }) }));
vi.mock("@/integrations/supabase/client", () => {
  function matches(row: Record<string, unknown>, filters: Array<[string, unknown]>) {
    return filters.every(([col, val]) => row[col] === val);
  }
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const chain = {
      select: () => chain,
      eq: (col: string, val: unknown) => {
        filters.push([col, val]);
        return chain;
      },
      in: () => chain,
      order: () => chain,
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
        const data =
          table === "supplier_invoices"
            ? store.invoices.filter((row) =>
                matches(row as unknown as Record<string, unknown>, filters),
              )
            : [];
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return chain;
  }
  return { supabase: { from } };
});

import { fetchJobInvoices } from "@/lib/invoices";
import { Nachkalkulation } from "./Nachkalkulation";
import { SupplierInvoices } from "./SupplierInvoices";

const jobId = "job-1";

function invoice(
  partial: Pick<
    InvoiceRow,
    "id" | "supplier_name" | "invoice_number" | "net_total" | "review_status" | "included_in_costs"
  >,
): InvoiceRow {
  return {
    job_id: jobId,
    invoice_date: "2026-12-01",
    extraction_status: "ausgelesen",
    file_name: `${partial.supplier_name}.pdf`,
    file_type: "pdf",
    storage_path: `user/${jobId}/${partial.id}.pdf`,
    created_at: "2026-12-01T10:00:00Z",
    ...partial,
  };
}

function seedInvoices() {
  store.invoices = [
    invoice({
      id: "inv-80",
      supplier_name: "Richner",
      invoice_number: "R-80",
      net_total: 80,
      review_status: "bestaetigt",
      included_in_costs: true,
    }),
    invoice({
      id: "inv-500",
      supplier_name: "ENGEL",
      invoice_number: "E-500",
      net_total: 500,
      review_status: "offen",
      included_in_costs: false,
    }),
  ];
}

function istMaterial() {
  const label = screen.getByText("Ist-Material (netto)");
  return label.parentElement?.querySelector(".font-mono")?.textContent ?? "";
}

function renderPair(order: "overview-first" | "calc-first") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const overview = <SupplierInvoices jobId={jobId} />;
  const calc = <Nachkalkulation jobId={jobId} />;
  const view = render(
    <QueryClientProvider client={client}>
      {order === "overview-first" ? (
        <>
          {overview}
          {calc}
        </>
      ) : (
        <>
          {calc}
          {overview}
        </>
      )}
    </QueryClientProvider>,
  );
  return { client, view };
}

beforeEach(() => {
  seedInvoices();
});
afterEach(cleanup);

describe("Lieferantenkosten in Übersicht und Nachkalkulation", () => {
  it("liefert für die Nachkalkulation nur bestätigte und freigegebene Rechnungen", async () => {
    store.invoices.push(
      invoice({
        id: "inv-partial",
        supplier_name: "Sanitas",
        invoice_number: "S-90",
        net_total: 90,
        review_status: "offen",
        included_in_costs: true,
      }),
    );
    const all = await fetchJobInvoices(jobId);
    const costed = await fetchJobInvoices(jobId, true);
    expect(all.map((row) => row.id).sort()).toEqual(["inv-500", "inv-80", "inv-partial"]);
    expect(costed.map((row) => row.id)).toEqual(["inv-80"]);
  });

  it.each(["overview-first", "calc-first"] as const)(
    "zählt bei Ladereihenfolge %s nur bestätigte Kosten und zeigt beide Rechnungen",
    async (order) => {
      renderPair(order);
      expect(await screen.findByText("Richner")).toBeTruthy();
      expect(screen.getByText("ENGEL")).toBeTruthy();
      await waitFor(() => expect(istMaterial()).toBe(formatCHF(80)));
      expect(istMaterial()).not.toBe(formatCHF(580));
    },
  );

  it.each(["overview-first", "calc-first"] as const)(
    "aktualisiert Übersicht und Nachkalkulation nach Freigabe und Rücknahme (%s)",
    async (order) => {
      const { client } = renderPair(order);
      expect(await screen.findByText("Richner")).toBeTruthy();
      expect(screen.getByText("ENGEL")).toBeTruthy();
      await waitFor(() => expect(istMaterial()).toBe(formatCHF(80)));

      store.invoices = store.invoices.map((row) =>
        row.id === "inv-500"
          ? { ...row, review_status: "bestaetigt", included_in_costs: true }
          : row,
      );
      await client.invalidateQueries({ queryKey: ["supplier-invoices", jobId] });
      await waitFor(() => expect(istMaterial()).toBe(formatCHF(580)));
      expect(screen.getByText("Richner")).toBeTruthy();
      expect(screen.getByText("ENGEL")).toBeTruthy();

      store.invoices = store.invoices.map((row) =>
        row.id === "inv-500" ? { ...row, review_status: "offen", included_in_costs: false } : row,
      );
      await client.invalidateQueries({ queryKey: ["supplier-invoices", jobId] });
      await waitFor(() => expect(istMaterial()).toBe(formatCHF(80)));
      expect(screen.getByText("ENGEL")).toBeTruthy();
    },
  );
});
