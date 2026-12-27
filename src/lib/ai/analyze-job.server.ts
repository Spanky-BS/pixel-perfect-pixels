import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { AiError, completeChat, type ChatPart } from "@/lib/ai/provider";
import { downloadFile, loadImages, type LoadedImage } from "@/lib/ai/inline-images.server";
import { classifyDoc, extractDocumentBytes } from "@/lib/ai/extract-document";
import { analysisSchema, imageNotesSchema, parseAiAnswer } from "@/lib/ai/validate";
import type { AiUsage } from "@/lib/ai/usage";
import { experienceBlock, rankSimilar } from "@/lib/experience";
import { loadPastJobs } from "@/lib/experience.server";
import { distinctAnalysisRows, mergeMetaPayload, sourcesFingerprint, sourcesUnchanged, staleAnalysisIds, type SourceStamp } from "@/lib/estimate-offer";

type Sb = SupabaseClient<Database>;

const SYSTEM = `Du bist ein erfahrener Sanitärinstallateur in der Schweiz (Haustechnik Nordwestschweiz).
Du wertest eine Bestandesaufnahme (Fotos, Sprachnotizen, Textnotizen, Unterlagen) aus und erstellst strukturierte Anforderungen.
WICHTIG: Erfinde KEINE fehlenden technischen Informationen (Dimensionen, Modelle, Anschlussarten, Farben, Marken).
Wenn etwas unklar ist, lasse das Feld leer und erstelle stattdessen einen offenen Punkt, z.B.
"genaue Dimension unklar", "Modell noch offen", "Anschlussart prüfen", "Farbe mit Kunde bestätigen", "vorhandene Leitung prüfen", "Ausführung vor Ort klären".
Unterlagen (PDF-Text, CSV, Excel) nur verwenden, soweit der Inhalt vorliegt. Erfinde nichts aus Dateinamen.
Notizen der Form "Antwort zu «Frage»: ..." sind verbindliche Antworten des Installateurs: nutze sie, stelle diese Frage NICHT erneut. Stelle nur Fragen, die für die Kostenschätzung wirklich relevant sind.
Gib für JEDE Arbeit realistische Stunden an (fachliche Schätzung eines Schweizer Sanitärmonteurs, 0.25-h-Schritte), und berücksichtige die Menge: "Demontage 2 x WC" = Aufwand für beide WC (z.B. 2 x 0.75 h = 1.5 h). Richtwerte: WC demontieren ca. 0.75 h/Stk, Waschtischarmatur demontieren ca. 0.5 h/Stk, Accessoire (Halter, Spender) ca. 0.25 h/Stk, Heizkörper entleeren ca. 0.5 h/Stk, WC montieren und anschliessen ca. 2 h/Stk, Waschtisch montieren und anschliessen ca. 1.5 h/Stk, Armatur montieren ca. 0.75 h/Stk, Vorwandelement setzen und anschliessen ca. 2.5 h/Stk, Badewanne demontieren ca. 2 h/Stk, Duschwanne setzen und anschliessen ca. 4 h/Stk, Spiegelschrank montieren ca. 1 h/Stk. Setze nicht pauschal 1 h.
STUNDEN-BASIS: Grundlage sind diese Branchenrichtwerte. Stehen unter EIGENE ERFAHRUNGSWERTE wirklich vergleichbare abgeschlossene Aufträge und weichen die effektiv gearbeiteten Stunden deutlich von den offerierten ab, passe die Stunden massvoll in diese Richtung an (Mix aus Richtwert und eigener Erfahrung) und schreibe ins Feld notiz genau, worauf du dich stützt, z.B. "Erfahrung aus «Titel»: offeriert 24 h, effektiv 31 h". Bei vergleichbaren Regieaufträgen darfst du die effektiv gearbeiteten Stunden als Orientierung nutzen. Ohne vergleichbare Aufträge bleibst du bei den Richtwerten und behauptest keinen Vergleich.
UMFANG: Berücksichtige Begehung, Problem und Kundenwunsch. Unterscheide Ersatzteile und Zubehör von kompletten Apparaten und benenne genau das benötigte Teil, z.B. "WC-Sitz" statt "WC", "Waschtischarmatur" statt "Waschtisch", "Befestigungsset", "Siphon". Erfasse einen kompletten Apparat nur, wenn er tatsächlich ersetzt oder neu geliefert wird. Richtwerte für Kleinteile: WC-Sitz ersetzen ca. 0.5 h, Siphon ersetzen ca. 0.5 h.
RÄUME: Sind mehrere Räume betroffen, erfasse die Arbeiten und das Material jedes Raums und gib den Raum im Feld raum an (z.B. "Bad OG", "Gäste-WC"). Gleichartige Arbeiten in einem Raum fasst du mit der Gesamtmenge zusammen. Erfasse dieselbe Arbeit im selben Raum nur einmal.
"Demontage und Remontage/Wiedermontage" IMMER in zwei getrennte Arbeiten aufteilen, z.B. "Demontage 1 x Pissoir" und "Montage 1 x Pissoir", je mit eigenen Stunden. Entsorgung, Fahrzeugpauschale, Kleinmaterial und Reserve NICHT als Positionen erfassen, das rechnet die App selbst.
Gib für jede Position eine Sicherheit an: niedrig, mittel oder hoch. Antworte auf Deutsch (Schweiz, ohne ß).`;

