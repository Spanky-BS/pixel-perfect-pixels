/**
 * Decisions about offer material quantities. actual_quantity historically held plain actual
 * quantities, so a deviation is only billed after it was deliberately recorded as agreed.
 * Decision and agreed quantity are stored together as a hidden entry in jobs.offer_text_rows;
 * actual_quantity itself is left as it is.
 */
export type MaterialChangeDecision = "agreed" | "internal";
export type MaterialChangeState = "none" | "unreviewed" | MaterialChangeDecision;
export type MaterialChangeEntry = {
  style: "material_change";
  material_id: string;
  /** actual_quantity this decision refers to. */
  quantity: number | null;
  decision: MaterialChangeDecision;
  /** Agreed quantity. Entries without it bill quantity. */
  billed?: number;
};
type MaterialLike = { id?: string | null; quantity: number | string; actual_quantity?: number | string | null; source?: string | null };

const finite = (v: unknown) => v != null && v !== "" && Number.isFinite(Number(v));
const actualOf = (m: MaterialLike) => (m.actual_quantity == null ? null : Number(m.actual_quantity));

function isEntry(value: unknown): value is MaterialChangeEntry {
  if (!value || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  return e["style"] === "material_change" && typeof e["material_id"] === "string" && (e["quantity"] === null || finite(e["quantity"]))
    && (e["decision"] === "agreed" || e["decision"] === "internal")
    && (e["billed"] === undefined || finite(e["billed"]))
    && (e["quantity"] !== null || (e["decision"] === "agreed" && e["billed"] !== undefined));
}

export function materialChangeEntries(value: unknown): MaterialChangeEntry[] {
  return Array.isArray(value) ? value.filter(isEntry) : [];
}

export function storedMaterialChange(value: unknown, materialId: string): MaterialChangeEntry | null {
  return materialChangeEntries(value).find((e) => e.material_id === materialId) ?? null;
}

export function materialChangeEntry(m: MaterialLike, decisions: unknown): MaterialChangeEntry | undefined {
  if (!m.id) return undefined;
  const actual = actualOf(m);
  return materialChangeEntries(decisions).find((e) => e.material_id === m.id && (e.quantity == null ? null : Number(e.quantity)) === actual);
}

export function materialChangeState(m: MaterialLike, decisions: unknown): MaterialChangeState {
  if (m.source === "execution" || m.source === "estimate") return "none";
  const entry = materialChangeEntry(m, decisions);
  if (entry) return entry.decision;
  const actual = actualOf(m);
  return actual == null || actual === Number(m.quantity) ? "none" : "unreviewed";
}

/** Quantity billed for offer material. */
export function billedOfferQuantity(m: MaterialLike, decisions: unknown): number | string {
  const entry = materialChangeState(m, decisions) === "agreed" ? materialChangeEntry(m, decisions) : undefined;
  return entry ? entry.billed ?? m.actual_quantity! : m.quantity;
}

export function materialChange(materialId: string, decision: MaterialChangeDecision, actual: number | null, billed?: number): MaterialChangeEntry {
  return { style: "material_change", material_id: materialId, quantity: actual, decision, ...(billed != null ? { billed } : {}) };
}

/** Entry that bills `billed` for this position, or none when the offered quantity applies unchanged. */
export function agreedMaterialChange(m: MaterialLike & { id: string }, billed: number): MaterialChangeEntry | null {
  const actual = actualOf(m);
  const offered = Number(m.quantity);
  if (billed !== offered) return materialChange(m.id, "agreed", actual, billed);
  // A stored deviation stays, marked as internal, so it is not asked about again.
  return actual == null || actual === offered ? null : materialChange(m.id, "internal", actual);
}

export function sameMaterialChange(a: MaterialChangeEntry | null, b: MaterialChangeEntry | null) {
  if (!a || !b) return a === b;
  const num = (v: unknown) => (v == null ? null : Number(v));
  const billed = (e: MaterialChangeEntry) => (e.decision === "agreed" ? num(e.billed ?? e.quantity) : null);
  return a.material_id === b.material_id && a.decision === b.decision && num(a.quantity) === num(b.quantity) && billed(a) === billed(b);
}

/** Replaces the decision of one position and keeps every other stored entry. */
export function withMaterialChangeEntry(value: unknown, materialId: string, entry: MaterialChangeEntry | null): unknown[] {
  const list = (Array.isArray(value) ? value : []).filter((e) => !(isEntry(e) && e.material_id === materialId));
  return entry ? [...list, entry] : list;
}

export function withMaterialChange(value: unknown, materialId: string, decision: MaterialChangeDecision | null, quantity: number | null = 0, billed?: number): unknown[] {
  return withMaterialChangeEntry(value, materialId, decision ? materialChange(materialId, decision, quantity, billed) : null);
}
