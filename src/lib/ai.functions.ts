import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { AI_MESSAGES, AiError, completeChat, type ChatPart } from "@/lib/ai/provider";
import { loadImages } from "@/lib/ai/inline-images.server";
import { runAnalysis } from "@/lib/ai/analyze-job.server";
import { hashInput, singleFlight } from "@/lib/ai/dedupe";
import { executionSchema, parseAiAnswer, revisionSchema, serviceSchema } from "@/lib/ai/validate";
import { nameOverlap } from "@/lib/invoice-match";
import { unitSalesPrice } from "@/lib/products";
import { buildServiceNotes, mapExtraKind } from "@/lib/service-billing";
import { bindAiLabourHours, captureEvidenceText } from "@/lib/voice-time";
import { offerMayChange } from "@/lib/estimate-offer";
import { isOfferLocked } from "@/lib/app";

export const analyzeJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ jobId: z.string().uuid(), force: z.boolean().optional() }).parse(d))
  .handler(async ({ data, context }) =>
    singleFlight(`analyse:${context.userId}:${data.jobId}`, () => runAnalysis(context.supabase, data.jobId, data.force === true)));

const CAPTURE_PHOTOS = 4;

/** Loads the newest capture photos and reports every photo that could not be used. */
async function capturePhotos(sb: unknown, paths: string[]) {
  const warnings: string[] = [];
  const chosen = paths.slice(0, CAPTURE_PHOTOS);
  if (paths.length > CAPTURE_PHOTOS) warnings.push(`Nur die neuesten ${CAPTURE_PHOTOS} Fotos wurden ausgewertet.`);
  const loaded = await loadImages(sb as never, chosen);
  const parts: ChatPart[] = loaded.flatMap((item) => (item.ok ? [item.part] : []));
  const failed = loaded.length - parts.length;
  if (failed) warnings.push(`${failed} ${failed === 1 ? "Foto konnte" : "Fotos konnten"} nicht geladen werden.`);
  return { parts, warnings };
}

function missingTranscriptWarning(notes: Array<{ kind: string; transcript: string | null }>) {
  const missing = notes.filter((n) => n.kind === "voice" && !n.transcript?.trim()).length;
  return missing ? [`${missing} ${missing === 1 ? "Sprachnotiz" : "Sprachnotizen"} ohne Transkript nicht berücksichtigt.`] : [];
}

const SERVICE_CAPTURE_SYSTEM = `Du erfasst ausgeführte Sanitär-Regiearbeiten in der Schweiz (Haustechnik Nordwestschweiz).
Der Techniker beschreibt die erledigte Arbeit frei (Sprache oder Text). Du strukturierst das.
Erfinde KEINE Positionen, die nicht erwähnt wurden.
KEINE Fahrzeit, KEINE Anfahrt als eigene Position.
Fahrzeugpauschale nur, wenn der Techniker sie erwähnt oder klar eine Anfahrt/Fahrzeugpauschale gemeint ist – dann als pauschaler CHF-Betrag, nie als Stunden.
MATERIAL: Erfasse jedes Bauteil, das ersetzt, getauscht, montiert oder benötigt wird – auch wenn es angekündigt ist ("muss ersetzen", "wird getauscht", "braucht neue …", "ersetze noch"). Je Bauteil eine eigene Position mit Menge (Standard 1) und Einheit (Stk, m, Pauschal). Dimensionen, Marken oder Modelle nur, wenn genannt.
BEFUND: Fasse Schadensbild und vermutete Ursache sachlich zusammen (z.B. Feuchtigkeit, betroffene Bauteile/Böden, undichte Stelle). Nur was beschrieben wurde.
EMPFEHLUNGEN: Liste empfohlene Folgemassnahmen oder Dritte auf (z.B. Trocknungsfirma aufbieten, Feuchtigkeitsmessung, Versicherung informieren, Folgeauftrag), je als kurzer Satz. Keine erfinden.
Arbeitsstunden nur übernehmen, wenn genannt; sonst stunden weglassen. Keine Stunden erfinden und nicht auf Viertelstunden runden.
Antworte auf Deutsch (Schweiz, ohne ß).`;

