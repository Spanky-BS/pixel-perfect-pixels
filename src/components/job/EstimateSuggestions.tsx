import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { ESTIMATE_SOURCE, isOfferMaterial } from "@/lib/app";
import { quotationsQuery, settingsQuery } from "@/lib/queries";
import { settingsHourlyRate } from "@/lib/money";
import { quotedLabour } from "@/lib/project-quote";
import { useLabour } from "@/components/job/LabourList";
import { useMaterials } from "@/components/job/MaterialList";
import {
  buildProposals,
  estimateRows,
  offerMayChange,
  planAcceptance,
  type AcceptChoice,
  type PositionProposal,
} from "@/lib/estimate-offer";
import { rubricByCode } from "@/lib/rubrics";

type Payload = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function EstimateSuggestions({
  jobId,
  mode,
  locked = false,
  customerRequest,
  onApplied,
}: {
  jobId: string;
  mode: "estimate" | "offer";
  locked?: boolean;
  customerRequest?: string | null;
  onApplied?: () => void;
}) {
  const qc = useQueryClient();
  const labour = useLabour(jobId);
  const materials = useMaterials(jobId);
  const settings = useQuery(settingsQuery());
  const pending = useQuery({
    queryKey: ["ai", jobId],
    queryFn: async () => {
      const { data, error } = await supabase.from("ai_suggestions").select("*").eq("job_id", jobId).in("state", ["pending", "accepted"]).neq("kind", "meta");
      if (error) throw error;
      return data ?? [];
    },
  });
  const quotes = useQuery({ ...quotationsQuery(jobId), enabled: mode === "offer" });
  const open = useQuery({
    queryKey: ["open", jobId, "offer-hints"],
    queryFn: async () => {
      const { data, error } = await supabase.from("open_questions").select("text, status").eq("job_id", jobId).eq("status", "offen");
      if (error) throw error;
      return data ?? [];
    },
  });

  const existingLabour = mode === "estimate"
    ? estimateRows(labour.data ?? [], true)
    : quotedLabour(labour.data);
  const existingMaterial = mode === "estimate"
    ? estimateRows(materials.data ?? [], true)
    : (materials.data ?? []).filter(isOfferMaterial);

  const proposals = useMemo(() => {
    const latest = new Map<string, Payload>();
    for (const row of pending.data ?? []) {
      if (row.kind !== "labour" && row.kind !== "material") continue;
      const payload = (row.payload ?? {}) as Payload;
      const description = text(payload["beschreibung"]);
      if (!description) continue;
      latest.set(`${row.kind}:${description.toLowerCase()}`, payload);
    }
    const labourSuggestions = [...latest.entries()].filter(([key]) => key.startsWith("labour:")).map(([, p]) => ({
      description: text(p["beschreibung"]),
      hours: num(p["stunden"]),
      note: text(p["notiz"]) || null,
    }));
    const materialSuggestions = [...latest.entries()].filter(([key]) => key.startsWith("material:")).map(([, p]) => ({
      description: text(p["beschreibung"]),
      quantity: num(p["menge"]) ?? 1,
      unit: text(p["einheit"]) || "Stk",
      note: text(p["notiz"]) || null,
    }));
    // Offer can also propose estimate rows that are not offer positions yet.
    const fromEstimateLabour = mode === "offer"
      ? (labour.data ?? []).filter((l) => l.source === ESTIMATE_SOURCE).map((l) => ({ description: l.description, hours: Number(l.hours), note: l.notes }))
      : [];
    const fromEstimateMaterial = mode === "offer"
      ? (materials.data ?? []).filter((m) => m.source === ESTIMATE_SOURCE).map((m) => ({ description: m.description, quantity: Number(m.quantity), unit: m.unit, note: m.notes }))
      : [];
    return buildProposals({
      labour: [...fromEstimateLabour, ...labourSuggestions],
      material: [...fromEstimateMaterial, ...materialSuggestions],
      existingLabour: existingLabour.map((l) => ({ id: l.id, description: l.description, hours: Number(l.hours), source: l.source })),
      existingMaterial: existingMaterial.map((m) => ({ id: m.id, description: m.description, quantity: Number(m.quantity), unit: m.unit, source: m.source, productId: m.product_id })),
    });
  }, [pending.data, labour.data, materials.data, mode, existingLabour, existingMaterial]);

  const [choices, setChoices] = useState<Record<string, AcceptChoice>>({});
  const [busy, setBusy] = useState(false);
  const mayChange = mode === "estimate" || offerMayChange({ locked, quotationStatuses: (quotes.data ?? []).map((q) => q.status) });
  const choiceOf = (p: PositionProposal): AcceptChoice => choices[p.key] ?? { key: p.key, keep: p.action === "new", hours: p.hours, quantity: p.quantity };

  async function apply() {
    if (!mayChange) return toast.error("Versendete oder bestätigte Offerte bleibt unverändert.");
    const plan = planAcceptance(proposals, proposals.map(choiceOf), mode);
    if (plan.error) return toast.error(plan.error);
    if (!plan.labourInserts.length && !plan.materialInserts.length && !plan.labourUpdates.length && !plan.materialUpdates.length) {
      return toast.message("Keine Vorschläge ausgewählt.");
    }
    const rate = settingsHourlyRate(settings.data);
    if (plan.labourInserts.length && rate == null) return toast.error("Stundenansatz aus den Einstellungen prüfen");
    setBusy(true);
    try {
      const source = mode === "estimate" ? ESTIMATE_SOURCE : "ai";
      const results = await Promise.all([
        plan.labourInserts.length ? supabase.from("labour_items").insert(plan.labourInserts.map((row, i) => ({
          job_id: jobId, description: row.description, hours: row.hours, hourly_rate: rate!, notes: row.notes, rubric: row.rubric, source, sort_order: (Date.now() % 1e9) + i,
        }))) : null,
        plan.materialInserts.length ? supabase.from("material_requirements").insert(plan.materialInserts.map((row, i) => ({
          job_id: jobId, description: row.description, quantity: row.quantity, unit: row.unit, notes: row.notes, rubric: row.rubric, status: "Offen", source, sort_order: (Date.now() % 1e9) + i,
        }))) : null,
        ...plan.labourUpdates.map((row) => supabase.from("labour_items").update({ hours: row.hours }).eq("id", row.id).eq("job_id", jobId)),
        ...plan.materialUpdates.map((row) => supabase.from("material_requirements").update({ quantity: row.quantity, unit: row.unit }).eq("id", row.id).eq("job_id", jobId)),
      ]);
      const err = results.find((r) => r?.error)?.error;
      if (err) throw new Error(err.message);
      const ids = (pending.data ?? []).filter((r) => r.state === "pending").map((r) => r.id);
      if (ids.length) {
        const { error } = await supabase.from("ai_suggestions").update({ state: "accepted" }).in("id", ids);
        if (error) throw new Error(error.message);
      }
      ["labour", "materials", "ai", "estimates", "estimate-lines"].forEach((k) => qc.invalidateQueries({ queryKey: [k, jobId] }));
      toast.success(mode === "estimate" ? "Grobkosten-Positionen übernommen" : "Offertpositionen übernommen");
      onApplied?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Übernahme fehlgeschlagen");
    } finally {
      setBusy(false);
    }
  }

  const questions = open.data ?? [];
  if (!proposals.length && !questions.length && !customerRequest?.trim()) return null;

  return (
    <section className="surface space-y-3 p-4">
      <div>
        <h2 className="text-[15px] font-semibold">{mode === "estimate" ? "Vorschläge für die Grobkosten" : "Vorschläge aus Begehung und Grobkosten"}</h2>
        <p className="text-xs text-muted-foreground">Bestehende Positionen bleiben. Neue Punkte und Änderungen werden erst nach Übernahme gespeichert. Richtpreise sind keine Einkaufs- oder Verkaufspreise.</p>
      </div>
      {customerRequest?.trim() && <p className="text-sm"><span className="font-medium">Kundenwunsch: </span>{customerRequest.trim()}</p>}
      {questions.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {questions.map((q) => <li key={q.text}>{q.text}</li>)}
        </ul>
      )}
      {proposals.map((p) => {
        const choice = choiceOf(p);
        const rubric = rubricByCode(p.rubric);
        return (
          <label key={p.key} className="flex items-start gap-3 rounded-lg border border-border px-3 py-2">
            <input
              type="checkbox"
              className="mt-1"
              disabled={!mayChange}
              checked={choice.keep}
              onChange={(e) => setChoices((cur) => ({ ...cur, [p.key]: { ...choice, keep: e.target.checked } }))}
            />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{p.description}</span>
              <span className="block text-xs text-muted-foreground">
                {rubric ? `${rubric.code} ${rubric.title}` : p.rubric}
                {p.action === "change" ? " · Änderung, bestehende Angabe bleibt ohne Haken" : " · neu"}
                {p.action === "change" && p.kind === "labour" ? ` · bisher ${p.currentHours ?? "–"} h` : ""}
                {p.action === "change" && p.kind === "material" ? ` · bisher ${p.currentQuantity ?? "–"}` : ""}
              </span>
              {p.kind === "labour" ? (
                <Input aria-label={`Stunden ${p.description}`} className="mt-2 h-10 w-28" inputMode="decimal" disabled={!mayChange || !choice.keep}
                  value={choice.hours ?? ""} onChange={(e) => setChoices((cur) => ({ ...cur, [p.key]: { ...choice, hours: e.target.value === "" ? null : Number(e.target.value.replace(",", ".")) } }))} />
              ) : (
                <Input aria-label={`Menge ${p.description}`} className="mt-2 h-10 w-28" inputMode="decimal" disabled={!mayChange || !choice.keep}
                  value={choice.quantity ?? ""} onChange={(e) => setChoices((cur) => ({ ...cur, [p.key]: { ...choice, quantity: e.target.value === "" ? null : Number(e.target.value.replace(",", ".")) } }))} />
              )}
              <span className="mt-1 block text-xs text-muted-foreground">{p.kind === "labour" ? "Geschätzte Stunden, Kalkulationsvorschlag" : `${p.unit ?? "Stk"} · Preis erst mit Produktwahl`}</span>
            </span>
          </label>
        );
      })}
      {proposals.length > 0 && mayChange && (
        <button type="button" disabled={busy} onClick={() => void apply()} className="flex h-12 w-full items-center justify-center rounded-xl bg-primary text-sm font-semibold text-primary-foreground disabled:opacity-60">
          {busy ? "Übernimmt…" : "Ausgewählte übernehmen"}
        </button>
      )}
      {proposals.length > 0 && !mayChange && <p className="text-sm text-muted-foreground">Die Offerte ist versendet oder bestätigt und wird nicht verändert.</p>}
    </section>
  );
}
