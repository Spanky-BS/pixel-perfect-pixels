import type { SupabaseClient } from "@supabase/supabase-js";
import { ConfigurationError, GatewayError, PaymentRequiredError, RateLimitError, TimeoutError, streamResponse } from "@lovable.dev/ai-gateway";
import { REVIEW_MODEL } from "@/lib/ai/models";
import { logAiError, logUsage, readUsage } from "@/lib/ai/usage";
import { hashInput, reuseOrRun } from "@/lib/ai/dedupe";
import type { Database } from "@/integrations/supabase/types";
import { experienceBlock, rankSimilar, type RankedJob } from "@/lib/experience";
import { loadPastJobs } from "@/lib/experience.server";
import { MAX_AI_HINTS, sanitizeAiHints, type Hint, type HintStage, type RawAiHint } from "@/lib/job-hints";

type Sb = SupabaseClient<Database>;

const BASE = `Du bist ein erfahrener Schweizer Sanitärmeister und liest als Kollege bei Haustechnik Nordwestschweiz mit.
Du gibst höchstens ${MAX_AI_HINTS} kurze Hinweise oder Rückfragen, die Geld, Zeit oder Ärger sparen.
REGELN:
- Nur Punkte, die sich aus den gelieferten Daten ergeben. Erfinde KEINE Masse, Modelle, Marken, Preise, Mengen, Normen, Vorschriften oder frühere Aufträge.
- Fehlt eine Angabe, stelle eine Rückfrage (art "frage") statt etwas anzunehmen.
- quelle "angaben": Lücke oder Widerspruch in den gelieferten Daten.
- quelle "branche": allgemein übliche Praxis oder Richtwert im Schweizer Sanitärgewerbe. Nur wenn du sicher bist, und klar als Richtwert formulieren ("üblich ca. …").
- quelle "erfahrung": NUR mit ref auf einen unter EIGENE ERFAHRUNGSWERTE aufgeführten Auftrag (z.B. "A1"). Übernimm die dort stehenden Zahlen unverändert. Stehen dort keine vergleichbaren Aufträge, gibt es keine Hinweise mit quelle "erfahrung" und keine Aussage über frühere Aufträge.
- Eigene Erfahrungswerte gehen vor Branchenrichtwerten, wenn der Auftrag wirklich vergleichbar ist.
- Wiederhole nichts, was unter BEREITS BEKANNT steht.
- Fällt nichts Wesentliches auf, gib eine leere Liste zurück. Lieber kein Hinweis als ein belangloser.
- Schreibe das Kürzel (A1 …) nie in den Text, nur ins Feld ref; im Text heisst es "dort". Unterscheide genau zwischen offerierten und effektiv gearbeiteten Stunden.
- Jeder Hinweis höchstens 2 kurze Sätze und zusammen höchstens 170 Zeichen, konkret (Position nennen), Du-Form, Deutsch (Schweiz, ohne ß).`;

const FOCUS: Record<HintStage, string> = {
  grobkosten: `PRÜFE DIE GROBKOSTEN: Sind die Stunden je Arbeit plausibel (Richtwerte, eigene Erfahrung)? Fehlen übliche Arbeiten, die zur beschriebenen Aufgabe gehören (z.B. Wasser abstellen und entleeren, Anpassungen an Leitungen, Druckprobe, Inbetriebnahme)? Solche Lücken als Rückfrage. Entsorgung, Fahrzeugpauschale, Kleinmaterial und Reserve rechnet die App selbst – nicht erwähnen.`,
  offerte: `PRÜFE DIE OFFERTE VOR DEM VERSAND: Passt Material und Arbeit zusammen (Material ohne Montage, Arbeit ohne nötiges Material)? Sind Stunden plausibel? Widerspricht ein Leistungsbeschrieb den Positionen? Fehlt etwas, das laut Begehung verlangt wurde?`,
  regie: `PRÜFE DIE REGIE-ERFASSUNG VOR DER ABRECHNUNG: Ist alles Verrechenbare erfasst (im Beschrieb erwähntes Material oder Arbeit, die in den Positionen fehlt)? Passt die Arbeitszeit zum Beschrieb? Keine Fahrzeit vorschlagen.`,
};

