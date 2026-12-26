/**
 * Turns the stored analysis into Grobkosten working rows in one step (browser client, RLS).
 * Writes only `source = estimate` rows; offer positions and the proposals for the Offerte stay as they are.
 */
import { supabase } from "@/integrations/supabase/client";
import { ESTIMATE_SOURCE } from "@/lib/app";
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

export async function applyAnalysisToEstimate(
  jobId: string,
  opts: { hourlyRate: number | null; categories: Array<{ id: string; name: string }> },
): Promise<{ written: number; skipped: string[] }> {
  const [sugRes, labRes, matRes] = await Promise.all([
    supabase.from("ai_suggestions").select("id, kind, payload, state, created_at").eq("job_id", jobId),
    supabase.from("labour_items").select("id, description, hours, source").eq("job_id", jobId),
    supabase.from("material_requirements").select("id, description, quantity, unit, source, product_id").eq("job_id", jobId),
  ]);
  const failed = sugRes.error ?? labRes.error ?? matRes.error;
  if (failed) throw new Error(failed.message);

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
    existingLabour: (labRes.data ?? []).map((l) => ({ id: l.id, description: l.description, hours: Number(l.hours), source: l.source })),
    existingMaterial: (matRes.data ?? []).map((m) => ({ id: m.id, description: m.description, quantity: Number(m.quantity), unit: m.unit, source: m.source, productId: m.product_id })),
    decisions,
  });
  if (plan.error) throw new Error(plan.error);
  const rate = opts.hourlyRate;
  if (plan.labourInserts.length && rate == null) throw new Error("Stundenansatz aus den Einstellungen prüfen");
  const catId = (name: string | null) => opts.categories.find((c) => c.name.toLowerCase() === (name ?? "").toLowerCase())?.id ?? null;

  // New and changed rows first; outdated rows go only after everything else is stored.
  if (plan.labourInserts.length) {
    const { error } = await supabase.from("labour_items").insert(plan.labourInserts.map((row, i) => ({
      job_id: jobId, description: row.description, hours: row.hours, hourly_rate: rate!, notes: row.notes, rubric: row.rubric, source: ESTIMATE_SOURCE, sort_order: (Date.now() % 1e9) + i,
    })));
    if (error) throw new Error(error.message);
  }
  if (plan.materialInserts.length) {
    const { error } = await supabase.from("material_requirements").insert(plan.materialInserts.map((row, i) => ({
      job_id: jobId, description: row.description, quantity: row.quantity, unit: row.unit, notes: row.notes, rubric: row.rubric,
      category_id: catId(row.category), preferred_brand: row.brand, dimensions: row.dimensions, finish: row.finish,
      status: "Offen", source: ESTIMATE_SOURCE, sort_order: (Date.now() % 1e9) + i,
    })));
    if (error) throw new Error(error.message);
  }
  for (const row of plan.labourUpdates) {
    const { error } = await supabase.from("labour_items").update({ hours: row.hours }).eq("id", row.id).eq("job_id", jobId).eq("source", ESTIMATE_SOURCE);
    if (error) throw new Error(error.message);
  }
  for (const row of plan.materialUpdates) {
    const { error } = await supabase.from("material_requirements").update({ quantity: row.quantity, unit: row.unit }).eq("id", row.id).eq("job_id", jobId).eq("source", ESTIMATE_SOURCE);
    if (error) throw new Error(error.message);
  }
  if (plan.labourDeletes.length) {
    const { error } = await supabase.from("labour_items").delete().in("id", plan.labourDeletes).eq("job_id", jobId).eq("source", ESTIMATE_SOURCE);
    if (error) throw new Error(error.message);
  }
  if (plan.materialDeletes.length) {
    const { error } = await supabase.from("material_requirements").delete().in("id", plan.materialDeletes).eq("job_id", jobId).eq("source", ESTIMATE_SOURCE);
    if (error) throw new Error(error.message);
  }
  const written = plan.labourInserts.length + plan.materialInserts.length + plan.labourUpdates.length + plan.materialUpdates.length + plan.labourDeletes.length + plan.materialDeletes.length;
  return { written, skipped: plan.skipped };
}