const serviceCaptureTool = {
  type: "function" as const,
  function: {
    name: "erfasste_regie",
    description: "Strukturierte Regie-Erfassung aus der Beschreibung des Technikers",
    parameters: {
      type: "object",
      properties: {
        arbeit: {
          type: "array",
          items: {
            type: "object",
            properties: {
              beschreibung: { type: "string" },
              stunden: { type: "number" },
            },
            required: ["beschreibung"],
          },
        },
        material: {
          type: "array",
          items: {
            type: "object",
            properties: {
              beschreibung: { type: "string" },
              menge: { type: "number" },
              einheit: { type: "string" },
            },
            required: ["beschreibung"],
          },
        },
        fahrzeugpauschale: {
          type: "object",
          properties: {
            anwenden: { type: "boolean" },
            betrag: { type: "number" },
          },
        },
        zusatzkosten: {
          type: "array",
          items: {
            type: "object",
            properties: {
              art: { type: "string" },
              beschreibung: { type: "string" },
              betrag: { type: "number" },
            },
            required: ["beschreibung"],
          },
        },
        befund: { type: "string", description: "Schadensbild und vermutete Ursache, sachlich" },
        empfehlungen: { type: "array", items: { type: "string" }, description: "Empfohlene Folgemassnahmen" },
        abschlussnotiz: { type: "string", description: "Kurzer Arbeitsrapport der erledigten Arbeit" },
      },
      required: ["arbeit", "material", "zusatzkosten", "befund", "empfehlungen"],
    },
  },
};

export type ServiceCaptureProposal = {
  labour: Array<{ description: string; hours: number | null }>;
  material: Array<{
    description: string;
    quantity: number;
    unit: string;
    productId: string | null;
    productName: string | null;
    salesPrice: number | null;
  }>;
  vehicle: { apply: boolean; amount: number } | null;
  extras: Array<{ kind: string; description: string; amount: number }>;
  notes: string;
  warnings: string[];
};

