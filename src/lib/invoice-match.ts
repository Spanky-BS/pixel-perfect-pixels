import type { Product } from "@/lib/products";
import { candidateText, canonicalUnit, compareFeatures, distinctProducts, manufacturerArticle, productFeatures, sameUnit, wordCoverage } from "@/lib/product-match";

export type MatchKind = "exact_match" | "probable_match" | "new_product" | "price_change";

export type InvoiceLineMatchInput = {
  description: string;
  manufacturer: string | null;
  manufacturer_article_no: string | null;
  supplier_article_no: string | null;
  supplier_name: string | null;
  unit_price: number | null;
  unit?: string | null;
};

export type LineMatch = {
  kind: MatchKind;
  product: Product | null;
  reasons: string[];
  oldPrice: number | null;
  newPrice: number | null;
  changePct: number | null;
};

const PRICE_PCT = 1.5;
const PRICE_ABS = 0.5;

export function normArt(v: string | null | undefined) {
  return (v ?? "").replace(/[\s.\-/]/g, "").toLowerCase();
}

function normText(v: string | null | undefined) {
  return (v ?? "").trim().toLowerCase();
}

export function nameOverlap(a: string, b: string) {
  const tok = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9äöüéèà]/gi, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2);
  const ta = new Set(tok(a));
  const tb = new Set(tok(b));
  if (!ta.size || !tb.size) return 0;
  let n = 0;
  ta.forEach((w) => {
    if (tb.has(w)) n += 1;
  });
  return n / Math.max(ta.size, tb.size);
}

export function priceChanged(oldPrice: number | null, newPrice: number | null) {
  if (oldPrice == null || newPrice == null) return false;
  const delta = Math.abs(newPrice - oldPrice);
  if (delta < PRICE_ABS) return false;
  if (oldPrice === 0) return delta >= PRICE_ABS;
  return (delta / oldPrice) * 100 >= PRICE_PCT;
}

export function changePct(oldPrice: number | null, newPrice: number | null) {
  if (oldPrice == null || newPrice == null || oldPrice === 0) return null;
  return Math.round(((newPrice - oldPrice) / oldPrice) * 1000) / 10;
}

function sameCompany(a: string | null | undefined, b: string | null | undefined) {
  const x = normText(a), y = normText(b);
  return !!x && !!y && (x === y || x.includes(y) || y.includes(x));
}

const newest = (rows: Product[]) => [...rows].sort((a, b) => (b.updated_at || b.created_at || "").localeCompare(a.updated_at || a.created_at || ""))[0]!;

/** Why an invoice price cannot be compared with a product, or null when it can. */
export function invoicePriceConflict(line: Pick<InvoiceLineMatchInput, "description" | "unit">, p: Pick<Product, "name" | "description" | "unit">): string | null {
  if (line.unit?.trim() && !sameUnit(line.unit, p.unit)) return `andere Einheit (${line.unit} statt ${p.unit})`;
  const wanted = productFeatures(line.description ?? "");
  const have = productFeatures(candidateText(p));
  const cmp = compareFeatures(wanted, have);
  if (cmp.conflict) return `${cmp.conflict} weicht ab`;
  const unit = canonicalUnit(p.unit);
  if (wanted.pack !== have.pack && (!wanted.pack || !have.pack) && unit !== "Pkg" && unit !== "Karton") return "Verpackung weicht ab";
  return null;
}

