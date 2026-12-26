import type { InvoiceLine } from "./customer-invoice";
import { EXTRA_COST_KINDS, VEHICLE_KIND } from "./app";
import { classifyHourlyRate, documentTotals, isBillablePrice, isBillableQuantity, lineAmount, round2, sumAmounts } from "./money";

export const SERVICE_EXTRA_DEFAULTS: Record<string, number> = { Kleinmaterial: 10, Entsorgung: 10 };

/** Existing amounts, including deliberately disabled zero amounts, stay unchanged. */
export function missingServiceExtras(rows: Record<string, unknown>[]) {
  return Object.entries(SERVICE_EXTRA_DEFAULTS)
    .filter(([kind]) => !rows.some((row) => row["kind"] === kind))
    .map(([kind, price]) => ({ kind, description: kind, quantity: 1, price }));
}

export function isTravelLabour(r: Record<string, unknown>) {
  return /fahrt|anfahr|reise/i.test(String(r["description"] ?? ""));
}

function kindOf(r: Record<string, unknown>) {
  return String(r["kind"] ?? "");
}

/** Keep the selected cost category visible without repeating default labels. */
export function serviceExtraLabel(r: Record<string, unknown>) {
  const kind = kindOf(r).trim();
  const description = String(r["description"] ?? "").trim();
  if (kind && description && kind.toLocaleLowerCase() !== description.toLocaleLowerCase()) return `${kind}: ${description}`;
  return description || kind || "Zusatzkosten";
}

export function serviceInvoiceLabelsChanged(saved: unknown, current: InvoiceLine[]) {
  if (!Array.isArray(saved) || saved.length !== current.length) return true;
  return current.some((line, index) => {
    const old: unknown = saved[index];
    return !old || typeof old !== "object" || !("description" in old) || old.description !== line.description;
  });
}

/** Hidden from Zusatzkosten; billed as the single vehicle line. */
export function isVehicleExtra(r: Record<string, unknown>) {
  const k = kindOf(r);
  return k === VEHICLE_KIND || k === "Anfahrt";
}

function vehicleRows(ext: Record<string, unknown>[]) {
  const pauschale = ext.filter((r) => kindOf(r) === VEHICLE_KIND);
  if (pauschale.length) return pauschale;
  return ext.filter((r) => kindOf(r) === "Anfahrt");
}

export function billedVehicleExtras(ext: Record<string, unknown>[]) {
  return vehicleRows(ext);
}

export function pickVehicleExtra(ext: Record<string, unknown>[]) {
  return vehicleRows(ext)[0] ?? null;
}

export type ServiceBill = {
  workHours: number;
  workCHF: number;
  materialCHF: number;
  vehicleCHF: number;
  extrasCHF: number;
  subtotal: number;
  vat: number;
  gross: number;
  roundingDiff: number;
  total: number;
  unresolvedRates: number;
  invalidQuantities: number;
};

export function serviceBill(
  lab: Record<string, unknown>[],
  mat: Record<string, unknown>[],
  ext: Record<string, unknown>[],
  vatRate = 8.1,
): ServiceBill {
  const work = lab.filter((r) => !isTravelLabour(r));
  let unresolvedRates = 0;
  let invalidQuantities = 0;
  let workHours = 0;
  const workAmounts: number[] = [];
  work.forEach((r) => {
    if (!isBillableQuantity(r["hours"] ?? 0)) {
      invalidQuantities += 1;
      return;
    }
    const hours = Number(r["hours"]) || 0;
    workHours += hours;
    if (hours <= 0) return;
    const rate = classifyHourlyRate(r["hourly_rate"]);
    if (rate.rate == null) unresolvedRates += 1;
    else workAmounts.push(lineAmount(hours, rate.rate));
  });
  const workCHF = sumAmounts(workAmounts);
  const billedMaterial = mat.flatMap((r) => {
    if (!isBillableQuantity(r["quantity"] ?? 0) || !isBillablePrice(r["sales_price"] ?? 0)) {
      invalidQuantities += 1;
      return [];
    }
    return [lineAmount(Number(r["quantity"]) || 0, Number(r["sales_price"]) || 0)];
  });
  const billedVehicle = vehicleRows(ext).flatMap((r) => {
    if (!isBillableQuantity(r["quantity"] ?? 0) || !isBillablePrice(r["price"] ?? 0)) {
      invalidQuantities += 1;
      return [];
    }
    return [lineAmount(Number(r["quantity"]) || 0, Number(r["price"]) || 0)];
  });
  const billedExtras = ext.filter((r) => !isVehicleExtra(r)).flatMap((r) => {
    if (!isBillableQuantity(r["quantity"] ?? 0) || !isBillablePrice(r["price"] ?? 0)) {
      invalidQuantities += 1;
      return [];
    }
    return [lineAmount(Number(r["quantity"]) || 0, Number(r["price"]) || 0)];
  });
  const materialCHF = sumAmounts(billedMaterial);
  const vehicleCHF = sumAmounts(billedVehicle);
  const extrasCHF = sumAmounts(billedExtras);
  const subtotal = sumAmounts([workCHF, materialCHF, vehicleCHF, extrasCHF]);
  const totals = documentTotals(subtotal, vatRate);
  return { workHours, workCHF, materialCHF, vehicleCHF, extrasCHF, subtotal, vat: totals.vat, gross: totals.gross, roundingDiff: totals.roundingDiff, total: totals.total, unresolvedRates, invalidQuantities };
}

