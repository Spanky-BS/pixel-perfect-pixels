/** Extracts worked hours and activities from a spoken sentence (German, Swiss). */

export type VoiceTimeStatus = "ok" | "missing" | "ambiguous";

export type VoiceTimeSegment = {
  hours: number | null;
  activity: string;
  source: string;
  status: VoiceTimeStatus;
  message: string | null;
};

export type VoiceTimeParse = {
  hours: number | null;
  note: string;
  segments: VoiceTimeSegment[];
  status: VoiceTimeStatus;
  message: string | null;
};

export type VoiceTimeDraft = {
  keep: boolean;
  hoursText: string;
  parsedHours: number | null;
  activity: string;
  status: VoiceTimeStatus;
  source: string;
  message: string | null;
};

const ONES = ["null", "ein", "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun"];
const TEENS = ["zehn", "elf", "zwölf", "dreizehn", "vierzehn", "fünfzehn", "sechzehn", "siebzehn", "achtzehn", "neunzehn"];
const TENS = ["", "", "zwanzig", "dreissig", "vierzig", "fünfzig", "sechzig"];

const WORD_VALUE = new Map<string, number>();

function remember(word: string, value: number) {
  WORD_VALUE.set(word, value);
  WORD_VALUE.set(word.replace(/ü/g, "ue").replace(/ö/g, "oe").replace(/ä/g, "ae"), value);
  WORD_VALUE.set(word.replace(/ß/g, "ss"), value);
}

for (let n = 0; n <= 60; n++) {
  if (n < 10) remember(ONES[n]!, n);
  else if (n < 20) remember(TEENS[n - 10]!, n);
  else {
    const ten = Math.floor(n / 10);
    const one = n % 10;
    remember(one === 0 ? TENS[ten]! : `${ONES[one]}und${TENS[ten]}`, n);
  }
}
remember("eins", 1);
remember("eine", 1);
remember("einen", 1);
remember("einer", 1);
remember("zwo", 2);
remember("dreißig", 30);
remember("fünfzig", 50);

const HALF_VALUE = new Map<string, number>([
  ["eineinhalb", 1.5],
  ["anderthalb", 1.5],
  ["anderthalbe", 1.5],
]);
for (const [word, value] of WORD_VALUE) {
  if (value >= 2 && value <= 12) HALF_VALUE.set(`${word}einhalb`, value + 0.5);
}

const NUMBER_WORDS = [...new Set([...WORD_VALUE.keys(), ...HALF_VALUE.keys(), "halb", "halbe", "halben", "halber", "halbes"])]
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join("|");

const NUM = String.raw`(?:\d+(?:[.,]\d+)?|${NUMBER_WORDS})`;
const HOUR_UNIT = String.raw`(?:stunden|stunde|std\.?|h)`;
const MIN_UNIT = String.raw`(?:minuten|minute|min\.?)`;
const AMOUNT = String.raw`(?:${NUM}(?:\s*(?:und\s*)?(?:eine\s+halbe|einhalb|eineinhalb))?|(?:eine|ein|einen)\s+halbe|halbe?)`;

