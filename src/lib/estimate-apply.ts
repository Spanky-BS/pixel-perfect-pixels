/**
 * Prepares the Grobkosten working rows from the stored analysis (browser client, RLS).
 * Only `source = estimate` rows change; offer positions and the proposals for the Offerte stay as they are.
 * The caller stores the result together with the estimate amounts in one transaction.
 */
import { supabase } from "@/integrations/supabase/client";
import { ESTIMATE_SOURCE } from "@/lib/app";
import { saveError, type PositionsSave } from "@/lib/batch-save";
import type { AcceptPlan } from "@/lib/estimate-offer";
import {
  decisionOf,
  isOfferRevision,
  planAutoEstimate,
  positionKey,
  stageDecisions,
  type AiLabourSuggestion,
  type AiMaterialSuggestion,
} from "@/lib/estimate-offer";

type Payload = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export type EstimateLabourRow = { id: string; description: string; hours: number; hourly_rate: number; source: string };
export type EstimateMaterialRow = {
  id: string; description: string; quantity: number; unit: string; source: string; category_id: string | null; product_id: string | null;
  material_categories?: { name: string } | null;
};

export function positionsSave(plan: AcceptPlan, rate: number | null, categories: Array<{ id: string; name: string }>): PositionsSave {
  const catId = (name: string | null) => categories.find((c) => c.name.toLowerCase() === (name ?? "").toLowerCase())?.id ?? null;
  const base = Date.now() % 1e9;
  return {
    labour_inserts: plan.labourInserts.map((row, i) => ({
      description: row.description, hours: row.hours, hourly_rate: rate!, notes: row.notes, rubric: row.rubric, sort_order: base + i,
    })),
    material_inserts: plan.materialInserts.map((row, i) => ({
      description: row.description, quantity: row.quantity, unit: row.unit, notes: row.notes, rubric: row.rubric,
      category_id: catId(row.category), preferred_brand: row.brand, dimensions: row.dimensions, finish: row.finish, sort_order: base + i,
    })),
    labour_updates: plan.labourUpdates,
    material_updates: plan.materialUpdates,
  };
}

export function expectedPositions(labour: EstimateLabourRow[], material: EstimateMaterialRow[]) {
  return {
    labour: labour.map((l) => ({ id: l.id, description: l.description, hours: Number(l.hours), hourly_rate: Number(l.hourly_rate), source: l.source })),
    material: material.map((m) => ({ id: m.id, description: m.description, quantity: Number(m.quantity), source: m.source, category_id: m.category_id ?? null, product_id: m.product_id ?? null })),
  };
}

export async function readPositions(jobId: string) {
  const [labRes, matRes] = await Promise.all([
    supabase.from("labour_items").select("id, description, hours, hourly_rate, source").eq("job_id", jobId),
    supabase.from("material_requirements").select("id, description, quantity, unit, source, category_id, product_id, material_categories(name)").eq("job_id", jobId),
  ]);
  const failed = labRes.error ?? matRes.error;
  if (failed) throw saveError(failed);
  return { labour: (labRes.data ?? []) as EstimateLabourRow[], material: (matRes.data ?? []) as unknown as EstimateMaterialRow[] };
}

export async function prepareEstimate(
  jobId: string,
  opts: { hourlyRate: number | null; categories: Array<{ id: string; name: string }> },
) {
  const [sugRes, current] = await Promise.all([
    supabase.from("ai_suggestions").select("id, kind, payload, state, created_at").eq("job_id", jobId),
    readPositions(jobId),
  ]);
  if (sugRes.error) throw saveError(sugRes.error);

  const all = sugRes.data ?? [];
  const meta = all.filter((row) => row.kind === "meta").sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  const decisions = { ...stageDecisions(meta?.payload, "grobkosten") };
  const labour: AiLabourSuggestion[] = [];
  const material: AiMaterialSuggestion[] = [];
  for (const row of all) {
    if ((row.kind !== "labour" && row.kind !== "material") || row.state !== "pending" || isOfferRevision(row.payload)) continue;
    const payload = (row.payload ?? {}) as Payload;
    const description = text(payload["beschreibung"]);
    if (!description) continue;
    const own = decisionOf(payload, "grobkosten");
    const key = positionKey(row.kind, description);
    if (own && !decisions[key]) decisions[key] = own;
    if (row.kind === "labour") {
      const hours = num(payload["stunden"]);
      labour.push({ description, hours: hours != null && hours > 0 ? hours : null, note: text(payload["notiz"]) || null });
    } else {
      material.push({
        description,
        quantity: num(payload["menge"]) ?? 1,
        unit: text(payload["einheit"]) || "Stk",
        note: text(payload["notiz"]) || null,
        category: text(payload["kategorie"]) || null,
        brand: text(payload["marke"]) || null,
        dimensions: text(payload["dimension"]) || null,
        finish: text(payload["ausfuehrung"]) || null,
      });
    }
  }

  const plan = planAutoEstimate({
    labour,
    material,
    existingLabour: current.labour.map((l) => ({ id: l.id, description: l.description, hours: Number(l.hours), source: l.source })),
    existingMaterial: current.material.map((m) => ({ id: m.id, description: m.description, quantity: Number(m.quantity), unit: m.unit, source: m.source, productId: m.product_id })),
    decisions,
  });
  if (plan.error) throw new Error(plan.error);
  const rate = opts.hourlyRate;
  if (plan.labourInserts.length && rate == null) throw new Error("Stundenansatz aus den Einstellungen prüfen");
  const positions = positionsSave(plan, rate, opts.categories);
  const labourHours = new Map(plan.labourUpdates.map((row) => [row.id, row.hours]));
  const materialNext = new Map(plan.materialUpdates.map((row) => [row.id, row]));
  const dropLabour = new Set(plan.labourDeletes);
  const dropMaterial = new Set(plan.materialDeletes);
  const nextLabour: EstimateLabourRow[] = [
    ...current.labour.filter((l) => !dropLabour.has(l.id)).map((l) => ({ ...l, hours: labourHours.get(l.id) ?? l.hours })),
    ...positions.labour_inserts.map((row, i) => ({ id: `new-${i}`, description: row.description, hours: row.hours, hourly_rate: row.hourly_rate, source: ESTIMATE_SOURCE })),
  ];
  const nextMaterial: EstimateMaterialRow[] = [
    ...current.material.filter((m) => !dropMaterial.has(m.id)).map((m) => {
      const next = materialNext.get(m.id);
      return next ? { ...m, quantity: next.quantity, unit: next.unit } : m;
    }),
    ...positions.material_inserts.map((row, i) => {
      const category = opts.categories.find((c) => c.id === row.category_id);
      return {
        id: `new-${i}`, description: row.description, quantity: row.quantity, unit: row.unit, source: ESTIMATE_SOURCE,
        category_id: row.category_id, product_id: null, material_categories: category ? { name: category.name } : null,
      };
    }),
  ];
  const written = plan.labourInserts.length + plan.materialInserts.length + plan.labourUpdates.length + plan.materialUpdates.length + plan.labourDeletes.length + plan.materialDeletes.length;
  return {
    written,
    skipped: plan.skipped,
    previous: current,
    labour: nextLabour,
    material: nextMaterial,
    changes: {
      ...positions,
      expected: expectedPositions(current.labour, current.material),
      labour_deletes: plan.labourDeletes,
      material_deletes: plan.materialDeletes,
    },
  };
}
