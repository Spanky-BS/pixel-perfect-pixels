/**
 * Lossless Grobkosten analysis and the reviewable hand-off into the Offerte.
 * Pure: no AI call and no database access.
 */
import { ESTIMATE_SOURCE, EXECUTION_SOURCE } from "@/lib/app";
import { guessRubric } from "@/lib/rubrics";
import { sameUnit } from "@/lib/product-match";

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
export type AiMaterialSuggestion = {
  description: string;
  quantity: number;
  unit: string;
  note: string | null;
  category?: string | null;
  brand?: string | null;
  dimensions?: string | null;
  finish?: string | null;
};
export type StageDecision = "uebernommen" | "verworfen";
export type ProposalStage = "grobkosten" | "offerte";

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
  category: string | null;
  brand: string | null;
  dimensions: string | null;
  finish: string | null;
  suggestionIds: string[];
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

export function hasSeparatedEstimate(
  labour: Array<{ source?: string | null }>,
  material: Array<{ source?: string | null }>,
): boolean {
  return labour.some((row) => row.source === ESTIMATE_SOURCE) || material.some((row) => row.source === ESTIMATE_SOURCE);
}

/**
 * Grobkosten rows. Once a project has any estimate row, later offer rows never flow back,
 * even if the estimate contains only labour or only material. Historical projects without
 * estimate rows keep using their existing non-execution rows.
 */
export function estimateRows<T extends { source?: string | null }>(rows: T[], historicalFallback: boolean, separated = false): T[] {
  if (separated) return rows.filter((r) => r.source === ESTIMATE_SOURCE);
  const estimate = rows.filter((r) => r.source === ESTIMATE_SOURCE);
  if (estimate.length) return estimate;
  if (!historicalFallback) return [];
  return rows.filter((r) => r.source !== EXECUTION_SOURCE && r.source !== ESTIMATE_SOURCE);
}

export function decisionOf(payload: unknown, stage: ProposalStage): StageDecision | null {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const value = (payload as Record<string, unknown>)[stage === "grobkosten" ? "entscheid_grobkosten" : "entscheid_offerte"];
  return value === "uebernommen" || value === "verworfen" ? value : null;
}

export function suggestionOpenFor(payload: unknown, stage: ProposalStage): boolean {
  const decision = decisionOf(payload, stage);
  return decision !== "uebernommen" && decision !== "verworfen";
}

export function metaRecord(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
}

/** Stage decisions survive a new analysis because they live on the job meta row. */
export function stageDecisions(payload: unknown, stage: ProposalStage): Record<string, string> {
  const map = metaRecord(payload)[stage];
  if (!map || typeof map !== "object" || Array.isArray(map)) return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(map as Record<string, unknown>)) {
    if (value === "uebernommen" || value === "verworfen") out[key] = value;
  }
  return out;
}

export function mergeMetaPayload(previous: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  return { ...metaRecord(previous), ...patch };
}

export function isOfferRevision(payload: unknown): boolean {
  return metaRecord(payload)["ziel"] === "offerte";
}

export function proposalClosed(key: string, stage: ProposalStage, suggestionPayload: unknown, decisions: Record<string, string>): boolean {
  if (!suggestionOpenFor(suggestionPayload, stage)) return true;
  const decision = decisions[key];
  return decision === "uebernommen" || decision === "verworfen";
}

/** A new analysis replaces its own pending rows, but keeps an open offer revision. */
export function staleAnalysisIds(rows: Array<{ id: string; payload: unknown }>, insertedIds: string[]): string[] {
  return rows.filter((row) => !insertedIds.includes(row.id) && !isOfferRevision(row.payload)).map((row) => row.id);
}

export function latestRevisionStand(payloads: unknown[]): string | null {
  const stands = payloads.map((payload) => metaRecord(payload)["stand"]).filter((value): value is string => typeof value === "string" && value.length > 0);
  return stands.sort().at(-1) ?? null;
}

