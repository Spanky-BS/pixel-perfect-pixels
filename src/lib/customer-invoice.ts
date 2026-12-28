import { calculateQRReferenceChecksum, isIBANValid, isQRIBAN } from "swissqrbill/utils";
import type { Data as QrBillData } from "swissqrbill/types";
import { COMPANY } from "@/lib/company";
import { unitSalesPrice, type Product } from "@/lib/products";
import { rubricOf } from "@/lib/rubrics";
import { billedOfferQuantity, materialChangeState } from "@/lib/material-change";
import { classifyHourlyRate, discountAmount, documentTotals, isBillablePrice, isBillableQuantity, lineAmount, round2, round5, sumAmounts } from "@/lib/money";

export { round2, round5 };

/** One invoice row. Lines are stored as a snapshot on the invoice so the PDF never changes afterwards. */
export type InvoiceLine = { kind: "arbeit" | "material" | "akonto" | "rabatt"; extra?: boolean; rubric?: string; description: string; qty: number; unit: string; price: number; amount: number };

type LabourIn = { id: string; description: string; rubric?: string | null; hourly_rate: number | string | null; hours?: number | string | null; source?: string | null };
type TimeIn = { labour_item_id: string | null; hours: number | string };
type MaterialIn = { id?: string | null; description: string; rubric?: string | null; unit: string; quantity: number | string; actual_quantity?: number | string | null; source?: string | null; products?: Product | Product[] | null };

/**
 * Project invoice: offered work is billed as offered (offer hours); only extra work recorded in
 * Ausführung (source "execution") is billed by its booked hours. Daily work time without a position
 * is internal (Nachkalkulation only). Material: offered quantity, unless a deviation in actual_quantity
 * was recorded as agreed. Extra material (source "execution") is billed on top.
 */
export function invoiceLinesFromActuals(input: {
  labour: LabourIn[];
  times: TimeIn[];
  materials: MaterialIn[];
  /** Bleibt für bestehende Aufrufer erhalten. Ein fehlender Ansatz wird nicht mehr still durch diesen Tarif ersetzt. */
  defaultRate: number;
  markup: number;
  /** Offer-wide discount in %; applies to offered positions only, never to Nachverrechnung. */
  discountPercent?: number;
  /** Stored decisions about deviations of offer material (jobs.offer_text_rows). */
  materialChanges?: unknown;
  /** Only to compare with an invoice issued before decisions existed. */
  legacyActuals?: boolean;
}) {
  const lines: InvoiceLine[] = [];
  let hours = 0;
  let unresolvedRates = 0;
  let invalidQuantities = 0;
  for (const l of input.labour) {
    if (l.source === "estimate") continue;
    const booked = l.source === "execution"
      ? input.times.filter((t) => t.labour_item_id === l.id).reduce((s, t) => s + Number(t.hours), 0)
      : Number(l.hours ?? 0);
    if (!isBillableQuantity(booked) || (l.source === "execution" && input.times.some((t) => t.labour_item_id === l.id && !isBillableQuantity(t.hours)))) {
      invalidQuantities += 1;
      continue;
    }
    const h = booked;
    if (h <= 0) continue;
    hours += h;
    const classified = classifyHourlyRate(l.hourly_rate);
    if (classified.rate == null) {
      unresolvedRates += 1;
      continue;
    }
    const extra = l.source === "execution";
    lines.push({ kind: "arbeit", rubric: rubricOf(l), description: l.description || "Arbeit", qty: round2(h), unit: "h", price: classified.rate, amount: lineAmount(h, classified.rate), ...(extra ? { extra } : {}) });
  }
  let unpriced = 0;
  let unreviewedChanges = 0;
  for (const m of input.materials) {
    if (m.source === "estimate") continue;
    const change = materialChangeState(m, input.materialChanges);
    if (change === "unreviewed") unreviewedChanges += 1;
    const rawQty = m.source === "execution" || (change === "unreviewed" && input.legacyActuals)
      ? m.actual_quantity ?? m.quantity
      : billedOfferQuantity(m, input.materialChanges);
    if (!isBillableQuantity(rawQty)) {
      invalidQuantities += 1;
      continue;
    }
    const qty = Number(rawQty);
    if (!(qty > 0)) continue;
    const raw = m.products;
    const p = Array.isArray(raw) ? raw[0] ?? null : raw ?? null;
    const vk = p ? unitSalesPrice(p, input.markup) : null;
    if (vk != null && !isBillablePrice(vk)) { invalidQuantities += 1; continue; }
    if (vk == null) { unpriced += 1; continue; }
    const extra = m.source === "execution";
    lines.push({ kind: "material", rubric: rubricOf(m), description: p?.name || m.description || "Material", qty, unit: m.unit || "Stk", price: round2(vk), amount: lineAmount(qty, vk), ...(extra ? { extra } : {}) });
  }
  const offerGross = sumAmounts(lines.filter((l) => !l.extra).map((l) => l.amount));
  const extraNet = sumAmounts(lines.filter((l) => l.extra).map((l) => l.amount));
  const pct = Math.min(100, Math.max(0, Number(input.discountPercent) || 0));
  const discount = discountAmount(offerGross, pct);
  if (discount > 0) {
    lines.push({ kind: "rabatt", description: `Rabatt ${pct.toLocaleString("de-CH")} % auf Offerte`, qty: 1, unit: "", price: -discount, amount: -discount });
  }
  return { lines, hours: round2(hours), unpriced, unreviewedChanges, unresolvedRates, invalidQuantities, offerGross, offerNet: round2(offerGross - discount), discount, extraNet };
}

