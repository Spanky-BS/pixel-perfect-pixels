import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Write = { table: string; op: "insert" | "update" | "delete"; payload: unknown };
type EstimatePayload = {
  labour_inserts?: object[]; material_inserts?: object[]; labour_updates?: object[]; labour_deletes?: string[]; material_deletes?: string[];
  estimate: { tolerance: number; sections: object[] };
};
const db = vi.hoisted(() => ({
  writes: [] as Array<{ table: string; op: "insert" | "update" | "delete"; payload: unknown }>,
  rows: {} as Record<string, Array<Record<string, unknown>>>,
  result: "ready" as "ready" | "unchanged" | "empty" | null,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: async (_name: string, { p_job_id, p_payload }: { p_job_id: string; p_payload: EstimatePayload }) => {
    const add = (table: string, op: "insert" | "update" | "delete", payload: unknown) => db.writes.push({ table, op, payload });
    if (p_payload.labour_inserts?.length) add("labour_items", "insert", p_payload.labour_inserts.map((r: object) => ({ ...r, source: "estimate" })));
    if (p_payload.material_inserts?.length) add("material_requirements", "insert", p_payload.material_inserts.map((r: object) => ({ ...r, source: "estimate" })));
    for (const r of p_payload.labour_updates ?? []) add("labour_items", "update", r);
    for (const r of p_payload.labour_deletes ?? []) add("labour_items", "delete", r);
    for (const r of p_payload.material_deletes ?? []) add("material_requirements", "delete", r);
    add("cost_estimates", "insert", { job_id: p_job_id, tolerance: p_payload.estimate.tolerance });
    for (const r of p_payload.estimate.sections) add("cost_estimate_items", "insert", r);
    return { data: false, error: null };
  }, from: (table: string) => {
    const read = () => ({ data: db.rows[table] ?? [], count: (db.rows[table] ?? []).length, error: null });
    const chain = {
      select: () => chain, eq: () => chain, order: () => chain, limit: () => chain, in: () => chain,
      single: () => Promise.resolve({ data: { id: `${table}-1` }, error: null }),
      then: (resolve: (value: unknown) => unknown) => Promise.resolve(read()).then(resolve),
      insert: (payload: unknown) => {
        db.writes.push({ table, op: "insert", payload });
        const list = Array.isArray(payload) ? payload : [payload];
        db.rows[table] = [...(db.rows[table] ?? []), ...list.map((row, i) => ({ id: `${table}-new-${i}`, ...(row as object) }))];
        return chain;
      },
      update: (payload: unknown) => { db.writes.push({ table, op: "update", payload }); return chain; },
      delete: () => { db.writes.push({ table, op: "delete", payload: null }); return chain; },
    };
    return chain;
  } },
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (opts?: { queryKey?: unknown[] }) => (
    opts?.queryKey?.[0] === "settings"
      ? { data: { default_hourly_rate: 130, estimate_tolerance: 20, estimate_vehicle_per_day: 50, estimate_small_material_pct: 5 }, isLoading: false }
      : { data: [], isLoading: false }
  ),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/lib/queries", () => ({
  settingsQuery: () => ({ queryKey: ["settings"] }),
  categoriesQuery: () => ({ queryKey: ["categories"] }),
}));
vi.mock("@/components/job/LabourList", () => ({ useLabour: () => ({ data: [] }) }));
vi.mock("@/components/job/MaterialList", () => ({ useMaterials: () => ({ data: [] }) }));
vi.mock("@/components/job/JobHints", () => ({ JobHints: () => null }));
vi.mock("@/components/job/AiAnalysis", () => ({
  useAnalyzeAndApply: () => ({ busy: false, analyze: vi.fn(), run: () => Promise.resolve(db.result) }),
}));

import { CostEstimate } from "./CostEstimate";

const of = (table: string, op: Write["op"]) => db.writes.filter((w) => w.table === table && w.op === op);

beforeEach(() => {
  db.writes = [];
  db.result = "ready";
  db.rows = {
    voice_notes: [{ id: "n1" }],
    ai_suggestions: [
      { id: "s1", kind: "labour", state: "pending", created_at: "2026-12-26T10:00:00Z", payload: { beschreibung: "Demontage WC", stunden: 0.75 } },
      { id: "s2", kind: "material", state: "pending", created_at: "2026-12-26T10:00:00Z", payload: { beschreibung: "Wand-WC", menge: 1, einheit: "Stk" } },
    ],
    labour_items: [{ id: "offer-1", description: "Bestehende Offertarbeit", hours: 4, hourly_rate: 130, source: "manual" }],
  };
});
afterEach(cleanup);

const view = () => render(<CostEstimate jobId="test-job" onWantsOffer={vi.fn()} onSkipEstimate={vi.fn()} onDeclined={vi.fn()} />);

describe("Grobkosten mit einem Klick", () => {
  it("erzeugt mit einem Klick die Schätzung, ohne Prüfung einzelner Positionen und ohne Offertpositionen", async () => {
    view();
    expect(screen.queryByRole("button", { name: "Vorschlag übernehmen" })).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mit KI analysieren" }));
    await waitFor(() => expect(of("cost_estimate_items", "insert").length).toBeGreaterThan(0));

    expect(of("labour_items", "insert").map((w) => w.payload)).toEqual([[expect.objectContaining({ description: "Demontage WC", hours: 0.75, hourly_rate: 130, source: "estimate" })]]);
    expect(of("material_requirements", "insert").map((w) => w.payload)).toEqual([[expect.objectContaining({ description: "Wand-WC", quantity: 1, source: "estimate" })]]);
    expect([...of("labour_items", "update"), ...of("labour_items", "delete"), ...of("material_requirements", "delete")]).toEqual([]);
    expect(of("cost_estimates", "insert").map((w) => w.payload)).toEqual([expect.objectContaining({ job_id: "test-job", tolerance: 20 })]);
    const amounts = of("cost_estimate_items", "insert").map((w) => Number((w.payload as { amount: number }).amount));
    expect(amounts.some((amount) => amount > 0)).toBe(true);
  });

  it("schreibt nichts, wenn die Analyse fehlschlägt", async () => {
    db.result = null;
    view();
    fireEvent.click(screen.getByRole("button", { name: "Mit KI analysieren" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Mit KI analysieren" })).toBeEnabled());
    expect(db.writes).toEqual([]);
  });
});