const EDGE_L = String.raw`(?<![\p{L}\p{N}_])`;
const EDGE_R = String.raw`(?![\p{L}\p{N}_])`;
const RANGE_RE = new RegExp(
  String.raw`${EDGE_L}(${NUM})\s*(?:bis|-|–)\s*(${NUM})\s*(${HOUR_UNIT}|${MIN_UNIT})${EDGE_R}`,
  "giu",
);
const HOUR_RE = new RegExp(
  String.raw`${EDGE_L}(${AMOUNT})\s*${HOUR_UNIT}${EDGE_R}(?:\s*(?:und\s*)?(${NUM})\s*${MIN_UNIT}${EDGE_R})?`,
  "giu",
);
const MIN_RE = new RegExp(String.raw`${EDGE_L}(${NUM})\s*${MIN_UNIT}${EDGE_R}`, "giu");
const VAGUE_RE = /(?<![\p{L}\p{N}_])(?:ein paar|einige|mehrere|ein wenig|kurz)\s+(?:stunden|stunde|minuten)(?![\p{L}\p{N}_])/giu;
const CLOCK_RE = /(?<![\p{L}\p{N}_])(?:[01]?\d|2[0-3]):[0-5]\d(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])(?:[01]?\d|2[0-3])\.[0-5]\d\s*uhr(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])(?:um|von|bis)\s+(?:[01]?\d|2[0-3])(?:[:.][0-5]\d)?(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])(?:[01]?\d|2[0-3])\s*uhr(?:\s*[0-5]?\d)?(?![\p{L}\p{N}_])/giu;
const QUANTITY_RE = /(?<![\p{L}\p{N}_])\d+(?:[.,]\d+)?\s*(?:mm|cm|dm|meter|stk\.?|stück|stueck|liter|bar|zoll|kg|grad|°|%|chf|fr\.?|franken)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])\d+(?:[.,]\d+)?\s*m(?![\p{L}\p{N}_]|in)/giu;
const ARTICLE_RE = /(?<![\p{L}\p{N}_])(?:artikel(?:nummer|nr\.?)?|art\.?\s*-?\s*nr\.?|artikelnr\.?)\s*[:.]?\s*[\d][\d./-]*/giu;
const PER_ITEM_RE = /(?:^|[\s,;:])(?:à|a|pro|je|per)\s*$/i;

type Hit = {
  start: number;
  end: number;
  hours: number | null;
  status: VoiceTimeStatus;
  source: string;
  message: string | null;
};

export function parseVoiceTime(text: string): VoiceTimeParse {
  const src = text.trim();
  if (!src) {
    return emptyParse("Keine Zeitangabe erkannt. Bitte Stunden manuell ergänzen.");
  }

  const masked = maskNonDurations(src);
  const hits = findHits(src, masked);
  if (!hits.length) {
    const activity = cleanActivity(src);
    return {
      hours: null,
      note: activity,
      segments: [{ hours: null, activity, source: "", status: "missing", message: "Keine Zeitangabe erkannt. Bitte Stunden manuell ergänzen." }],
      status: "missing",
      message: "Keine Zeitangabe erkannt. Bitte Stunden manuell ergänzen.",
    };
  }

  const activityBeforeTime = cleanActivity(src.slice(0, hits[0]!.start)).length > 0;
  const segments = hits.map((hit, index) => {
    const prevEnd = index === 0 ? 0 : hits[index - 1]!.end;
    const nextStart = index === hits.length - 1 ? src.length : hits[index + 1]!.start;
    const before = src.slice(prevEnd, hit.start);
    const after = src.slice(hit.end, nextStart);
    const activity = activityBeforeTime ? cleanActivity(before) || cleanActivity(after) : cleanActivity(after) || cleanActivity(before);
    return {
      hours: hit.hours,
      activity,
      source: hit.source,
      status: hit.status,
      message: hit.message,
    };
  });

  const status = overallStatus(segments);
  const single = segments.length === 1 ? segments[0]! : null;
  return {
    hours: single?.status === "ok" ? single.hours : null,
    note: single ? single.activity : segments.map((s) => s.activity).filter(Boolean).join("; "),
    segments,
    status,
    message: statusMessage(status, segments.length),
  };
}

export function draftsFromParse(parsed: VoiceTimeParse): VoiceTimeDraft[] {
  return parsed.segments.map((segment) => ({
    keep: true,
    hoursText: segment.hours == null ? "" : formatVoiceHours(segment.hours),
    parsedHours: segment.hours,
    activity: segment.activity,
    status: segment.status,
    source: segment.source,
    message: segment.message,
  }));
}

export function formatVoiceHours(hours: number): string {
  if (!Number.isFinite(hours)) return "";
  const rounded = Number(hours.toFixed(6));
  return String(rounded);
}