export function matchInvoiceLine(line: InvoiceLineMatchInput, products: Product[]): LineMatch {
  const mfrNo = normArt(line.manufacturer_article_no);
  const supNo = normArt(line.supplier_article_no);
  const supplier = normText(line.supplier_name);
  const mfr = normText(line.manufacturer);
  const desc = line.description.trim();
  const wanted = productFeatures(desc);
  const none: LineMatch = { kind: "new_product", product: null, reasons: [], oldPrice: null, newPrice: line.unit_price, changePct: null };
  const priceOf = (p: Product) => (p.purchase_price != null ? Number(p.purchase_price) : null);
  const unitDiffers = (p: Product) => !!line.unit?.trim() && !sameUnit(line.unit, p.unit);
  const result = (kind: MatchKind, p: Product, reasons: string[]): LineMatch => {
    const oldP = priceOf(p);
    return { kind, product: p, reasons, oldPrice: oldP, newPrice: line.unit_price, changePct: unitDiffers(p) ? null : changePct(oldP, line.unit_price) };
  };

  const byNumber = (rows: Product[], reasons: string[]): LineMatch | null => {
    if (!rows.length) return null;
    const fitting = rows.filter((p) => !unitDiffers(p));
    const compatible = fitting.filter((x) => !invoicePriceConflict(line, x));
    const p = newest(compatible.length ? compatible : fitting.length ? fitting : rows);
    const conflict = invoicePriceConflict(line, p);
    if (conflict) return result("probable_match", p, [...reasons, conflict]);
    return result(priceChanged(priceOf(p), line.unit_price) ? "price_change" : "exact_match", p, reasons);
  };

  if (mfrNo) {
    const rows = products.filter((p) => normArt(p.manufacturer_article_no) === mfrNo && (!mfr || !p.manufacturer || sameCompany(p.manufacturer, mfr)));
    const makers = new Set(rows.map((p) => normText(p.manufacturer)).filter(Boolean));
    if (makers.size > 1 && !mfr) return none;
    const hit = byNumber(rows, ["Hersteller-Art.-Nr. identisch"]);
    if (hit) return hit;
  }

  if (supNo) {
    const rows = products.filter((p) => normArt(p.supplier_article_no) === supNo && (!supplier || !p.supplier_name || sameCompany(p.supplier_name, supplier))
      && !(mfrNo && normArt(p.manufacturer_article_no) && normArt(p.manufacturer_article_no) !== mfrNo));
    const sellers = new Set(rows.map((p) => normText(p.supplier_name)).filter(Boolean));
    if (sellers.size > 1 && !supplier) return none;
    const hit = byNumber(rows, supplier ? ["Lieferanten-Art.-Nr. identisch", "gleicher Lieferant"] : ["Lieferanten-Art.-Nr. identisch"]);
    if (hit) return hit;
  }

  const scored: Array<{ p: Product; score: number; reasons: string[] }> = [];
  for (const p of distinctProducts(products)) {
    // Different article numbers name different articles.
    if (mfrNo && normArt(p.manufacturer_article_no) && normArt(p.manufacturer_article_no) !== mfrNo) continue;
    if (supNo && normArt(p.supplier_article_no) && normArt(p.supplier_article_no) !== supNo && (!supplier || !p.supplier_name || sameCompany(p.supplier_name, supplier))) continue;
    if (mfr && p.manufacturer && !sameCompany(p.manufacturer, mfr)) continue;
    if (unitDiffers(p)) continue;
    const reasons: string[] = [];
    let score = 0;
    if (mfr && normText(p.manufacturer) === mfr) {
      reasons.push("gleicher Hersteller");
      score += 0.35;
    }
    if (supplier && p.supplier_name && (normText(p.supplier_name) === supplier || normText(p.supplier_name).includes(supplier))) {
      reasons.push("gleicher Lieferant");
      score += 0.15;
    }
    if (invoicePriceConflict(line, p)) continue;
    const features = productFeatures(candidateText(p));
    const cmp = compareFeatures(wanted, features);
    const nameWords = productFeatures(p.name).words;
    const overlap = Math.max(nameOverlap(desc, [p.name, p.description].filter(Boolean).join(" ")), nameOverlap(desc, p.name));
    const coverage = Math.min(wordCoverage(wanted.words, [...nameWords, ...features.words]), wordCoverage(nameWords, wanted.words));
    const similar = Math.max(overlap, coverage >= 0.75 ? coverage : 0);
    if (similar < 0.45) continue;
    reasons.push("ähnliche Bezeichnung");
    score += similar * 0.5;
    if (cmp.shared) {
      reasons.push("gleiche Merkmale");
      score += Math.min(0.2, cmp.shared * 0.1);
    }
    if (cmp.missing) score -= 0.1;
    scored.push({ p, score, reasons });
  }
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best || best.score < 0.55) return none;
  const second = scored[1];
  if (second && second.score >= best.score - 0.05) {
    const a = best.p.manufacturer?.trim() ? manufacturerArticle(best.p) : null;
    if (!a || a !== manufacturerArticle(second.p)) return none;
  }
  return result("probable_match", best.p, best.reasons);
}
