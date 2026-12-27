import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { AI_MESSAGES, AiError, completeChat } from "@/lib/ai/provider";
import { extractDocumentBytes } from "@/lib/ai/extract-document";
import { downloadFile } from "@/lib/ai/inline-images.server";
import { singleFlight } from "@/lib/ai/dedupe";
import { invoiceSchema, parseAiAnswer } from "@/lib/ai/validate";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, TablesUpdate } from "@/integrations/supabase/types";
import { INVOICE_ALREADY_CONFIRMED } from "@/lib/invoice-cost";

const INVOICE_SAVE_FAILED = "Rechnungsdaten konnten nicht gespeichert werden. Bitte erneut versuchen.";

async function extractionSaved(sb: SupabaseClient<Database>, operationId: string) {
  const { data, error } = await sb.from("save_operations").select("operation_id").eq("operation_id", operationId).maybeSingle();
  if (error) return null;
  return !!data;
}

const SYSTEM = `Du liest Lieferantenrechnungen aus der Schweizer Sanitärbranche (Haustechnik).
Lies nur, was auf der Rechnung steht. Erfinde keine Artikelnummern, Preise oder Lieferanten.
Beträge sind Netto (ohne MWST), ausser es ist ausdrücklich anders gekennzeichnet.
Währung in der Regel CHF. Datum im Format JJJJ-MM-TT.
Sicherheit je Position: niedrig, mittel oder hoch.
Antworte auf Deutsch (Schweiz, ohne ß).`;

