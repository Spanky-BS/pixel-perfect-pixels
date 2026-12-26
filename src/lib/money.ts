/**
 * Gemeinsame Betragsrechnung für Offerte, Rapport, Rechnungsvorschau und Rechnung.
 *
 * Regeln:
 * - Jeder Positionsbetrag wird auf Rappen gerundet.
 * - Das Netto ist die Summe der bereits gerundeten Positionsbeträge.
 * - Ein Offertenrabatt gilt nur auf vereinbarte Offertenpositionen, nie auf Zusatzleistungen.
 * - Der Rabattbetrag wird auf Rappen gerundet und vom Offertenbrutto abgezogen.
 * - Die MWST wird auf dem massgebenden Nettobetrag berechnet und auf Rappen gerundet.
 * - Das Endtotal verwendet die bestehende Schweizer 5-Rappen-Rundung.
 * - Die Rundungsdifferenz ist Endtotal minus (Netto + MWST) und wird ausgewiesen, wenn sie nicht 0 ist.
 * - Ein Stundenansatz von 0 ist eine gültige Kulanz. Fehlende oder ungültige Ansätze werden nicht verrechnet.
 */

export type HourlyRateStatus = "zero" | "positive" | "missing" | "invalid";

export type HourlyRate = {
  status: HourlyRateStatus;
  rate: number | null;
};

/** Half away from zero, so negative Korrekturen gleich gerundet werden wie positive Beträge. */
function roundTo(n: number, factor: number) {
  if (!Number.isFinite(n)) return 0;
  const sign = n < 0 ? -1 : 1;
  return (sign * Math.floor(Math.abs(n) * factor + 0.5 + 1e-8)) / factor;
}

/** Betrag auf Rappen. */
export function round2(n: number) {
  return roundTo(n, 100);
}

/** Schweizer Bar-Rundung auf 5 Rappen. */
export function round5(n: number) {
  return roundTo(n, 20);
}

export function lineAmount(quantity: number, unitPrice: number) {
  return round2(quantity * unitPrice);
}

export function sumAmounts(amounts: number[]) {
  return round2(amounts.reduce((sum, amount) => sum + amount, 0));
}

export function discountAmount(gross: number, percent: number) {
  const pct = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  return round2((round2(gross) * pct) / 100);
}

export function classifyHourlyRate(value: unknown): HourlyRate {
  if (value == null) return { status: "missing", rate: null };
  if (typeof value === "string") {
    const trimmed = value.trim().replace(",", ".");
    if (!trimmed) return { status: "missing", rate: null };
    value = trimmed;
  }
  if (typeof value !== "number" && typeof value !== "string") return { status: "invalid", rate: null };
  const rate = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(rate) || rate < 0) return { status: "invalid", rate: null };
  if (rate === 0) return { status: "zero", rate: 0 };
  return { status: "positive", rate };
}

export function isBillableRate(value: unknown) {
  const classified = classifyHourlyRate(value);
  return classified.status === "zero" || classified.status === "positive";
}

/** Hinweis, wenn ein Ansatz vor dem Speichern oder der Abrechnung geklärt werden muss. */
export function hourlyRateError(value: unknown): string | null {
  const { status } = classifyHourlyRate(value);
  if (status === "missing") return "Stundenansatz fehlt. CHF 0 muss ausdrücklich als Kulanz erfasst werden.";
  if (status === "invalid") return "Stundenansatz ungültig. Bitte 0 oder einen positiven Betrag eingeben.";
  return null;
}

export type DocumentTotals = {
  net: number;
  vat: number;
  gross: number;
  roundingDiff: number;
  total: number;
  akontoDeducted: number;
  amountDue: number;
};

/** Netto → MWST → Zwischentotal → 5-Rappen-Total → abzüglich Akonto. */
export function documentTotals(net: number, vatRate: number, akontoDeducted = 0): DocumentTotals {
  const n = round2(net);
  const vat = round2((n * vatRate) / 100);
  const gross = round2(n + vat);
  const total = round5(gross);
  return {
    net: n,
    vat,
    gross,
    roundingDiff: round2(total - gross),
    total,
    akontoDeducted: round2(akontoDeducted),
    amountDue: round5(Math.max(0, total - akontoDeducted)),
  };
}
