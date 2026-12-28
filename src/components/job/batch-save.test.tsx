/* eslint-disable @typescript-eslint/no-explicit-any */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ db: null as any, run: vi.fn(), analyse: vi.fn(), toast: { message: vi.fn(), warning: vi.fn(), success: vi.fn(), error: vi.fn(), loading: vi.fn(() => "t") } }));
vi.mock("@/integrations/supabase/client", async () => {
  const { createBatchDb } = await import("@/test/batch-db");
  h.db = createBatchDb();
  return { supabase: h.db.client };
});
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => h.run }));
vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/lib/ai.functions", () => ({ extractServiceCapture: {}, extractProjectExecution: {}, reviseOfferProposal: {}, analyzeJob: {} }));
vi.mock("@/components/job/CaptureSection", () => ({ DocumentList: () => null, NotesList: () => null, PhotoGallery: () => null }));
vi.mock("@/components/job/SupplierSearch", () => ({ SupplierSearch: () => null }));
vi.mock("@/components/job/MaterialList", async () => {
  const { useQuery } = await import("@tanstack/react-query");
  const { supabase } = await import("@/integrations/supabase/client");
  return {
    MaterialList: () => null,
    useMaterials: (jobId: string) => useQuery({ queryKey: ["materials", jobId], queryFn: async () => (await supabase.from("material_requirements").select("*").eq("job_id", jobId)).data }),
  };
});
vi.mock("@/components/job/JobHints", () => ({ JobHints: () => null }));
vi.mock("@/components/job/AiAnalysis", () => ({ useAnalyzeAndApply: () => ({ busy: false, analyze: vi.fn(), run: (...args: unknown[]) => h.analyse(...args) }) }));
vi.mock("@/components/job/VoiceRecorder", () => ({
  VoiceRecorder: ({ onSave }: { onSave: (a: Blob, t: string) => Promise<void> }) => (
    <button onClick={() => void onSave(new Blob(["a"]), "Demontage drei Stunden, Montage zwei Stunden")}>Diktat fertig</button>
  ),
}));

import { ServiceAiCapture } from "./ServiceAiCapture";
import { AusfuehrungWorkspace, ProjectExecutionCapture } from "./Ausfuehrung";
import { ALREADY_SAVED, SAVE_FAILED } from "@/lib/batch-save";
import { ESTIMATE_SECTIONS } from "@/lib/app";
import { estimateFromGuide } from "@/lib/price-guide";
import { CostEstimate } from "./CostEstimate";
import { EstimateSuggestions } from "./EstimateSuggestions";
import type { createBatchDb } from "@/test/batch-db";

const db = () => h.db as ReturnType<typeof createBatchDb>;
const job = "job-1";

function mount(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.run.mockReset();
  h.analyse.mockReset();
  h.analyse.mockResolvedValue("ready");
  Object.values(h.toast).forEach((f) => f.mockClear());
  db().reset({
    settings: [{ user_id: "u", default_hourly_rate: 130, service_hourly_rate: 130, default_technician: "Timo", estimate_tolerance: 20, estimate_vehicle_per_day: 50, estimate_small_material_pct: 5 }],
    jobs: [{ id: job, completion_notes: "alt" }],
    material_categories: [{ id: "cat-wc", name: "WC", sort_order: 1 }],
  });
});
afterEach(cleanup);

const serviceProposal = () => ({
  labour: [{ description: "Siphon ersetzt", hours: 1.5 }],
  material: [{ description: "Siphon", quantity: 1, unit: "Stk", productId: null, productName: null, salesPrice: 40 }],
  extras: [{ kind: "Entsorgung", description: "Entsorgung", amount: 20 }],
  vehicle: { apply: true, amount: 50 },
  notes: "neu",
  warnings: [],
});

async function openService() {
  h.run.mockResolvedValue(serviceProposal());
  mount(<ServiceAiCapture jobId={job} onPhotoFiles={() => {}} />);
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "Text" }));
  fireEvent.change(screen.getByPlaceholderText(/Siphon ersetzt/), { target: { value: "1,5 Stunden Siphon ersetzt" } });
  await analyseService();
}
async function analyseService() {
  fireEvent.click(screen.getByRole("button", { name: "Auswerten" }));
  await screen.findByRole("button", { name: "Vorschläge übernehmen" });
}
const applyService = () => fireEvent.click(screen.getByRole("button", { name: "Vorschläge übernehmen" }));

