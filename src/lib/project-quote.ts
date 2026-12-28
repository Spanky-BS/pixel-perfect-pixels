import { isOfferMaterial, isQuotedLabour, type Labour, type Material } from "@/lib/app";
import { discountPercent, discountedAmount } from "@/lib/discount";
import { classifyHourlyRate, discountAmount, documentRateBlockReason, documentTotals, isBillablePrice, isBillableQuantity, lineAmount, sumAmounts } from "@/lib/money";
import { unitSalesPrice, type Product } from "@/lib/products";

export function linkedProduct(row: { products?: Product | Product[] | null }): Product | null {
  const p = row.products;
  if (!p) return null;
  return Array.isArray(p) ? p[0] ?? null : p;
}

export function labourQuoteAmount(l: Pick<Labour, "hours" | "hourly_rate">) {
  if (!isBillableQuantity(l.hours)) return null;
  const rate = classifyHourlyRate(l.hourly_rate);
  if (rate.rate == null) return null;
  return lineAmount(Number(l.hours), rate.rate);
}

export function quotedLabour(list: Labour[] | null | undefined) {
  return (list ?? []).filter(isQuotedLabour);
}

export function extraLabour(list: Labour[] | null | undefined) {
  return (list ?? []).filter((l) => l.source === "execution");
}

export type QuoteTotals = {
  hours: number;
  labourTotal: number;
  materialTotal: number;
  unpriced: number;
  subtotalBeforeDiscount: number;
  discountTotal: number;
  subtotal: number;
  vat: number;
  gross: number;
  roundingDiff: number;
  total: number;
  unresolvedRates: number;
  invalidQuantities: number;
  incomplete: boolean;
};

export function computeQuote(
  labour: Labour[] | null | undefined,
  materials: Array<Material & { products?: Product | Product[] | null }> | null | undefined,
  vatRate: number,
  fallbackMarkup: number,
  offerDiscount = 0,
): QuoteTotals {
  const lab = quotedLabour(labour);
  let unresolvedRates = 0;
  let invalidQuantities = 0;
  const labourAmounts: number[] = [];
  let hours = 0;
  lab.forEach((l) => {
    if (!isBillableQuantity(l.hours)) {
      invalidQuantities += 1;
      return;
    }
    hours += Number(l.hours);
    const amount = labourQuoteAmount(l);
    if (amount == null) unresolvedRates += 1;
    else labourAmounts.push(amount);
  });
  const labourTotal = sumAmounts(labourAmounts);
  const materialAmounts: number[] = [];
  let unpriced = 0;
  (materials ?? []).filter(isOfferMaterial).forEach((m) => {
    if (!isBillableQuantity(m.quantity)) {
      invalidQuantities += 1;
      return;
    }
    const p = linkedProduct(m);
    const qty = Number(m.quantity);
    const vk = p ? unitSalesPrice(p, fallbackMarkup) : null;
    if (vk != null && !isBillablePrice(vk)) invalidQuantities += 1;
    else if (vk != null) materialAmounts.push(lineAmount(qty, vk));
    else unpriced += 1;
  });
  const materialTotal = sumAmounts(materialAmounts);
  const subtotalBeforeDiscount = sumAmounts([labourTotal, materialTotal]);
  const discountTotal = discountAmount(subtotalBeforeDiscount, discountPercent(offerDiscount));
  const subtotal = discountedAmount(subtotalBeforeDiscount, offerDiscount);
  const totals = documentTotals(subtotal, vatRate);
  return {
    hours,
    labourTotal,
    materialTotal,
    unpriced,
    subtotalBeforeDiscount,
    discountTotal,
    subtotal,
    vat: totals.vat,
    gross: totals.gross,
    roundingDiff: totals.roundingDiff,
    total: totals.total,
    unresolvedRates,
    invalidQuantities,
    incomplete: unpriced > 0 || unresolvedRates > 0 || invalidQuantities > 0,
  };
}

/**
 * Reason why a project offer may not be sent or confirmed yet. An explicit CHF 0 is a valid price.
 * Drafts and PDF previews stay possible.
 */
export function offerReleaseBlockReason(totals: Pick<QuoteTotals, "unpriced" | "unresolvedRates" | "invalidQuantities">): string | null {
  const rates = documentRateBlockReason(totals.unresolvedRates, totals.invalidQuantities);
  if (rates) return rates;
  if (totals.unpriced > 0) {
    return `${totals.unpriced} Materialposition${totals.unpriced === 1 ? "" : "en"} ohne Preis. Bitte Preis ergänzen (CHF 0 für kostenloses Material) oder die Position löschen.`;
  }
  return null;
}

/** Only a recorded customer confirmation counts; the project status alone proves nothing. */
export function hasOfferConfirmation(quotations: Array<{ status?: string | null }> | null | undefined) {
  return (quotations ?? []).some((q) => q.status === "Bestätigt");
}

export const OFFER_NOT_CONFIRMED = "Die Offerte ist noch nicht bestätigt. Bitte zuerst im Schritt «Offerte» die Kundenzusage bestätigen.";

export function quoteDiscountPercent(job: { offer_discount_percent?: number | null }) {
  return discountPercent(job.offer_discount_percent);
}