const clip = (s: string | null | undefined, max: number) => {
  const t = (s ?? "").trim();
  return t.length > max ? `${t.slice(0, max)} …` : t;
};
const n = (v: unknown) => Math.round(Number(v ?? 0) * 100) / 100;

export type ReviewContext = { text: string; queryText: string; hasContent: boolean };

/** Everything the reviewer may look at, read with the caller's own rights (RLS). */
export async function loadReviewContext(sb: Sb, jobId: string, stage: HintStage): Promise<ReviewContext | null> {
  const [{ data: job, error: jobError }, { data: notes, error: notesError }, { data: photos, error: photosError }] = await Promise.all([
    sb.from("jobs").select("title, job_type, notes, problem_description, customer_request, completion_notes, offer_rubric_texts, offer_text_rows").eq("id", jobId).maybeSingle(),
    sb.from("voice_notes").select("kind, transcript").eq("job_id", jobId).order("created_at", { ascending: false }).limit(61),
    sb.from("job_photos").select("category, description").eq("job_id", jobId).order("taken_at", { ascending: false }).limit(21),
  ]);
  if (jobError) throw new Error(jobError.message);
  if (notesError) throw new Error(notesError.message);
  if (photosError) throw new Error(photosError.message);
  if (!job) return null;
  const noteList = [...(notes ?? [])].slice(0, 60).reverse();
  const photoList = [...(photos ?? [])].slice(0, 20).reverse();
  const spoken = noteList.filter((x) => x.transcript?.trim());
  const said = spoken.slice(-25).map((x) => `- ${clip(x.transcript, 700)}`);
  const seen = photoList.map((p) => [p.category, p.description].filter(Boolean).join(" – ")).filter(Boolean);
  const omitted = (notes ?? []).length > 60 || spoken.length > 25 || (photos ?? []).length > 20
    || spoken.some((x) => (x.transcript ?? "").trim().length > 700);
  const head = [
    `Auftrag: ${job.title}`,
    job.problem_description && `Problem: ${clip(job.problem_description, 600)}`,
    job.customer_request && `Kundenwunsch: ${clip(job.customer_request, 600)}`,
    job.notes && `Notizen: ${clip(job.notes, 600)}`,
    said.length ? `Aufnahmen und Notizen des Installateurs:\n${said.join("\n")}` : null,
    seen.length ? `Fotos der Begehung:\n${seen.map((line) => `- ${clip(line, 300)}`).join("\n")}` : null,
    omitted ? "Hinweis: Ältere oder lange Notizen und Fotos sind hier gekürzt. Behaupte nicht, dass etwas fehlt, nur weil es hier nicht steht." : null,
  ];
  const queryParts = [job.title, job.problem_description, job.customer_request, job.notes, ...noteList.map((x) => x.transcript), ...seen];

  if (stage === "regie") {
    const reads = await Promise.all([
      sb.from("service_labour_entries").select("description, hours, hourly_rate").eq("job_id", jobId).order("created_at").limit(200),
      sb.from("service_material_entries").select("description, quantity, unit, sales_price").eq("job_id", jobId).order("created_at").limit(200),
      sb.from("service_additional_costs").select("kind, description, quantity, price").eq("job_id", jobId).order("created_at").limit(100),
    ]);
    const failed = reads.find((r) => r.error)?.error;
    if (failed) throw new Error(failed.message);
    const [{ data: lab }, { data: mat }, { data: extra }] = reads;
    const text = [
      ...head,
      job.completion_notes && `Arbeitsrapport: ${clip(job.completion_notes, 1500)}`,
      `Erfasste Arbeit:\n${(lab ?? []).map((l) => `- ${l.description}: ${n(l.hours)} h à CHF ${n(l.hourly_rate)}`).join("\n") || "(keine)"}`,
      `Erfasstes Material:\n${(mat ?? []).map((m) => `- ${m.description}: ${n(m.quantity)} ${m.unit} à CHF ${n(m.sales_price)}`).join("\n") || "(keines)"}`,
      `Zusatzkosten:\n${(extra ?? []).map((e) => `- ${e.kind}${e.description ? `: ${e.description}` : ""} CHF ${n(Number(e.price) * Number(e.quantity))}`).join("\n") || "(keine)"}`,
    ].filter(Boolean).join("\n");
    return {
      text,
      queryText: [...queryParts, job.completion_notes, ...(lab ?? []).map((l) => l.description), ...(mat ?? []).map((m) => m.description)].filter(Boolean).join(" "),
      hasContent: (lab ?? []).length + (mat ?? []).length > 0 || !!job.completion_notes?.trim(),
    };
  }

  const reads = await Promise.all([
    sb.from("labour_items").select("description, hours, hourly_rate, rubric, source").eq("job_id", jobId).order("sort_order").limit(400),
    sb.from("material_requirements").select("description, quantity, unit, rubric, product_id, source").eq("job_id", jobId).order("sort_order").limit(400),
    sb.from("open_questions").select("text, status").eq("job_id", jobId).limit(100),
  ]);
  const failed = reads.find((r) => r.error)?.error;
  if (failed) throw new Error(failed.message);
  const [{ data: lab }, { data: mat }, { data: open }] = reads;
  const hasEstimate = (lab ?? []).some((l) => l.source === "estimate") || (mat ?? []).some((m) => m.source === "estimate");
  const quoted = (lab ?? []).filter((l) => stage === "grobkosten"
    ? (hasEstimate ? l.source === "estimate" : l.source !== "execution" && l.source !== "estimate")
    : l.source !== "execution" && l.source !== "estimate");
  const offerMaterial = (mat ?? []).filter((m) => stage === "grobkosten"
    ? (hasEstimate ? m.source === "estimate" : m.source !== "execution" && m.source !== "estimate")
    : m.source !== "execution" && m.source !== "estimate");
  const rubricTexts = job.offer_rubric_texts && typeof job.offer_rubric_texts === "object" && !Array.isArray(job.offer_rubric_texts)
    ? Object.entries(job.offer_rubric_texts as Record<string, unknown>).filter(([, v]) => typeof v === "string" && v.trim()).map(([k, v]) => `- ${k}: ${clip(String(v), 500)}`)
    : [];
  const text = [
    ...head,
    `Arbeiten:\n${quoted.map((l) => `- ${l.rubric ? `[${l.rubric}] ` : ""}${l.description}: ${n(l.hours)} h`).join("\n") || "(keine)"}`,
    `Material:\n${offerMaterial.map((m) => `- ${m.rubric ? `[${m.rubric}] ` : ""}${m.description}: ${n(m.quantity)} ${m.unit}${stage === "offerte" && !m.product_id ? " (noch kein Produkt gewählt)" : ""}`).join("\n") || "(keines)"}`,
    stage === "offerte" && rubricTexts.length ? `Leistungsbeschriebe für den Kunden:\n${rubricTexts.join("\n")}` : null,
    (open ?? []).length ? `Offene Fragen (bereits gestellt):\n${(open ?? []).map((o) => `- ${clip(o.text, 200)} (${o.status})`).join("\n")}` : null,
  ].filter(Boolean).join("\n");
  return {
    text,
      queryText: [...queryParts, ...quoted.map((l) => l.description), ...offerMaterial.map((m) => m.description)].filter(Boolean).join(" "),
      hasContent: quoted.length + offerMaterial.length > 0,
  };
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["hinweise"],
  properties: {
    hinweise: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["art", "text", "quelle", "ref"],
        properties: {
          art: { type: "string", enum: ["frage", "hinweis"] },
          text: { type: "string" },
          quelle: { type: "string", enum: ["angaben", "branche", "erfahrung"] },
          ref: { type: ["string", "null"], description: "Kürzel des eigenen Auftrags, z.B. A1; sonst null" },
        },
      },
    },
  },
} as const;

