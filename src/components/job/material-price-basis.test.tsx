/* eslint-disable @typescript-eslint/no-explicit-any */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: null as any, run: vi.fn(), toast: { message: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn(), loading: vi.fn(() => "t") } }));
vi.mock("@/integrations/supabase/client", async () => {
  const { createBatchDb } = await import("@/test/batch-db");
  h.db = createBatchDb();
  h.db.client.auth = { getUser: async () => ({ data: { user: { id: "u" } } }) };
  return { supabase: h.db.client };
});
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => h.run }));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/lib/ai.functions", () => ({ extractServiceCapture: {}, extractProjectExecution: {}, reviseOfferProposal: {}, analyzeJob: {} }));
vi.mock("@/components/job/SupplierSearch", () => ({ SupplierSearch: () => null }));
vi.mock("@/components/job/ProductSearch", () => ({ ProductSearch: () => null }));
vi.mock("@/components/job/VoiceRecorder", () => ({ VoiceRecorder: () => null }));

import { ServiceMaterial } from "./ServiceSections";
import { ServiceAiCapture } from "./ServiceAiCapture";
import { MaterialEditor } from "./MaterialList";
import type { createBatchDb } from "@/test/batch-db";

const db = () => h.db as ReturnType<typeof createBatchDb>;
const product = { id: "p1", name: "Pressbogen 16 mm", unit: "Stk", purchase_price: 10, sales_price: 12, markup: null, active: true };
const material = { id: "m1", job_id: "job", description: "Pressbogen 16 mm", quantity: 3, unit: "Stk", product_id: "p1", status: "Produkt ausgewählt", source: "ai", dimensions: null, finish: null };

function mount(node: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
}
const field = (label: string) => screen.getByText(label, { selector: "label" }).nextElementSibling as HTMLInputElement;
const change = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });

beforeEach(() => {
  h.run.mockReset();
  Object.values(h.toast).forEach((f) => f.mockClear());
  db().reset({
    settings: [{ user_id: "u", default_hourly_rate: 130, service_hourly_rate: 130, default_material_markup: 20, default_technician: "T" }],
    jobs: [{ id: "job" }],
    products: [product],
    material_requirements: [material],
    service_material_entries: [{ id: "s1", job_id: "job", description: "Pressbogen 16 mm", quantity: 2, unit: "Stk", purchase_price: 10, sales_price: 12, created_at: "2026-01-01" }],
  });
});
afterEach(cleanup);

describe("Preis bei geänderter Einheit oder Variante", () => {
  it("übernimmt in der Regie keinen Preis für eine andere Einheit", async () => {
    mount(<ServiceMaterial jobId="job" />);
    fireEvent.click(await screen.findByText("Pressbogen 16 mm"));
    change("Einheit", "m");
    expect(field("VK CHF").value).toBe("");
    expect(field("EK (optional)").value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(expect.stringContaining("Preis fehlt")));
    change("VK CHF", "0");
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(db().rows("service_material_entries")[0].unit).toBe("m"));
    expect(db().rows("service_material_entries")[0]).toMatchObject({ sales_price: 0, quantity: 2 });
  });

  it("setzt den Regie-Preis bei einer anderen Variante zurück", async () => {
    mount(<ServiceMaterial jobId="job" />);
    fireEvent.click(await screen.findByText("Pressbogen 16 mm"));
    change("Beschreibung", "Pressbogen 16 mm neu");
    expect(field("VK CHF").value).toBe("12");
    change("Beschreibung", "Pressbogen 32 mm");
    expect(field("VK CHF").value).toBe("");
    change("Beschreibung", "Pressbogen 16 mm");
    expect(field("VK CHF").value).toBe("12");
    change("Beschreibung", "Pressbogen 32 mm");
    fireEvent.click(screen.getByRole("button", { name: /Bisherigen Preis/ }));
    expect(field("VK CHF").value).toBe("12");
  });

  it("löst im Materialeditor das Produkt bei anderer Einheit oder Variante", async () => {
    const onClose = vi.fn();
    mount(<MaterialEditor draft={{ ...material, products: product } as any} onClose={onClose} />);
    change("Einheit", "Pkg");
    expect(screen.getByText(/wird gelöst/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(db().rows("material_requirements")[0]).toMatchObject({ unit: "Pkg", product_id: null, status: "Offen", quantity: 3 });
  });

  it("behält im Materialeditor ein bewusst bestätigtes Produkt", async () => {
    const onClose = vi.fn();
    mount(<MaterialEditor draft={{ ...material, products: product } as any} onClose={onClose} />);
    change("Beschreibung", "Pressbogen 32 mm");
    fireEvent.click(screen.getByRole("button", { name: /Produkt behalten/ }));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(db().rows("material_requirements")[0]).toMatchObject({ description: "Pressbogen 32 mm", product_id: "p1" });
  });

  it("setzt den Preis der KI-Erfassung bei anderer Variante oder Einheit zurück", async () => {
    h.run.mockResolvedValue({
      labour: [], extras: [], vehicle: null, notes: "", warnings: [],
      material: [{ description: "Pressbogen 16 mm", quantity: 1, unit: "Stk", productId: "p1", productName: "Pressbogen 16 mm", salesPrice: 12 }],
    });
    mount(<ServiceAiCapture jobId="job" onPhotoFiles={() => {}} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    fireEvent.change(screen.getByPlaceholderText(/Siphon ersetzt/), { target: { value: "Pressbogen" } });
    fireEvent.click(screen.getByRole("button", { name: "Auswerten" }));
    await screen.findByRole("button", { name: "Vorschläge übernehmen" });
    change("Beschreibung", "Pressbogen 32 mm");
    expect(field("VK CHF").value).toBe("");
    change("VK CHF", "15");
    change("Einheit", "Pkg");
    expect(field("VK CHF").value).toBe("");
    change("Einheit", "Stück");
    expect(field("VK CHF").value).toBe("15");
  });
});