describe("Regie: KI-Übernahme", () => {
  it("verlangt einen fehlenden Materialpreis und lässt bewusst CHF 0 zu", async () => {
    const proposal = serviceProposal();
    h.run.mockResolvedValue({ ...proposal, material: [{ ...proposal.material[0], salesPrice: null }] });
    mount(<ServiceAiCapture jobId={job} onPhotoFiles={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    fireEvent.change(screen.getByPlaceholderText(/Siphon ersetzt/), { target: { value: "Siphon ersetzt" } });
    await analyseService();
    applyService();
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(expect.stringContaining("Preis fehlt")));
    expect(db().rows("service_material_entries")).toHaveLength(0);
    fireEvent.change(screen.getByPlaceholderText("Preis fehlt"), { target: { value: "0" } });
    applyService();
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
    expect(db().rows("service_material_entries")).toHaveLength(1);
    expect(Number(db().rows("service_material_entries")[0]!.sales_price)).toBe(0);
  });

  it("speichert bei einem Fehler mittendrin nichts und übernimmt beim zweiten Versuch vollständig", async () => {
    await openService();
    db().faults.push({ table: "service_material_entries", op: "insert" });
    applyService();
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(db().rows("service_labour_entries")).toHaveLength(0);
    expect(db().rows("jobs")[0]!.completion_notes).toBe("alt");
    applyService();
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
    expect(db().rows("service_labour_entries")).toHaveLength(1);
    expect(db().rows("service_material_entries")).toHaveLength(1);
    expect(db().rows("service_additional_costs")).toHaveLength(2);
    expect(db().rows("jobs")[0]!.completion_notes).toBe("neu");
  });

  it("übernimmt nach verlorener Antwort nicht doppelt", async () => {
    await openService();
    db().faults.push({ table: "service_labour_entries", op: "insert", lostResponse: true });
    applyService();
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    applyService();
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith(ALREADY_SAVED));
    expect(db().rows("service_labour_entries")).toHaveLength(1);
    expect(db().rows("service_material_entries")).toHaveLength(1);
  });

  it("behält zwei bewusst separat erfasste identische Leistungen", async () => {
    await openService();
    applyService();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Vorschläge übernehmen" })).toBeNull());
    await analyseService();
    applyService();
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledTimes(2));
    expect(db().rows("service_labour_entries")).toHaveLength(2);
    expect(db().rows("service_material_entries")).toHaveLength(2);
    expect(db().rows("service_additional_costs").filter((r) => r.kind === "Fahrzeugpauschale")).toHaveLength(1);
  });

  it("legt bei doppeltem Antippen nur einmal an", async () => {
    await openService();
    db().delay = 5;
    applyService();
    applyService();
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(db().rows("service_labour_entries")).toHaveLength(1);
  });
});

const workspace = () => mount(<AusfuehrungWorkspace jobId={job} onAddPhoto={() => {}} onEditMaterial={() => {}} onPhotoFiles={() => {}} />);