/** Net → VAT → total (5 Rappen) → minus already invoiced Akonto (incl. VAT) → amount due. */
export function invoiceTotals(net: number, vatRate: number, akontoDeducted = 0) {
  return documentTotals(net, vatRate, akontoDeducted);
}

export function sumLines(lines: InvoiceLine[]) {
  return sumAmounts(lines.map((l) => l.amount));
}

/** RE-2026-001, counting up within the year across all of the user's invoices. */
export function nextInvoiceNumber(existing: string[], year: number) {
  const prefix = `RE-${year}-`;
  const max = existing.filter((n) => n.startsWith(prefix)).reduce((m, n) => Math.max(m, Number(n.slice(prefix.length)) || 0), 0);
  return `${prefix}${String(max + 1).padStart(3, "0")}`;
}

/** ISO date (YYYY-MM-DD) plus n days, timezone-safe. */
export function addDays(isoDate: string, days: number) {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  return dt.toISOString().slice(0, 10);
}

export function todayISO(now = new Date()) {
  const y = now.getFullYear(), m = String(now.getMonth() + 1).padStart(2, "0"), d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatISODate(iso: string) {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

export function normalizeIBAN(iban: string | null | undefined) {
  return (iban ?? "").replace(/\s+/g, "").toUpperCase();
}

export function ibanStatus(iban: string | null | undefined): "missing" | "invalid" | "ok" {
  const v = normalizeIBAN(iban);
  if (!v) return "missing";
  return isIBANValid(v) && (v.startsWith("CH") || v.startsWith("LI")) ? "ok" : "invalid";
}

/** 27-digit QR reference from the invoice number digits (only needed with a QR-IBAN). */
export function qrReferenceFor(number: string) {
  const base = number.replace(/\D/g, "").padStart(26, "0").slice(-26);
  return base + calculateQRReferenceChecksum(base);
}

function splitZipCity(s: string) {
  const m = s.trim().match(/^(\d{4,5})\s+(.+)$/);
  return m ? { zip: m[1]!, city: m[2]! } : { zip: "", city: s.trim() };
}

export function qrBillData(input: {
  iban: string;
  companyName: string;
  amount: number;
  number: string;
  debtor?: { name: string; street?: string | null | undefined; zip?: string | null | undefined; city?: string | null | undefined } | null | undefined;
}): QrBillData {
  const account = normalizeIBAN(input.iban);
  const { zip, city } = splitZipCity(COMPANY.zipCity);
  const d = input.debtor;
  const data: QrBillData = {
    currency: "CHF",
    amount: round2(input.amount),
    creditor: { account, name: input.companyName.slice(0, 70), address: COMPANY.street, zip, city, country: "CH" },
    message: `Rechnung ${input.number}`,
  };
  if (d?.name && d.street?.trim() && d.zip?.trim() && d.city?.trim()) {
    data.debtor = { name: d.name.slice(0, 70), address: d.street.trim().slice(0, 70), zip: d.zip.trim(), city: d.city.trim().slice(0, 35), country: "CH" };
  }
  if (isQRIBAN(account)) data.reference = qrReferenceFor(input.number);
  return data;
}

export const INVOICE_KIND_LABEL = { akonto: "Akontorechnung", schluss: "Schlussrechnung" } as const;