const tool = {
  type: "function" as const,
  function: {
    name: "erkannte_anforderungen",
    description: "Strukturierte Anforderungen aus der Bestandesaufnahme",
    parameters: {
      type: "object",
      properties: {
        material: {
          type: "array",
          items: {
            type: "object",
            properties: {
              kategorie: { type: "string" }, beschreibung: { type: "string" }, raum: { type: "string", description: "Raum, wenn mehrere Räume betroffen sind" }, menge: { type: "number" }, einheit: { type: "string" },
              marke: { type: "string" }, dimension: { type: "string" }, ausfuehrung: { type: "string" }, notiz: { type: "string" },
              sicherheit: { type: "string", enum: ["niedrig", "mittel", "hoch"] },
            },
            required: ["beschreibung", "sicherheit"],
          },
        },
        arbeit: {
          type: "array",
          items: {
            type: "object",
            properties: { beschreibung: { type: "string" }, raum: { type: "string", description: "Raum, wenn mehrere Räume betroffen sind" }, stunden: { type: "number", description: "Geschaetzter Aufwand in Stunden fuer die genannte Menge, in 0.25-h-Schritten" }, notiz: { type: "string" }, sicherheit: { type: "string", enum: ["niedrig", "mittel", "hoch"] } },
            required: ["beschreibung", "stunden", "sicherheit"],
          },
        },
        offene_punkte: { type: "array", items: { type: "string" } },
      },
      required: ["material", "arbeit", "offene_punkte"],
    },
  },
};

const IMAGE_NOTES_SYSTEM = `Du beschreibst Fotos einer Sanitär-Begehung in der Schweiz sachlich für die spätere Kostenschätzung.
Nenne je Bild sichtbare Apparate, Leitungen, Anschlüsse, Zustand, lesbare Beschriftungen, Masse und Texte auf Unterlagen.
Erfinde nichts. Höchstens 4 kurze Sätze je Bild. Gib für jedes Bild genau einen Eintrag mit seiner Nummer zurück. Deutsch (Schweiz, ohne ß).`;

const imageNotesTool = {
  type: "function" as const,
  function: {
    name: "bildbeschriebe",
    description: "Sachlicher Beschrieb je Bild",
    parameters: {
      type: "object",
      properties: {
        bilder: {
          type: "array",
          items: {
            type: "object",
            properties: { nummer: { type: "integer" }, beschreibung: { type: "string" } },
            required: ["nummer", "beschreibung"],
          },
        },
      },
      required: ["bilder"],
    },
  },
};

const IMAGES_PER_CALL = 8;
const MAX_IMAGES_PER_RUN = 40;
const MAX_BYTES_PER_CALL = 12 * 1024 * 1024;
const MAX_DOC_CHARS = 160_000;
const MAX_NOTE_CHARS = 120_000;
const ANALYSIS_TIMEOUT_MS = 100_000;