export function mapExtraKind(art: string | null | undefined): string {
  const t = (art ?? "").toLowerCase();
  if (/entsorg/.test(t)) return "Entsorgung";
  if (/park/.test(t)) return "Parkgebühren";
  if (/fremd/.test(t)) return "Fremdleistung";
  if (/kleinmaterial|kleinmat/.test(t)) return "Kleinmaterial";
  if (/spesen/.test(t)) return "Spesen";
  if (EXTRA_COST_KINDS.includes(art as (typeof EXTRA_COST_KINDS)[number])) return art as string;
  return "Sonstiges";
}

/** Invoice snapshot lines for a service job: work (without travel), material, vehicle, extras. */
export function serviceInvoiceLines(
  lab: Record<string, unknown>[],
  mat: Record<string, unknown>[],
  ext: Record<string, unknown>[],
): InvoiceLine[] {
  const lines: InvoiceLine[] = [];
  for (const r of lab.filter((x) => !isTravelLabour(x))) {
    if (!isBillableQuantity(r["hours"] ?? 0)) continue;
    const h = Number(r["hours"]) || 0;
    if (h <= 0) continue;
    const rate = classifyHourlyRate(r["hourly_rate"]);
    if (rate.rate == null) continue;
    lines.push({ kind: "arbeit", description: String(r["description"] || "Arbeit"), qty: round2(h), unit: "h", price: rate.rate, amount: lineAmount(h, rate.rate) });
  }
  for (const r of mat) {
    if (!isBillableQuantity(r["quantity"] ?? 0) || !isBillablePrice(r["sales_price"] ?? 0)) continue;
    const q = Number(r["quantity"]) || 0;
    if (q <= 0) continue;
    const p = Number(r["sales_price"]) || 0;
    lines.push({ kind: "material", description: String(r["description"] || "Material"), qty: q, unit: String(r["unit"] || "Stk"), price: p, amount: lineAmount(q, p) });
  }
  for (const r of [...vehicleRows(ext), ...ext.filter((x) => !isVehicleExtra(x))]) {
    if (!isBillableQuantity(r["quantity"] ?? 0) || !isBillablePrice(r["price"] ?? 0)) continue;
    const q = Number(r["quantity"]) || 0;
    const p = Number(r["price"]) || 0;
    if (q * p === 0) continue;
    const label = serviceExtraLabel(r);
    lines.push({ kind: "material", extra: true, description: label, qty: q, unit: "Pausch.", price: p, amount: lineAmount(q, p) });
  }
  return lines;
}

/** Joins the AI's work report, damage finding and recommendations into one report text. */
export function buildServiceNotes(out: { abschlussnotiz?: string; befund?: string; empfehlungen?: string[] }): string {
  const report = (out.abschlussnotiz ?? "").trim();
  const finding = (out.befund ?? "").trim();
  const recs = (out.empfehlungen ?? []).map((r) => r.trim()).filter(Boolean);
  return [
    report,
    finding && `Befund: ${finding}`,
    recs.length ? `Empfehlungen:\n${recs.map((r) => `- ${r}`).join("\n")}` : "",
  ].filter(Boolean).join("\n\n");
}