function sameNumber(a: number | null | undefined, b: number | null | undefined) {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return Math.abs(Number(a) - Number(b)) < 1e-6;
}

export function buildProposals(input: {
  labour: Array<AiLabourSuggestion & { suggestionIds?: string[] }>;
  material: Array<AiMaterialSuggestion & { suggestionIds?: string[] }>;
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
      category: null,
      brand: null,
      dimensions: null,
      finish: null,
      suggestionIds: item.suggestionIds ?? [],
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
    const proposed = item.unit.trim() || "Stk";
    const current = existing ? existing.unit || "Stk" : null;
    // A position with an assigned product keeps that product's unit; quantities are not converted.
    if (existing?.productId && current && !sameUnit(current, proposed)) continue;
    const unit = existing?.productId && current ? current : proposed;
    const action: ProposalAction = !existing
      ? "new"
      : sameNumber(existing.quantity, quantity) && current === unit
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
      category: item.category?.trim() || null,
      brand: item.brand?.trim() || null,
      dimensions: item.dimensions?.trim() || null,
      finish: item.finish?.trim() || null,
      suggestionIds: item.suggestionIds ?? [],
    });
  }
  return out;
}

export type AcceptChoice = { key: string; keep: boolean; hours?: number | null; quantity?: number | null };

export type AcceptPlan = {
  labourInserts: Array<{ description: string; hours: number; rubric: string; notes: string | null }>;
  materialInserts: Array<{
    description: string;
    quantity: number;
    unit: string;
    rubric: string;
    notes: string | null;
    category: string | null;
    brand: string | null;
    dimensions: string | null;
    finish: string | null;
  }>;
  acceptedKeys: string[];
  dismissedKeys: string[];
  labourUpdates: Array<{ id: string; hours: number }>;
  materialUpdates: Array<{ id: string; quantity: number; unit: string }>;
  error: string | null;
};

/** Existing positions stay unless the user explicitly accepts a proposed change. Prices are never copied. */
export function planAcceptance(proposals: PositionProposal[], choices: AcceptChoice[], target: "estimate" | "offer"): AcceptPlan {
  const chosen = new Map(choices.map((c) => [c.key, c]));
  const plan: AcceptPlan = { labourInserts: [], materialInserts: [], labourUpdates: [], materialUpdates: [], acceptedKeys: [], dismissedKeys: [], error: null };
  for (const proposal of proposals) {
    const choice = chosen.get(proposal.key);
    const keep = choice?.keep ?? proposal.action === "new";
    if (!keep) {
      plan.dismissedKeys.push(proposal.key);
      continue;
    }
    if (proposal.kind === "labour") {
      const hours = choice?.hours !== undefined ? choice.hours : proposal.hours;
      if (hours == null || !Number.isFinite(hours) || hours <= 0) {
        return { ...plan, error: `Stunden für «${proposal.description}» ergänzen.` };
      }
      if (proposal.action === "change" && proposal.existingId) plan.labourUpdates.push({ id: proposal.existingId, hours });
      else if (proposal.action === "new") plan.labourInserts.push({ description: proposal.description, hours, rubric: proposal.rubric, notes: proposal.note });
      plan.acceptedKeys.push(proposal.key);
    } else {
      const quantity = choice?.quantity !== undefined ? choice.quantity : proposal.quantity;
      if (quantity == null || !Number.isFinite(quantity) || quantity <= 0) {
        return { ...plan, error: `Menge für «${proposal.description}» ergänzen.` };
      }
      const unit = proposal.unit || "Stk";
      if (proposal.action === "change" && proposal.existingId) plan.materialUpdates.push({ id: proposal.existingId, quantity, unit });
      else if (proposal.action === "new") {
        plan.materialInserts.push({
          description: proposal.description,
          quantity,
          unit,
          rubric: proposal.rubric,
          notes: proposal.note,
          category: proposal.category,
          brand: proposal.brand,
          dimensions: proposal.dimensions,
          finish: proposal.finish,
        });
      }
      plan.acceptedKeys.push(proposal.key);
    }
  }
  void target;
  return plan;
}