export type ReviewResult = { hints: Hint[]; comparedJobs: string[]; error: string | null };

const REVIEW_TIMEOUT_MS = 45_000;
const failure = (error: string): ReviewResult => ({ hints: [], comparedJobs: [], error });

export async function runReview(sb: Sb, jobId: string, stage: HintStage, known: string[], opts: { userId?: string; force?: boolean } = {}): Promise<ReviewResult> {
  let ctx: ReviewContext | null;
  let ranked: RankedJob[];
  try {
    ctx = await loadReviewContext(sb, jobId, stage);
    if (!ctx) return failure("Auftrag nicht gefunden");
    if (!ctx.hasContent) return { hints: [], comparedJobs: [], error: null };
    ranked = rankSimilar(ctx.queryText, await loadPastJobs(sb, jobId), 4);
  } catch (e) {
    console.error("review context failed", e instanceof Error ? e.message : "unknown");
    return failure("Die Auftragsdaten konnten nicht geladen werden. Bitte erneut versuchen.");
  }
  const input = [
    FOCUS[stage],
    ctx.text,
    experienceBlock(ranked),
    known.length ? `BEREITS BEKANNT (nicht wiederholen):\n${known.map((k) => `- ${k}`).join("\n")}` : null,
  ].filter(Boolean).join("\n\n");
  const key = `pruefhilfe:${opts.userId ?? ""}:${jobId}:${await hashInput(input)}`;
  return reuseOrRun(key, () => askReviewer(input, ranked), { force: opts.force === true, keep: (r) => !r.error });
}