const tool = {
  type: "function" as const,
  function: {
    name: "rechnung_auslesen",
    description: "Strukturierte Daten einer Lieferantenrechnung",
    parameters: {
      type: "object",
      properties: {
        lieferant: { type: "string" },
        rechnungsnummer: { type: "string" },
        rechnungsdatum: { type: "string" },
        waehrung: { type: "string" },
        netto: { type: "number" },
        mwst: { type: "number" },
        brutto: { type: "number" },
        sicherheit: { type: "string", enum: ["niedrig", "mittel", "hoch"] },
        positionen: {
          type: "array",
          items: {
            type: "object",
            properties: {
              lieferanten_art_nr: { type: "string" },
              hersteller: { type: "string" },
              hersteller_art_nr: { type: "string" },
              beschreibung: { type: "string" },
              menge: { type: "number" },
              einheit: { type: "string" },
              einzelpreis: { type: "number" },
              rabatt: { type: "number" },
              netto: { type: "number" },
              sicherheit: { type: "string", enum: ["niedrig", "mittel", "hoch"] },
            },
            required: ["beschreibung", "sicherheit"],
          },
        },
      },
      required: ["positionen", "sicherheit"],
    },
  },
};

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}
function dateStr(v: unknown): string | null {
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

export const extractSupplierInvoice = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ invoiceId: z.string().uuid(), operationId: z.string().uuid().optional() }).parse(d))
  .handler(async ({ data, context }) => singleFlight(`rechnung:${context.userId}:${data.invoiceId}`, async () => {
    const sb = context.supabase;
    const { data: inv, error } = await sb.from("supplier_invoices").select("*").eq("id", data.invoiceId).maybeSingle();
    if (error || !inv) throw new Error("Rechnung nicht gefunden");

    const operationId = data.operationId ?? crypto.randomUUID();
    const stored = async () => {
      const { count } = await sb.from("supplier_invoice_items").select("id", { count: "exact", head: true }).eq("invoice_id", inv.id);
      const { data: now } = await sb.from("supplier_invoices").select("extraction_status").eq("id", inv.id).maybeSingle();
      return { ok: true, manual: now?.extraction_status === "manuelle_pruefung", lines: count ?? 0 };
    };
    if (data.operationId) {
      const saved = await extractionSaved(sb, operationId);
      if (saved === null) throw new Error(INVOICE_SAVE_FAILED);
      if (saved) return stored();
    }
    if (inv.review_status === "bestaetigt" || inv.included_in_costs) throw new Error(INVOICE_ALREADY_CONFIRMED);
    // Status writes never touch an invoice that was confirmed or costed in the meantime.
    const markOpen = (patch: TablesUpdate<"supplier_invoices">) =>
      sb.from("supplier_invoices").update(patch).eq("id", inv.id).neq("review_status", "bestaetigt").eq("included_in_costs", false);
    const previousStatus = inv.extraction_status === "ausgelesen" ? "ausgelesen" : null;
    const { data: started, error: startErr } = await markOpen({ extraction_status: "wird_gelesen" }).select("id");
    if (startErr) throw new Error(INVOICE_SAVE_FAILED);
    if (!started?.length) throw new Error(INVOICE_ALREADY_CONFIRMED);

    const isPdf = inv.file_type === "pdf" || inv.file_name.toLowerCase().endsWith(".pdf");
    const content: Array<Record<string, unknown>> = [];
    let truncated = false;

    if (isPdf) {
      const file = await downloadFile(sb as never, inv.storage_path);
      if (!file.ok) {
        await markOpen(previousStatus ? { extraction_status: previousStatus } : { extraction_status: "manuelle_pruefung", notes: "PDF konnte nicht geladen werden." });
        return { ok: false, manual: true, lines: 0 };
      }
      const bytes = file.bytes;
      const extracted = await extractDocumentBytes(bytes, { fileName: inv.file_name, fileType: "pdf", mimeType: "application/pdf" });
      if (!extracted.ok) {
        await markOpen(previousStatus ? { extraction_status: previousStatus } : {
          extraction_status: "manuelle_pruefung",
          extraction_confidence: "niedrig",
          notes: extracted.reason,
        });
        return { ok: false, manual: true, lines: 0 };
      }
      truncated = extracted.truncated === true;
      content.push({
        type: "text",
        text: `Bitte diese Lieferantenrechnung auslesen (PDF-Text aus ${inv.file_name}):\n\n${extracted.text}`,
      });
    } else {
      const { data: signed } = await sb.storage.from("job-media").createSignedUrl(inv.storage_path, 600);
      const url = signed?.signedUrl;
      if (!url) {
        await markOpen({ extraction_status: previousStatus ?? "fehlgeschlagen" });
        throw new Error("Datei konnte nicht geladen werden");
      }
      content.push({ type: "text", text: `Bitte diese Lieferantenrechnung auslesen (Bild: ${inv.file_name}).` });
      content.push({ type: "image_url", image_url: { url } });
    }

    const failed = () => markOpen({ extraction_status: previousStatus ?? (isPdf ? "manuelle_pruefung" : "fehlgeschlagen") })
      .eq("extraction_status", "wird_gelesen");

    let out: ReturnType<typeof parseAiAnswer<typeof invoiceSchema>>;
    try {
      const { toolArguments } = await completeChat({
        task: "rechnung",
        system: SYSTEM,
        userContent: content,
        tools: [tool],
        toolName: "rechnung_auslesen",
        timeoutMs: 90_000,
      });
      out = parseAiAnswer(invoiceSchema, toolArguments);
      if (!out.positionen.length && num(out.netto) == null && num(out.brutto) == null && !str(out.lieferant)) {
        throw new AiError("invalid", AI_MESSAGES.invalid);
      }
    } catch (e) {
      await failed();
      if (isPdf) return { ok: false, manual: true, lines: 0 };
      throw e instanceof Error ? e : new Error("Auslesen fehlgeschlagen");
    }

    const lines = out.positionen;
    const rows = lines.map((p) => ({
      supplier_article_no: str(p.lieferanten_art_nr),
      manufacturer: str(p.hersteller),
      manufacturer_article_no: str(p.hersteller_art_nr),
      description: str(p.beschreibung) ?? "",
      quantity: num(p.menge) ?? 1,
      unit: str(p.einheit) || "Stk",
      unit_price: num(p.einzelpreis),
      discount: num(p.rabatt),
      net_total: num(p.netto),
      confidence: str(p.sicherheit) || "mittel",
    }));
    const header = {
      supplier_name: str(out.lieferant),
      invoice_number: str(out.rechnungsnummer),
      invoice_date: dateStr(out.rechnungsdatum),
      currency: str(out.waehrung) || "CHF",
      net_total: num(out.netto),
      vat_amount: num(out.mwst),
      gross_total: num(out.brutto),
      extraction_confidence: truncated ? "niedrig" : str(out.sicherheit) || "mittel",
      extraction_status: truncated ? "manuelle_pruefung" : "ausgelesen",
      notes: truncated ? "PDF zu lang – nur teilweise ausgelesen." : null,
    };
    let saveFailure: unknown = null;
    try {
      const { error: saveErr } = await sb.rpc("save_supplier_invoice_extraction", {
        p_invoice_id: inv.id, p_operation_id: operationId, p_header: header as Json, p_items: rows as Json,
      });
      saveFailure = saveErr;
    } catch (e) {
      saveFailure = e ?? new Error("Speichern fehlgeschlagen");
    }
    if (saveFailure) {
      // The transaction may have landed even though its answer was lost.
      if (await extractionSaved(sb, operationId)) return stored();
      if (saveFailure && typeof saveFailure === "object" && "message" in saveFailure && String(saveFailure.message).includes("Rechnung bereits bestätigt")) {
        throw new Error(INVOICE_ALREADY_CONFIRMED);
      }
      console.error("Lieferantenrechnung speichern fehlgeschlagen:", saveFailure);
      await failed();
      throw new Error(INVOICE_SAVE_FAILED);
    }
    return { ok: true, manual: truncated, lines: lines.length };
  }));
