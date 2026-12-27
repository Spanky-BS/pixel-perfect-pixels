import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, ChevronDown, Minus, Plus, RefreshCw, Sparkles, Trash2, FileCheck2, XCircle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Input } from "@/components/ui/input";
import { categoriesQuery, settingsQuery } from "@/lib/queries";
import { settingsHourlyRate } from "@/lib/money";
import { ESTIMATE_DISCLAIMER, ESTIMATE_SECTIONS, ESTIMATE_SOURCE, formatCHF, roundTo } from "@/lib/app";
import { RESERVE_RATE, RESERVE_SECTION, breakdownFromGuide, estimateFromGuide, uncertainPrice, type GuideLine, type GuideMaterial, type GuideLabour } from "@/lib/price-guide";
import { useAnalyzeAndApply } from "@/components/job/AiAnalysis";
import { expectedPositions, prepareEstimate, readPositions, type EstimateLabourRow, type EstimateMaterialRow } from "@/lib/estimate-apply";
import { ALREADY_SAVED, SAVE_FAILED, SaveError, newOperationId, operationSaved, saveCostEstimate, saveError } from "@/lib/batch-save";
import { useSaveOperation } from "@/components/job/useSaveOperation";
import { estimateNotes, estimateRows, hasSeparatedEstimate, isOfferRevision, keepManualSections, metaRecord, planEstimateWrite, positionKey } from "@/lib/estimate-offer";
import { JobHints } from "@/components/job/JobHints";
import { useLabour } from "@/components/job/LabourList";
import { useMaterials } from "@/components/job/MaterialList";
import type { HintSnapshot } from "@/lib/job-hints";

/** Grobkosten view of the job for the Prüfhilfe; shares the cached lists, so it updates live. */
function useEstimateSnapshot(jobId: string): HintSnapshot | null {
  const labour = useLabour(jobId);
  const materials = useMaterials(jobId);
  const cats = useQuery(categoriesQuery());
  const open = useQuery({
    queryKey: ["open", jobId, "count"],
    queryFn: async () => {
      const { count, error } = await supabase.from("open_questions").select("id", { count: "exact", head: true }).eq("job_id", jobId).eq("status", "offen");
      if (error) throw error;
      return count ?? 0;
    },
  });
  if (!labour.data || !materials.data) return null;
  const own = estimateRows(materials.data, true, hasSeparatedEstimate(labour.data, materials.data));
  return {
    stage: "grobkosten",
    uncertainPrices: own.filter((m) => uncertainPrice({ description: m.description, quantity: Number(m.quantity), unit: m.unit, category: cats.data?.find((c) => c.id === m.category_id)?.name })).map((m) => m.description),
    hasCustomer: true,
    labour: estimateRows(labour.data, true, hasSeparatedEstimate(labour.data, materials.data)).map((l) => ({ description: l.description, hours: Number(l.hours), rate: Number(l.hourly_rate) })),
    material: own.map((m) => ({ description: m.description, quantity: Number(m.quantity), price: null })),
    openQuestions: open.data ?? 0,
  };
}

async function hasCaptures(jobId: string) {
  const r = await Promise.all(["voice_notes", "job_photos", "job_documents"].map((t) =>
    supabase.from(t as "voice_notes").select("id", { count: "exact", head: true }).eq("job_id", jobId)));
  const failed = r.find((x) => x.error)?.error;
  if (failed) throw saveError(failed);
  return r.some((x) => (x.count ?? 0) > 0);
}

type EstimatePayload = Parameters<typeof saveCostEstimate>[2];
type PendingEstimate = { id: string; payload: EstimatePayload; skipped: string[]; rubrics: string | null };
const rubricsOf = (est: { id: string; cost_estimate_items: Array<{ id: string; description: string; amount: number }> } | undefined) =>
  JSON.stringify(est ? [est.id, est.cost_estimate_items.map((i) => [i.id, i.description, Number(i.amount)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))] : null);