async function askReviewer(input: string, ranked: RankedJob[]): Promise<ReviewResult> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REVIEW_TIMEOUT_MS);
  try {
    const stream = await streamResponse({
      model: REVIEW_MODEL,
      instructions: BASE,
      input: [{ role: "user", content: input }],
      reasoning: { effort: "low" },
      text: { format: { type: "json_schema", name: "pruefhinweise", strict: true, schema: SCHEMA } },
    }, { signal: controller.signal, maxRetries: 1 });
    let json = "";
    let completed = false;
    for await (const event of stream) {
      if (event.type === "response.output_text.delta") json += event.delta;
      else if (event.type === "response.completed") {
        completed = true;
        logUsage(readUsage("pruefhilfe", REVIEW_MODEL, event.response, Date.now() - started));
      } else if (event.type === "response.incomplete") {
        logUsage(readUsage("pruefhilfe", REVIEW_MODEL, event.response, Date.now() - started));
      }
    }
    if (!completed) return failure("Die Prüfung wurde nicht abgeschlossen. Bitte erneut versuchen.");
    const parsed = JSON.parse(json) as { hinweise?: unknown } | null;
    const raw = parsed?.hinweise;
    if (!Array.isArray(raw) || raw.some((h) => !h || typeof h !== "object" || typeof (h as RawAiHint).text !== "string")) {
      logAiError("pruefhilfe", REVIEW_MODEL, "invalid");
      return failure("Die Prüfung konnte nicht gelesen werden. Bitte erneut versuchen.");
    }
    const refs = Object.fromEntries(ranked.map((r) => [r.ref, r.title]));
    return { hints: sanitizeAiHints(raw as RawAiHint[], refs), comparedJobs: ranked.map((r) => r.title), error: null };
  } catch (e) {
    if (controller.signal.aborted || e instanceof TimeoutError) {
      logAiError("pruefhilfe", REVIEW_MODEL, "timeout");
      return failure("Die KI-Prüfung hat zu lange gedauert. Bitte erneut versuchen.");
    }
    if (e instanceof PaymentRequiredError || (e instanceof GatewayError && e.httpStatus === 402)) {
      logAiError("pruefhilfe", REVIEW_MODEL, "credits", 402);
      return failure("KI-Guthaben aufgebraucht.");
    }
    if (e instanceof RateLimitError) return failure("Zu viele Anfragen – bitte kurz warten.");
    if (e instanceof ConfigurationError) return failure("KI-Dienst nicht konfiguriert");
    if (e instanceof GatewayError) {
      logAiError("pruefhilfe", REVIEW_MODEL, e.code, e.httpStatus);
      return failure("Die KI-Prüfung ist im Moment nicht verfügbar.");
    }
    logAiError("pruefhilfe", REVIEW_MODEL, "unreadable");
    return failure("Die Prüfung konnte nicht gelesen werden. Bitte erneut versuchen.");
  } finally {
    clearTimeout(timer);
  }
}