export const extractServiceCapture = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    jobId: z.string().uuid(),
    extraText: z.string().max(20_000).optional(),
    usePhotos: z.boolean().optional(),
  }).parse(d))
  .handler(async ({ data, context }): Promise<ServiceCaptureProposal> => singleFlight(`regie:${context.userId}:${await hashInput(data)}`, async () => {
    const sb = context.supabase;
    const reads = await Promise.all([
      sb.from("jobs").select("title, problem_description, customer_request, completion_notes").eq("id", data.jobId).maybeSingle(),
      sb.from("voice_notes").select("kind, transcript").eq("job_id", data.jobId).order("created_at"),
      sb.from("settings").select("vehicle_fee").maybeSingle(),
      sb.from("products").select("id, name, unit, sales_price, purchase_price, markup").eq("active", true),
      data.usePhotos
        ? sb.from("job_photos").select("storage_path").eq("job_id", data.jobId).order("taken_at", { ascending: false }).limit(CAPTURE_PHOTOS + 1)
        : Promise.resolve({ data: [] as { storage_path: string }[], error: null }),
    ]);
    const failed = reads.find((r) => r.error)?.error;
    if (failed) throw new Error(failed.message);
    const [{ data: job }, { data: notes }, { data: settings }, { data: products }, { data: photos }] = reads;
    if (!job) throw new Error("Auftrag nicht gefunden");

    const images = await capturePhotos(sb, (photos ?? []).map((p) => p.storage_path));
    const warnings = [...missingTranscriptWarning(notes ?? []), ...images.warnings];
    const text = [
      `Auftrag: ${job.title}`,
      job.problem_description && `Problem: ${job.problem_description}`,
      job.customer_request && `Kundenwunsch: ${job.customer_request}`,
      ...(notes ?? []).filter((n) => n.transcript?.trim()).map((n) => `${n.kind === "voice" ? "Sprache" : "Text"}: ${n.transcript}`),
      data.extraText?.trim() && `Aktuelle Beschreibung: ${data.extraText.trim()}`,
      images.parts.length && "Fotos liegen bei. Nur sichtbare, eindeutige Angaben übernehmen. Keine Preise, Art.-Nr. oder Spezifikationen erfinden.",
    ].filter(Boolean).join("\n");
    if (!text.replace(`Auftrag: ${job.title}`, "").trim() && !images.parts.length) {
      throw new Error(warnings[0] ?? "Keine Beschreibung – bitte Sprache, Text oder Foto erfassen");
    }

    const content: ChatPart[] = [{ type: "text", text }, ...images.parts];
    const { toolArguments } = await completeChat({
      task: "regie",
      system: SERVICE_CAPTURE_SYSTEM,
      userContent: content,
      tools: [serviceCaptureTool],
      toolName: "erfasste_regie",
    });
    const out = parseAiAnswer(serviceSchema, toolArguments);

    const lib = products ?? [];

    const labour = bindAiLabourHours(
      captureEvidenceText({ extraText: data.extraText, notes: notes ?? [] }),
      (out.arbeit ?? [])
        .filter((a) => (a.beschreibung ?? "").trim())
        .map((a) => ({
          description: String(a.beschreibung).trim(),
          hours: typeof a.stunden === "number" && Number.isFinite(a.stunden) && a.stunden > 0 ? a.stunden : null,
        })),
    );

    const material = (out.material ?? [])
      .filter((m) => (m.beschreibung ?? "").trim())
      .map((m) => {
        const description = String(m.beschreibung).trim();
        const scored = lib
          .map((p) => ({ p, score: nameOverlap(description, p.name) }))
          .sort((a, b) => b.score - a.score);
        const hit = scored[0] && scored[0].score >= 0.5 ? scored[0].p : null;
        return {
          description,
          quantity: m.menge && m.menge > 0 ? m.menge : 1,
          unit: (m.einheit || hit?.unit || "Stk").trim() || "Stk",
          productId: hit?.id ?? null,
          productName: hit?.name ?? null,
          salesPrice: hit ? unitSalesPrice(hit) : null,
        };
      });

    const defaultFee = Number(settings?.vehicle_fee ?? 0);
    const fz = out.fahrzeugpauschale;
    const vehicle = fz?.anwenden
      ? { apply: true, amount: typeof fz.betrag === "number" && Number.isFinite(fz.betrag) ? fz.betrag : defaultFee }
      : null;

    const extras = (out.zusatzkosten ?? [])
      .filter((e) => (e.beschreibung ?? "").trim() || (e.art ?? "").trim())
      .filter((e) => !/fahrt|anfahr|fahrzeug/i.test(`${e.art ?? ""} ${e.beschreibung ?? ""}`))
      .map((e) => ({
        kind: mapExtraKind(e.art || e.beschreibung),
        description: String(e.beschreibung || e.art || "Zusatzkosten").trim(),
        amount: typeof e.betrag === "number" && Number.isFinite(e.betrag) ? e.betrag : 0,
      }));

    return {
      labour,
      material,
      vehicle,
      extras,
      notes: buildServiceNotes({
        abschlussnotiz: out.abschlussnotiz ?? "",
        befund: out.befund ?? "",
        empfehlungen: out.empfehlungen,
      }),
      warnings,
    };
  }));

const PROJECT_EXEC_SYSTEM = `Du erfasst die Ausführung eines Sanitär-Projekts in der Schweiz (Haustechnik Nordwestschweiz).
Der Techniker beschreibt die erledigte Arbeit frei (Sprache oder Text). Du ordnest IST-Stunden den bestehenden Offertpositionen zu.
Erfinde KEINE Offertpositionen. Wenn etwas nicht zur Offerte passt, ist es Zusatzarbeit.
Material nur, wenn ausdrücklich erwähnt. Keine Preise erfinden.
Arbeitsstunden nur übernehmen, wenn genannt; sonst stunden weglassen. Keine Stunden erfinden und nicht auf Viertelstunden runden.
Antworte auf Deutsch (Schweiz, ohne ß).`;

const projectExecTool = {
  type: "function" as const,
  function: {
    name: "erfasste_ausfuehrung",
    description: "IST-Stunden und Material der Ausführung, zugeordnet zu Offertpositionen",
    parameters: {
      type: "object",
      properties: {
        arbeit: {
          type: "array",
          items: {
            type: "object",
            properties: {
              position: { type: "string", description: "Name der Offertposition oder Zusatzarbeit" },
              stunden: { type: "number" },
              notiz: { type: "string" },
              zusatz: { type: "boolean" },
            },
            required: ["position"],
          },
        },
        material: {
          type: "array",
          items: {
            type: "object",
            properties: {
              beschreibung: { type: "string" },
              menge: { type: "number" },
              einheit: { type: "string" },
            },
            required: ["beschreibung"],
          },
        },
      },
      required: ["arbeit", "material"],
    },
  },
};

