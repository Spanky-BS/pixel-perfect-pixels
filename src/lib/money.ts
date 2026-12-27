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
 * - Der fachliche Standardansatz für neue Einstellungen ist CHF 130/h. Gespeicherte individuelle Ansätze bleiben unverändert.
 * - Negative Stunden und Mengen sind keine unterstützten Korrekturpositionen.
 */

/** Fachlicher Standardansatz für neu angelegte Einstellungen. Kein Ersatzwert für ungeladene oder bestehende Einstellungen. */
export const PROFESSIONAL_HOURLY_RATE = 130;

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

export function parseAmountInput(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim().replace(",", ".");
    if (!trimmed) return null;
    value = trimmed;
  }
  if (typeof value !== "number" && typeof value !== "string") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Stunden und Mengen dürfen 0 sein, aber nicht negativ. Negative Korrekturen laufen über Rabatt oder Gutschrift, nicht über Mengen. */
export function hoursError(value: unknown, opts?: { requirePositive?: boolean }): string | null {
  const n = parseAmountInput(value);
  if (n == null) return "Stunden ungültig. Bitte 0 oder einen positiven Wert eingeben.";
  if (n < 0) return "Negative Stunden werden nicht unterstützt. Bitte 0 oder einen positiven Wert eingeben.";
  if (opts?.requirePositive && n <= 0) return "Stunden angeben";
  return null;
}

export function quantityError(value: unknown): string | null {
  const n = parseAmountInput(value);
  if (n == null) return "Menge ungültig. Bitte 0 oder einen positiven Wert eingeben.";
  if (n < 0) return "Negative Mengen werden nicht unterstützt. Bitte 0 oder einen positiven Wert eingeben.";
  return null;
}

export function isBillableQuantity(value: unknown) {
  const n = parseAmountInput(value);
  return n != null && n >= 0;
}

/** Preise und Pauschalen dürfen 0 sein. Negative Beträge sind keine unterstützten Korrekturen; dafür gilt der Rabatt. */
export function priceError(value: unknown): string | null {
  const n = parseAmountInput(value);
  if (n == null) return "Betrag ungültig. Bitte 0 oder einen positiven Betrag eingeben.";
  if (n < 0) return "Negative Beträge werden nicht unterstützt. Bitte 0 oder einen positiven Betrag eingeben.";
  return null;
}

/** A missing material price is never stored as CHF 0; an explicit 0 stays valid. */
export function materialPriceError(value: unknown, label?: string): string | null {
  if (value == null || (typeof value === "string" && !value.trim())) {
    return `Preis fehlt${label ? ` für «${label}»` : ""}. Bitte Preis eintragen – CHF 0 nur bei kostenlosem Material.`;
  }
  return priceError(value);
}

export function isBillablePrice(value: unknown) {
  const n = parseAmountInput(value);
  return n != null && n >= 0;
}

/**
 * Speichert den Projektansatz und behält einen bereits gesetzten Regieansatz.
 * Fehlt der Regieansatz, übernimmt er den Projektansatz. Ungültige Eingaben werden nicht gespeichert.
 */
export function settingsRatesToSave(defaultRate: unknown, serviceRate: unknown): { default_hourly_rate: number; service_hourly_rate: number } | null {
  const project = classifyHourlyRate(defaultRate);
  if (project.rate == null) return null;
  const service = classifyHourlyRate(serviceRate);
  return { default_hourly_rate: project.rate, service_hourly_rate: service.rate ?? project.rate };
}

export type SettingsRateSource = {
  default_hourly_rate?: unknown;
  service_hourly_rate?: unknown;
} | null | undefined;

/**
 * Liest den gespeicherten Einstellungsansatz. Liefert null, solange die Einstellungen fehlen
 * oder der gespeicherte Wert ungültig ist. Erfindet weder CHF 120 noch CHF 130.
 * Regie verwendet den separaten service_hourly_rate, sonst den Projektansatz.
 */
export function settingsHourlyRate(settings: SettingsRateSource, kind: "project" | "service" = "project"): number | null {
  if (!settings) return null;
  if (kind === "service") {
    const service = classifyHourlyRate(settings.service_hourly_rate);
    if (service.rate != null) return service.rate;
  }
  return classifyHourlyRate(settings.default_hourly_rate).rate;
}

export function documentRateBlockReason(unresolvedRates: number, invalidQuantities = 0): string | null {
  if (unresolvedRates > 0) return "Stundenansätze fehlen oder sind ungültig. Bitte vor der Freigabe klären.";
  if (invalidQuantities > 0) return "Negative Stunden, Mengen oder Beträge sind ungültig. Bitte vor der Freigabe korrigieren.";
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
