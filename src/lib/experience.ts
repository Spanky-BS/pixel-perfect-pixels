/**
 * "Erfahrung": what finished jobs really took. Pure helpers, no AI and no database access.
 * Only jobs with recorded actual hours count, so nothing is ever compared against a guess.
 */
export type PastWork = { description: string; hours: number };

export type PastJob = {
  id: string;
  title: string;
  type: "project" | "service";
  /** Project: quoted hours. Service: 0 (Regie has no quote). */
  plannedHours: number;
  /** Hours really worked, incl. extra work. */
  actualHours: number;
  /** Project: quoted work with planned hours. Service: work as carried out with actual hours. */
  works: PastWork[];
  /** Project only: additional work recorded during execution, with actual hours. */
  extras: PastWork[];
};

export type PastJobRows = {
  jobs: Array<{ id: string; title: string; job_type: string; problem_description?: string | null }>;
  labourItems: Array<{ id: string; job_id: string; description: string; hours: number; source: string }>;
  timeEntries: Array<{ job_id: string; hours: number; labour_item_id: string | null }>;
  serviceLabour: Array<{ job_id: string; description: string; hours: number }>;
};

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const sum = (list: number[]) => list.reduce((s, v) => s + v, 0);

/** Finished jobs with real hours; jobs without any recorded time are dropped. */
export function buildPastJobs(rows: PastJobRows): PastJob[] {
  const out: PastJob[] = [];
  for (const job of rows.jobs) {
    if (job.job_type === "service") {
      const works = rows.serviceLabour
        .filter((l) => l.job_id === job.id && num(l.hours) > 0)
        .map((l) => ({ description: l.description, hours: num(l.hours) }));
      const actualHours = sum(works.map((w) => w.hours));
      if (actualHours > 0) out.push({ id: job.id, title: job.title, type: "service", plannedHours: 0, actualHours, works, extras: [] });
      continue;
    }
    const items = rows.labourItems.filter((l) => l.job_id === job.id);
    const entries = rows.timeEntries.filter((t) => t.job_id === job.id);
    const actualHours = sum(entries.map((t) => num(t.hours)));
    if (!(actualHours > 0)) continue;
    const quoted = items.filter((l) => l.source !== "execution" && l.source !== "estimate");
    const extras = items
      .filter((l) => l.source === "execution")
      .map((l) => ({ description: l.description, hours: sum(entries.filter((t) => t.labour_item_id === l.id).map((t) => num(t.hours))) }))
      .filter((e) => e.hours > 0);
    out.push({
      id: job.id,
      title: job.title,
      type: "project",
      plannedHours: sum(quoted.map((l) => num(l.hours))),
      actualHours,
      works: quoted.filter((l) => num(l.hours) > 0).map((l) => ({ description: l.description, hours: num(l.hours) })),
      extras,
    });
  }
  return out;
}

/** Words that describe the activity, not the object – they would match almost every job. */
const STOP = new Set([
  "und", "oder", "der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "mit", "von", "vom", "für", "fuer", "bei", "auf", "aus", "ist", "sind", "wird", "werden",
  "nicht", "noch", "auch", "inkl", "sowie", "neu", "neue", "neuen", "alt", "alte", "alten", "stk", "stück", "muss", "soll", "kunde", "bitte",
  "demontage", "montage", "demontieren", "montieren", "ersetzen", "ersatz", "liefern", "anschliessen", "anschluss", "ersetzt", "montiert", "demontiert", "austausch", "austauschen", "ausgetauscht", "tauschen", "getauscht", "angeschlossen", "arbeit", "arbeiten", "projekt", "auftrag", "regie", "service", "reparatur",
]);

export function keywords(text: string): string[] {
  return Array.from(new Set(
    text.toLowerCase().replace(/[^a-z0-9äöüéèà]/gi, " ").split(/\s+/).filter((w) => (w.length > 2 || w === "wc") && !STOP.has(w) && !/^\d+$/.test(w)),
  ));
}

/** German compounds: "waschtischarmatur" also matches "armatur". */
const same = (a: string, b: string) => a === b || (a.length >= 5 && b.includes(a)) || (b.length >= 5 && a.includes(b));

export type RankedJob = PastJob & { ref: string; score: number };

/**
 * The most comparable finished jobs for the given description. A job needs at least two
 * shared subject words (or one, when it only has one) – otherwise there is no comparison at all.
 */
export function rankSimilar(queryText: string, past: PastJob[], limit = 4): RankedJob[] {
  const q = keywords(queryText);
  if (!q.length) return [];
  return past
    .map((job) => {
      const own = keywords([job.title, ...job.works.map((w) => w.description), ...job.extras.map((w) => w.description)].join(" "));
      const shared = own.filter((w) => q.some((x) => same(w, x))).length;
      const need = Math.min(2, own.length);
      return { job, shared, score: own.length ? shared / Math.min(own.length, 8) : 0, need };
    })
    .filter((x) => x.need > 0 && x.shared >= x.need)
    .sort((a, b) => b.score - a.score || b.shared - a.shared)
    .slice(0, limit)
    .map((x, i) => ({ ...x.job, ref: `A${i + 1}`, score: Math.min(1, x.score) }));
}

const h = (v: number) => `${Math.round(v * 100) / 100} h`;
const list = (works: PastWork[], max: number) =>
  works.slice(0, max).map((w) => `${w.description} ${h(w.hours)}`).join("; ") + (works.length > max ? `; … (+${works.length - max})` : "");

/** One fact line per comparable job; only numbers that are really stored. */
export function experienceLine(job: RankedJob): string {
  if (job.type === "service") {
    return `[${job.ref}] Regie «${job.title}»: effektiv ${h(job.actualHours)}. Ausgeführt: ${list(job.works, 8)}.`;
  }
  const parts = [`[${job.ref}] Projekt «${job.title}»:`];
  if (job.plannedHours > 0) {
    const pct = Math.round(((job.actualHours - job.plannedHours) / job.plannedHours) * 100);
    parts.push(`offeriert ${h(job.plannedHours)}, effektiv gearbeitet ${h(job.actualHours)} (${pct >= 0 ? "+" : ""}${pct} %).`);
  } else {
    parts.push(`effektiv gearbeitet ${h(job.actualHours)} (keine offerierten Stunden erfasst).`);
  }
  if (job.works.length) parts.push(`Offerierte Arbeiten: ${list(job.works, 10)}.`);
  if (job.extras.length) parts.push(`Zusatzarbeiten in der Ausführung: ${list(job.extras, 6)}.`);
  return parts.join(" ");
}

export const NO_EXPERIENCE = "EIGENE ERFAHRUNGSWERTE: keine vergleichbaren abgeschlossenen Aufträge vorhanden. Stütze dich nur auf Branchenrichtwerte und behaupte KEINEN Vergleich mit früheren Aufträgen.";

export function experienceBlock(ranked: RankedJob[]): string {
  if (!ranked.length) return NO_EXPERIENCE;
  return [
    "EIGENE ERFAHRUNGSWERTE (abgeschlossene Aufträge dieses Betriebs mit effektiv erfassten Stunden). Nur verwenden, wenn die Arbeit wirklich vergleichbar ist; nichts hinzudichten:",
    ...ranked.map(experienceLine),
  ].join("\n");
}