describe("Projekt: Arbeitszeit und Zusatzarbeiten", () => {
  it("legt keine halbe Zusatzarbeit an, wenn die Zeitbuchung scheitert", async () => {
    workspace();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Zusatzarbeit" }));
    fireEvent.change(screen.getByPlaceholderText(/Zusatzanschluss/), { target: { value: "Anschluss Keller" } });
    db().faults.push({ table: "labour_time_entries", op: "insert" });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(db().rows("labour_items")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
    expect(db().rows("labour_items")).toHaveLength(1);
    expect(db().rows("labour_time_entries")[0]!.labour_item_id).toBe(db().rows("labour_items")[0]!.id);
  });

  it("wiederholt eine gespeicherte Arbeitszeit mit verlorener Antwort ohne Duplikat", async () => {
    workspace();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Arbeitszeit erfassen" }));
    db().faults.push({ table: "labour_time_entries", op: "insert", lostResponse: true });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Speichern" })).toBeNull());
    expect(db().rows("labour_time_entries")).toHaveLength(1);
  });

  it("speichert zwei separat erfasste identische Arbeitszeiten und ignoriert doppeltes Antippen", async () => {
    workspace();
    await settle();
    for (let i = 1; i <= 2; i++) {
      fireEvent.click(screen.getByRole("button", { name: "Arbeitszeit erfassen" }));
      const button = screen.getByRole("button", { name: "Speichern" });
      fireEvent.click(button);
      fireEvent.click(button);
      await waitFor(() => expect(h.toast.success).toHaveBeenCalledTimes(i));
    }
    expect(db().rows("labour_time_entries")).toHaveLength(2);
  });

  it("speichert mehrere diktierte Zeiten gemeinsam und beim zweiten Versuch nur einmal", async () => {
    workspace();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Per Sprache erfassen" }));
    fireEvent.click(await screen.findByRole("button", { name: "Diktat fertig" }));
    const button = await screen.findByRole("button", { name: "Arbeitszeit speichern" });
    db().faults.push({ table: "labour_time_entries", op: "insert" });
    fireEvent.click(button);
    expect(await screen.findByText(SAVE_FAILED)).toBeTruthy();
    expect(db().rows("labour_time_entries")).toHaveLength(0);
    db().faults.push({ table: "labour_time_entries", op: "insert", lostResponse: true });
    fireEvent.click(button);
    await waitFor(() => expect(db().rows("labour_time_entries")).toHaveLength(2));
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith(ALREADY_SAVED));
    expect(db().rows("labour_time_entries")).toHaveLength(2);
  });

  it("übernimmt KI-Vorschläge der Ausführung vollständig oder gar nicht", async () => {
    db().tables.labour_items = [{ id: "l1", job_id: job, description: "Demontage", hours: 4, hourly_rate: 130, source: "manual" }];
    db().tables.material_requirements = [{ id: "m1", job_id: job, description: "Rohr", quantity: 2, unit: "m", source: "manual", actual_quantity: null }];
    h.run.mockResolvedValue({
      labour: [
        { labourItemId: "l1", description: "Demontage", hours: 3, note: "", extra: false },
        { labourItemId: null, description: "Zusatz", hours: 1, note: "", extra: true },
      ],
      material: [{ materialId: "m1", description: "Rohr", quantity: 3, unit: "m" }],
      warnings: [],
    });
    mount(<ProjectExecutionCapture jobId={job} onPhotoFiles={() => {}} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Text" }));
    fireEvent.change(screen.getByPlaceholderText(/Demontage drei Stunden/), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "Auswerten" }));
    const button = await screen.findByRole("button", { name: "Übernehmen" });
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => b.checked)).toEqual([true, false, false]);
    fireEvent.click(boxes[1]!);
    fireEvent.click(boxes[2]!);
    db().faults.push({ table: "material_requirements", op: "update" });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    expect(db().rows("labour_items")).toHaveLength(1);
    expect(db().rows("labour_time_entries")).toHaveLength(0);
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
    expect(db().rows("labour_items")).toHaveLength(2);
    expect(db().rows("labour_time_entries")).toHaveLength(2);
    expect(db().rows("material_requirements")[0].actual_quantity).toBe(3);
  });
});

function seedEstimate() {
  db().tables.voice_notes = [{ id: "n1", job_id: job }];
  db().tables.ai_suggestions = [
    { id: "s1", job_id: job, kind: "labour", state: "pending", created_at: "2026-12-26T10:00:00Z", payload: { beschreibung: "Demontage WC", stunden: 0.75 } },
    { id: "s2", job_id: job, kind: "material", state: "pending", created_at: "2026-12-26T10:00:00Z", payload: { beschreibung: "Wand-WC", menge: 1, einheit: "Stk", kategorie: "WC" } },
  ];
}

