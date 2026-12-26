import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { completeChat } from "@/lib/ai/provider";
import { inlineImageParts } from "@/lib/ai/inline-images.server";
import { classifyDoc, extractDocumentBytes } from "@/lib/ai/extract-document";
import { nameOverlap } from "@/lib/invoice-match";
import { unitSalesPrice } from "@/lib/products";
import { buildServiceNotes, mapExtraKind } from "@/lib/service-billing";
import { experienceBlock, rankSimilar } from "@/lib/experience";
import { loadPastJobs } from "@/lib/experience.server";
import { bindAiLabourHours, captureEvidenceText } from "@/lib/voice-time";
import { mergeMetaPayload, offerMayChange, sourcesFingerprint, sourcesUnchanged, staleAnalysisIds } from "@/lib/estimate-offer";
import { isOfferLocked } from "@/lib/app";

const SYSTEM = `Du bist ein erfahrener Sanitärinstallateur in der Schweiz (Haustechnik Nordwestschweiz).
Du wertest eine Bestandesaufnahme (Fotos, Sprachnotizen, Textnotizen, Unterlagen) aus und erstellst strukturierte Anforderungen.
WICHTIG: Erfinde KEINE fehlenden technischen Informationen (Dimensionen, Modelle, Anschlussarten, Farben, Marken).
Wenn etwas unklar ist, lasse das Feld leer und erstelle stattdessen einen offenen Punkt, z.B.
"genaue Dimension unklar", "Modell noch offen", "Anschlussart prüfen", "Farbe mit Kunde bestätigen", "vorhandene Leitung prüfen", "Ausführung vor Ort klären".
Unterlagen (PDF-Text, CSV, Excel) nur verwenden, soweit der Inhalt vorliegt. Erfinde nichts aus Dateinamen.
Notizen der Form "Antwort zu «Frage»: ..." sind verbindliche Antworten des Installateurs: nutze sie, stelle diese Frage NICHT erneut. Stelle nur Fragen, die für die Kostenschätzung wirklich relevant sind.
Gib für JEDE Arbeit realistische Stunden an (fachliche Schätzung eines Schweizer Sanitärmonteurs, 0.25-h-Schritte), und berücksichtige die Menge: "Demontage 2 x WC" = Aufwand für beide WC (z.B. 2 x 0.75 h = 1.5 h). Richtwerte: WC demontieren ca. 0.75 h/Stk, Waschtischarmatur demontieren ca. 0.5 h/Stk, Accessoire (Halter, Spender) ca. 0.25 h/Stk, Heizkörper entleeren ca. 0.5 h/Stk, WC montieren und anschliessen ca. 2 h/Stk, Waschtisch montieren und anschliessen ca. 1.5 h/Stk, Armatur montieren ca. 0.75 h/Stk, Vorwandelement setzen und anschliessen ca. 2.5 h/Stk, Badewanne demontieren ca. 2 h/Stk, Duschwanne setzen und anschliessen ca. 4 h/Stk, Spiegelschrank montieren ca. 1 h/Stk. Setze nicht pauschal 1 h.
STUNDEN-BASIS: Grundlage sind diese Branchenrichtwerte. Stehen unter EIGENE ERFAHRUNGSWERTE wirklich vergleichbare abgeschlossene Aufträge und weichen die effektiv gearbeiteten Stunden deutlich von den offerierten ab, passe die Stunden massvoll in diese Richtung an (Mix aus Richtwert und eigener Erfahrung) und schreibe ins Feld notiz genau, worauf du dich stützt, z.B. "Erfahrung aus «Titel»: offeriert 24 h, effektiv 31 h". Ohne vergleichbare Aufträge bleibst du bei den Richtwerten und behauptest keinen Vergleich.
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
              kategorie: { type: "string" }, beschreibung: { type: "string" }, menge: { type: "number" }, einheit: { type: "string" },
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
            properties: { beschreibung: { type: "string" }, stunden: { type: "number", description: "Geschaetzter Aufwand in Stunden fuer die genannte Menge, in 0.25-h-Schritten" }, notiz: { type: "string" }, sicherheit: { type: "string", enum: ["niedrig", "mittel", "hoch"] } },
            required: ["beschreibung", "stunden", "sicherheit"],
          },
        },
        offene_punkte: { type: "array", items: { type: "string" } },
      },
      required: ["material", "arbeit", "offene_punkte"],
    },
  },
};

export const analyzeJob = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ jobId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = context.supabase;

    const reads = await Promise.all([
      sb.from("jobs").select("title, notes, problem_description, customer_request").eq("id", data.jobId).maybeSingle(),
      sb.from("voice_notes").select("id, kind, transcript, created_at, updated_at, analyzed_at").eq("job_id", data.jobId).order("created_at"),
      sb.from("job_photos").select("id, storage_path, description, category, analyzed_at, taken_at").eq("job_id", data.jobId).order("taken_at"),
      sb.from("material_categories").select("name").order("sort_order"),
      sb.from("job_documents").select("id, storage_path, file_name, file_type, mime_type, analyzed_at, created_at").eq("job_id", data.jobId).order("created_at"),
      sb.from("material_requirements").select("description, quantity, unit, source").eq("job_id", data.jobId),
      sb.from("labour_items").select("description, hours, source").eq("job_id", data.jobId),
      sb.from("open_questions").select("text").eq("job_id", data.jobId),
      sb.from("ai_suggestions").select("id, kind, payload, state, created_at").eq("job_id", data.jobId).eq("kind", "meta").order("created_at", { ascending: false }).limit(1),
    ]);
    const failed = reads.find((r) => r.error)?.error;
    if (failed) throw new Error(failed.message);
    const [{ data: job }, { data: allNotes }, { data: allPhotos }, { data: cats }, { data: allDocs }, { data: mats }, { data: labs }, { data: opens }, { data: metaRows }] = reads;
    if (!job) throw new Error("Auftrag nicht gefunden");

    // Existing positions stay. A later run only proposes additions or explicit changes.
    const notes = (allNotes ?? []).filter((n) => n.transcript);
    const photos = (allPhotos ?? []).slice(0, 8);
    const docs = allDocs ?? [];
    const followUp = (labs ?? []).some((l) => l.source !== "execution") || (mats ?? []).length > 0;
    if (!notes.length && !photos.length && !docs.length) {
      return { count: 0, skippedDocuments: [] as string[], nothingNew: true, unchanged: false };
    }

    const captures = [
      ...notes.map((n) => ({ id: n.id, analyzedAt: n.analyzed_at, updatedAt: n.updated_at, text: n.transcript })),
      ...photos.map((p) => ({ id: p.id, analyzedAt: p.analyzed_at, updatedAt: p.taken_at, text: [p.category, p.description].filter(Boolean).join(" ") })),
      ...docs.map((d) => ({ id: d.id, analyzedAt: d.analyzed_at, updatedAt: d.created_at, text: d.file_name })),
    ];
    const fingerprint = sourcesFingerprint({
      title: job.title,
      notes: job.notes,
      problem: job.problem_description,
      request: job.customer_request,
      captures,
    });
    const stored = metaRows?.[0]?.payload && typeof metaRows[0].payload === "object" && !Array.isArray(metaRows[0].payload)
      ? String((metaRows[0].payload as { fingerprint?: unknown }).fingerprint ?? "") || null
      : null;
    if (sourcesUnchanged(captures, stored, fingerprint)) {
      return { count: 0, skippedDocuments: [] as string[], nothingNew: false, unchanged: true };
    }

    const skippedDocuments: string[] = [];
    const docTexts: string[] = [];
    const docImagePaths: string[] = [];

    for (const doc of docs) {
      const kind = classifyDoc(doc.file_name, doc.mime_type, doc.file_type);
      if (kind === "image") {
        docImagePaths.push(doc.storage_path);
        continue;
      }
      const { data: file } = await sb.storage.from("job-media").download(doc.storage_path);
      if (!file) {
        skippedDocuments.push(doc.file_name);
        continue;
      }
      const extracted = await extractDocumentBytes(new Uint8Array(await file.arrayBuffer()), {
        fileName: doc.file_name,
        mimeType: doc.mime_type,
        fileType: doc.file_type,
      });
      if (extracted.ok) docTexts.push(`Unterlage «${doc.file_name}» (${extracted.kind}):\n${extracted.text}`);
      else skippedDocuments.push(`${doc.file_name} (${extracted.reason})`);
    }

    const known = [
      ...(mats ?? []).map((m) => `Material: ${m.description} (${m.quantity} ${m.unit})`),
      ...(labs ?? []).map((l) => `Arbeit: ${l.description} (${l.hours} h)`),
      ...(opens ?? []).map((o) => `Offener Punkt: ${o.text}`),
    ];
    // Own finished jobs with real hours; with none, the model is told to stay with guideline values.
    const past = await loadPastJobs(sb as never, data.jobId).catch(() => []);
    const experience = experienceBlock(rankSimilar(
      [job.title, job.notes, job.problem_description, job.customer_request, ...notes.map((n) => n.transcript), ...photos.map((p) => p.description)].filter(Boolean).join(" "),
      past,
      4,
    ));

    const text = [
      `Projekt: ${job.title}`,
      job.notes && `Notizen: ${job.notes}`,
      job.problem_description && `Problem: ${job.problem_description}`,
      job.customer_request && `Kundenwunsch: ${job.customer_request}`,
      `Verfügbare Materialkategorien: ${(cats ?? []).map((c) => c.name).join(", ")}`,
      followUp && known.length
        ? `BEREITS ERFASST: Diese Positionen bleiben bestehen. Gib die aktuelle fachliche Einschätzung vollständig zurück. Die App übernimmt nichts davon automatisch und zeigt nur Abweichungen und neue Punkte zur Bestätigung:\n${known.join("\n")}`
        : null,
      ...notes.map((n) => `${n.kind === "voice" ? "Sprachnotiz" : "Textnotiz"}: ${n.transcript}`),
      ...photos.filter((p) => p.description || p.category).map((p, i) => `Foto ${i + 1}: ${[p.category, p.description].filter(Boolean).join(" – ")}`),
      ...docTexts,
      experience,
      skippedDocuments.length
        ? `Diese Unterlagen liegen vor, wurden aber NICHT automatisch ausgewertet: ${skippedDocuments.join("; ")}`
        : null,
    ].filter(Boolean).join("\n");

    const content: Array<Record<string, unknown>> = [{ type: "text", text }];
    const imagePaths = [...photos.map((p) => p.storage_path), ...docImagePaths].slice(0, 8);
    if (imagePaths.length) {
      content.push(...(await inlineImageParts(sb as never, imagePaths)));
    }

    const { toolArguments } = await completeChat({
      system: SYSTEM,
      userContent: content,
      tools: [tool],
      toolName: "erkannte_anforderungen",
    });
    if (!toolArguments) throw new Error("Keine Auswertung erhalten");
    let out: { material?: Array<Record<string, unknown>>; arbeit?: Array<Record<string, unknown>>; offene_punkte?: string[] };
    try {
      out = JSON.parse(toolArguments) as typeof out;
    } catch {
      throw new Error("Auswertung war unlesbar");
    }
    const materialOut = out.material ?? [];
    const labourOut = out.arbeit ?? [];
    const openOut = out.offene_punkte ?? [];
    if (!materialOut.length && !labourOut.length && !openOut.length) {
      throw new Error("Leere Auswertung – bestehende Angaben bleiben unverändert");
    }

    const open = [...(out.offene_punkte ?? [])];
    skippedDocuments.forEach((name) => {
      const msg = `Unterlage nicht automatisch ausgewertet: ${name}`;
      if (!open.includes(msg)) open.push(msg);
    });

    const rows = [
      ...materialOut.map((m) => ({ job_id: data.jobId, kind: "material", payload: m as never, confidence: String(m["sicherheit"] ?? "mittel"), state: "pending" })),
      ...labourOut.map((m) => ({ job_id: data.jobId, kind: "labour", payload: m as never, confidence: String(m["sicherheit"] ?? "mittel"), state: "pending" })),
      ...open.map((t) => ({ job_id: data.jobId, kind: "open", payload: { text: t } as never, confidence: null, state: "pending" })),
    ];
    const { data: inserted, error: insertError } = await sb.from("ai_suggestions").insert(rows).select("id");
    if (insertError) throw new Error(insertError.message);
    const insertedIds = (inserted ?? []).map((row) => row.id);
    if (insertedIds.length !== rows.length) throw new Error("Vorschläge wurden nicht vollständig gespeichert");
    // Previous pending proposals are removed only after the new ones are stored.
    const { data: pending, error: pendingError } = await sb.from("ai_suggestions").select("id, payload").eq("job_id", data.jobId).eq("state", "pending");
    if (pendingError) throw new Error(pendingError.message);
    const staleIds = staleAnalysisIds(pending ?? [], insertedIds);
    if (staleIds.length) {
      const { error: staleError } = await sb.from("ai_suggestions").delete().in("id", staleIds);
      if (staleError) throw new Error(staleError.message);
    }
    const { error: metaError } = await sb.from("ai_suggestions").insert({
      job_id: data.jobId,
      kind: "meta",
      payload: mergeMetaPayload(metaRows?.[0]?.payload, { fingerprint }) as never,
      state: "accepted",
    });
    if (metaError) throw new Error(metaError.message);
    const now = new Date().toISOString();
    const marked = await Promise.all([
      notes.length ? sb.from("voice_notes").update({ analyzed_at: now }).in("id", notes.map((n) => n.id)) : null,
      photos.length ? sb.from("job_photos").update({ analyzed_at: now }).in("id", photos.map((p) => p.id)) : null,
      docs.length ? sb.from("job_documents").update({ analyzed_at: now }).in("id", docs.map((d) => d.id)) : null,
    ]);
    const markError = marked.find((r) => r?.error)?.error;
    if (markError) throw new Error(markError.message);
    return { count: rows.length, skippedDocuments, nothingNew: false, unchanged: false };
  });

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
};

export const extractServiceCapture = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    jobId: z.string().uuid(),
    extraText: z.string().optional(),
    usePhotos: z.boolean().optional(),
  }).parse(d))
  .handler(async ({ data, context }): Promise<ServiceCaptureProposal> => {
    const sb = context.supabase;
    const [{ data: job }, { data: notes }, { data: settings }, { data: products }, { data: photos }] = await Promise.all([
      sb.from("jobs").select("title, problem_description, customer_request, completion_notes").eq("id", data.jobId).maybeSingle(),
      sb.from("voice_notes").select("kind, transcript").eq("job_id", data.jobId).order("created_at"),
      sb.from("settings").select("vehicle_fee").maybeSingle(),
      sb.from("products").select("id, name, unit, sales_price, purchase_price, markup").eq("active", true),
      data.usePhotos
        ? sb.from("job_photos").select("storage_path").eq("job_id", data.jobId).order("taken_at", { ascending: false }).limit(4)
        : Promise.resolve({ data: [] as { storage_path: string }[] }),
    ]);
    if (!job) throw new Error("Auftrag nicht gefunden");

    const text = [
      `Auftrag: ${job.title}`,
      job.problem_description && `Problem: ${job.problem_description}`,
      job.customer_request && `Kundenwunsch: ${job.customer_request}`,
      ...(notes ?? []).filter((n) => n.transcript).map((n) => `${n.kind === "voice" ? "Sprache" : "Text"}: ${n.transcript}`),
      data.extraText?.trim() && `Aktuelle Beschreibung: ${data.extraText.trim()}`,
      data.usePhotos && "Fotos liegen bei. Nur sichtbare, eindeutige Angaben übernehmen. Keine Preise, Art.-Nr. oder Spezifikationen erfinden.",
    ].filter(Boolean).join("\n");
    const imagePaths = (photos ?? []).map((p) => p.storage_path);
    if (!text.replace(`Auftrag: ${job.title}`, "").trim() && !imagePaths.length) {
      throw new Error("Keine Beschreibung – bitte Sprache, Text oder Foto erfassen");
    }

    const content: Array<Record<string, unknown>> = [{ type: "text", text }];
    if (imagePaths.length) {
      content.push(...(await inlineImageParts(sb as never, imagePaths)));
    }

    const { toolArguments } = await completeChat({
      system: SERVICE_CAPTURE_SYSTEM,
      userContent: content,
      tools: [serviceCaptureTool],
      toolName: "erfasste_regie",
    });
    if (!toolArguments) throw new Error("Keine Auswertung erhalten");
    const out = JSON.parse(toolArguments) as {
      arbeit?: Array<{ beschreibung?: string; stunden?: number }>;
      material?: Array<{ beschreibung?: string; menge?: number; einheit?: string }>;
      fahrzeugpauschale?: { anwenden?: boolean; betrag?: number };
      zusatzkosten?: Array<{ art?: string; beschreibung?: string; betrag?: number }>;
      abschlussnotiz?: string;
      befund?: string;
      empfehlungen?: string[];
    };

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
          quantity: typeof m.menge === "number" && Number.isFinite(m.menge) ? m.menge : 1,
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
      notes: buildServiceNotes(out),
    };
  });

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
};

export const extractProjectExecution = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({
    jobId: z.string().uuid(),
    extraText: z.string().optional(),
    usePhotos: z.boolean().optional(),
  }).parse(d))
  .handler(async ({ data, context }): Promise<ProjectExecutionProposal> => {
    const sb = context.supabase;
    const [{ data: job }, { data: notes }, { data: labourRows }, { data: matRows }, { data: photos }] = await Promise.all([
      sb.from("jobs").select("title").eq("id", data.jobId).maybeSingle(),
      sb.from("voice_notes").select("kind, transcript").eq("job_id", data.jobId).order("created_at"),
      sb.from("labour_items").select("id, description, hours, source").eq("job_id", data.jobId).order("sort_order"),
      sb.from("material_requirements").select("id, description, quantity, unit").eq("job_id", data.jobId).order("sort_order"),
      data.usePhotos
        ? sb.from("job_photos").select("storage_path").eq("job_id", data.jobId).order("taken_at", { ascending: false }).limit(4)
        : Promise.resolve({ data: [] as { storage_path: string }[] }),
    ]);
    if (!job) throw new Error("Auftrag nicht gefunden");
    const quoted = (labourRows ?? []).filter((l) => l.source !== "execution" && l.source !== "estimate");
    const positions = quoted.map((l) => `- ${l.description} (Offerte ${Number(l.hours)} h)`).join("\n") || "(keine Offertpositionen)";
    const mats = (matRows ?? []).map((m) => `- ${m.description} (${Number(m.quantity)} ${m.unit})`).join("\n") || "(kein Offertmaterial)";

    const text = [
      `Projekt: ${job.title}`,
      `Offertpositionen:\n${positions}`,
      `Offertmaterial:\n${mats}`,
      ...(notes ?? []).filter((n) => n.transcript).map((n) => `${n.kind === "voice" ? "Sprache" : "Text"}: ${n.transcript}`),
      data.extraText?.trim() && `Aktuelle Beschreibung: ${data.extraText.trim()}`,
      data.usePhotos && "Fotos liegen bei. Nur sichtbare, eindeutige Angaben übernehmen.",
    ].filter(Boolean).join("\n");
    const imagePaths = (photos ?? []).map((p) => p.storage_path);
    if (!text.replace(`Projekt: ${job.title}`, "").replace(`Offertpositionen:\n${positions}`, "").trim() && !imagePaths.length) {
      throw new Error("Keine Beschreibung – bitte Sprache, Text oder Foto erfassen");
    }

    const content: Array<Record<string, unknown>> = [{ type: "text", text }];
    if (imagePaths.length) {
      content.push(...(await inlineImageParts(sb as never, imagePaths)));
    }

    const { toolArguments } = await completeChat({
      system: PROJECT_EXEC_SYSTEM,
      userContent: content,
      tools: [projectExecTool],
      toolName: "erfasste_ausfuehrung",
    });
    if (!toolArguments) throw new Error("Keine Auswertung erhalten");
    const out = JSON.parse(toolArguments) as {
      arbeit?: Array<{ position?: string; stunden?: number; notiz?: string; zusatz?: boolean }>;
      material?: Array<{ beschreibung?: string; menge?: number; einheit?: string }>;
    };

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
          quantity: typeof m.menge === "number" && Number.isFinite(m.menge) ? m.menge : 1,
          unit: (m.einheit || hit?.unit || "Stk").trim() || "Stk",
        };
      });

    return { labour, material };
  });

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
  .handler(async ({ data, context }) => {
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
    if (!toolArguments) throw new Error("Keine Anpassung erhalten");
    const out = JSON.parse(toolArguments) as {
      unklar?: boolean;
      arbeit?: Array<{ beschreibung?: string; stunden?: number; notiz?: string }>;
      material?: Array<{ beschreibung?: string; menge?: number; einheit?: string; kategorie?: string; marke?: string; dimension?: string; ausfuehrung?: string; notiz?: string }>;
    };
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
  });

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
  .handler(async ({ data }) => {
    if (data.positions.length === 0) throw new Error("Keine Positionen in dieser Rubrik");
    const { text } = await completeChat({
      system: RUBRIC_TEXT_SYSTEM,
      userContent: [{ type: "text", text: `Rubrik: ${data.rubric}\nPositionen:\n${data.positions.map((p) => `- ${p}`).join("\n")}` }],
    });
    const out = (text ?? "").trim();
    if (!out) throw new Error("Kein Text erhalten");
    return { text: out };
  });