type Skip = { id: string; label: string; kind: "permanent" | "transient" | "limit"; path?: string };
type ImageNote = { path: string; text: string };

export type AnalysisResult = {
  count: number;
  skippedDocuments: string[];
  skippedSources: string[];
  nothingNew: boolean;
  unchanged: boolean;
};

type ImageSource = {
  id: string;
  table: "job_photos" | "job_documents";
  path: string;
  name: string;
  caption: string;
  analyzed: boolean;
};

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function storedSkips(meta: Record<string, unknown>): Skip[] {
  const raw = meta["skipped"];
  if (!Array.isArray(raw)) return [];
  return raw.filter((s): s is Skip => !!s && typeof s === "object" && typeof (s as Skip).id === "string" && typeof (s as Skip).label === "string");
}

function storedImageNotes(meta: Record<string, unknown>): Record<string, ImageNote> {
  const out: Record<string, ImageNote> = {};
  for (const [id, value] of Object.entries(record(meta["bildbeschriebe"]))) {
    const v = record(value);
    if (typeof v["path"] === "string" && typeof v["text"] === "string" && v["text"]) out[id] = { path: v["path"], text: v["text"] };
  }
  return out;
}

function result(partial: Partial<AnalysisResult> & { skips?: Skip[] }): AnalysisResult {
  const labels = (partial.skips ?? []).map((s) => s.label);
  return {
    count: partial.count ?? 0,
    skippedDocuments: labels,
    skippedSources: labels,
    nothingNew: partial.nothingNew ?? false,
    unchanged: partial.unchanged ?? false,
  };
}

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("de-CH", { timeZone: "Europe/Zurich" }) : "");

async function describeImages(batch: Array<{ source: ImageSource; part: ChatPart }>, usage: AiUsage[]) {
  const content: ChatPart[] = [{ type: "text", text: `Es folgen ${batch.length} Bilder.` }];
  batch.forEach((item, i) => {
    content.push({ type: "text", text: `Bild ${i + 1}${item.source.caption ? `: ${item.source.caption}` : ""}` }, item.part);
  });
  const res = await completeChat({ task: "bildbeschrieb", system: IMAGE_NOTES_SYSTEM, userContent: content, tools: [imageNotesTool], toolName: "bildbeschriebe" });
  usage.push(res.usage);
  const out = parseAiAnswer(imageNotesSchema, res.toolArguments);
  const notes = new Map<string, string>();
  for (const row of out.bilder) {
    const item = batch[row.nummer - 1];
    if (item && !notes.has(item.source.id)) notes.set(item.source.id, row.beschreibung.slice(0, 1200));
  }
  return notes;
}