export type ProjectExecutionProposal = {
  labour: Array<{ labourItemId: string | null; description: string; hours: number | null; note: string; extra: boolean }>;
  material: Array<{ materialId: string | null; description: string; quantity: number; unit: string }>;
  warnings: string[];
};

export const extractProjectExecution = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    jobId: z.string().uuid(),
    extraText: z.string().max(20_000).optional(),
    usePhotos: z.boolean().optional(),
  }).parse(d))
  .handler(async ({ data, context }): Promise<ProjectExecutionProposal> => singleFlight(`ausfuehrung:${context.userId}:${await hashInput(data)}`, async () => {
    const sb = context.supabase;
    const reads = await Promise.all([
      sb.from("jobs").select("title").eq("id", data.jobId).maybeSingle(),
      sb.from("voice_notes").select("kind, transcript").eq("job_id", data.jobId).order("created_at"),
      sb.from("labour_items").select("id, description, hours, source").eq("job_id", data.jobId).order("sort_order"),
      sb.from("material_requirements").select("id, description, quantity, unit").eq("job_id", data.jobId).order("sort_order"),
      data.usePhotos
        ? sb.from("job_photos").select("storage_path").eq("job_id", data.jobId).order("taken_at", { ascending: false }).limit(CAPTURE_PHOTOS + 1)
        : Promise.resolve({ data: [] as { storage_path: string }[], error: null }),
    ]);
    const failed = reads.find((r) => r.error)?.error;
    if (failed) throw new Error(failed.message);
    const [{ data: job }, { data: notes }, { data: labourRows }, { data: matRows }, { data: photos }] = reads;
    if (!job) throw new Error("Auftrag nicht gefunden");
    const quoted = (labourRows ?? []).filter((l) => l.source !== "execution" && l.source !== "estimate");
    const positions = quoted.map((l) => `- ${l.description} (Offerte ${Number(l.hours)} h)`).join("\n") || "(keine Offertpositionen)";
    const mats = (matRows ?? []).map((m) => `- ${m.description} (${Number(m.quantity)} ${m.unit})`).join("\n") || "(kein Offertmaterial)";

    const images = await capturePhotos(sb, (photos ?? []).map((p) => p.storage_path));
    const warnings = [...missingTranscriptWarning(notes ?? []), ...images.warnings];
    const said = (notes ?? []).filter((n) => n.transcript?.trim());
    if (!said.length && !data.extraText?.trim() && !images.parts.length) {
      throw new Error(warnings[0] ?? "Keine Beschreibung – bitte Sprache, Text oder Foto erfassen");
    }
    const text = [
      `Projekt: ${job.title}`,
      `Offertpositionen:\n${positions}`,
      `Offertmaterial:\n${mats}`,
      ...said.map((n) => `${n.kind === "voice" ? "Sprache" : "Text"}: ${n.transcript}`),
      data.extraText?.trim() && `Aktuelle Beschreibung: ${data.extraText.trim()}`,
      images.parts.length && "Fotos liegen bei. Nur sichtbare, eindeutige Angaben übernehmen.",
    ].filter(Boolean).join("\n");

    const content: ChatPart[] = [{ type: "text", text }, ...images.parts];
    const { toolArguments } = await completeChat({
      task: "ausfuehrung",
      system: PROJECT_EXEC_SYSTEM,
      userContent: content,
      tools: [projectExecTool],
      toolName: "erfasste_ausfuehrung",
    });
    const out = parseAiAnswer(executionSchema, toolArguments);

    const labour = bindAiLabourHours(
      captureEvidenceText({ extraText: data.extraText, notes: notes ?? [] }),
      (out.arbeit ?? [])
        .filter((a) => (a.position ?? "").trim())
        .map((a) => {
          const description = String(a.position).trim();
          const extra = a.zusatz === true;
          const scored = quoted
            .map((l) => ({ l, score: nameOverlap(description, l.description) }))
            .sort((x, y) => y.score - x.score);
          const hit = !extra && scored[0] && scored[0].score >= 0.4 ? scored[0].l : null;
          return {
            labourItemId: hit?.id ?? null,
            description: hit?.description ?? description,
            hours: typeof a.stunden === "number" && Number.isFinite(a.stunden) && a.stunden > 0 ? a.stunden : null,
            note: String(a.notiz ?? "").trim(),
            extra: extra || !hit,
          };
        }),
    );

    const material = (out.material ?? [])
      .filter((m) => (m.beschreibung ?? "").trim())
      .map((m) => {
        const description = String(m.beschreibung).trim();
        const scored = (matRows ?? [])
          .map((p) => ({ p, score: nameOverlap(description, p.description) }))
          .sort((x, y) => y.score - x.score);
        const hit = scored[0] && scored[0].score >= 0.5 ? scored[0].p : null;
        return {
          materialId: hit?.id ?? null,
          description: hit?.description ?? description,
          quantity: m.menge && m.menge > 0 ? m.menge : 1,
          unit: (m.einheit || hit?.unit || "Stk").trim() || "Stk",
        };
      });

    return { labour, material, warnings };
  }));

