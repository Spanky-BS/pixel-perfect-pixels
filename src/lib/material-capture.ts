/** Assigns AI-captured material to known products or offer positions (pure). */
import { isOfferMaterial } from "@/lib/app";
import { round2 } from "@/lib/money";
import { canonicalUnit, findProductMatch, type MatchCandidate } from "@/lib/product-match";
import { unitSalesPrice } from "@/lib/products";

type Captured = { beschreibung?: string | null | undefined; menge?: number | null | undefined; einheit?: string | null | undefined };

export type LibraryProduct = MatchCandidate & { sales_price: number | null; purchase_price: number | null; markup: number | null };

/** Existing sales price rule with the settings markup. Without known settings no markup is assumed. */
export function librarySalesPrice(p: Pick<LibraryProduct, "sales_price" | "purchase_price" | "markup">, markup: number | null | undefined) {
  if (p.sales_price == null && p.markup == null && (markup == null || !Number.isFinite(Number(markup)))) return null;
  const vk = unitSalesPrice(p, Number(markup ?? 0));
  return vk == null || !Number.isFinite(vk) ? null : round2(vk);
}

const quantityOf = (m: Captured) => (m.menge && m.menge > 0 ? m.menge : 1);

export function serviceMaterial(rows: Captured[], products: LibraryProduct[], markup: number | null | undefined) {
  return rows.filter((m) => (m.beschreibung ?? "").trim()).map((m) => {
    const description = String(m.beschreibung).trim();
    const stated = m.einheit?.trim() || null;
    const hit = findProductMatch({ description, unit: stated }, products);
    return {
      description,
      quantity: quantityOf(m),
      unit: canonicalUnit(hit?.unit ?? stated) ?? "Stk",
      productId: hit?.id ?? null,
      productName: hit?.name ?? null,
      salesPrice: hit ? librarySalesPrice(hit, markup) : null,
    };
  });
}

export type OfferMaterialRow = {
  id: string;
  description: string;
  unit: string;
  source?: string | null;
  preferred_brand?: string | null;
  dimensions?: string | null;
  finish?: string | null;
  products?: { name: string; description?: string | null; manufacturer?: string | null; manufacturer_article_no?: string | null; supplier_article_no?: string | null; supplier_name?: string | null } | null;
};

export function executionMaterial(rows: Captured[], materials: OfferMaterialRow[]) {
  const offer = materials.filter(isOfferMaterial);
  const candidates = offer.map((m) => {
    const p = m.products ?? null;
    const extra = [m.dimensions, m.finish, p?.name, p?.description].filter((v) => v?.trim()).join(" ");
    return {
      id: m.id,
      name: m.description,
      description: extra || null,
      unit: m.unit,
      manufacturer: m.preferred_brand ?? p?.manufacturer ?? null,
      manufacturer_article_no: p?.manufacturer_article_no ?? null,
      supplier_article_no: p?.supplier_article_no ?? null,
      supplier_name: p?.supplier_name ?? null,
      row: m,
    };
  });
  const out: Array<{ materialId: string | null; description: string; quantity: number; unit: string }> = [];
  for (const m of rows) {
    const description = (m.beschreibung ?? "").trim();
    if (!description) continue;
    const stated = m.einheit?.trim() || null;
    const hit = findProductMatch({ description, unit: stated }, candidates, { positions: true })?.row ?? null;
    const quantity = quantityOf(m);
    if (hit) {
      // The actual quantity is stored once per position, so repeated mentions add up.
      const same = out.find((o) => o.materialId === hit.id);
      if (same) same.quantity += quantity;
      else out.push({ materialId: hit.id, description: hit.description, quantity, unit: hit.unit });
      continue;
    }
    out.push({ materialId: null, description, quantity, unit: canonicalUnit(stated) ?? "Stk" });
  }
  return out;
}