export async function runAnalysis(sb: Sb, jobId: string, force = false): Promise<AnalysisResult> {
  const reads = await Promise.all([
    sb.from("jobs").select("title, notes, problem_description, customer_request").eq("id", jobId).maybeSingle(),
    sb.from("voice_notes").select("id, kind, transcript, created_at, analyzed_at").eq("job_id", jobId).order("created_at"),
    sb.from("job_photos").select("id, storage_path, description, category, analyzed_at, taken_at").eq("job_id", jobId).order("taken_at"),
    sb.from("material_categories").select("name").order("sort_order"),
    sb.from("job_documents").select("id, storage_path, file_name, file_type, mime_type, description, analyzed_at, created_at").eq("job_id", jobId).order("created_at"),
    sb.from("material_requirements").select("description, quantity, unit, source").eq("job_id", jobId),
    sb.from("labour_items").select("description, hours, source").eq("job_id", jobId),
    sb.from("open_questions").select("text").eq("job_id", jobId),
    sb.from("ai_suggestions").select("id, kind, payload, state, created_at").eq("job_id", jobId).eq("kind", "meta").order("created_at", { ascending: false }).limit(1),
  ]);
  const failed = reads.find((r) => r.error)?.error;
  if (failed) throw new Error(failed.message);
  const [{ data: job }, { data: allNotes }, { data: allPhotos }, { data: cats }, { data: allDocs }, { data: mats }, { data: labs }, { data: opens }, { data: metaRows }] = reads;
  if (!job) throw new Error("Auftrag nicht gefunden");

  const noteRows = allNotes ?? [];
  const notes = noteRows.filter((n) => n.transcript?.trim());
  const missingTranscripts = noteRows.filter((n) => !n.transcript?.trim());
  const photos = allPhotos ?? [];
  const docs = allDocs ?? [];
  const followUp = (labs ?? []).some((l) => l.source !== "execution") || (mats ?? []).some((m) => m.source !== "execution");

  const transcriptSkips: Skip[] = missingTranscripts.map((n) => ({
    id: n.id,
    kind: "permanent",
    label: n.kind === "voice" ? `Sprachnotiz vom ${day(n.created_at)} ohne Transkript` : `Leere Textnotiz vom ${day(n.created_at)}`,
  }));
  if (!notes.length && !photos.length && !docs.length) {
    return result({ nothingNew: true, skips: transcriptSkips });
  }

  // created_at, because marking a note analysed also bumps updated_at; the text itself detects edits.
  const captures: SourceStamp[] = [
    ...noteRows.map((n) => ({ id: n.id, analyzedAt: n.analyzed_at, updatedAt: n.created_at, text: n.transcript })),
    ...photos.map((p) => ({ id: p.id, analyzedAt: p.analyzed_at, updatedAt: p.taken_at, text: [p.storage_path, p.category, p.description].filter(Boolean).join(" ") })),
    ...docs.map((d) => ({ id: d.id, analyzedAt: d.analyzed_at, updatedAt: d.created_at, text: [d.storage_path, d.file_name, d.description].filter(Boolean).join(" ") })),
  ];
  const fingerprint = sourcesFingerprint({
    title: job.title,
    notes: job.notes,
    problem: job.problem_description,
    request: job.customer_request,
    captures,
  });
  const meta = record(metaRows?.[0]?.payload);
  const stored = String(meta["fingerprint"] ?? "") || null;
  const previousSkips = storedSkips(meta);
  if (!force && stored === fingerprint) {
    const skippedIds = new Set(previousSkips.map((s) => s.id));
    const evaluated = captures.filter((c) => !skippedIds.has(c.id));
    if (sourcesUnchanged(evaluated, stored, fingerprint) && !previousSkips.some((s) => s.kind === "limit")) {
      const retry = previousSkips.filter((s) => s.kind === "transient");
      const probes = await Promise.all(retry.map((s) => (s.path ? downloadFile(sb as never, s.path) : Promise.resolve({ ok: true }))));
      if (!probes.some((p) => p.ok)) return result({ unchanged: true, skips: previousSkips });
    }
  }

  const skips: Skip[] = [...transcriptSkips];
  const usage: AiUsage[] = [];
  const done = { voice_notes: [] as string[], job_photos: [] as string[], job_documents: [] as string[] };

  const noteTexts: string[] = [];
  let noteChars = 0;
  for (const n of notes) {
    const line = `${n.kind === "voice" ? "Sprachnotiz" : "Textnotiz"}: ${n.transcript!.trim()}`;
    if (noteChars + line.length > MAX_NOTE_CHARS) {
      skips.push({ id: n.id, kind: "permanent", label: `Notiz vom ${day(n.created_at)} (zu viel Text für eine Auswertung)` });
      continue;
    }
    noteChars += line.length;
    noteTexts.push(line);
    done.voice_notes.push(n.id);
  }

  const images: ImageSource[] = photos.map((p, i) => ({
    id: p.id,
    table: "job_photos",
    path: p.storage_path,
    name: `Foto ${i + 1}`,
    caption: [p.category, p.description].filter(Boolean).join(" – "),
    analyzed: !!p.analyzed_at,
  }));
  const docTexts: string[] = [];
  let docChars = 0;
  for (const doc of docs) {
    const kind = classifyDoc(doc.file_name, doc.mime_type, doc.file_type);
    const caption = doc.description?.trim() ?? "";
    if (kind === "image") {
      images.push({ id: doc.id, table: "job_documents", path: doc.storage_path, name: `Unterlage «${doc.file_name}»`, caption, analyzed: !!doc.analyzed_at });
      continue;
    }
    if (kind === "other") {
      skips.push({ id: doc.id, kind: "permanent", label: `${doc.file_name} (Format wird nicht automatisch ausgewertet)` });
      continue;
    }
    if (docChars >= MAX_DOC_CHARS) {
      skips.push({ id: doc.id, kind: "permanent", label: `${doc.file_name} (zu viele Unterlagen für eine Auswertung)` });
      continue;
    }
    const file = await downloadFile(sb as never, doc.storage_path);
    if (!file.ok) {
      skips.push({ id: doc.id, kind: file.transient ? "transient" : "permanent", path: doc.storage_path, label: `${doc.file_name} (${file.reason})` });
      continue;
    }
    const extracted = await extractDocumentBytes(file.bytes, { fileName: doc.file_name, mimeType: doc.mime_type, fileType: doc.file_type });
    if (!extracted.ok) {
      skips.push({ id: doc.id, kind: "permanent", label: `${doc.file_name} (${extracted.reason})` });
      continue;
    }
    const room = MAX_DOC_CHARS - docChars;
    const body = extracted.text.slice(0, room);
    docChars += body.length;
    docTexts.push(`Unterlage «${doc.file_name}» (${extracted.kind})${caption ? ` – ${caption}` : ""}:\n${body}`);
    if (extracted.truncated || body.length < extracted.text.length) {
      skips.push({ id: doc.id, kind: "permanent", label: `${doc.file_name} (nur teilweise ausgewertet, zu lang)` });
    } else {
      done.job_documents.push(doc.id);
    }
  }

  const cached = storedImageNotes(meta);
  const imageNotes: Record<string, ImageNote> = {};
  const described: Array<{ source: ImageSource; text: string }> = [];
  const pendingImages: ImageSource[] = [];
  for (const img of [...images.filter((i) => !i.analyzed), ...images.filter((i) => i.analyzed)]) {
    const hit = cached[img.id];
    if (hit && hit.path === img.path) {
      imageNotes[img.id] = hit;
      described.push({ source: img, text: hit.text });
      done[img.table].push(img.id);
    } else pendingImages.push(img);
  }

  const skipImage = (img: ImageSource, loaded: Extract<LoadedImage, { ok: false }>) =>
    skips.push({ id: img.id, kind: loaded.transient ? "transient" : "permanent", path: img.path, label: `${img.name} (${loaded.reason})` });

  type Loaded = { source: ImageSource; part: ChatPart; bytes: number };
  const direct: Loaded[] = [];
  let overflow: Loaded[] = [];
  let directBytes = 0;
  let loadedCount = 0;
  let index = 0;

  const describeOverflow = async () => {
    const batches: Loaded[][] = [];
    let batchBytes = 0;
    for (const item of overflow) {
      const last = batches.at(-1);
      if (!last || last.length >= IMAGES_PER_CALL || batchBytes + item.bytes > MAX_BYTES_PER_CALL) {
        batches.push([item]);
        batchBytes = item.bytes;
      } else {
        last.push(item);
        batchBytes += item.bytes;
      }
    }
    overflow = [];
    const outcomes = await Promise.allSettled(batches.map((b) => describeImages(b, usage)));
    outcomes.forEach((outcome, j) => {
      const batch = batches[j]!;
      if (outcome.status === "rejected") {
        const e = outcome.reason;
        if (e instanceof AiError && e.kind !== "invalid") throw e;
        for (const { source } of batch) skips.push({ id: source.id, kind: "transient", label: `${source.name} (Auswertung fehlgeschlagen)` });
        return;
      }
      for (const { source } of batch) {
        const text = outcome.value.get(source.id);
        if (!text) {
          skips.push({ id: source.id, kind: "transient", label: `${source.name} (Auswertung fehlgeschlagen)` });
          continue;
        }
        imageNotes[source.id] = { path: source.path, text };
        described.push({ source, text });
        done[source.table].push(source.id);
      }
    });
  };

  while (index < pendingImages.length && loadedCount < MAX_IMAGES_PER_RUN) {
    const slice = pendingImages.slice(index, index + Math.min(IMAGES_PER_CALL, MAX_IMAGES_PER_RUN - loadedCount));
    index += slice.length;
    const loaded = await loadImages(sb as never, slice.map((s) => s.path));
    loaded.forEach((item, i) => {
      const source = slice[i]!;
      if (!item.ok) return void skipImage(source, item);
      loadedCount++;
      if (direct.length < IMAGES_PER_CALL && directBytes + item.bytes <= MAX_BYTES_PER_CALL) {
        direct.push({ source, part: item.part, bytes: item.bytes });
        directBytes += item.bytes;
      } else overflow.push({ source, part: item.part, bytes: item.bytes });
    });
    // Describe extra images in portions, so only a few are held in memory at once.
    if (overflow.length >= IMAGES_PER_CALL * 2) await describeOverflow();
  }
  if (overflow.length) await describeOverflow();
  for (const img of pendingImages.slice(index)) {
    skips.push({ id: img.id, kind: "limit", label: `${img.name} (zu viele Bilder, folgt bei der nächsten Auswertung)` });
  }
  for (const { source } of direct) done[source.table].push(source.id);

  if (!noteTexts.length && !docTexts.length && !direct.length && !described.length) {
    throw new Error(`Keine auswertbare Quelle: ${skips.map((s) => s.label).slice(0, 3).join(", ")}. Bestehende Angaben bleiben unverändert.`);
  }

  const known = [
    ...(mats ?? []).filter((m) => m.source !== "execution").map((m) => `Material: ${m.description} (${m.quantity} ${m.unit})`),
    ...(labs ?? []).filter((l) => l.source !== "execution").map((l) => `Arbeit: ${l.description} (${l.hours} h)`),
    ...(opens ?? []).map((o) => `Offener Punkt: ${o.text}`),
  ];
  // Own finished jobs with real hours; with none, the model is told to stay with guideline values.
  const past = await loadPastJobs(sb, jobId).catch(() => []);
  const experience = experienceBlock(rankSimilar(
    [job.title, job.notes, job.problem_description, job.customer_request, ...notes.map((n) => n.transcript), ...photos.map((p) => p.description), ...docs.map((d) => d.description)].filter(Boolean).join(" "),
    past,
    4,
  ));

  // Captions of skipped images and documents are still the owner's own words.
  const skippedIds = new Set(skips.map((s) => s.id));
  const orphanCaptions = [
    ...images.filter((i) => skippedIds.has(i.id) && i.caption).map((i) => `${i.name} (Bild nicht ausgewertet), Beschriftung: ${i.caption}`),
    ...docs.filter((d) => skippedIds.has(d.id) && d.description?.trim() && !images.some((i) => i.id === d.id) && !docTexts.some((t) => t.startsWith(`Unterlage «${d.file_name}»`))).map((d) => `Unterlage «${d.file_name}», Beschreibung: ${d.description!.trim()}`),
  ];

  const text = [
    `Projekt: ${job.title}`,
    job.notes && `Notizen: ${job.notes}`,
    job.problem_description && `Problem: ${job.problem_description}`,
    job.customer_request && `Kundenwunsch: ${job.customer_request}`,
    `Verfügbare Materialkategorien: ${(cats ?? []).map((c) => c.name).join(", ")}`,
    followUp && known.length
      ? `BEREITS ERFASST: Gib die aktuelle fachliche Einschätzung vollständig zurück, auch für diese Positionen. Verwende für unveränderte Positionen dieselbe Bezeichnung:\n${known.join("\n")}`
      : null,
    ...noteTexts,
    ...docTexts,
    described.length
      ? `Weitere Bilder dieser Begehung (bereits gesichtet, Inhalt berücksichtigen):\n${described.map((d) => `- ${d.source.name}${d.source.caption ? ` (${d.source.caption})` : ""}: ${d.text}`).join("\n")}`
      : null,
    ...orphanCaptions,
    experience,
    skips.length
      ? `Diese Quellen liegen vor, wurden aber NICHT vollständig automatisch ausgewertet: ${skips.map((s) => s.label).join("; ")}`
      : null,
  ].filter(Boolean).join("\n");

  const content: ChatPart[] = [{ type: "text", text }];
  for (const { source, part } of direct) {
    content.push({ type: "text", text: `${source.name}${source.caption ? `: ${source.caption}` : ""}` }, part);
  }

  const res = await completeChat({
    task: "analyse",
    system: SYSTEM,
    userContent: content,
    tools: [tool],
    toolName: "erkannte_anforderungen",
    timeoutMs: ANALYSIS_TIMEOUT_MS,
  });
  usage.push(res.usage);
  const out = parseAiAnswer(analysisSchema, res.toolArguments);
  if (!out.material.length && !out.arbeit.length && !out.offene_punkte.length) {
    throw new Error("Leere Auswertung – bestehende Angaben bleiben unverändert");
  }

  const open = [...new Set(out.offene_punkte)];
  for (const s of skips) {
    if (!docs.some((d) => d.id === s.id)) continue;
    const msg = `Unterlage nicht automatisch ausgewertet: ${s.label}`;
    if (!open.includes(msg)) open.push(msg);
  }

  const rows = [
    ...distinctAnalysisRows("material", out.material).map((m) => ({ job_id: jobId, kind: "material", payload: m as never, confidence: m.sicherheit, state: "pending" })),
    ...distinctAnalysisRows("labour", out.arbeit).map((m) => ({ job_id: jobId, kind: "labour", payload: m as never, confidence: m.sicherheit, state: "pending" })),
    ...open.map((t) => ({ job_id: jobId, kind: "open", payload: { text: t } as never, confidence: null, state: "pending" })),
  ];
  const { data: inserted, error: insertError } = await sb.from("ai_suggestions").insert(rows).select("id");
  if (insertError) throw new Error(insertError.message);
  const insertedIds = (inserted ?? []).map((row) => row.id);
  const rollback = async (message: string): Promise<never> => {
    if (insertedIds.length) await sb.from("ai_suggestions").delete().in("id", insertedIds);
    throw new Error(message);
  };
  if (insertedIds.length !== rows.length) await rollback("Vorschläge wurden nicht vollständig gespeichert");
  // Previous pending proposals are removed only after the new ones are stored.
  const { data: pending, error: pendingError } = await sb.from("ai_suggestions").select("id, payload").eq("job_id", jobId).eq("state", "pending");
  if (pendingError) await rollback(pendingError.message);
  const staleIds = staleAnalysisIds(pending ?? [], insertedIds);
  if (staleIds.length) {
    const { error: staleError } = await sb.from("ai_suggestions").delete().in("id", staleIds);
    if (staleError) await rollback(staleError.message);
  }

  const now = new Date().toISOString();
  const tableOf = (id: string): keyof typeof done =>
    noteRows.some((n) => n.id === id) ? "voice_notes" : photos.some((p) => p.id === id) ? "job_photos" : "job_documents";
  const unmark = { voice_notes: [] as string[], job_photos: [] as string[], job_documents: [] as string[] };
  for (const c of captures) if (c.analyzedAt && skippedIds.has(c.id)) unmark[tableOf(c.id)].push(c.id);
  const tables = ["voice_notes", "job_photos", "job_documents"] as const;
  const marked = await Promise.all([
    ...tables.filter((t) => done[t].length).map((t) => sb.from(t).update({ analyzed_at: now }).in("id", done[t])),
    ...tables.filter((t) => unmark[t].length).map((t) => sb.from(t).update({ analyzed_at: null }).in("id", unmark[t])),
  ]);
  const markError = marked.find((r) => r.error)?.error;
  if (markError) throw new Error(markError.message);

  // Read again so decisions the owner made during the AI call are kept.
  const { data: latest, error: latestError } = await sb.from("ai_suggestions").select("payload").eq("job_id", jobId).eq("kind", "meta").order("created_at", { ascending: false }).limit(1);
  if (latestError) throw new Error(latestError.message);
  const { error: metaError } = await sb.from("ai_suggestions").insert({
    job_id: jobId,
    kind: "meta",
    payload: mergeMetaPayload(latest?.[0]?.payload ?? metaRows?.[0]?.payload, {
      fingerprint,
      skipped: skips,
      bildbeschriebe: imageNotes,
      ki: { at: now, calls: usage },
    }) as never,
    state: "accepted",
  });
  if (metaError) throw new Error(metaError.message);
  return result({ count: rows.length, skips });
}