/** Drop inserts that a previous partial save already stored. */
export function withoutSavedInserts(
  plan: AcceptPlan,
  existingLabour: Array<{ description: string }>,
  existingMaterial: Array<{ description: string }>,
): AcceptPlan {
  const labour = new Set(existingLabour.map((row) => positionKey("labour", row.description)));
  const material = new Set(existingMaterial.map((row) => positionKey("material", row.description)));
  return {
    ...plan,
    labourInserts: plan.labourInserts.filter((row) => !labour.has(positionKey("labour", row.description))),
    materialInserts: plan.materialInserts.filter((row) => !material.has(positionKey("material", row.description))),
  };
}

export type OfferProposalDraft = {
  labour: AiLabourSuggestion[];
  material: AiMaterialSuggestion[];
};

const MENTION_STOP = new Set(["oder", "eine", "einen", "einem", "einer", "und", "der", "die", "das", "den", "dem", "mit", "für", "von", "zum", "zur", "beim", "eine"]);

/** True when the instruction names this position clearly enough to change or restore it. */
export function instructionMentions(instruction: string, description: string): boolean {
  const text = instruction.trim().toLowerCase();
  const desc = description.trim().toLowerCase();
  if (!text || !desc) return false;
  if (text.includes(desc)) return true;
  const words = desc.split(/[^0-9a-zäöüß]+/i).filter((word) => word.length >= 2 && !MENTION_STOP.has(word));
  return words.some((word) => text.includes(word));
}

/** Use the hours and quantities the owner already set, and keep deselected lines aside. */
export function proposalForAdjustment(draft: OfferProposalDraft, choices: AcceptChoice[]): { active: OfferProposalDraft; dismissed: OfferProposalDraft } {
  const chosen = new Map(choices.map((choice) => [choice.key, choice]));
  const active: OfferProposalDraft = { labour: [], material: [] };
  const dismissed: OfferProposalDraft = { labour: [], material: [] };
  for (const row of draft.labour) {
    const choice = chosen.get(positionKey("labour", row.description));
    const next = { ...row, hours: choice?.hours !== undefined ? choice.hours : row.hours };
    if (choice?.keep === false) dismissed.labour.push(next);
    else active.labour.push(next);
  }
  for (const row of draft.material) {
    const choice = chosen.get(positionKey("material", row.description));
    const next = { ...row, quantity: choice?.quantity != null ? choice.quantity : row.quantity };
    if (choice?.keep === false) dismissed.material.push(next);
    else active.material.push(next);
  }
  return { active, dismissed };
}

/**
 * Keep manual hours and deselections after a further adjustment.
 * A deselected line returns only when the instruction names it.
 */