const REVISE_OFFER_SYSTEM = `Du passt einen noch nicht übernommenen Offertenvorschlag eines Schweizer Sanitärbetriebs an.
Ändere NUR diesen Vorschlag. Erfinde keine Produkte, Preise, Stundenansätze oder Ist-Stunden.
Wenn die Anweisung unklar ist oder mehrere Deutungen zulässt, setze unklar auf true und lass arbeit und material leer.
Wenn die Anweisung klar ist, gib den vollständigen überarbeiteten Vorschlag zurück: behaltene, geänderte, ergänzte und entfernte Positionen.
Bereits gesetzte Stunden nur ändern, wenn die Anweisung diese Position betrifft.
Abgewählte Positionen nur wieder aufnehmen, wenn die Anweisung das ausdrücklich verlangt.
Bestehende gespeicherte Positionen sind nicht Teil dieses Vorschlags und dürfen nicht erwähnt werden als zu löschen.
Schweizer Deutsch ohne ß.`;

const reviseOfferTool = {
  type: "function" as const,
  function: {
    name: "angepasster_offertvorschlag",
    description: "Überarbeiteter, noch nicht übernommener Offertenvorschlag",
    parameters: {
      type: "object",
      properties: {
        unklar: { type: "boolean" },
        arbeit: {
          type: "array",
          items: {
            type: "object",
            properties: { beschreibung: { type: "string" }, stunden: { type: "number" }, notiz: { type: "string" } },
            required: ["beschreibung"],
          },
        },
        material: {
          type: "array",
          items: {
            type: "object",
            properties: {
              beschreibung: { type: "string" }, menge: { type: "number" }, einheit: { type: "string" },
              kategorie: { type: "string" }, marke: { type: "string" }, dimension: { type: "string" }, ausfuehrung: { type: "string" }, notiz: { type: "string" },
            },
            required: ["beschreibung"],
          },
        },
      },
      required: ["unklar", "arbeit", "material"],
    },
  },
};

