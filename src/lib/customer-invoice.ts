import { calculateQRReferenceChecksum, getReferenceType, isIBANValid, isQRIBAN, isQRReferenceValid } from "swissqrbill/utils";
import type { Data as QrBillData } from "swissqrbill/types";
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
  return /^(CH|LI)\d{7}[A-Z0-9]{12}$/.test(v) && isIBANValid(v) ? "ok" : "invalid";
}

/** 27-digit QR reference from the invoice number digits (only needed with a QR-IBAN). */
export function qrReferenceFor(number: string) {
  const base = number.replace(/\D/g, "").padStart(26, "0").slice(-26);
  return base + calculateQRReferenceChecksum(base);
}

export function splitZipCity(s: string | null | undefined) {
  const v = (s ?? "").trim();
  const m = v.match(/^(?:(?:CH|FL|LI)-)?(\d{4})\s+(.+)$/i);
  return m ? { zip: m[1]!, city: m[2]!.trim() } : { zip: "", city: v };
}

const QR_CHAR = /[\u0020-\u007E\u00A0-\u017F\u0218-\u021B\u20AC]/;

/** Maps text onto the character set allowed in the Swiss QR Code. */
export function qrText(value: string | null | undefined) {
  const mapped = (value ?? "").normalize("NFC")
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\s+/g, " ");
  let out = "";
  for (const ch of mapped) {
    if (QR_CHAR.test(ch)) { out += ch; continue; }
    const plain = ch.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    out += plain && [...plain].every((c) => QR_CHAR.test(c)) ? plain : ".";
  }
  return out.trim();
}

const cut = (v: string, max: number) => v.slice(0, max).trim();

/** Splits a trailing house number off the street for the structured address. */
export function splitStreet(value: string | null | undefined) {
  const v = qrText(value);
  const m = v.match(/^(.*\D)\s+(\d{1,5}\s?[a-zA-Z]?(?:[-/]\d{1,5}[a-zA-Z]?)?)$/);
  if (!m || /^(postfach|case postale|casella postale|p\.?o\.? box)$/i.test(m[1]!.trim()) || m[2]!.length > 16) return { street: v, buildingNumber: "" };
  return { street: m[1]!.trim(), buildingNumber: m[2]! };
}

/** Country of a Swiss or Liechtenstein postal code; null for anything else. */
export function qrCountry(zip: string): "CH" | "LI" | null {
  if (!/^[1-9]\d{3}$/.test(zip)) return null;
  const n = Number(zip);
  return n >= 9485 && n <= 9498 ? "LI" : "CH";
}

export type QrParty = { name: string; street: string; building_number: string; zip: string; city: string; country: string };

function qrParty(p: { name?: string | null | undefined; street?: string | null | undefined; zip?: string | null | undefined; city?: string | null | undefined }): QrParty {
  const { street, buildingNumber } = splitStreet(p.street);
  const zip = qrText(p.zip).replace(/^(CH|FL|LI)-/i, "");
  return { name: qrText(p.name), street, building_number: buildingNumber, zip, city: qrText(p.city), country: qrCountry(zip) ?? "" };
}

function partyData(p: QrParty) {
  return {
    name: p.name, address: p.street, zip: p.zip, city: p.city, country: p.country,
    ...(p.building_number ? { buildingNumber: p.building_number } : {}),
  };
}

export type QrSnapshot = {
  iban: string;
  amount: number;
  creditor_name: string;
  message: string;
  reference: string | null;
  debtor: { name: string; street: string; zip: string; city: string; building_number?: string; country?: string } | null;
  /** Complete payment data of snapshots created from Auftrag 18 on. */
  currency?: "CHF";
  reference_type?: "QRR" | "NON";
  creditor?: { street: string; building_number: string; zip: string; city: string; country: string };
};

/** Builds the QR bill exclusively from the stored payment data. */
export function qrDataFromSnapshot(qr: QrSnapshot, company: { street?: string; zip_city?: string }): QrBillData {
  const legacy = splitZipCity(company.zip_city);
  const creditor: QrParty = qr.creditor
    ? { name: qr.creditor_name, ...qr.creditor }
    : { name: qr.creditor_name, street: company.street ?? "", building_number: "", zip: legacy.zip, city: legacy.city, country: "CH" };
  const data: QrBillData = {
    currency: qr.currency ?? "CHF",
    amount: Number(qr.amount),
    creditor: { account: qr.iban, ...partyData(creditor) },
    message: qr.message,
  };
  if (qr.debtor) {
    const d = qr.debtor;
    data.debtor = qr.creditor
      ? partyData({ name: d.name, street: d.street, building_number: d.building_number ?? "", zip: d.zip, city: d.city, country: d.country ?? "CH" })
      : { name: d.name.slice(0, 70), address: d.street.trim().slice(0, 70), zip: d.zip.trim(), city: d.city.trim().slice(0, 35), country: "CH" };
  }
  if (qr.reference) data.reference = qr.reference;
  return data;
}