export function settleAdjustedProposal(input: {
  active: OfferProposalDraft;
  dismissed: OfferProposalDraft;
  revised: OfferProposalDraft;
  instruction: string;
}): { draft: OfferProposalDraft; dismissedKeys: string[] } {
  const activeLabour = new Map(input.active.labour.map((row) => [positionKey("labour", row.description), row]));
  const activeMaterial = new Map(input.active.material.map((row) => [positionKey("material", row.description), row]));
  const dismissedLabour = new Map(input.dismissed.labour.map((row) => [positionKey("labour", row.description), row]));
  const dismissedMaterial = new Map(input.dismissed.material.map((row) => [positionKey("material", row.description), row]));
  const restored = new Set<string>();
  const labour: AiLabourSuggestion[] = [];
  const material: AiMaterialSuggestion[] = [];

  for (const row of input.revised.labour) {
    const key = positionKey("labour", row.description);
    const previous = activeLabour.get(key);
    const dropped = dismissedLabour.get(key);
    if (dropped && !instructionMentions(input.instruction, row.description)) continue;
    if (dropped) restored.add(key);
    labour.push(!dropped && previous && !instructionMentions(input.instruction, row.description) ? { ...row, hours: previous.hours } : row);
  }
  for (const row of input.revised.material) {
    const key = positionKey("material", row.description);
    const previous = activeMaterial.get(key);
    const dropped = dismissedMaterial.get(key);
    if (dropped && !instructionMentions(input.instruction, row.description)) continue;
    if (dropped) restored.add(key);
    material.push(!dropped && previous && !instructionMentions(input.instruction, row.description) ? { ...row, quantity: previous.quantity, unit: previous.unit } : row);
  }

  const dismissedKeys: string[] = [];
  for (const row of input.dismissed.labour) {
    const key = positionKey("labour", row.description);
    if (restored.has(key)) continue;
    dismissedKeys.push(key);
    if (!labour.some((item) => positionKey("labour", item.description) === key)) labour.push(row);
  }
  for (const row of input.dismissed.material) {
    const key = positionKey("material", row.description);
    if (restored.has(key)) continue;
    dismissedKeys.push(key);
    if (!material.some((item) => positionKey("material", item.description) === key)) material.push(row);
  }
  return { draft: { labour, material }, dismissedKeys };
}

export type EstimateSectionWrite = { section: string; amount: number; existingId: string | null };

/** Reuse the estimate already stored for this job and fill only missing sections. */
export function planEstimateWrite(
  existing: { id: string; items: Array<{ id: string; section: string; description: string }> } | null,
  sections: string[],
  amounts: Record<string, number>,
): { estimateId: string | null; writes: EstimateSectionWrite[] } {
  return {
    estimateId: existing?.id ?? null,
    writes: sections.map((section) => ({
      section,
      amount: amounts[section] ?? 0,
      existingId: existing?.items.find((item) => item.section === section && item.description === section)?.id ?? null,
    })),
  };
}

/** Apply a revised open proposal. Saved positions are not part of this draft. */
export function revisedProposalOrKeep(current: OfferProposalDraft, revised: { unklar?: boolean; labour?: AiLabourSuggestion[]; material?: AiMaterialSuggestion[] }): { draft: OfferProposalDraft; changed: boolean; message: string | null } {
  if (revised.unklar) return { draft: current, changed: false, message: "Die Anweisung ist unklar. Der Vorschlag bleibt unverändert." };
  const labour = (revised.labour ?? []).filter((row) => row.description.trim());
  const material = (revised.material ?? []).filter((row) => row.description.trim());
  if (!labour.length && !material.length) return { draft: current, changed: false, message: "Keine klare Anpassung erkannt. Der Vorschlag bleibt unverändert." };
  return { draft: { labour, material }, changed: true, message: null };
}

export function offerMayChange(input: { locked: boolean; quotationStatuses: string[] }): boolean {
  if (input.locked) return false;
  return !input.quotationStatuses.some((status) => status === "Versendet" || status === "Bestätigt");
}

/** A failed or empty analysis must not produce deletes. */
export function analysisMayDeleteExisting(): false {
  return false;
}

export type AutoEstimatePlan = AcceptPlan & { labourDeletes: string[]; materialDeletes: string[]; skipped: string[] };

/**
 * One-click Grobkosten: the latest analysis becomes the Grobkosten working rows without a review step.
 * Only `source = estimate` rows are written, changed or replaced, so offer positions stay untouched.
 * Positions the owner decided by hand keep their decision, and an analysis without positions removes nothing.
 * Work without hours is left out instead of getting an invented duration.
 */
