/**
 * Lossless Grobkosten analysis and the reviewable hand-off into the Offerte.
 * Pure: no AI call and no database access.
 */
import { ESTIMATE_SOURCE, EXECUTION_SOURCE } from "@/lib/app";
import { guessRubric } from "@/lib/rubrics";

export type SourceStamp = {
  id: string;
  analyzedAt: string | null;
  updatedAt?: string | null;
  text?: string | null;
};

export type EstimateLabour = {
  id?: string;
  description: string;
  hours: number | null;
  source?: string | null;
};

export type EstimateMaterial = {
  id?: string;
  description: string;
  quantity: number;
  unit: string;
  source?: string | null;
  productId?: string | null;
};

export type AiLabourSuggestion = { description: string; hours: number | null; note: string | null };
export type AiMaterialSuggestion = { description: string; quantity: number; unit: string; note: string | null };

export type ProposalKind = "labour" | "material" | "open";
export type ProposalAction = "new" | "change" | "same";

export type PositionProposal = {
  key: string;
  kind: "labour" | "material";
  action: ProposalAction;
  description: string;
  hours: number | null;
  quantity: number | null;
  unit: string | null;
  rubric: string;
  existingId: string | null;
  currentHours: number | null;
  currentQuantity: number | null;
  note: string | null;
};

export const positionKey = (kind: string, description: string) =>
  `${kind}:${description.trim().toLowerCase().replace(/\s+/g, " ")}`;

export function sourcesFingerprint(input: {
  title?: string | null;
  notes?: string | null;
  problem?: string | null;
  request?: string | null;
  captures: SourceStamp[];
}): string {
  const parts = [
    input.title ?? "",
    input.notes ?? "",
    input.problem ?? "",
    input.request ?? "",
    ...input.captures
      .map((c) => `${c.id}|${c.updatedAt ?? ""}|${(c.text ?? "").trim()}`)
      .sort(),
  ];
  return parts.join("\n");
}

/** True when every capture was analysed after its last change and the stored fingerprint still matches. */
export function sourcesUnchanged(captures: SourceStamp[], storedFingerprint: string | null, currentFingerprint: string): boolean {
  if (!captures.length || !storedFingerprint || storedFingerprint !== currentFingerprint) return false;
  return captures.every((c) => {
    if (!c.analyzedAt) return false;
    if (c.updatedAt && c.updatedAt > c.analyzedAt) return false;
    return true;
  });
}

export function estimateRows<T extends { source?: string | null }>(rows: T[], historicalFallback: boolean): T[] {
  const estimate = rows.filter((r) => r.source === ESTIMATE_SOURCE);
  if (estimate.length) return estimate;
  if (!historicalFallback) return [];
  return rows.filter((r) => r.source !== EXECUTION_SOURCE && r.source !== ESTIMATE_SOURCE);
}

function sameNumber(a: number | null | undefined, b: number | null | undefined) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(Number(a) - Number(b)) < 1e-6;
}

export function buildProposals(input: {
  labour: AiLabourSuggestion[];
  material: AiMaterialSuggestion[];
  existingLabour: EstimateLabour[];
  existingMaterial: EstimateMaterial[];
}): PositionProposal[] {
  const labourByKey = new Map(input.existingLabour.map((row) => [positionKey("labour", row.description), row]));
  const materialByKey = new Map(input.existingMaterial.map((row) => [positionKey("material", row.description), row]));
  const seen = new Set<string>();
  const out: PositionProposal[] = [];

  for (const item of input.labour) {
    const description = item.description.trim();
    if (!description) continue;
    const key = positionKey("labour", description);
    if (seen.has(key)) continue;
    seen.add(key);
    const existing = labourByKey.get(key);
    const hours = item.hours != null && Number.isFinite(item.hours) && item.hours > 0 ? item.hours : null;
    const action: ProposalAction = !existing ? "new" : sameNumber(existing.hours, hours) ? "same" : "change";
    if (action === "same") continue;
    out.push({
      key,
      kind: "labour",
      action,
      description,
      hours,
      quantity: null,
      unit: null,
      rubric: guessRubric(description),
      existingId: existing?.id ?? null,
      currentHours: existing?.hours ?? null,
      currentQuantity: null,
      note: item.note,
    });
  }

  for (const item of input.material) {
    const description = item.description.trim();
    if (!description) continue;
    const key = positionKey("material", description);
    if (seen.has(key)) continue;
    seen.add(key);
    const existing = materialByKey.get(key);
    const quantity = Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 1;
    const unit = item.unit.trim() || "Stk";
    const action: ProposalAction = !existing
      ? "new"
      : sameNumber(existing.quantity, quantity) && (existing.unit || "Stk") === unit
        ? "same"
        : "change";
    if (action === "same") continue;
    out.push({
      key,
      kind: "material",
      action,
      description,
      hours: null,
      quantity,
      unit,
      rubric: guessRubric(description),
      existingId: existing?.id ?? null,
      currentHours: null,
      currentQuantity: existing?.quantity ?? null,
      note: item.note,
    });
  }
  return out;
}

export type AcceptChoice = { key: string; keep: boolean; hours?: number | null; quantity?: number | null };

export type AcceptPlan = {
  labourInserts: Array<{ description: string; hours: number; rubric: string; notes: string | null }>;
  materialInserts: Array<{ description: string; quantity: number; unit: string; rubric: string; notes: string | null }>;
  labourUpdates: Array<{ id: string; hours: number }>;
  materialUpdates: Array<{ id: string; quantity: number; unit: string }>;
  error: string | null;
};

/** Existing positions stay unless the user explicitly accepts a proposed change. Prices are never copied. */
export function planAcceptance(proposals: PositionProposal[], choices: AcceptChoice[], target: "estimate" | "offer"): AcceptPlan {
  const chosen = new Map(choices.map((c) => [c.key, c]));
  const plan: AcceptPlan = { labourInserts: [], materialInserts: [], labourUpdates: [], materialUpdates: [], error: null };
  for (const proposal of proposals) {
    const choice = chosen.get(proposal.key);
    const keep = choice?.keep ?? proposal.action === "new";
    if (!keep) continue;
    if (proposal.kind === "labour") {
      const hours = choice?.hours !== undefined ? choice.hours : proposal.hours;
      if (hours == null || !Number.isFinite(hours) || hours <= 0) {
        return { ...plan, error: `Stunden für «${proposal.description}» ergänzen.` };
      }
      if (proposal.action === "change" && proposal.existingId) plan.labourUpdates.push({ id: proposal.existingId, hours });
      else if (proposal.action === "new") plan.labourInserts.push({ description: proposal.description, hours, rubric: proposal.rubric, notes: proposal.note });
    } else {
      const quantity = choice?.quantity !== undefined ? choice.quantity : proposal.quantity;
      if (quantity == null || !Number.isFinite(quantity) || quantity <= 0) {
        return { ...plan, error: `Menge für «${proposal.description}» ergänzen.` };
      }
      const unit = proposal.unit || "Stk";
      if (proposal.action === "change" && proposal.existingId) plan.materialUpdates.push({ id: proposal.existingId, quantity, unit });
      else if (proposal.action === "new") plan.materialInserts.push({ description: proposal.description, quantity, unit, rubric: proposal.rubric, notes: proposal.note });
    }
  }
  void target;
  return plan;
}

export function offerMayChange(input: { locked: boolean; quotationStatuses: string[] }): boolean {
  if (input.locked) return false;
  return !input.quotationStatuses.some((status) => status === "Versendet" || status === "Bestätigt");
}

/** A failed or empty analysis must not produce deletes. */
export function analysisMayDeleteExisting(): false {
  return false;
}