export function parseHoursInput(raw: string): number | null {
  const trimmed = raw.trim().replace(",", ".");
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

/** Technician dictation only. Offer hours, problem text and clock times are not evidence of worked time. */
export function captureEvidenceText(input: { extraText?: string | null | undefined; notes?: Array<{ transcript?: string | null }> }): string {
  return [
    ...(input.notes ?? []).map((note) => note.transcript?.trim() ?? "").filter(Boolean),
    input.extraText?.trim() ?? "",
  ].filter(Boolean).join("\n");
}

export function evidencedHoursFromDictation(text: string): number[] {
  if (!text.trim()) return [];
  return parseVoiceTime(text).segments
    .filter((segment) => segment.status === "ok" && segment.hours != null)
    .map((segment) => segment.hours!);
}

/**
 * Actual time capture: keep an AI hour only when the dictation contains the same unambiguous duration.
 * The stored value is the dictated duration, not a rounded or invented model estimate.
 */
export function bindAiLabourHours<T extends { hours: number | null }>(dictation: string, rows: T[]): T[] {
  const pool = evidencedHoursFromDictation(dictation);
  return rows.map((row) => {
    if (row.hours == null || !Number.isFinite(row.hours) || row.hours <= 0) return { ...row, hours: null };
    const index = pool.findIndex((hours) => Math.abs(hours - row.hours!) <= 0.01);
    if (index < 0) return { ...row, hours: null };
    const evidenced = pool[index]!;
    pool.splice(index, 1);
    return { ...row, hours: evidenced };
  });
}

export function confirmVoiceDrafts(drafts: VoiceTimeDraft[]): { ok: true; rows: Array<{ hours: number; activity: string }> } | { ok: false; error: string } {
  const kept = drafts.filter((draft) => draft.keep);
  if (!kept.length) return { ok: false, error: "Mindestens einen Eintrag übernehmen." };
  const rows: Array<{ hours: number; activity: string }> = [];
  for (const draft of kept) {
    const edited = parseHoursInput(draft.hoursText);
    const unchanged = draft.parsedHours != null && draft.hoursText === formatVoiceHours(draft.parsedHours);
    const hours = unchanged ? draft.parsedHours : edited;
    if (hours == null) return { ok: false, error: "Stunden fehlen oder sind ungültig. Bitte vor dem Speichern ergänzen." };
    rows.push({ hours, activity: draft.activity.trim() });
  }
  return { ok: true, rows };
}

function emptyParse(message: string): VoiceTimeParse {
  return {
    hours: null,
    note: "",
    segments: [{ hours: null, activity: "", source: "", status: "missing", message }],
    status: "missing",
    message,
  };
}

function maskNonDurations(text: string): string {
  let masked = text;
  for (const pattern of [CLOCK_RE, QUANTITY_RE, ARTICLE_RE]) {
    masked = masked.replace(pattern, (match) => " ".repeat(match.length));
  }
  return masked;
}

function findHits(original: string, masked: string): Hit[] {
  const hits: Hit[] = [];
  const occupied: Array<[number, number]> = [];

  const take = (start: number, end: number) => {
    if (occupied.some(([a, b]) => start < b && end > a)) return false;
    occupied.push([start, end]);
    return true;
  };

  for (const match of masked.matchAll(RANGE_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (!take(start, end)) continue;
    hits.push({
      start,
      end,
      hours: null,
      status: "ambiguous",
      source: original.slice(start, end).trim(),
      message: "Zeitspanne ist mehrdeutig. Bitte die Stunden manuell eintragen.",
    });
  }

  for (const match of masked.matchAll(VAGUE_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (!take(start, end)) continue;
    hits.push({
      start,
      end,
      hours: null,
      status: "ambiguous",
      source: original.slice(start, end).trim(),
      message: "Zeitangabe ist ungenau. Bitte die Stunden manuell eintragen.",
    });
  }

  for (const match of masked.matchAll(HOUR_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (!take(start, end)) continue;
    const hours = hoursFromAmount(match[1] ?? "", match[2]);
    hits.push(durationHit(original, start, end, hours));
  }

  for (const match of masked.matchAll(MIN_RE)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (PER_ITEM_RE.test(masked.slice(Math.max(0, start - 8), start))) {
      if (!take(start, end)) continue;
      hits.push({
        start,
        end,
        hours: null,
        status: "ambiguous",
        source: original.slice(start, end).trim(),
        message: "Minutenangabe ohne eindeutigen Arbeitszeit-Kontext. Bitte Stunden manuell prüfen.",
      });
      continue;
    }
    if (!take(start, end)) continue;
    const minutes = readNumber(match[1] ?? "");
    const hours = minutes == null ? null : minutes / 60;
    hits.push(durationHit(original, start, end, hours));
  }

  return hits.sort((a, b) => a.start - b.start);
}

function durationHit(original: string, start: number, end: number, hours: number | null): Hit {
  const source = original.slice(start, end).trim();
  if (hours == null || hours <= 0) {
    return { start, end, hours: null, status: "missing", source, message: "Zeitangabe konnte nicht gelesen werden. Bitte Stunden manuell ergänzen." };
  }
  if (hours > 24) {
    return { start, end, hours, status: "ambiguous", source, message: "Mehr als 24 Stunden erkannt. Bitte vor dem Speichern prüfen." };
  }
  return { start, end, hours, status: "ok", source, message: null };
}

function hoursFromAmount(amountRaw: string, minutesRaw: string | undefined): number | null {
  const amount = readAmount(amountRaw);
  if (amount == null) return null;
  if (!minutesRaw) return amount;
  const minutes = readNumber(minutesRaw);
  if (minutes == null) return null;
  return amount + minutes / 60;
}

function readAmount(raw: string): number | null {
  const text = normalizeWords(raw);
  if (!text) return null;
  if (HALF_VALUE.has(text)) return HALF_VALUE.get(text)!;
  if (text === "halb" || text === "halbe" || text === "halben" || text === "halber" || text === "halbes") return 0.5;
  if (/^(?:eine|ein|einen)\s+halbe$/.test(text)) return 0.5;
  const half = text.match(new RegExp(String.raw`^(${NUM})\s*(?:und\s*)?(eine\s+halbe|einhalb|eineinhalb)$`, "i"));
  if (half) {
    const base = readNumber(half[1] ?? "");
    if (base == null) return null;
    return base + (half[2] === "eineinhalb" ? 1.5 : 0.5);
  }
  return readNumber(text);
}

function readNumber(raw: string): number | null {
  const text = normalizeWords(raw);
  if (!text) return null;
  if (HALF_VALUE.has(text)) return HALF_VALUE.get(text)!;
  if (WORD_VALUE.has(text)) return WORD_VALUE.get(text)!;
  if (/^\d+(?:[.,]\d+)?$/.test(text)) {
    const value = Number(text.replace(",", "."));
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

function cleanActivity(value: string): string {
  let text = value
    .replace(/(?<![\p{L}\p{N}_])(heute|ich habe|habe ich|hab|gearbeitet|gemacht)(?![\p{L}\p{N}_])/giu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.:;\-–]+|[\s,.:;\-–]+$/g, "")
    .trim();
  text = text.replace(/^(und|,)\s*/i, "").replace(/\s+(und|,)$/i, "").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

function overallStatus(segments: VoiceTimeSegment[]): VoiceTimeStatus {
  if (segments.some((segment) => segment.status === "ambiguous")) return "ambiguous";
  if (segments.some((segment) => segment.status !== "ok" || segment.hours == null)) return "missing";
  return "ok";
}

function statusMessage(status: VoiceTimeStatus, count: number): string | null {
  if (status === "ok") return count > 1 ? `${count} Zeitabschnitte erkannt. Bitte vor dem Speichern prüfen.` : null;
  if (status === "ambiguous") return "Mindestens eine Zeitangabe ist mehrdeutig. Bitte Stunden prüfen oder ergänzen.";
  return "Keine eindeutige Arbeitszeit erkannt. Bitte Stunden manuell ergänzen.";
}

function normalizeWords(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