export function planAutoEstimate(input: {
  labour: AiLabourSuggestion[];
  material: AiMaterialSuggestion[];
  existingLabour: EstimateLabour[];
  existingMaterial: EstimateMaterial[];
  decisions: Record<string, string>;
}): AutoEstimatePlan {
  const ownLabour = input.existingLabour.filter((row) => row.source === ESTIMATE_SOURCE);
  const ownMaterial = input.existingMaterial.filter((row) => row.source === ESTIMATE_SOURCE);
  const decided = (key: string) => input.decisions[key] === "uebernommen" || input.decisions[key] === "verworfen";
  const proposals = buildProposals({ labour: input.labour, material: input.material, existingLabour: ownLabour, existingMaterial: ownMaterial })
    .filter((proposal) => !decided(proposal.key));
  const skipped = proposals.filter((p) => p.kind === "labour" && p.hours == null).map((p) => p.description);
  const usable = proposals.filter((p) => p.kind !== "labour" || p.hours != null);
  const plan = planAcceptance(usable, usable.map((p) => ({ key: p.key, keep: true })), "estimate");

  const current = new Set([
    ...input.labour.filter((row) => row.description.trim()).map((row) => positionKey("labour", row.description)),
    ...input.material.filter((row) => row.description.trim()).map((row) => positionKey("material", row.description)),
  ]);
  const replace = current.size > 0;
  // buildProposals matches the last row of a name; older copies of it are duplicates.
  const target = new Map([
    ...ownLabour.map((row) => [positionKey("labour", row.description), row.id] as const),
    ...ownMaterial.map((row) => [positionKey("material", row.description), row.id] as const),
  ]);
  const stale = (kind: "labour" | "material", row: { id?: string; description: string }) => {
    const key = positionKey(kind, row.description);
    return !!row.id && (!current.has(key) || target.get(key) !== row.id) && input.decisions[key] !== "uebernommen";
  };
  return {
    ...plan,
    skipped,
    labourDeletes: replace ? ownLabour.filter((row) => stale("labour", row)).map((row) => row.id!) : [],
    materialDeletes: replace ? ownMaterial.filter((row) => !row.productId && stale("material", row)).map((row) => row.id!) : [],
  };
}

type AnalysisRow = { beschreibung: string; raum?: string | undefined; notiz?: string | undefined };

const ROOM_NAME = /(?:^|[\s-])(?:bad|badezimmer|gäste-?wc|gaeste-?wc|gäste-?bad|gaeste-?bad|gästebad|gaestebad|duschbad|dusche|wc|toilette|küche|kueche|keller|waschkeller|waschkueche|waschküche|wohnung|zimmer|raum|og|eg|dg|ug|obergeschoss|erdgeschoss|dachgeschoss|untergeschoss|stock|etage)(?:$|[\s\d-])/i;

/** The room a position explicitly names, or null when it is unclear. */
function explicitRoom(row: AnalysisRow): string | null {
  const clean = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
  const given = row.raum?.trim();
  if (given) return clean(given);
  const description = row.beschreibung.trim();
  const tagged = (description.match(/\(([^()]+)\)\s*$/)?.[1] ?? description.match(/^([^:]{2,40}):\s*\S/)?.[1])?.trim();
  if (!tagged || /^(wc|dusche|toilette|raum|zimmer)$/i.test(tagged)) return null;
  return ROOM_NAME.test(tagged) ? clean(tagged) : null;
}

/**
 * Gives every position of one analysis its own name. An identical position in the same explicit room is kept once. The room is added when given, and positions
 * that still share a name are told apart by their note or a running number, so separate work in
 * several rooms is kept. The same analysis always yields the same names.
 */
