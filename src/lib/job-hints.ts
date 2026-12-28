/**
 * Prüfhilfe: free rule-based checks plus the rules that keep AI hints honest.
 * Pure – no AI call and no database access here.
 */
export type HintStage = "grobkosten" | "offerte" | "regie";
export type HintKind = "frage" | "hinweis";
/** Where a hint comes from; shown to the user so a guideline is never mistaken for own experience. */
export type HintSource = "check" | "angaben" | "branche" | "erfahrung";

export type Hint = {
  id: string;
  kind: HintKind;
  text: string;
  source: HintSource;
  /** Title of the finished job an "erfahrung" hint refers to. */
  jobTitle?: string;
};

export const SOURCE_LABEL: Record<HintSource, string> = {
  check: "Schnellcheck",
  angaben: "Aus deinen Angaben",
  branche: "Branchenrichtwert",
  erfahrung: "Aus deinem Auftrag",
};

export type HintSnapshot = {
  stage: HintStage;
  hasCustomer: boolean;
  /** Project: quoted work. Regie: work as carried out. */
  labour: Array<{ description: string; hours: number; rate: number }>;
  material: Array<{ description: string; quantity: number; price: number | null }>;
  /** Grobkosten: number of unanswered open questions. */
  openQuestions?: number;
  /** Grobkosten: material without a fitting reference price. */
  uncertainPrices?: string[];
  /** Offerte: rubrics that have positions but no customer-facing text. */
  rubricsWithoutText?: string[];
  /** Regie: short work report present. */
  hasReport?: boolean;
  /** Any further text of the document (free text rows, extra costs) used for the disposal check. */
  otherText?: string[];
};

const DEMO_RE = /demont|rückbau|rueckbau|abbruch|ausbau/i;
const DISPOSAL_RE = /entsorg|abtransport|mulde/i;
const short = (s: string) => (s.length > 42 ? `${s.slice(0, 40)}…` : s);
const names = (list: string[]) => list.slice(0, 2).map((s) => `«${short(s)}»`).join(", ") + (list.length > 2 ? ` und ${list.length - 2} weitere` : "");

/** Obvious gaps that need no AI. An empty document gives no hints – there is nothing to check yet. */
export function quickChecks(s: HintSnapshot): Hint[] {
  const out: Hint[] = [];
  const add = (id: string, kind: HintKind, text: string) => out.push({ id: `check:${id}`, kind, text, source: "check" });
  const hasContent = s.labour.length + s.material.length > 0;
  if (!hasContent) return out;

  const noHours = s.labour.filter((l) => !(l.hours > 0)).map((l) => l.description);
  if (noHours.length && s.stage !== "grobkosten") add("hours", "hinweis", `${noHours.length === 1 ? "Arbeit" : `${noHours.length} Arbeiten`} ohne Stunden: ${names(noHours)}.`);
  if (!s.labour.length) add("no-labour", "frage", s.stage === "regie" ? "Noch keine Arbeitszeit erfasst – wurde nur Material geliefert?" : "Material ohne Arbeit erfasst – fehlt der Montageaufwand?");

  if (s.stage !== "grobkosten") {
    const noRate = s.labour.filter((l) => l.hours > 0 && !(l.rate > 0)).map((l) => l.description);
    if (noRate.length) add("rate", "hinweis", `Arbeit ohne Stundenansatz: ${names(noRate)}.`);
    // Offerte: an explicit CHF 0 is a deliberate price. Regie stores no "missing" marker, so 0 is still pointed out.
    const noPrice = s.material.filter((m) => m.price === null || !Number.isFinite(m.price) || m.price < 0 || (s.stage === "regie" && m.price === 0)).map((m) => m.description);
    if (noPrice.length) add("price", "hinweis", s.stage === "regie" ? `Material mit CHF 0 oder ohne Preis: ${names(noPrice)}.` : `Material ohne Preis: ${names(noPrice)}.`);
  }
  const noQty = s.material.filter((m) => !(m.quantity > 0)).map((m) => m.description);
  if (noQty.length) add("qty", "hinweis", `Material mit Menge 0: ${names(noQty)}.`);

  if (s.stage === "offerte") {
    const all = [...s.labour.map((l) => l.description), ...s.material.map((m) => m.description), ...(s.otherText ?? [])];
    if (all.some((t) => DEMO_RE.test(t)) && !all.some((t) => DISPOSAL_RE.test(t))) {
      add("disposal", "frage", "Demontage ist offeriert, aber keine Entsorgung – ist sie anderswo enthalten?");
    }
    if (s.rubricsWithoutText?.length) add("rubric-text", "hinweis", `Leistungsbeschrieb fehlt bei ${names(s.rubricsWithoutText)} – der Kunde sieht dort die einzelnen Positionen statt eines Texts.`);
  }
  if (s.stage === "grobkosten" && s.uncertainPrices?.length) {
    add("uncertain-prices", "hinweis", `Kein passender Richtwert für ${names(s.uncertainPrices)} – dieser Betrag ist nur grob geschätzt.`);
  }
  if (s.stage === "grobkosten" && (s.openQuestions ?? 0) > 0) {
    add("open", "hinweis", `${s.openQuestions} offene ${s.openQuestions === 1 ? "Frage" : "Fragen"} noch nicht beantwortet – die Schätzung ist entsprechend unsicher.`);
  }
  if (s.stage === "regie" && s.hasReport === false) add("report", "hinweis", "Kein Arbeitsrapport – auf dem Regierapport fehlt der Beschrieb der Arbeit.");
  if (!s.hasCustomer) add("customer", "hinweis", s.stage === "regie" ? "Kein Kunde zugewiesen – Rapport und Rechnung haben keine Adresse." : "Kein Kunde zugewiesen – die Offerte hat keine Adresse.");
  return out;
}