describe("Grobkosten", () => {
  it("behält die bisherigen Grobkosten, wenn das Speichern mittendrin scheitert", async () => {
    seedEstimate();
    db().tables.labour_items = [{ id: "old", job_id: job, description: "Alte Arbeit", hours: 2, hourly_rate: 130, source: "estimate" }];
    db().tables.cost_estimates = [{ id: "e1", job_id: job, version: 1, tolerance: 20, notes: "vorher", visibility: "intern" }];
    const earlier = estimateFromGuide([], [{ description: "Alte Arbeit", hours: 2, hourly_rate: 130 }]);
    db().tables.cost_estimate_items = ESTIMATE_SECTIONS.map((section, i) => ({ id: `i${i}`, estimate_id: "e1", section, description: section, amount: earlier[section] ?? 0, sort_order: i }));
    mount(<CostEstimate jobId={job} onWantsOffer={vi.fn()} onSkipEstimate={vi.fn()} onDeclined={vi.fn()} />);
    const button = await screen.findByRole("button", { name: "Neu mit KI" });
    await settle();
    db().faults.push({ table: "cost_estimate_items", op: "update" });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(db().rows("labour_items").map((r) => r.id)).toEqual(["old"]);
    expect(db().rows("material_requirements")).toHaveLength(0);
    expect(db().rows("cost_estimate_items")).toHaveLength(ESTIMATE_SECTIONS.length);
    expect(db().rows("cost_estimate_items").find((r) => r.section === "Arbeitsaufwand").amount).toBe(260);
    expect(db().rows("cost_estimates")[0].notes).toBe("vorher");

    fireEvent.click(screen.getByRole("button", { name: "Neu mit KI" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Grobkosten berechnet"));
    expect(db().rows("labour_items").map((r) => r.description)).toEqual(["Demontage WC"]);
    expect(db().rows("material_requirements")[0]).toMatchObject({ category_id: "cat-wc", source: "estimate" });
    const amount = (section: string) => db().rows("cost_estimate_items").find((r) => r.section === section).amount;
    expect(amount("Demontage")).toBeGreaterThan(0);
    expect(amount("Sanitärapparate")).toBeGreaterThan(0);
    expect(db().rows("cost_estimates")).toHaveLength(1);
  });

  it("legt nach verlorener Antwort keine zweite Schätzung an und überschreibt keine manuelle Korrektur", async () => {
    seedEstimate();
    mount(<CostEstimate jobId={job} onWantsOffer={vi.fn()} onSkipEstimate={vi.fn()} onDeclined={vi.fn()} />);
    await settle();
    db().faults.push({ table: "cost_estimates", op: "insert", lostResponse: true });
    fireEvent.click(screen.getByRole("button", { name: "Mit KI analysieren" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    const item = db().rows("cost_estimate_items").find((r) => r.section === "Arbeitsaufwand");
    item.amount = 999;
    db().rows("labour_items")[0].hours = 5;
    fireEvent.click(await screen.findByRole("button", { name: "Neu mit KI" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith(ALREADY_SAVED));
    expect(h.analyse).toHaveBeenCalledTimes(1);
    expect(db().calls).toHaveLength(1);
    expect(db().rows("cost_estimates")).toHaveLength(1);
    expect(db().rows("cost_estimate_items")).toHaveLength(10);
    expect(item.amount).toBe(999);
    expect(db().rows("labour_items")[0].hours).toBe(5);

    // Once settled, the next click is a deliberate new calculation.
    fireEvent.click(screen.getByRole("button", { name: "Neu mit KI" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Grobkosten berechnet"));
    expect(h.analyse).toHaveBeenCalledTimes(2);
    expect(db().calls[1]!.args.p_operation_id).not.toBe(db().calls[0]!.args.p_operation_id);
  });

  it("wiederholt einen nicht angekommenen Speichervorgang mit derselben ID und demselben Inhalt", async () => {
    seedEstimate();
    mount(<CostEstimate jobId={job} onWantsOffer={vi.fn()} onSkipEstimate={vi.fn()} onDeclined={vi.fn()} />);
    await settle();
    db().faults.push({ table: "cost_estimates", op: "insert" });
    fireEvent.click(screen.getByRole("button", { name: "Mit KI analysieren" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    db().faults.push({ table: "save_operations", op: "select" });
    fireEvent.click(screen.getByRole("button", { name: "Mit KI analysieren" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledTimes(2));
    expect(db().calls).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Mit KI analysieren" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Grobkosten berechnet"));
    expect(h.analyse).toHaveBeenCalledTimes(1);
    expect(db().calls).toHaveLength(2);
    expect(db().calls[1]!.args).toEqual(db().calls[0]!.args);
    expect(db().rows("cost_estimates")).toHaveLength(1);
  });

  it("wiederholt «Aktualisieren» ohne eine zwischenzeitliche Korrektur zu überschreiben", async () => {
    seedEstimate();
    db().tables.cost_estimates = [{ id: "e1", job_id: job, version: 1, tolerance: 20, notes: "vorher", visibility: "intern" }];
    db().tables.cost_estimate_items = [{ id: "i1", estimate_id: "e1", section: "Arbeitsaufwand", description: "Arbeitsaufwand", amount: 260, sort_order: 3 }];
    mount(<CostEstimate jobId={job} onWantsOffer={vi.fn()} onSkipEstimate={vi.fn()} onDeclined={vi.fn()} />);
    const button = await screen.findByRole("button", { name: "Aktualisieren" });
    await settle();
    db().faults.push({ table: "cost_estimates", op: "update", lostResponse: true });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    db().rows("cost_estimate_items")[0].amount = 777;
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith(ALREADY_SAVED));
    expect(db().rows("cost_estimate_items")[0].amount).toBe(777);
  });

  it("überschreibt mit einem nicht angekommenen Speichervorgang keine spätere Rubrikkorrektur", async () => {
    seedEstimate();
    db().tables.cost_estimates = [{ id: "e1", job_id: job, version: 1, tolerance: 20, notes: "vorher", visibility: "intern" }];
    db().tables.cost_estimate_items = [{ id: "i1", estimate_id: "e1", section: "Arbeitsaufwand", description: "Arbeitsaufwand", amount: 260, sort_order: 3 }];
    mount(<CostEstimate jobId={job} onWantsOffer={vi.fn()} onSkipEstimate={vi.fn()} onDeclined={vi.fn()} />);
    const button = await screen.findByRole("button", { name: "Aktualisieren" });
    await settle();
    db().faults.push({ table: "cost_estimates", op: "update" });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    db().rows("cost_estimate_items")[0].amount = 777;
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith("Grobkosten wurden inzwischen geändert. Bitte bei Bedarf neu berechnen."));
    expect(db().calls).toHaveLength(1);
    expect(db().rows("cost_estimate_items")[0].amount).toBe(777);
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Grobkosten aktualisiert"));
    expect(db().calls[1]!.args.p_operation_id).not.toBe(db().calls[0]!.args.p_operation_id);
  });

  async function firstEstimate() {
    seedEstimate();
    mount(<CostEstimate jobId={job} onWantsOffer={vi.fn()} onSkipEstimate={vi.fn()} onDeclined={vi.fn()} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Mit KI analysieren" }));
    await screen.findByRole("button", { name: "Neu mit KI" });
    await settle();
  }
  const amounts = () => Object.fromEntries(db().rows("cost_estimate_items").map((r) => [r.section, r.amount]));

  it("verändert bei erneuter Analyse ohne Änderungen weder Positionen noch Beträge", async () => {
    await firstEstimate();
    const before = amounts();
    h.analyse.mockResolvedValue("unchanged");
    fireEvent.click(screen.getByRole("button", { name: "Neu mit KI" }));
    await waitFor(() => expect(db().calls).toHaveLength(2));
    await settle();
    expect(amounts()).toEqual(before);
    expect(db().rows("labour_items")).toHaveLength(1);
    expect(db().rows("material_requirements")).toHaveLength(1);
    expect(db().rows("cost_estimates")[0].tolerance).toBe(20);
  });

  it("behält eine manuelle Korrektur bei erneuter Analyse und rechnet mit «Aktualisieren» neu", async () => {
    await firstEstimate();
    const before = amounts();
    fireEvent.click(screen.getByRole("button", { name: /Sanitärapparate/ }));
    const field = screen.getByLabelText("Betrag CHF");
    fireEvent.change(field, { target: { value: "1200" } });
    fireEvent.blur(field);
    await settle();
    for (const n of [2, 3]) {
      fireEvent.click(screen.getByRole("button", { name: "Neu mit KI" }));
      await waitFor(() => expect(db().calls).toHaveLength(n));
      await settle();
      expect(amounts()["Sanitärapparate"]).toBe(1200);
      expect(amounts()["Reserve / Unvorhergesehenes"]).toBe(before["Reserve / Unvorhergesehenes"] + 40);
    }
    expect(h.toast.message).toHaveBeenCalledWith("Manuelle Korrektur beibehalten: Sanitärapparate", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Aktualisieren" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Grobkosten aktualisiert"));
    expect(amounts()).toEqual(before);
  });

  const reanalyse = async () => {
    const n = db().calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Neu mit KI" }));
    await waitFor(() => expect(db().calls).toHaveLength(n + 1));
    await settle();
  };
  const wc = (menge: number) => { db().rows("ai_suggestions").find((r) => r.id === "s2").payload.menge = menge; };

  it("rechnet mit der aktualisierten Einheit einer bestehenden Rohrposition", async () => {
    seedEstimate();
    db().tables.ai_suggestions = [{ id: "s3", job_id: job, kind: "material", state: "pending", created_at: "2026-12-26T10:00:00Z", payload: { beschreibung: "Kupferrohr", menge: 10, einheit: "m" } }];
    db().tables.material_requirements = [{ id: "r1", job_id: job, description: "Kupferrohr", quantity: 10, unit: "Stk", source: "estimate", category_id: null, product_id: null }];
    mount(<CostEstimate jobId={job} onWantsOffer={vi.fn()} onSkipEstimate={vi.fn()} onDeclined={vi.fn()} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Mit KI analysieren" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Grobkosten berechnet"));
    expect(db().rows("material_requirements")[0]).toMatchObject({ quantity: 10, unit: "m" });
    expect(amounts()["Installationsmaterial"]).toBe(250);
  });

  it("behält eine Korrektur auch, wenn die Berechnung zwischenzeitlich gleich ausfällt", async () => {
    await firstEstimate();
    db().rows("cost_estimate_items").find((r) => r.section === "Sanitärapparate").amount = 1600;
    wc(2);
    await reanalyse();
    wc(3);
    await reanalyse();
    expect(amounts()["Sanitärapparate"]).toBe(1600);
  });

  it("überschreibt bei einer älteren Schätzung ohne Vergleichsstand keine abweichenden Beträge", async () => {
    await firstEstimate();
    db().rows("cost_estimates")[0].notes = "Berechnet am 1.1.2026 aus Begehung (Schweizer Richtwerte)";
    db().rows("cost_estimate_items").find((r) => r.section === "Sanitärapparate").amount = 1100;
    db().rows("ai_suggestions").find((r) => r.id === "s1").payload.stunden = 1;
    wc(2);
    await reanalyse();
    expect(amounts()["Sanitärapparate"]).toBe(1100);
    expect(amounts()["Demontage"]).toBe(130);
    wc(3);
    await reanalyse();
    expect(amounts()["Sanitärapparate"]).toBe(1100);
  });

  it("behält eine eigene Position nach einem Fehler und legt sie nur einmal an", async () => {
    db().tables.cost_estimates = [{ id: "e1", job_id: job, version: 1, tolerance: 20, notes: "", visibility: "intern" }];
    mount(<CostEstimate jobId={job} onWantsOffer={vi.fn()} onSkipEstimate={vi.fn()} onDeclined={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Position hinzufügen" }));
    fireEvent.change(screen.getByPlaceholderText("Eigene Position…"), { target: { value: "Kran" } });
    db().faults.push({ table: "cost_estimate_items", op: "insert", lostResponse: true });
    fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    fireEvent.click(screen.getByRole("button", { name: "Hinzufügen" }));
    await waitFor(() => expect(screen.queryByPlaceholderText("Eigene Position…")).toBeNull());
    expect(db().rows("cost_estimate_items")).toHaveLength(1);
  });
});

describe("KI-Offertenvorschläge", () => {
  it("übernimmt bei einem Fehler nichts und beim zweiten Versuch alles", async () => {
    seedEstimate();
    mount(<EstimateSuggestions jobId={job} mode="offer" />);
    const button = await screen.findByRole("button", { name: "Vorschlag übernehmen" });
    db().faults.push({ table: "material_requirements", op: "insert" });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalled());
    expect(db().rows("labour_items")).toHaveLength(0);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Vorschlag übernehmen" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
    expect(db().rows("labour_items")).toHaveLength(1);
    expect(db().rows("material_requirements")).toHaveLength(1);
    const meta = db().rows("ai_suggestions").find((r) => r.kind === "meta")!;
    expect(meta.payload.offerte).toEqual({ "labour:demontage wc": "uebernommen", "material:wand-wc": "uebernommen" });
  });

  it("erkennt eine gespeicherte Übernahme trotz verlorener Antwort", async () => {
    seedEstimate();
    const applied = vi.fn();
    mount(<EstimateSuggestions jobId={job} mode="offer" onApplied={applied} />);
    const button = await screen.findByRole("button", { name: "Vorschlag übernehmen" });
    db().faults.push({ table: "labour_items", op: "insert", lostResponse: true });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith(ALREADY_SAVED));
    expect(applied).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Vorschlag übernehmen" })).toBeNull();
    expect(db().rows("labour_items")).toHaveLength(1);
    expect(db().rows("material_requirements")).toHaveLength(1);
  });

  it("wiederholt eine nicht angekommene Übernahme mit derselben ID und demselben Inhalt", async () => {
    seedEstimate();
    mount(<EstimateSuggestions jobId={job} mode="offer" />);
    const button = await screen.findByRole("button", { name: "Vorschlag übernehmen" });
    db().faults.push({ table: "labour_items", op: "insert" });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Vorschlag übernehmen" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Offerte übernommen"));
    expect(db().calls[1]!.args).toEqual(db().calls[0]!.args);
  });

  it("erkennt ein gespeichertes Verwerfen trotz verlorener Antwort", async () => {
    seedEstimate();
    mount(<EstimateSuggestions jobId={job} mode="offer" />);
    const button = await screen.findByRole("button", { name: "Verwerfen und selbst offerieren" });
    db().faults.push({ table: "ai_suggestions", op: "update", lostResponse: true });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.message).toHaveBeenCalledWith("Vorschlag verworfen. Die Offerte kann selbst erstellt werden."));
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(db().calls).toHaveLength(1);
  });

  it("wiederholt ein nicht angekommenes Verwerfen mit derselben ID", async () => {
    seedEstimate();
    mount(<EstimateSuggestions jobId={job} mode="offer" />);
    const button = await screen.findByRole("button", { name: "Verwerfen und selbst offerieren" });
    db().faults.push({ table: "ai_suggestions", op: "update" });
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Verwerfen und selbst offerieren" }));
    await waitFor(() => expect(h.toast.message).toHaveBeenCalled());
    expect(db().calls[1]!.args).toEqual(db().calls[0]!.args);
  });

  async function startAdjust() {
    seedEstimate();
    h.run.mockResolvedValue({ labour: [{ description: "Montage WC", hours: 2, note: null }], material: [] });
    mount(<EstimateSuggestions jobId={job} mode="offer" />);
    const input = await screen.findByPlaceholderText(/Vorschlag anpassen/);
    fireEvent.change(input, { target: { value: "Montage WC 2 Stunden" } });
    return input;
  }

  it("speichert eine Anpassung und die alten Entscheide gemeinsam und wiederholt sie ohne neue KI-Anfrage", async () => {
    await startAdjust();
    db().faults.push({ table: "ai_suggestions", op: "update" });
    fireEvent.click(screen.getByRole("button", { name: "Vorschlag anpassen" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    expect(db().rows("ai_suggestions")).toHaveLength(2);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Vorschlag anpassen" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(db().calls[1]!.args).toEqual(db().calls[0]!.args);
    expect(db().rows("ai_suggestions").filter((r) => r.payload.ziel === "offerte")).toHaveLength(1);
    expect(db().rows("ai_suggestions").find((r) => r.id === "s1").payload.entscheid_offerte).toBe("verworfen");
  });

  it("übernimmt eine gespeicherte Anpassung nach verlorener Antwort in die Oberfläche", async () => {
    const input = await startAdjust();
    db().faults.push({ table: "ai_suggestions", op: "insert", lostResponse: true });
    fireEvent.click(screen.getByRole("button", { name: "Vorschlag anpassen" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Vorschlag angepasst. Bitte prüfen und übernehmen."));
    expect(input).toHaveValue("");
    expect(screen.getByText("Montage WC")).toBeTruthy();
    expect(h.run).toHaveBeenCalledTimes(1);
  });

  it("klärt eine unklare Anpassung beim nächsten Versuch ohne neue KI-Anfrage", async () => {
    const input = await startAdjust();
    db().faults.push({ table: "ai_suggestions", op: "insert", lostResponse: true }, { table: "save_operations", op: "select" });
    fireEvent.click(screen.getByRole("button", { name: "Vorschlag anpassen" }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(SAVE_FAILED));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Vorschlag anpassen" }));
    await waitFor(() => expect(h.toast.success).toHaveBeenCalledWith("Vorschlag angepasst. Bitte prüfen und übernehmen."));
    expect(input).toHaveValue("");
    expect(h.run).toHaveBeenCalledTimes(1);
    expect(db().calls).toHaveLength(1);
    expect(db().rows("ai_suggestions").filter((r) => r.payload.ziel === "offerte")).toHaveLength(1);
  });

  it("legt bei doppeltem Antippen nur einmal an", async () => {
    seedEstimate();
    mount(<EstimateSuggestions jobId={job} mode="offer" />);
    const button = await screen.findByRole("button", { name: "Vorschlag übernehmen" });
    db().delay = 5;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(h.toast.success).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(db().rows("labour_items")).toHaveLength(1);
    expect(db().rows("material_requirements")).toHaveLength(1);
  });
});
