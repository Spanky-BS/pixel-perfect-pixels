import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDate, type Job } from "@/lib/app";
import { OFFER_BILLING_TEXT } from "@/lib/offer-editor";
import { buildOfferSnapshot } from "@/lib/offer-snapshot";
import { customerInvoicesQuery, invalidateJobDocuments, quotationsQuery } from "@/lib/queries";

type Row = Record<string, unknown>;

const store = vi.hoisted(() => ({
  invoices: [] as Row[],
  quotations: [] as Row[],
  customers: [] as Row[],
}));

vi.mock("@/integrations/supabase/client", () => {
  function project(rows: Row[], columns: string) {
    if (columns.trim() === "*") return rows;
    const keys = columns.split(",").map((key) => key.trim());
    return rows.map((row) => Object.fromEntries(keys.map((key) => [key, row[key]])));
  }
  function from(table: string) {
    let columns = "*";
    const filters: Array<[string, unknown]> = [];
    const chain = {
      select: (cols = "*") => {
        columns = cols;
        return chain;
      },
      eq: (col: string, val: unknown) => {
        filters.push([col, val]);
        return chain;
      },
      order: () => chain,
      maybeSingle: () => Promise.resolve({ data: table === "settings" ? { vat_rate: 8.1, default_material_markup: 0, default_hourly_rate: 130, offer_valid_days: 30 } : null, error: null }),
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
        const source = table === "customer_invoices" ? store.invoices : table === "quotations" ? store.quotations : table === "customers" ? store.customers : [];
        const data = project(source.filter((row) => filters.every(([col, val]) => row[col] === val)), columns);
        return Promise.resolve({ data, error: null }).then(resolve, reject);
      },
    };
    return chain;
  }
  return { supabase: { from } };
});

vi.mock("@/components/job/LabourList", () => ({ useLabour: () => ({ data: [] }) }));
vi.mock("@/components/job/MaterialList", () => ({ useMaterials: () => ({ data: [] }) }));
vi.mock("@/components/job/JobHints", () => ({ JobHints: () => null }));
vi.mock("@/components/job/OfferRubrics", () => ({ ExclusionsSection: () => null, OfferRubrics: () => null }));
vi.mock("@/components/job/PdfPreview", () => ({ PdfPreview: () => null }));
vi.mock("@/lib/pdf", () => ({ elementToPdf: vi.fn(), downloadFile: vi.fn() }));

import { OfferteWorkspace } from "./Offerte";
import { ServiceOrder } from "./ServiceSections";
import { JobDetails } from "@/routes/_authenticated/baustellen/$id";

const jobId = "job-cache";
const sentAt = "2026-12-20T10:00:00Z";

function seed() {
  store.customers = [{ id: "cust-1", company_name: "Verwaltung A", first_name: "", last_name: "", street: "Hauptstrasse 1", zip: "4051", city: "Basel", phone: "", email: "" }];
  store.invoices = [{ id: "inv-1", job_id: jobId, number: "RE-2026-0042", status: "offen", kind: "schluss", created_at: "2026-12-21T10:00:00Z" }];
  const snapshot = buildOfferSnapshot({
    job: { id: jobId, title: "Bad", created_at: "2026-12-01T10:00:00Z", street: "Hauptstrasse 1", zip: "4051", city: "Basel", customer_id: "cust-1", offer_discount_percent: 0 },
    labour: [], materials: [], settings: { vat_rate: 8.1, default_material_markup: 0, offer_valid_days: 30 },
    billingText: OFFER_BILLING_TEXT, version: 1, issuedAt: sentAt,
  });
  store.quotations = [{ id: "quo-1", job_id: jobId, status: "Versendet", total: snapshot.totals.total, created_at: sentAt, sent_at: sentAt, version: 1, snapshot }];
}

function InvoiceNumber() {
  const invoices = useQuery(customerInvoicesQuery(jobId));
  return <p>{invoices.data?.[0]?.number ?? "keine Rechnung"}</p>;
}

function SentLabel() {
  const quotations = useQuery(quotationsQuery(jobId));
  const sent = quotations.data?.find((row) => row.status === "Versendet");
  return <p>{sent ? `Versendet ${formatDate(sent.created_at)}` : "Noch nicht versendet"}</p>;
}

const projectJob = {
  id: jobId,
  title: "Bad",
  street: "Hauptstrasse 1",
  zip: "4051",
  city: "Basel",
  notes: "",
  internal_notes: "",
  customer_id: "cust-1",
  status: "Offerte",
  job_type: "project",
  report_number: null,
  created_at: "2026-12-01T10:00:00Z",
  offer_discount_percent: 0,
} as Job;

const serviceJob = { ...projectJob, job_type: "service", status: "Offen", problem_description: "", customer_request: "", appointment_at: null } as Job;

function renderOrder(order: "full-first" | "lock-first", kind: "invoice" | "quotation") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const full = kind === "invoice" ? <InvoiceNumber /> : <OfferteWorkspace job={projectJob} jobId={jobId} onEditLabour={() => {}} onEditMaterial={() => {}} onViewSources={() => {}} onConfirmed={() => {}} onDeclined={() => {}} />;
  const lock = kind === "invoice" && order === "lock-first"
    ? <ServiceOrder job={serviceJob} />
    : <JobDetails job={projectJob} onDeleted={() => {}} />;
  const serviceLock = kind === "invoice" ? <ServiceOrder job={serviceJob} /> : null;
  render(
    <QueryClientProvider client={client}>
      {order === "full-first" ? <>{full}{lock}{serviceLock}</> : <>{lock}{serviceLock}{full}</>}
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(seed);
afterEach(cleanup);

describe("Beleg-Cache für Kunde und Einsatzort", () => {
  it.each(["full-first", "lock-first"] as const)("behält bei Ladereihenfolge %s die vollständige Rechnung und sperrt Kunde und Einsatzort", async (order) => {
    renderOrder(order, "invoice");
    expect(await screen.findByText("RE-2026-0042")).toBeTruthy();
    await waitFor(() => expect(screen.getAllByText(/bereits eine Rechnung ausgestellt/).length).toBeGreaterThan(0));
    expect(screen.getByText("RE-2026-0042")).toBeTruthy();
  });

  it.each(["full-first", "lock-first"] as const)("behält bei Ladereihenfolge %s den Offertenversand und sperrt Kunde und Einsatzort", async (order) => {
    store.invoices = [];
    renderOrder(order, "quotation");
    expect(await screen.findByText(`Versendet ${formatDate(sentAt)}`)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/weil die Offerte bereits versendet oder bestätigt ist/)).toBeTruthy());
    expect(screen.getByText(`Versendet ${formatDate(sentAt)}`)).toBeTruthy();
  });

  it("aktualisiert Rechnungs- und Offertencache nach der gemeinsamen Beleg-Invalidierung", async () => {
    const client = renderOrder("lock-first", "invoice");
    expect(await screen.findByText("RE-2026-0042")).toBeTruthy();
    store.invoices = [];
    store.quotations = [];
    await invalidateJobDocuments(client, jobId);
    await waitFor(() => expect(screen.getByText("keine Rechnung")).toBeTruthy());
    render(
      <QueryClientProvider client={client}>
        <SentLabel />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Noch nicht versendet")).toBeTruthy();
  });
});