/** Changes whenever something the check looks at changes. */
export function fingerprint(s: HintSnapshot): string {
  const text = JSON.stringify([
    s.stage, s.hasCustomer, s.openQuestions ?? 0, s.hasReport ?? null, s.rubricsWithoutText ?? [], s.otherText ?? [],
    s.labour.map((l) => [l.description, l.hours, l.rate]),
    s.material.map((m) => [m.description, m.quantity, m.price]),
    ...(s.uncertainPrices?.length ? [s.uncertainPrices] : []),
  ]);
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return `${text.length}-${(hash >>> 0).toString(36)}`;
}

/** The internal short codes (A1, A2 …) never reach the user. */
function cleanRefs(text: string, title: string | undefined): string {
  return text
    .replace(/\b(bei|in|im|aus|beim) \[?A\d+\]?(?=[\s,.;:]|$)/g, "dort")
    .replace(/\s*\[A\d+\]/g, "")
    .replace(/\bA\d+\b/g, title ? `«${title}»` : "")
    .replace(/\s{2,}/g, " ")
    .replace(/\bDu\b/g, "du").replace(/\bDein(e[nmrs]?)?\b/g, (m) => m.toLowerCase())
    .replace(/(^|[.!?] )(du|dein\w*)/g, (_m, a: string, b: string) => `${a}${b.charAt(0).toUpperCase()}${b.slice(1)}`)
    .trim();
}

export type RawAiHint = { art?: unknown; text?: unknown; quelle?: unknown; ref?: unknown };
export const MAX_AI_HINTS = 4;

/**
 * Keeps only hints the app can stand behind: a hint that claims own experience must point
 * to one of the finished jobs that were really handed to the AI. Anything else is dropped.
 */
export function sanitizeAiHints(raw: RawAiHint[], jobsByRef: Record<string, string>): Hint[] {
  const out: Hint[] = [];
  const seen = new Set<string>();
  for (const r of raw) {
    const text = typeof r.text === "string" ? r.text.trim() : "";
    if (!text || text.length > 400) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    const quelle = r.quelle === "erfahrung" || r.quelle === "branche" ? r.quelle : "angaben";
    const title = typeof r.ref === "string" ? jobsByRef[r.ref.trim().replace(/[[\]]/g, "")] : undefined;
    if (quelle === "erfahrung" && !title) continue;
    // A guideline or own-data hint must not talk about earlier jobs it cannot prove.
    if (quelle !== "erfahrung" && /\[A\d+\]|\bA\d+\b|letzte[nmr]? (auftrag|mal|projekt)|früher\w* (auftr|projekt|arbeit)|ähnliche\w* (auftr|projekt)|vergleichbar\w* (auftr|projekt)|beim letzten|deine[nmr]? (bisherigen|abgeschlossenen)/i.test(text)) continue;
    seen.add(key);
    out.push({
      id: `ai:${out.length}:${key.slice(0, 24)}`,
      kind: r.art === "frage" ? "frage" : "hinweis",
      text: cleanRefs(text, title),
      source: quelle,
      ...(quelle === "erfahrung" && title ? { jobTitle: title } : {}),
    });
    if (out.length >= MAX_AI_HINTS) break;
  }
  return out;
}