/** The 31 lines encoded in the Swiss QR Code. */
export function qrPayload(data: QrBillData) {
  const party = (p: QrBillData["debtor"]) => p
    ? ["S", p.name, p.address, p.buildingNumber != null ? String(p.buildingNumber) : "", String(p.zip), p.city, p.country]
    : ["", "", "", "", "", "", ""];
  return [
    "SPC", "0200", "1", data.creditor.account, ...party(data.creditor),
    "", "", "", "", "", "", "",
    data.amount != null ? data.amount.toFixed(2) : "", data.currency, ...party(data.debtor),
    getReferenceType(data.reference), data.reference ?? "", data.message ?? "", "EPD",
  ].join("\n");
}

function partyError(p: QrBillData["debtor"] & object, who: string) {
  const fields: Array<[string, string, number, boolean]> = [
    ["Name", p.name, 70, true],
    ["Strasse", p.address, 70, false],
    ["Hausnummer", p.buildingNumber != null ? String(p.buildingNumber) : "", 16, false],
    ["PLZ", String(p.zip ?? ""), 16, true],
    ["Ort", p.city, 35, true],
  ];
  for (const [label, value, max, required] of fields) {
    if (required && !value?.trim()) return `${who}: ${label} fehlt.`;
    if ((value ?? "").length > max) return `${who}: ${label} ist länger als ${max} Zeichen.`;
    if ([...(value ?? "")].some((c) => !QR_CHAR.test(c))) return `${who}: ${label} enthält unzulässige Zeichen.`;
  }
  if (!qrCountry(String(p.zip)) || qrCountry(String(p.zip)) !== p.country) return `${who}: PLZ ist ungültig.`;
  return null;
}

/** Checks QR payment data against the Swiss QR-bill guidelines. Returns a reason or null. */
export function qrBillError(data: QrBillData): string | null {
  const status = ibanStatus(data.creditor.account);
  if (status === "missing") return "Für den QR-Einzahlungsschein fehlt die IBAN.";
  if (status === "invalid" || data.creditor.account !== normalizeIBAN(data.creditor.account)) return "Die IBAN ist ungültig.";
  const creditor = partyError(data.creditor, "Zahlungsempfänger");
  if (creditor) return creditor;
  if (data.currency !== "CHF") return "Der QR-Einzahlungsschein muss in CHF lauten.";
  const amount = data.amount;
  if (amount == null || !Number.isFinite(amount) || amount < 0.01 || amount > 999_999_999.99 || round2(amount) !== amount) return "Der Zahlbetrag ist ungültig.";
  if (data.debtor) {
    const debtor = partyError(data.debtor, "Zahlungspflichtiger");
    if (debtor) return debtor;
  }
  if (isQRIBAN(data.creditor.account)) {
    if (!data.reference || !isQRReferenceValid(data.reference) || /^0+$/.test(data.reference)) return "Die QR-Referenz ist ungültig.";
  } else if (data.reference !== undefined) {
    return "Mit einer normalen IBAN ist keine QR-Referenz zulässig.";
  }
  const message = data.message ?? "";
  if (message.length > 140 || [...message].some((c) => !QR_CHAR.test(c))) return "Die Zahlungsmitteilung ist ungültig.";
  if (qrPayload(data).length > 997) return "Die Zahlungsdaten sind zu lang.";
  return null;
}

type PartyIn = { name: string; street?: string | null | undefined; zip?: string | null | undefined; city?: string | null | undefined };

/** Payment data for a new invoice snapshot. The debtor is optional and left out when incomplete. */
export function qrSnapshotFor(input: { iban: string; creditor: PartyIn; amount: number; number: string; debtor?: PartyIn | null | undefined }): QrSnapshot {
  const account = normalizeIBAN(input.iban);
  const { name, ...creditor } = qrParty(input.creditor);
  const d = input.debtor ? qrParty(input.debtor) : null;
  const debtor = d && d.name && d.name !== "Unbenannt" && d.country && d.city
    ? { name: cut(d.name, 70), street: cut(d.street, 70), building_number: d.building_number, zip: d.zip, city: cut(d.city, 35), country: d.country }
    : null;
  const reference = isQRIBAN(account) ? qrReferenceFor(input.number) : null;
  return {
    iban: account,
    amount: round2(input.amount),
    creditor_name: name,
    creditor,
    currency: "CHF",
    message: cut(qrText(`Rechnung ${input.number}`), 140),
    reference,
    reference_type: reference ? "QRR" : "NON",
    debtor,
  };
}

export function qrBillData(input: { iban: string; creditor: PartyIn; amount: number; number: string; debtor?: PartyIn | null | undefined }): QrBillData {
  return qrDataFromSnapshot(qrSnapshotFor(input), {});
}

/** Reason why the payment settings cannot produce a QR bill. */
export function paymentSettingsError(s: { iban: string; accountHolder: string; street: string; zip: string; city: string }) {
  return qrBillError(qrBillData({ iban: s.iban, creditor: { name: s.accountHolder, street: s.street, zip: s.zip, city: s.city }, amount: 1, number: "RE-1" }));
}

export const INVOICE_KIND_LABEL = { akonto: "Akontorechnung", schluss: "Schlussrechnung" } as const;