export function CostEstimate({ jobId, onWantsOffer, onSkipEstimate, onDeclined, questions }: { jobId: string; onWantsOffer: () => void; onSkipEstimate: () => void; onDeclined: () => void; questions?: React.ReactNode }) {
  const qc = useQueryClient();
  const settings = useQuery(settingsQuery());
  const cats = useQuery(categoriesQuery());
  const ai = useAnalyzeAndApply(jobId);
  const snapshot = useEstimateSnapshot(jobId);
  const [reviewRun, setReviewRun] = useState(0);
  const rates = { vehiclePerDay: Number(settings.data?.estimate_vehicle_per_day ?? 50), smallMaterialPct: Number(settings.data?.estimate_small_material_pct ?? 5) };
  const est = useQuery({
    queryKey: ["estimates", jobId],
    queryFn: async () => {
      const { data, error } = await supabase.from("cost_estimates").select("*, cost_estimate_items(*)").eq("job_id", jobId).order("version", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
  const lines = useQuery({
    queryKey: ["estimate-lines", jobId, rates.vehiclePerDay, rates.smallMaterialPct],
    queryFn: () => guideInput(jobId).then(([m, l]) => breakdownFromGuide(m, l, rates)),
    enabled: !!settings.data,
  });
  const cur = est.data?.[0];
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["estimates", jobId] });
    qc.invalidateQueries({ queryKey: ["estimate-lines", jobId] });
  };

  // An unresolved save keeps its id and payload until its outcome is known.
  const pendingEstimate = useRef<(PendingEstimate & { jobId: string }) | null>(null);
  const unresolvedEstimate = () => (pendingEstimate.current?.jobId === jobId ? pendingEstimate.current : null);
  async function commitEstimate(pending: PendingEstimate) {
    pendingEstimate.current = { ...pending, jobId };
    try {
      const replayed = await saveCostEstimate(jobId, pending.id, pending.payload);
      pendingEstimate.current = null;
      refresh();
      return replayed;
    } catch (e) {
      // A rejected transaction stored nothing, so the next attempt may calculate anew.
      if (e instanceof SaveError && e.rejected) pendingEstimate.current = null;
      throw e;
    }
  }

  /** Finishes an unresolved save with its original id and payload. */
  async function retryEstimate(pending: PendingEstimate) {
    const stored = await operationSaved(pending.id);
    if (stored === null) throw new SaveError("Speicherstand unbekannt");
    if (stored) {
      pendingEstimate.current = null;
      refresh();
      return true;
    }
    if (pending.rubrics !== null) {
      const { data, error } = await supabase.from("cost_estimates").select("id, cost_estimate_items(id, description, amount)").eq("job_id", jobId).order("version", { ascending: false }).limit(1);
      if (error) throw saveError(error);
      if (rubricsOf(data?.[0]) !== pending.rubrics) {
        // The first attempt may still have been landing; otherwise a manual correction wins.
        const landed = await operationSaved(pending.id);
        if (landed === null) throw new SaveError("Speicherstand unbekannt");
        pendingEstimate.current = null;
        refresh();
        if (landed) return true;
        throw new Error("Grobkosten wurden inzwischen geändert. Bitte bei Bedarf neu berechnen.");
      }
    }
    return commitEstimate(pending);
  }

  async function writeEstimate(prepared?: Awaited<ReturnType<typeof prepareEstimate>>) {
    const current = prepared ?? await readPositions(jobId);
    const changes = prepared ? prepared.changes : { expected: expectedPositions(current.labour, current.material) };
    const [m, l] = (await hasCaptures(jobId)) ? guideRows(current.labour, current.material) : [[], []] as const;
    const amounts = estimateFromGuide([...m], [...l], rates);
    const calculated = Object.fromEntries(ESTIMATE_SECTIONS.map((section) => [section, amounts[section] ?? 0]));
    let writes = planEstimateWrite(null, ESTIMATE_SECTIONS, amounts).writes.map(({ section, amount }) => ({ section, amount }));
    let kept: string[] = [];
    if (prepared) {
      const { data, error } = await supabase.from("cost_estimates").select("notes, cost_estimate_items(section, description, amount)").eq("job_id", jobId).order("version", { ascending: false }).limit(1);
      if (error) throw saveError(error);
      const existing = data?.[0];
      const [pm, pl] = guideRows(prepared.previous.labour, prepared.previous.material);
      const next = keepManualSections(ESTIMATE_SECTIONS, amounts, existing ? { notes: existing.notes, items: existing.cost_estimate_items ?? [] } : null, estimateFromGuide([...pm], [...pl], rates));
      writes = next.writes;
      kept = next.kept;
      const reserve = writes.find((w) => w.section === RESERVE_SECTION);
      if (kept.length && reserve && !kept.includes(RESERVE_SECTION)) {
        const delta = kept.reduce((sum, section) => {
          const rows = (existing?.cost_estimate_items ?? []).filter((i) => i.section === section);
          const own = rows.find((i) => i.description === section) ?? (section === "Sonstiges" ? undefined : rows[0]);
          const now = Number(own?.amount ?? 0);
          return sum + now - (amounts[section] ?? 0);
        }, 0);
        reserve.amount = Math.max(0, Math.round(reserve.amount + delta * RESERVE_RATE));
        calculated[RESERVE_SECTION] = reserve.amount;
      }
    }
    const note = estimateNotes(`Berechnet am ${new Date().toLocaleString("de-CH")} aus Begehung (Schweizer Richtwerte)`, calculated, kept);
    await commitEstimate({
      id: newOperationId(),
      skipped: prepared?.skipped ?? [],
      rubrics: est.data ? rubricsOf(cur) : null,
      payload: {
        ...changes,
        estimate: {
          tolerance: Number(settings.data?.estimate_tolerance ?? 20),
          notes: note,
          sections: writes,
        },
      },
    });
    return kept;
  }

  /** One click: analyse in the background, take the result as Grobkosten and show the estimate. */
  const analysing = useRef(false);
  async function analyzeAndCalc(force = false) {
    if (analysing.current) return;
    if (!settings.data || !cats.data) return void toast.message("Einstellungen werden noch geladen.");
    analysing.current = true;
    try {
      const unresolved = unresolvedEstimate();
      if (unresolved && !force) {
        setApplying(true);
        const replayed = await retryEstimate(unresolved);
        await Promise.all(["labour", "materials", "ai"].map((k) => qc.invalidateQueries({ queryKey: [k, jobId] })));
        toast.success(replayed ? ALREADY_SAVED : "Grobkosten berechnet");
        if (!replayed) setReviewRun((n) => n + 1);
        if (!replayed && unresolved.skipped.length) toast.message(`Ohne Stundenangabe nicht eingerechnet: ${unresolved.skipped.join(", ")}`);
        return;
      }
      if (unresolved) {
        if ((await operationSaved(unresolved.id)) === null) throw new SaveError("Speicherstand unbekannt");
        pendingEstimate.current = null;
      }
      const result = await ai.run({ quiet: true, force, onForce: () => void analyzeAndCalc(true) });
      if (result === null || result === "empty") return; // failed or no captures: keep everything untouched
      setApplying(true);
      const applied = await prepareEstimate(jobId, { hourlyRate: settingsHourlyRate(settings.data), categories: cats.data });
      const kept = await writeEstimate(applied);
      await Promise.all(["labour", "materials", "ai"].map((k) => qc.invalidateQueries({ queryKey: [k, jobId] })));
      if (result === "ready") {
        toast.success("Grobkosten berechnet");
        setReviewRun((n) => n + 1);
      }
      if (applied.skipped.length) toast.message(`Ohne Stundenangabe nicht eingerechnet: ${applied.skipped.join(", ")}`);
      if (kept.length) toast.message(`Manuelle Korrektur beibehalten: ${kept.join(", ")}`, { description: "«Aktualisieren» berechnet alle Rubriken neu." });
    } catch (e) {
      refresh();
      ["labour", "materials", "ai"].forEach((k) => void qc.invalidateQueries({ queryKey: [k, jobId] }));
      toast.error(e instanceof Error ? e.message : SAVE_FAILED);
    } finally {
      analysing.current = false;
      setApplying(false);
    }
  }
  const [applying, setApplying] = useState(false);
  const working = ai.busy || applying;
  const [updating, setUpdating] = useState(false);
  const [tolDraft, setTolDraft] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [custom, setCustom] = useState("");
  const addOperation = useSaveOperation();
  async function update() {
    if (analysing.current) return;
    analysing.current = true;
    setUpdating(true);
    try {
      const unresolved = unresolvedEstimate();
      if (unresolved) {
        const replayed = await retryEstimate(unresolved);
        await Promise.all(["labour", "materials", "ai"].map((k) => qc.invalidateQueries({ queryKey: [k, jobId] })));
        toast.success(replayed ? ALREADY_SAVED : "Grobkosten aktualisiert");
        return;
      }
      if (!(await hasCaptures(jobId))) {
        toast.message("Keine Aufnahmen – bestehende Grobkosten und Positionen bleiben.");
        return;
      }
      await writeEstimate(); toast.success("Grobkosten aktualisiert");
    } catch (e) { refresh(); toast.error(e instanceof Error ? e.message : SAVE_FAILED); } finally { analysing.current = false; setUpdating(false); }
  }

  // Open questions stay compact and below the numbers; they never block the estimate.
  const openCount = snapshot?.openQuestions ?? 0;
  const questionBlock = openCount > 0 ? (
    <details className="rounded-xl border border-border bg-card">
      <summary className="flex min-h-12 cursor-pointer items-center justify-between gap-3 px-4 text-sm font-medium text-muted-foreground">
        <span>{openCount} offene {openCount === 1 ? "Frage" : "Fragen"} · optional</span>
        <span className="text-xs font-normal">Schätzung gilt auch ohne Antwort</span>
      </summary>
      <div className="p-2 pt-0">{questions}</div>
    </details>
  ) : questions;

  if (!cur) {
    return (
      <div className="space-y-4">
        <section className="surface space-y-4 p-5 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-primary/[0.08] text-primary"><Sparkles className="h-6 w-6" strokeWidth={1.75} /></div>
          <div>
            <h2 className="text-lg font-semibold">Grobkosten erstellen</h2>
            <p className="mt-1 text-sm text-muted-foreground">Die KI wertet Fotos, Sprach- und Textnotizen der Begehung aus und rechnet mit Schweizer Richtpreisen.</p>
          </div>
          <button onClick={() => void analyzeAndCalc()} disabled={working} className="flex h-13 w-full items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground disabled:opacity-60" style={{ boxShadow: "var(--shadow-primary)" }}>
            <Sparkles className="h-5 w-5" /> {working ? "KI wertet Begehung aus…" : "Mit KI analysieren"}
          </button>
          <div className="border-t border-border pt-3">
            <button type="button" onClick={onSkipEstimate} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-border bg-card text-[15px] font-semibold text-primary active:bg-muted">
              Ohne Grobkosten zur Offerte <ArrowRight className="h-5 w-5" />
            </button>
            <p className="mt-2 text-xs text-muted-foreground">Direkt zur Offerte – ohne KI-Analyse und ohne Kundenbestätigung.</p>
          </div>
        </section>
        {questionBlock}
      </div>
    );
  }

  const items = [...cur.cost_estimate_items].sort((a, b) => a.sort_order - b.sort_order);
  const total = items.reduce((s, i) => s + Number(i.amount), 0);
  const tol = tolDraft ?? Number(cur.tolerance);
  const shown = cur.visibility === "dem Kunden gezeigt";
  const addItem = (description: string) => addOperation.run(async (id) => {
    const { error } = await supabase.from("cost_estimate_items").insert({ id, estimate_id: cur.id, section: "Sonstiges", description, sort_order: items.length });
    // The same id already stored means an earlier attempt landed and only its answer was lost.
    if (error && error.code !== "23505") { toast.error(SAVE_FAILED); return; }
    addOperation.reset();
    setAdding(false); setCustom(""); refresh();
  });
  const saveTol = async (v: number) => {
    const next = Math.max(0, Math.min(50, v));
    setTolDraft(next);
    const { error } = await supabase.from("cost_estimates").update({ tolerance: next }).eq("id", cur.id);
    if (error) toast.error(SAVE_FAILED);
    await qc.invalidateQueries({ queryKey: ["estimates", jobId] });
    setTolDraft(null);
  };
  const decide = async (next: () => void) => {
    const { error } = await supabase.from("cost_estimates").update({ visibility: "dem Kunden gezeigt" }).eq("id", cur.id);
    if (error) return void toast.error(SAVE_FAILED);
    next();
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <section className="overflow-hidden rounded-xl bg-primary text-primary-foreground" style={{ background: "var(--gradient-primary)", boxShadow: "var(--shadow-primary)" }}>
          <div className="p-5 pb-4">
            <div className="text-[11px] font-semibold uppercase tracking-[0.08em] opacity-70">Geschätzte Kosten · exkl. MWST</div>
            <div className="mt-2 grid grid-cols-2 gap-3">
              <div>
                <div className="text-xs opacity-70">von</div>
                <div className="text-[24px] font-semibold leading-tight tracking-tight tabular">{formatCHF(roundTo(total * (1 - tol / 100))).replace(/\.00$/, "")}</div>
              </div>
              <div>
                <div className="text-xs opacity-70">bis</div>
                <div className="text-[24px] font-semibold leading-tight tracking-tight tabular">{formatCHF(roundTo(total * (1 + tol / 100))).replace(/\.00$/, "")}</div>
              </div>
            </div>
            <div className="mt-2 text-sm opacity-80 tabular">Mittelwert {formatCHF(roundTo(total))} · Summe der Rubriken</div>
          </div>
          <div className="flex items-center justify-between border-t border-primary-foreground/15 px-5 py-2.5">
            <span className="text-sm opacity-80">Toleranz</span>
            <div className="flex items-center gap-1">
              <button aria-label="Toleranz verringern" onClick={() => saveTol(tol - 5)} className="flex h-9 w-9 items-center justify-center rounded-full bg-primary-foreground/10 active:bg-primary-foreground/20"><Minus className="h-4 w-4" /></button>
              <label className="flex w-16 items-center justify-center text-base font-semibold tabular">±<input aria-label="Toleranz in Prozent" type="number" inputMode="numeric" value={tol}
                onChange={(e) => setTolDraft(e.target.value === "" ? 0 : Number(e.target.value))} onBlur={() => tolDraft !== null && saveTol(tolDraft)}
                className="w-8 bg-transparent text-center outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none" />%</label>
              <button aria-label="Toleranz erhöhen" onClick={() => saveTol(tol + 5)} className="flex h-9 w-9 items-center justify-center rounded-full bg-primary-foreground/10 active:bg-primary-foreground/20"><Plus className="h-4 w-4" /></button>
            </div>
          </div>
        </section>

        <div className="grid grid-cols-2 gap-2">
          <button onClick={update} disabled={updating || working} className="flex h-12 items-center justify-center gap-2 rounded-xl border border-border bg-card text-sm font-medium disabled:opacity-60" style={{ boxShadow: "var(--shadow-card)" }}>
            <RefreshCw className={`h-4 w-4 text-primary ${updating ? "animate-spin" : ""}`} /> Aktualisieren
          </button>
          <button onClick={() => void analyzeAndCalc()} disabled={working || updating} className="flex h-12 items-center justify-center gap-2 rounded-xl border border-border bg-card text-sm font-medium disabled:opacity-60" style={{ boxShadow: "var(--shadow-card)" }}>
            <Sparkles className={`h-4 w-4 text-primary ${working ? "animate-pulse" : ""}`} /> {working ? "KI arbeitet…" : "Neu mit KI"}
          </button>
        </div>

        <section className="space-y-2">
          <h2 className="section-title px-1">Rubriken · antippen für Details</h2>
          <div className="list-group">
            {items.map((it) => <EstimateRow key={it.id} item={it} lines={(lines.data ?? []).filter((l) => l.section === it.section && it.description === it.section)} onChange={refresh} />)}
            {adding ? (
              <div className="space-y-2 p-3">
                <div className="flex flex-wrap gap-1.5">
                  {ADD_PRESETS.map((p) => (
                    <button key={p} onClick={() => addItem(p)} className="h-9 rounded-full border border-border bg-muted/50 px-3 text-sm">{p}</button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Input className="h-10 flex-1 text-[15px]" placeholder="Eigene Position…" value={custom} onChange={(e) => setCustom(e.target.value)} />
                  <button disabled={!custom.trim()} onClick={() => addItem(custom.trim())} className="h-10 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-50">Hinzufügen</button>
                </div>
                <button onClick={() => { addOperation.reset(); setAdding(false); }} className="h-9 w-full text-sm text-muted-foreground">Abbrechen</button>
              </div>
            ) : (
              <button onClick={() => setAdding(true)} className="flex h-12 w-full items-center justify-center gap-1 text-sm font-medium text-primary active:bg-muted"><Plus className="h-4 w-4" /> Position hinzufügen</button>
            )}
          </div>
          <p className="px-1 text-xs leading-relaxed text-muted-foreground">{ESTIMATE_DISCLAIMER}</p>
        </section>
      </div>

      <JobHints jobId={jobId} stage="grobkosten" snapshot={snapshot} runSignal={reviewRun} />

      {questionBlock}

      <section data-workflow-target="estimate-decision" tabIndex={-1} className="surface space-y-3 p-4">
        <div>
          <h3 className="text-[15px] font-semibold">Kundenentscheid</h3>
          <p className="text-xs text-muted-foreground">{shown ? "Schätzung wurde dem Kunden gezeigt." : "Nachdem du dem Kunden die Schätzung gezeigt hast."}</p>
        </div>
        <div className="grid grid-cols-[1fr_auto] gap-2">
          <button
            onClick={() => void decide(onWantsOffer)}
            className="flex h-12 items-center justify-center gap-2 rounded-xl bg-workflow text-[15px] font-semibold text-workflow-foreground"
          ><FileCheck2 className="h-5 w-5" /> Kunde will Offerte</button>
          <button
            onClick={() => void decide(onDeclined)}
            className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-border px-4 text-sm font-medium text-destructive"
          ><XCircle className="h-4 w-4" /> Abgesagt</button>
        </div>
        <button type="button" onClick={onSkipEstimate} className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-border bg-card text-sm font-semibold text-primary active:bg-muted">
          Direkt zur Offerte <ArrowRight className="h-4 w-4" />
        </button>
      </section>
    </div>
  );
}

const ADD_PRESETS = [
  "Bohr- und Spitzarbeiten",
  "Gerüst / Abdeckarbeiten",
  "Platten- / Gipserarbeiten",
  "Elektroanschluss / Zuleitung",
  "Zusätzliche Sanitärapparate",
  "Zusätzliche Armaturen",
  "Zusätzlicher Arbeitsaufwand",
  "Spezialentsorgung / Mulde",
];

/** Begehung data drives the numbers: with no captures left, everything is 0. */
async function guideInput(jobId: string) {
  const [labRes, matRes, notesRes, photosRes, docsRes] = await Promise.all([
    supabase.from("labour_items").select("description, hours, hourly_rate, source").eq("job_id", jobId),
    supabase.from("material_requirements").select("description, quantity, unit, source, material_categories(name)").eq("job_id", jobId),
    supabase.from("voice_notes").select("id", { count: "exact", head: true }).eq("job_id", jobId),
    supabase.from("job_photos").select("id", { count: "exact", head: true }).eq("job_id", jobId),
    supabase.from("job_documents").select("id", { count: "exact", head: true }).eq("job_id", jobId),
  ]);
  const failed = [labRes, matRes, notesRes, photosRes, docsRes].find((r) => r.error)?.error;
  if (failed) throw new Error(failed.message);
  const lab = labRes.data;
  const mat = matRes.data;
  const nNotes = notesRes.count;
  const nPhotos = photosRes.count;
  const nDocs = docsRes.count;
  if (!(nNotes || nPhotos || nDocs)) return [[] as GuideMaterial[], [] as GuideLabour[]] as const;
  // Only marks details as uncertain; a failed read leaves the amounts as they are.
  const { data: low } = await supabase.from("ai_suggestions").select("kind, payload").eq("job_id", jobId).eq("state", "pending").eq("confidence", "niedrig");
  const unsure = new Set((low ?? []).filter((r) => !isOfferRevision(r.payload)).map((r) => positionKey(r.kind, String(metaRecord(r.payload)["beschreibung"] ?? ""))));
  return guideRows(lab ?? [], (mat ?? []) as unknown as EstimateMaterialRow[], unsure);
}

function guideRows(lab: Array<Pick<EstimateLabourRow, "description" | "hours" | "hourly_rate" | "source">>, mat: Array<Pick<EstimateMaterialRow, "description" | "quantity" | "unit" | "source" | "material_categories">>, unsure?: Set<string>) {
  const separated = hasSeparatedEstimate(lab, mat);
  return [
    estimateRows(mat, true, separated).map((m) => ({
      description: m.description, quantity: Number(m.quantity), unit: m.unit, category: m.material_categories?.name,
      lowConfidence: unsure?.has(positionKey("material", m.description)),
    })),
    estimateRows(lab, true, separated).map((l) => ({
      description: l.description, hours: Number(l.hours), hourly_rate: Number(l.hourly_rate), legacy: l.source !== ESTIMATE_SOURCE,
      lowConfidence: unsure?.has(positionKey("labour", l.description)),
    })),
  ] as const;
}

function EstimateRow({ item, lines, onChange }: { item: { id: string; description: string; amount: number }; lines: GuideLine[]; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [d, setD] = useState(item.description);
  const [a, setA] = useState(String(item.amount));
  useEffect(() => { setD(item.description); setA(String(item.amount)); }, [item.description, item.amount]);
  async function save() {
    if (d === item.description && Number(a) === Number(item.amount)) return;
    const { error } = await supabase.from("cost_estimate_items").update({ description: d, amount: Number(a) || 0 }).eq("id", item.id);
    if (error) return void toast.error(SAVE_FAILED);
    onChange();
  }
  const amount = Number(item.amount);
  return (
    <div>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="grid min-h-12 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-4 py-2.5 text-left active:bg-muted/60">
        <span className="flex min-w-0 items-center gap-2">
          <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${open ? "" : "-rotate-90"}`} />
          <span title={item.description} className={`min-w-0 flex-1 truncate text-[15px] ${amount ? "" : "text-muted-foreground"}`}>{item.description}</span>
          {lines.length > 0 && <span className="shrink-0 rounded-full bg-muted px-1.5 text-[11px] text-muted-foreground tabular">{lines.length}</span>}
        </span>
        <span className={`text-right text-[15px] font-medium whitespace-nowrap tabular ${amount ? "" : "text-muted-foreground"}`}>{formatCHF(roundTo(amount))}</span>
      </button>
      {open && (
        <div className="space-y-3 bg-muted/40 px-4 pb-3 pt-1">
          {lines.length > 0 ? (
            <div className="divide-y divide-border rounded-lg border border-border bg-card text-sm">
              {lines.map((l, i) => (
                <div key={i} className="flex justify-between gap-3 px-3 py-2">
                  <div className="min-w-0"><div>{l.label}</div><div className="text-xs text-muted-foreground">{l.detail}</div></div>
                  <span className="shrink-0 tabular">{formatCHF(l.amount)}</span>
                </div>
              ))}
            </div>
          ) : <p className="text-sm text-muted-foreground">Keine Positionen aus der Begehung.</p>}
          <div className="flex items-center gap-2">
            <Input aria-label="Bezeichnung" className="h-10 flex-1 bg-card text-[15px]" value={d} onChange={(e) => setD(e.target.value)} onBlur={save} />
            <Input aria-label="Betrag CHF" className="h-10 w-28 bg-card text-right text-[15px] tabular" type="number" inputMode="decimal" value={a} onChange={(e) => setA(e.target.value)} onBlur={save} />
            <button aria-label="Entfernen" onClick={async () => { if (!confirm("Position entfernen?")) return; const { error } = await supabase.from("cost_estimate_items").delete().eq("id", item.id); if (error) return void toast.error(SAVE_FAILED); onChange(); }} className="flex h-10 w-10 items-center justify-center rounded-lg text-destructive active:bg-destructive/10"><Trash2 className="h-4 w-4" /></button>
          </div>
        </div>
      )}
    </div>
  );
}