export function distinctAnalysisRows<T extends AnalysisRow>(kind: "labour" | "material", rows: T[]): T[] {
  const seen = new Set<string>();
  const unique = rows.filter((row) => {
    const room = explicitRoom(row);
    if (!room) return true;
    const content = Object.entries(row)
      .filter(([key, value]) => key !== "sicherheit" && key !== "raum" && value != null && value !== "")
      .map(([key, value]) => [key, typeof value === "string" ? value.trim().toLowerCase().replace(/\s+/g, " ") : value])
      .sort(([a], [b]) => String(a).localeCompare(String(b)));
    const key = JSON.stringify([room, content]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const named = unique.map((row) => {
    const description = row.beschreibung.trim();
    const room = row.raum?.trim();
    const words = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9äöü-]+/g, " ").trim()} `;
    const tagged = !!room && (description.toLowerCase().includes(`(${room.toLowerCase()})`) || description.toLowerCase().startsWith(`${room.toLowerCase()}:`)
      || (room.includes(" ") && words(description).includes(words(room)))
      || ["im", "in", "beim", "am"].some((p) => words(description).includes(` ${p}${words(room)}`)));
    if (!room || tagged) return { ...row, beschreibung: description };
    return { ...row, beschreibung: `${description} (${room})` };
  });
  const groups = new Map<string, T[]>();
  for (const row of named) {
    const key = positionKey(kind, row.beschreibung);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const taken = new Set(groups.keys());
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const notes = group.map((row) => row.notiz?.trim() ?? "");
    const byNote = notes.every((n) => n && n.length <= 40) && new Set(notes.map((n) => n.toLowerCase())).size === group.length;
    group.forEach((row, i) => {
      const base = row.beschreibung;
      let next = `${base} (${byNote ? notes[i] : i + 1})`;
      for (let n = i + 1; taken.has(positionKey(kind, next)); n++) next = `${base} (${n})`;
      taken.add(positionKey(kind, next));
      row.beschreibung = next;
    });
  }
  return named;
}

const BASELINE = "\n[berechnet:";
const MANUAL = "_manuell";

/** Remembers the calculated amounts and the sections the owner corrected. */
export function estimateNotes(text: string, calculated: Record<string, number>, manual: string[] = []) {
  return `${text}${BASELINE}${JSON.stringify(manual.length ? { ...calculated, [MANUAL]: manual } : calculated)}]`;
}

function storedBaseline(notes: string | null | undefined): Record<string, unknown> | null {
  const at = notes?.lastIndexOf(BASELINE) ?? -1;
  if (!notes || at < 0 || !notes.endsWith("]")) return null;
  try {
    const value = JSON.parse(notes.slice(at + BASELINE.length, -1)) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export function calculatedAmounts(notes: string | null | undefined): Record<string, number> | null {
  const value = storedBaseline(notes);
  if (!value) return null;
  return Object.fromEntries(Object.entries(value).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1])));
}

/**
 * Sections a new analysis writes. A section the owner changed, renamed or removed keeps that
 * correction across later analyses. Older estimates without a stored calculation are compared with
 * `legacy`, the amounts their previous positions give.
 */
export function keepManualSections(
  sections: string[],
  amounts: Record<string, number>,
  existing: { notes?: string | null; items: Array<{ section: string; description: string; amount: number }> } | null,
  legacy?: Record<string, number>,
): { writes: Array<{ section: string; amount: number }>; kept: string[] } {
  const stored = storedBaseline(existing?.notes);
  const before = calculatedAmounts(existing?.notes);
  const remembered = Array.isArray(stored?.[MANUAL]) ? new Set((stored[MANUAL] as unknown[]).filter((v): v is string => typeof v === "string")) : new Set<string>();
  const legacyItems = !!existing && !before && existing.items.some((row) => sections.includes(row.section) && (row.section !== "Sonstiges" || row.description === row.section));
  const writes: Array<{ section: string; amount: number }> = [];
  const kept: string[] = [];
  for (const section of sections) {
    const amount = amounts[section] ?? 0;
    const previous = before ? before[section] : legacyItems ? legacy?.[section] ?? 0 : undefined;
    if (existing && (previous != null || remembered.has(section))) {
      const item = existing.items.find((row) => row.section === section && row.description === section);
      if (!item) {
        kept.push(section);
        continue;
      }
      if (remembered.has(section) || !sameNumber(Number(item.amount), previous)) {
        kept.push(section);
        writes.push({ section, amount: Number(item.amount) });
        continue;
      }
    }
    writes.push({ section, amount });
  }
  return { writes, kept };
}
