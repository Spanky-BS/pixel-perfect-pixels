import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Mic, MicOff } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ESTIMATE_SOURCE, isOfferMaterial } from "@/lib/app";
import { categoriesQuery, quotationsQuery, settingsQuery } from "@/lib/queries";
import { settingsHourlyRate } from "@/lib/money";
import { quotedLabour } from "@/lib/project-quote";
import { reviseOfferProposal } from "@/lib/ai.functions";
import { useDictation } from "@/components/job/useDictation";
import { useLabour } from "@/components/job/LabourList";
import { useMaterials } from "@/components/job/MaterialList";
import {
  buildProposals,
  estimateRows,
  hasSeparatedEstimate,
  isOfferRevision,
  latestRevisionStand,
  mergeMetaPayload,
  offerMayChange,
  planAcceptance,
  positionKey,
  proposalClosed,
  proposalForAdjustment,
  revisedProposalOrKeep,
  settleAdjustedProposal,
  stageDecisions,
  withoutSavedInserts,
  type AcceptChoice,
  type AiLabourSuggestion,
  type AiMaterialSuggestion,
  type PositionProposal,
  type ProposalStage,
} from "@/lib/estimate-offer";
import { rubricByCode } from "@/lib/rubrics";
import type { Json } from "@/integrations/supabase/types";

const json = (value: unknown) => value as Exclude<Json, null>;

type Payload = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

