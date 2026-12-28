/**
 * Decisions about actual_quantity on offer material. Historically that column held plain actual
 * quantities, so a deviation is only billed after it was deliberately recorded as agreed.
 * Decisions live as hidden entries in jobs.offer_text_rows.
 */
export type MaterialChangeDecision = "agreed" | "internal";
export type MaterialChangeState = "none" | "unreviewed" | MaterialChangeDecision;
type Entry = {
  style: "material_change";
  material_id: string;
  /** actual_quantity this decision refers to. */
  quantity: number;
  decision: MaterialChangeDecision;
  /** Agreed quantity when actual_quantity keeps an earlier internal value. */
  billed?: number;
};
type MaterialLike = { id?: string | null; quantity: number | string; actual_quantity?: number | string | null; source?: string | null };

function isEntry(value: unknown): value is Entry {
  if (!value || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  return e["style"] === "material_change" && typeof e["material_id"] === "string" && Number.isFinite(Number(e["quantity"]))
    && (e["decision"] === "agreed" || e["decision"] === "internal")
    && (e["billed"] === undefined || Number.isFinite(Number(e["billed"])));
}

export function materialChangeEntries(value: unknown): Entry[] {
  return Array.isArray(value) ? value.filter(isEntry) : [];
}

export function materialChangeEntry(m: MaterialLike, decisions: unknown): Entry | undefined {
  if (!m.id || m.actual_quantity == null) return undefined;
  const actual = Number(m.actual_quantity);
  return materialChangeEntries(decisions).find((e) => e.material_id === m.id && Number(e.quantity) === actual);
}

export function materialChangeState(m: MaterialLike, decisions: unknown): MaterialChangeState {
  if (m.source === "execution" || m.source === "estimate" || m.actual_quantity == null) return "none";
  const entry = materialChangeEntry(m, decisions);
  if (entry) return entry.decision;
  return Number(m.actual_quantity) === Number(m.quantity) ? "none" : "unreviewed";
}

/** Quantity billed for offer material. */
export function billedOfferQuantity(m: MaterialLike, decisions: unknown): number | string {
  const entry = materialChangeState(m, decisions) === "agreed" ? materialChangeEntry(m, decisions) : undefined;
  return entry ? entry.billed ?? m.actual_quantity! : m.quantity;
}

/** Replaces the decision of one position and keeps every other stored entry. */
export function withMaterialChange(value: unknown, materialId: string, decision: MaterialChangeDecision | null, quantity = 0, billed?: number): unknown[] {
  const list = (Array.isArray(value) ? value : []).filter((e) => !(isEntry(e) && e.material_id === materialId));
  if (!decision) return list;
  const entry: Entry = { style: "material_change", material_id: materialId, quantity, decision, ...(billed != null ? { billed } : {}) };
  return [...list, entry];
}