export const reviseOfferProposal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    jobId: z.string().uuid(),
    instruction: z.string().trim().min(1).max(2000),
    labour: z.array(z.object({ description: z.string(), hours: z.number().nullable(), note: z.string().nullable() })).max(80),
    material: z.array(z.object({
      description: z.string(), quantity: z.number(), unit: z.string(), note: z.string().nullable(),
      category: z.string().nullable().optional(), brand: z.string().nullable().optional(),
      dimensions: z.string().nullable().optional(), finish: z.string().nullable().optional(),
    })).max(80),
    abgewaehlt: z.object({
      labour: z.array(z.object({ description: z.string(), hours: z.number().nullable() })).max(80),
      material: z.array(z.object({ description: z.string(), quantity: z.number(), unit: z.string() })).max(80),
    }).optional(),
  }).parse(d))
  .handler(async ({ data, context }) => singleFlight(`offertanpassung:${context.userId}:${await hashInput(data)}`, async () => {
    const [{ data: job, error }, { data: quotes, error: quoteError }] = await Promise.all([
      context.supabase.from("jobs").select("id, status").eq("id", data.jobId).maybeSingle(),
      context.supabase.from("quotations").select("status").eq("job_id", data.jobId),
    ]);
    if (error) throw new Error(error.message);
    if (quoteError) throw new Error(quoteError.message);
    if (!job) throw new Error("Auftrag nicht gefunden");
    if (!offerMayChange({ locked: isOfferLocked(job.status), quotationStatuses: (quotes ?? []).map((row) => row.status) })) {
      throw new Error("Die Offerte ist versendet oder bestätigt und wird nicht verändert.");
    }
    const { toolArguments } = await completeChat({
      task: "offertanpassung",
      system: REVISE_OFFER_SYSTEM,
      userContent: [{
        type: "text",
        text: [
          `Anweisung: ${data.instruction}`,
          `Aktueller Vorschlag Arbeit:\n${data.labour.map((l) => `- ${l.description}: ${l.hours ?? "Stunden offen"}`).join("\n") || "(keine)"}`,
          `Aktueller Vorschlag Material:\n${data.material.map((m) => `- ${m.description}: ${m.quantity} ${m.unit}${m.category ? `, ${m.category}` : ""}${m.brand ? `, ${m.brand}` : ""}${m.dimensions ? `, ${m.dimensions}` : ""}${m.finish ? `, ${m.finish}` : ""}${m.note ? `, ${m.note}` : ""}`).join("\n") || "(keines)"}`,
          `Abgewählt, nur bei ausdrücklicher Anweisung wieder aufnehmen:\n${[
            ...(data.abgewaehlt?.labour ?? []).map((l) => `- Arbeit: ${l.description}`),
            ...(data.abgewaehlt?.material ?? []).map((m) => `- Material: ${m.description}`),
          ].join("\n") || "(keine)"}`,
        ].join("\n"),
      }],
      tools: [reviseOfferTool],
      toolName: "angepasster_offertvorschlag",
    });
    const out = parseAiAnswer(revisionSchema, toolArguments);
    return {
      unklar: out.unklar === true,
      labour: (out.arbeit ?? []).map((row) => ({
        description: String(row.beschreibung ?? "").trim(),
        hours: typeof row.stunden === "number" && Number.isFinite(row.stunden) && row.stunden > 0 ? row.stunden : null,
        note: row.notiz?.trim() || null,
      })).filter((row) => row.description),
      material: (out.material ?? []).map((row) => ({
        description: String(row.beschreibung ?? "").trim(),
        quantity: typeof row.menge === "number" && Number.isFinite(row.menge) && row.menge > 0 ? row.menge : 1,
        unit: (row.einheit || "Stk").trim() || "Stk",
        note: row.notiz?.trim() || null,
        category: row.kategorie?.trim() || null,
        brand: row.marke?.trim() || null,
        dimensions: row.dimension?.trim() || null,
        finish: row.ausfuehrung?.trim() || null,
      })).filter((row) => row.description),
    };
  }));

const RUBRIC_TEXT_SYSTEM = `Du bist ein Schweizer Sanitärinstallateur und schreibst den Leistungsbeschrieb einer Offerten-Rubrik für den Kunden.
Schreibe 2-4 sachliche Sätze im Stil "Liefern und Montieren von ...", basierend NUR auf den gegebenen Positionen.
Nenne wichtige Produkte (Marke/Modell, wenn vorhanden) und die Arbeiten zusammengefasst. Keine Preise, keine Stückpreise, keine Stunden, keine Aufzählungsliste.
Erfinde keine technischen Details. Schweizer Deutsch ohne ß. Antworte nur mit dem Text.`;

export const generateRubricText = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    rubric: z.string().max(200),
    positions: z.array(z.string().max(300)).max(80),
  }).parse(d))
  .handler(async ({ data, context }) => singleFlight(`rubriktext:${context.userId}:${await hashInput(data)}`, async () => {
    if (data.positions.length === 0) throw new Error("Keine Positionen in dieser Rubrik");
    const { text } = await completeChat({
      task: "rubriktext",
      system: RUBRIC_TEXT_SYSTEM,
      userContent: [{ type: "text", text: `Rubrik: ${data.rubric}\nPositionen:\n${data.positions.map((p) => `- ${p}`).join("\n")}` }],
    });
    const out = (text ?? "").trim();
    if (!out || out.length > 3000) throw new AiError("invalid", AI_MESSAGES.invalid);
    return { text: out };
  }));