function materialFromPayload(payload: Payload, suggestionIds: string[]): AiMaterialSuggestion & { suggestionIds: string[] } {
  return {
    description: text(payload["beschreibung"]),
    quantity: num(payload["menge"]) ?? 1,
    unit: text(payload["einheit"]) || "Stk",
    note: text(payload["notiz"]) || null,
    category: text(payload["kategorie"]) || null,
    brand: text(payload["marke"]) || null,
    dimensions: text(payload["dimension"]) || null,
    finish: text(payload["ausfuehrung"]) || null,
    suggestionIds,
  };
}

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
  const stage: ProposalStage = mode === "estimate" ? "grobkosten" : "offerte";
  const qc = useQueryClient();
  const labour = useLabour(jobId);
  const materials = useMaterials(jobId);
  const settings = useQuery(settingsQuery());
  const cats = useQuery(categoriesQuery());
  const revise = useServerFn(reviseOfferProposal);
  const pending = useQuery({
    queryKey: ["ai", jobId],
    queryFn: async () => {
      const { data, error } = await supabase.from("ai_suggestions").select("*").eq("job_id", jobId);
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

  const separated = hasSeparatedEstimate(labour.data ?? [], materials.data ?? []);
  const existingLabour = mode === "estimate" ? estimateRows(labour.data ?? [], true, separated) : quotedLabour(labour.data);
  const existingMaterial = mode === "estimate" ? estimateRows(materials.data ?? [], true, separated) : (materials.data ?? []).filter(isOfferMaterial);

  const latestMeta = useMemo(() => {
    return (pending.data ?? []).filter((row) => row.kind === "meta").sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
  }, [pending.data]);
  const decisions = stageDecisions(latestMeta?.payload, stage);

  const draft = useMemo(() => {
    const rows = (pending.data ?? []).filter((row) => row.kind === "labour" || row.kind === "material");
    const openRevisions = mode === "offer" ? rows.filter((row) => isOfferRevision(row.payload) && !proposalClosed(positionKey(row.kind, text((row.payload as Payload | null)?.["beschreibung"])), "offerte", row.payload, decisions)) : [];
    const stand = latestRevisionStand(openRevisions.map((row) => row.payload));
    const revised = stand ? openRevisions.filter((row) => text((row.payload as Payload | null)?.["stand"]) === stand) : openRevisions;
    const sourceRows = revised.length ? revised : rows.filter((row) => !isOfferRevision(row.payload) && !proposalClosed(positionKey(row.kind, text((row.payload as Payload | null)?.["beschreibung"])), stage, row.payload, decisions));
    const labourSuggestions: Array<AiLabourSuggestion & { suggestionIds: string[] }> = [];
    const materialSuggestions: Array<AiMaterialSuggestion & { suggestionIds: string[] }> = [];
    for (const row of sourceRows) {
      const payload = (row.payload ?? {}) as Payload;
      const description = text(payload["beschreibung"]);
      if (!description) continue;
      if (row.kind === "labour") labourSuggestions.push({ description, hours: num(payload["stunden"]), note: text(payload["notiz"]) || null, suggestionIds: [row.id] });
      else materialSuggestions.push(materialFromPayload(payload, [row.id]));
    }
    if (mode === "offer" && !revised.length) {
      const categoryName = (id: string | null | undefined) => cats.data?.find((c) => c.id === id)?.name ?? null;
      for (const row of labour.data ?? []) {
        if (row.source !== ESTIMATE_SOURCE || proposalClosed(positionKey("labour", row.description), "offerte", null, decisions)) continue;
        labourSuggestions.unshift({ description: row.description, hours: Number(row.hours), note: row.notes, suggestionIds: [] });
      }
      for (const row of materials.data ?? []) {
        if (row.source !== ESTIMATE_SOURCE || proposalClosed(positionKey("material", row.description), "offerte", null, decisions)) continue;
        const known = materialSuggestions.find((item) => positionKey("material", item.description) === positionKey("material", row.description));
        materialSuggestions.unshift({
          description: row.description, quantity: Number(row.quantity), unit: row.unit, note: row.notes,
          category: categoryName(row.category_id) ?? known?.category ?? null,
          brand: row.preferred_brand ?? known?.brand ?? null,
          dimensions: row.dimensions ?? known?.dimensions ?? null,
          finish: row.finish ?? known?.finish ?? null,
          suggestionIds: known?.suggestionIds ?? [],
        });
      }
    }
    return { labour: labourSuggestions, material: materialSuggestions };
  }, [pending.data, labour.data, materials.data, mode, stage, decisions, cats.data]);

  const proposals = useMemo(() => buildProposals({
    labour: draft.labour,
    material: draft.material,
    existingLabour: existingLabour.map((l) => ({ id: l.id, description: l.description, hours: Number(l.hours), source: l.source })),
    existingMaterial: existingMaterial.map((m) => ({ id: m.id, description: m.description, quantity: Number(m.quantity), unit: m.unit, source: m.source, productId: m.product_id })),
  }), [draft, existingLabour, existingMaterial]);

  const [choices, setChoices] = useState<Record<string, AcceptChoice>>({});
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState(false);
  const dictation = useDictation((phrase) => setInstruction((cur) => (cur ? `${cur} ${phrase}` : phrase)));
  const loading = labour.isLoading || materials.isLoading || pending.isLoading || pending.isError || labour.isError || materials.isError || settings.isLoading || cats.isLoading || (mode === "offer" && (quotes.isLoading || quotes.isError));
  const statusKnown = mode === "estimate" || (!quotes.isLoading && !quotes.isError && quotes.data != null);
  const mayChange = !loading && statusKnown && (mode === "estimate" || offerMayChange({ locked, quotationStatuses: (quotes.data ?? []).map((q) => q.status) }));
  const dismissedKeys = useMemo(() => {
    const keys = new Set<string>();
    const rows = (pending.data ?? []).filter((row) => row.kind === "labour" || row.kind === "material");
    const stand = latestRevisionStand(rows.filter((row) => isOfferRevision(row.payload)).map((row) => row.payload));
    for (const row of rows) {
      const payload = (row.payload ?? {}) as Payload;
      if (payload["abgewaehlt"] !== true || !isOfferRevision(payload)) continue;
      if (stand && text(payload["stand"]) !== stand) continue;
      const description = text(payload["beschreibung"]);
      if (description) keys.add(positionKey(row.kind, description));
    }
    return keys;
  }, [pending.data]);
  const choiceOf = (p: PositionProposal): AcceptChoice => choices[p.key] ?? { key: p.key, keep: p.action === "new" && !dismissedKeys.has(p.key), hours: p.hours, quantity: p.quantity };

  async function markDecisions(keys: string[], decision: "uebernommen" | "verworfen", rowIds?: string[]) {
    if (!keys.length && !rowIds?.length) return;
    const field = stage === "grobkosten" ? "entscheid_grobkosten" : "entscheid_offerte";
    const wanted = new Set(keys);
    const ids = rowIds ? new Set(rowIds) : null;
    for (const row of pending.data ?? []) {
      const payload = (row.payload ?? {}) as Payload;
      const description = text(payload["beschreibung"]);
      if (!description || (row.kind !== "labour" && row.kind !== "material")) continue;
      if (ids ? !ids.has(row.id) : !wanted.has(positionKey(row.kind, description))) continue;
      const { error } = await supabase.from("ai_suggestions").update({ payload: json({ ...payload, [field]: decision }) }).eq("id", row.id);
      if (error) throw new Error(error.message);
    }
    if (!keys.length) return;
    const { data: meta, error: metaError } = await supabase.from("ai_suggestions").select("id, payload").eq("job_id", jobId).eq("kind", "meta").order("created_at", { ascending: false }).limit(1);
    if (metaError) throw new Error(metaError.message);
    const current = mergeMetaPayload(meta?.[0]?.payload, {});
    const next = { ...stageDecisions(current, stage) };
    keys.forEach((key) => { next[key] = decision; });
    const payload = json(mergeMetaPayload(current, { [stage]: next }));
    if (meta?.[0]) {
      const { error } = await supabase.from("ai_suggestions").update({ payload }).eq("id", meta[0].id);
      if (error) throw new Error(error.message);
    } else {
      const { error } = await supabase.from("ai_suggestions").insert({ job_id: jobId, kind: "meta", state: "accepted", payload });
      if (error) throw new Error(error.message);
    }
  }

  async function apply() {
    if (loading || !mayChange) return toast.error(mode === "offer" ? "Offertenstatus noch nicht sicher. Bitte kurz warten." : "Daten werden noch geladen.");
    const [labRead, matRead] = await Promise.all([
      supabase.from("labour_items").select("*").eq("job_id", jobId),
      supabase.from("material_requirements").select("*").eq("job_id", jobId),
    ]);
    if (labRead.error || matRead.error) return toast.error(labRead.error?.message ?? matRead.error?.message ?? "Aktueller Stand konnte nicht gelesen werden.");
    const separatedNow = hasSeparatedEstimate(labRead.data ?? [], matRead.data ?? []);
    const freshLabour = mode === "estimate" ? estimateRows(labRead.data ?? [], true, separatedNow) : quotedLabour(labRead.data);
    const freshMaterial = mode === "estimate" ? estimateRows(matRead.data ?? [], true, separatedNow) : (matRead.data ?? []).filter(isOfferMaterial);
    const plan = withoutSavedInserts(
      planAcceptance(proposals, proposals.map(choiceOf), mode),
      freshLabour,
      freshMaterial,
    );
    if (plan.error) return toast.error(plan.error);
    const wrote = plan.labourInserts.length + plan.materialInserts.length + plan.labourUpdates.length + plan.materialUpdates.length;
    if (!wrote && !plan.acceptedKeys.length && !plan.dismissedKeys.length) return toast.message("Keine Positionen ausgewählt.");
    const rate = settingsHourlyRate(settings.data);
    if (plan.labourInserts.length && rate == null) return toast.error("Stundenansatz aus den Einstellungen prüfen");
    setBusy(true);
    try {
      const source = mode === "estimate" ? ESTIMATE_SOURCE : "ai";
      const catId = (name: string | null) => cats.data?.find((c) => c.name.toLowerCase() === (name ?? "").toLowerCase())?.id ?? null;
      if (plan.labourInserts.length) {
        const { error } = await supabase.from("labour_items").insert(plan.labourInserts.map((row, i) => ({
          job_id: jobId, description: row.description, hours: row.hours, hourly_rate: rate!, notes: row.notes, rubric: row.rubric, source, sort_order: (Date.now() % 1e9) + i,
        })));
        if (error) throw new Error(error.message);
      }
      if (plan.materialInserts.length) {
        const { error } = await supabase.from("material_requirements").insert(plan.materialInserts.map((row, i) => ({
          job_id: jobId, description: row.description, quantity: row.quantity, unit: row.unit, notes: row.notes, rubric: row.rubric,
          category_id: catId(row.category), preferred_brand: row.brand, dimensions: row.dimensions, finish: row.finish,
          status: "Offen", source, sort_order: (Date.now() % 1e9) + i,
        })));
        if (error) throw new Error(error.message);
      }
      for (const row of plan.labourUpdates) {
        const { error } = await supabase.from("labour_items").update({ hours: row.hours }).eq("id", row.id).eq("job_id", jobId);
        if (error) throw new Error(error.message);
      }
      for (const row of plan.materialUpdates) {
        const { error } = await supabase.from("material_requirements").update({ quantity: row.quantity, unit: row.unit }).eq("id", row.id).eq("job_id", jobId);
        if (error) throw new Error(error.message);
      }
      if (plan.acceptedKeys.length) await markDecisions(plan.acceptedKeys, "uebernommen");
      if (plan.dismissedKeys.length) await markDecisions(plan.dismissedKeys, "verworfen");
      await Promise.all(["labour", "materials", "ai", "estimates", "estimate-lines"].map((k) => qc.invalidateQueries({ queryKey: [k, jobId] })));
      toast.success(wrote ? (mode === "estimate" ? "Grobkosten übernommen" : "Offerte übernommen") : "Abgewählte Vorschläge bleiben aussen vor.");
      onApplied?.();
    } catch (e) {
      await Promise.all(["labour", "materials", "ai"].map((k) => qc.invalidateQueries({ queryKey: [k, jobId] })));
      toast.error(e instanceof Error ? e.message : "Übernahme fehlgeschlagen");
    } finally {
      setBusy(false);
    }
  }

  async function discard() {
    if (!mayChange) return;
    setBusy(true);
    try {
      await markDecisions(proposals.map((p) => p.key), "verworfen");
      await qc.invalidateQueries({ queryKey: ["ai", jobId] });
      toast.message("Vorschlag verworfen. Die Offerte kann selbst erstellt werden.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Verwerfen fehlgeschlagen");
    } finally {
      setBusy(false);
    }
  }

  async function adjust() {
    if (!mayChange || !instruction.trim()) return;
    setBusy(true);
    try {
      const prepared = proposalForAdjustment(draft, proposals.map(choiceOf));
      const revised = await revise({ data: {
        jobId,
        instruction: instruction.trim(),
        labour: prepared.active.labour,
        material: prepared.active.material,
        abgewaehlt: {
          labour: prepared.dismissed.labour.map((row) => ({ description: row.description, hours: row.hours })),
          material: prepared.dismissed.material.map((row) => ({ description: row.description, quantity: row.quantity, unit: row.unit })),
        },
      } });
      const next = revisedProposalOrKeep(prepared.active, revised);
      if (!next.changed) {
        toast.message(next.message ?? "Der Vorschlag bleibt unverändert.");
        return;
      }
      const settled = settleAdjustedProposal({ active: prepared.active, dismissed: prepared.dismissed, revised: next.draft, instruction: instruction.trim() });
      const dismissed = new Set(settled.dismissedKeys);
      const previousIds = (pending.data ?? [])
        .filter((row) => (row.kind === "labour" || row.kind === "material") && !proposalClosed(positionKey(row.kind, text((row.payload as Payload | null)?.["beschreibung"])), "offerte", row.payload, decisions))
        .map((row) => row.id);
      const previousKeys = [...draft.labour.map((row) => positionKey("labour", row.description)), ...draft.material.map((row) => positionKey("material", row.description))];
      const nextKeys = new Set([...settled.draft.labour.map((row) => positionKey("labour", row.description)), ...settled.draft.material.map((row) => positionKey("material", row.description))]);
      const stand = new Date().toISOString();
      const inserts = [
        ...settled.draft.labour.map((row) => ({ job_id: jobId, kind: "labour", state: "pending", payload: json({ beschreibung: row.description, stunden: row.hours, notiz: row.note, ziel: "offerte", stand, abgewaehlt: dismissed.has(positionKey("labour", row.description)) }) })),
        ...settled.draft.material.map((row) => ({ job_id: jobId, kind: "material", state: "pending", payload: json({ beschreibung: row.description, menge: row.quantity, einheit: row.unit, notiz: row.note, kategorie: row.category, marke: row.brand, dimension: row.dimensions, ausfuehrung: row.finish, ziel: "offerte", stand, abgewaehlt: dismissed.has(positionKey("material", row.description)) }) })),
      ];
      const { error } = await supabase.from("ai_suggestions").insert(inserts);
      if (error) throw new Error(error.message);
      await markDecisions(previousKeys.filter((key) => !nextKeys.has(key)), "verworfen", previousIds);
      setInstruction("");
      setChoices(Object.fromEntries([
        ...settled.draft.labour.map((row) => {
          const key = positionKey("labour", row.description);
          return [key, { key, keep: !dismissed.has(key), hours: row.hours, quantity: null }];
        }),
        ...settled.draft.material.map((row) => {
          const key = positionKey("material", row.description);
          return [key, { key, keep: !dismissed.has(key), hours: null, quantity: row.quantity }];
        }),
      ]));
      await qc.invalidateQueries({ queryKey: ["ai", jobId] });
      toast.success("Vorschlag angepasst. Bitte prüfen und übernehmen.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Anpassung fehlgeschlagen");
    } finally {
      setBusy(false);
    }
  }

  const questions = open.data ?? [];
  const visible = proposals.filter((p) => decisions[p.key] !== "uebernommen" && decisions[p.key] !== "verworfen");

  if (!visible.length && !questions.length && !customerRequest?.trim()) return null;

  return (
    <section className="surface space-y-3 p-4">
      <div>
        <h2 className="text-[15px] font-semibold">{mode === "estimate" ? "Vorschlag für die Grobkosten" : "Vorschlag für die Offerte"}</h2>
        <p className="text-xs text-muted-foreground">Aus Begehung und Schätzung. Übernehmen, anpassen oder selbst erfassen. Preise entstehen erst mit der Produktwahl.</p>
      </div>
      {customerRequest?.trim() && <p className="text-sm"><span className="font-medium">Kundenwunsch: </span>{customerRequest.trim()}</p>}
      {questions.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {questions.map((q) => <li key={q.text}>{q.text}</li>)}
        </ul>
      )}
      {visible.map((p) => {
        const choice = choiceOf(p);
        const rubric = rubricByCode(p.rubric);
        return (
          <label key={p.key} className="flex items-start gap-3 rounded-lg border border-border px-3 py-2">
            <input type="checkbox" className="mt-1" disabled={!mayChange} checked={choice.keep}
              onChange={(e) => setChoices((cur) => ({ ...cur, [p.key]: { ...choice, keep: e.target.checked } }))} />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{p.description}</span>
              <span className="block text-xs text-muted-foreground">{rubric ? `${rubric.code} ${rubric.title}` : p.rubric}{p.action === "change" ? " · bestehende Angabe bleibt, wenn nicht angehakt" : ""}</span>
              {p.kind === "labour" ? (
                <Input aria-label={`Stunden ${p.description}`} className="mt-2 h-10 w-28" inputMode="decimal" disabled={!mayChange || !choice.keep}
                  value={choice.hours ?? ""} onChange={(e) => setChoices((cur) => ({ ...cur, [p.key]: { ...choice, hours: e.target.value === "" ? null : Number(e.target.value.replace(",", ".")) } }))} />
              ) : (
                <span className="mt-1 block text-xs text-muted-foreground">{[p.quantity, p.unit, p.brand, p.dimensions, p.finish].filter(Boolean).join(" · ")}</span>
              )}
            </span>
          </label>
        );
      })}
      {mode === "offer" && visible.length > 0 && mayChange && (
        <div className="space-y-2">
          <Textarea value={instruction} onChange={(e) => setInstruction(e.target.value)} rows={3} placeholder="Vorschlag anpassen, z.B. Das WC bleibt bestehen. Leitungen anpassen, 2 Stunden." />
          <div className="grid grid-cols-[auto_1fr] gap-2">
            {dictation.supported && (
              <button type="button" onClick={dictation.toggle} aria-label={dictation.active ? "Aufnahme stoppen" : "Anweisung sprechen"} className="flex h-12 w-12 items-center justify-center rounded-xl border border-border">
                {dictation.active ? <MicOff className="h-5 w-5 text-primary" /> : <Mic className="h-5 w-5 text-primary" />}
              </button>
            )}
            <button type="button" disabled={busy || !instruction.trim()} onClick={() => void adjust()} className="h-12 rounded-xl border border-border text-sm font-semibold text-primary disabled:opacity-50">Vorschlag anpassen</button>
          </div>
        </div>
      )}
      {visible.length > 0 && mayChange && (
        <button type="button" disabled={busy} onClick={() => void apply()} className="flex h-12 w-full items-center justify-center rounded-xl bg-primary text-sm font-semibold text-primary-foreground disabled:opacity-60">
          {busy ? "Speichert…" : "Vorschlag übernehmen"}
        </button>
      )}
      {mode === "offer" && visible.length > 0 && mayChange && (
        <button type="button" disabled={busy} onClick={() => void discard()} className="flex h-12 w-full items-center justify-center rounded-xl border border-border text-sm font-medium">
          Verwerfen und selbst offerieren
        </button>
      )}
      {visible.length > 0 && !mayChange && !loading && <p className="text-sm text-muted-foreground">Die Offerte ist versendet oder bestätigt und wird nicht verändert.</p>}
      {loading && <p className="text-sm text-muted-foreground">Angaben werden geladen…</p>}
    </section>
  );
}
