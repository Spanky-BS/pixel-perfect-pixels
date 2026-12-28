import { useState, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Camera, Check, FileText, Mic, Plus, Sparkles, Tag, Trash2, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/CustomerForm";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { DocumentList, NotesList, PhotoGallery } from "@/components/job/CaptureSection";
import { VoiceRecorder } from "@/components/job/VoiceRecorder";
import { useImageSourceChooser } from "@/components/ImageSourceChooser";
import { useMaterials } from "@/components/job/MaterialList";
import { ProductSearch } from "@/components/job/ProductSearch";
import { useLabour } from "@/components/job/LabourList";
import { extractProjectExecution } from "@/lib/ai.functions";
import { MATERIAL_CHANGE_CONFLICT, customerInvoicesQuery, quotationsQuery, saveMaterialChange, settingsQuery } from "@/lib/queries";
import { confirmedOffer, confirmedPositions } from "@/lib/offer-snapshot";
import { agreedMaterialChange, billedOfferQuantity, materialChange, materialChangeState, storedMaterialChange, type MaterialChangeDecision, type MaterialChangeEntry } from "@/lib/material-change";
import {
  EXECUTION_SOURCE,
  isOfferMaterial,
  defaultTechnician,
  formatDate,
  type Labour,
  type Material,
} from "@/lib/app";
import { extraLabour, hasOfferConfirmation, linkedProduct, quotedLabour } from "@/lib/project-quote";
import { unitSalesPrice } from "@/lib/products";
import { hoursError, isBillablePrice, quantityError, settingsHourlyRate } from "@/lib/money";
import { SupplierSearch } from "@/components/job/SupplierSearch";
import { addCatalogHitAsExtraMaterial } from "@/lib/suppliers/add-to-offer";
import { VoiceTimeReview } from "@/components/job/VoiceTimeReview";
import { useDictation } from "@/components/job/useDictation";
import { useSaveOperation } from "@/components/job/useSaveOperation";
import { ALREADY_SAVED, SAVE_FAILED, saveExecutionEntries, type ExecutionSave } from "@/lib/batch-save";

export function useTimeEntries(jobId: string) {
  return useQuery({
    queryKey: ["labour_time_entries", jobId],
    queryFn: async () => {
      const { data, error } = await supabase.from("labour_time_entries").select("*").eq("job_id", jobId).order("worked_on").order("created_at");
      if (error) throw error;
      return data;
    },
  });
}

export function AusfuehrungWorkspace({
  jobId,
  materialChanges,
  active = true,
  onAddPhoto,
  onEditMaterial,
  onPhotoFiles,
}: {
  jobId: string;
  materialChanges?: unknown;
  active?: boolean;
  onAddPhoto: () => void;
  onEditMaterial: (d: Partial<Material> & { job_id: string }) => void;
  onPhotoFiles: (files: FileList | File[] | null) => Promise<void> | void;
}) {
  const qc = useQueryClient();
  const settings = useQuery(settingsQuery());
  const labour = useLabour(jobId);
  const materials = useMaterials(jobId);
  const times = useTimeEntries(jobId);
  const quotations = useQuery(quotationsQuery(jobId));
  const invoices = useQuery(customerInvoicesQuery(jobId));
  const offerConfirmed = hasOfferConfirmation(quotations.data);
  const invoiced = !invoices.data || invoices.data.some((i) => i.kind === "schluss" && i.status !== "storniert");
  const shownQty = (m: Material) => (isOfferMaterial(m) ? billedOfferQuantity(m, materialChanges) : m.actual_quantity ?? m.quantity);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const basis = confirmedOffer(quotations.data)?.snapshot;
  const confirmedRows = basis ? confirmedPositions(basis, jobId, labour.data ?? [], materials.data ?? []) : null;
  const quoted = confirmedRows?.offerLabour ?? quotedLabour(labour.data);
  const extra = extraLabour(labour.data);
  const entries = times.data ?? [];
  const technician = defaultTechnician(settings.data);
  const [timeFor, setTimeFor] = useState<"day" | "extra" | null>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceReview, setVoiceReview] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [actualQty, setActualQty] = useState<Record<string, string>>({});
  const [productFor, setProductFor] = useState<Material | null>(null);
  const stateOf = (m: Material) => materialChangeState(m, materialChanges);
  const savingQty = useRef(new Set<string>());

  async function removeExtraLabour(id: string) {
    if (!confirm("Zusatzarbeit inkl. gebuchter Stunden entfernen?")) return;
    // Booked hours go with the labour item (ON DELETE CASCADE) in the same statement.
    const { error } = await supabase.from("labour_items").delete().eq("id", id).eq("job_id", jobId);
    if (error) return toast.error(SAVE_FAILED);
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["labour", jobId] }),
      qc.invalidateQueries({ queryKey: ["labour_time_entries", jobId] }),
    ]);
  }
  function entriesFor(id: string) {
    return entries.filter((e) => e.labour_item_id === id);
  }
  function istHours(id: string) {
    return entriesFor(id).reduce((s, e) => s + Number(e.hours), 0);
  }

  function dropDraft(id: string) {
    setActualQty(({ [id]: _dropped, ...rest }) => rest);
  }

  async function saveActualQty(m: Material) {
    const raw = actualQty[m.id] ?? String(shownQty(m));
    const qtyErr = quantityError(raw);
    if (qtyErr) {
      dropDraft(m.id);
      return toast.error(qtyErr);
    }
    const n = Number(String(raw).replace(",", "."));
    if (isOfferMaterial(m)) return saveAgreedQty(m, n);
    const { error } = await supabase.from("material_requirements").update({ actual_quantity: n }).eq("id", m.id);
    if (error) {
      dropDraft(m.id);
      return toast.error(error.message);
    }
    await qc.invalidateQueries({ queryKey: ["materials", jobId] });
    dropDraft(m.id);
    toast.success("Menge gespeichert");
  }

  async function storeChange(m: Material, entry: MaterialChangeEntry | null) {
    const rows = await saveMaterialChange(jobId, m.id, entry, { entry: storedMaterialChange(materialChanges, m.id), actual: m.actual_quantity ?? null });
    qc.setQueryData(["job", jobId], (old: object | null | undefined) => (old ? { ...old, offer_text_rows: rows } : old));
    await qc.invalidateQueries({ queryKey: ["job", jobId] });
  }

  async function saveAgreedQty(m: Material, n: number) {
    if (savingQty.current.has(m.id)) return;
    const offered = Number(m.quantity);
    if (!confirm(n === offered
      ? `«${m.description}» wieder mit der offerierten Menge ${offered} ${m.unit} verrechnen?`
      : `Vereinbarte Änderung für «${m.description}» speichern?\nVerrechnet werden ${n} ${m.unit} statt offeriert ${offered} ${m.unit}.`)) {
      dropDraft(m.id);
      return;
    }
    savingQty.current.add(m.id);
    try {
      await storeChange(m, agreedMaterialChange(m, n));
      dropDraft(m.id);
      toast.success("Vereinbarte Mengenänderung gespeichert");
    } catch (e) {
      const message = e instanceof Error ? e.message : SAVE_FAILED;
      await Promise.all([qc.invalidateQueries({ queryKey: ["materials", jobId] }), qc.invalidateQueries({ queryKey: ["job", jobId] })]);
      // The draft stays for another attempt unless someone else changed this position.
      if (message === MATERIAL_CHANGE_CONFLICT) dropDraft(m.id);
      toast.error(message);
    } finally {
      savingQty.current.delete(m.id);
    }
  }

  const quotedHours = quoted.reduce((s, l) => s + Number(l.hours), 0);
  const workedHours = entries.reduce((s, e) => s + Number(e.hours), 0);
  const diff = workedHours - quotedHours;
  const offerMaterials: Material[] = confirmedRows ? (materials.data ? confirmedRows.offerMaterials : []) : (materials.data ?? []).filter(isOfferMaterial);
  const changedCount = offerMaterials.filter((m) => stateOf(m) === "agreed").length;
  const unreviewed = offerMaterials.filter((m) => stateOf(m) === "unreviewed");

  async function review(m: Material, decision: MaterialChangeDecision) {
    const actual = Number(m.actual_quantity);
    const qtyErr = quantityError(actual);
    if (decision === "agreed" && qtyErr) return toast.error(qtyErr);
    if (savingQty.current.has(m.id)) return;
    savingQty.current.add(m.id);
    setReviewing(m.id);
    try {
      await storeChange(m, materialChange(m.id, decision, actual, decision === "agreed" ? actual : undefined));
      toast.success(decision === "agreed" ? "Als vereinbarte Änderung übernommen" : "Offertmenge bleibt massgebend");
    } catch (e) {
      await Promise.all([qc.invalidateQueries({ queryKey: ["materials", jobId] }), qc.invalidateQueries({ queryKey: ["job", jobId] })]);
      toast.error(e instanceof Error ? e.message : SAVE_FAILED);
    } finally {
      savingQty.current.delete(m.id);
      setReviewing(null);
    }
  }
  const extraMaterials = (materials.data ?? []).filter((m) => m.source === EXECUTION_SOURCE);
  const extraIds = new Set(extra.map((l) => l.id));
  const fmtH = (n: number) => `${n.toLocaleString("de-CH", { maximumFractionDigits: 2 })} h`;

  async function removeEntry(id: string) {
    const { error } = await supabase.from("labour_time_entries").delete().eq("id", id);
    if (error) return toast.error(SAVE_FAILED);
    qc.invalidateQueries({ queryKey: ["labour_time_entries", jobId] });
  }

  async function removeMaterial(id: string) {
    if (!confirm("Zusatzmaterial entfernen?")) return;
    const { error } = await supabase.from("material_requirements").delete().eq("id", id);
    if (error) return toast.error(SAVE_FAILED);
    qc.invalidateQueries({ queryKey: ["materials", jobId] });
  }

  const missingPrice = (m: Material) => {
    const p = linkedProduct(m as Parameters<typeof linkedProduct>[0]);
    const vk = p ? unitSalesPrice(p, Number(settings.data?.default_material_markup ?? 0)) : null;
    return vk == null || !isBillablePrice(vk);
  };
  const qtyEditor = (m: Material) => (
    <div className="flex items-center gap-2">
      <Input
        aria-label={`${isOfferMaterial(m) ? "Verrechnete Menge" : "Menge"} ${m.description}`}
        className="h-11 w-20 text-right text-base tabular"
        type="number"
        inputMode="decimal"
        value={actualQty[m.id] ?? String(shownQty(m))}
        onChange={(e) => setActualQty((s) => ({ ...s, [m.id]: e.target.value }))}
        onBlur={() => {
          const draft = actualQty[m.id];
          if (draft == null) return;
          if (draft.trim() !== "" && Number(draft.replace(",", ".")) === Number(shownQty(m))) dropDraft(m.id);
          else void saveActualQty(m);
        }}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      />
      <span className="w-8 text-sm text-muted-foreground">{m.unit}</span>
    </div>
  );

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Ausführung</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">Erfasste Arbeitszeit dient der internen Kontrolle. Abgerechnet wird gemäss bestätigter Offerte, zuzüglich vereinbarter Änderungen und Zusatzleistungen.</p>
      </div>

      <section className="grid grid-cols-3 gap-2 rounded-xl border bg-card p-3 text-center">
        <div><p className="text-xs text-muted-foreground">Offeriert</p><p className="text-lg font-semibold tabular">{fmtH(quotedHours)}</p></div>
        <div><p className="text-xs text-muted-foreground">Gearbeitet</p><p className="text-lg font-semibold tabular">{fmtH(workedHours)}</p></div>
        <div>
          <p className="text-xs text-muted-foreground">Differenz</p>
          <p className={`text-lg font-semibold tabular ${diff > 0 ? "text-destructive" : "text-primary"}`}>{diff > 0 ? "+" : ""}{fmtH(diff)}</p>
        </div>
      </section>

      <section className="space-y-2">
        <Button className="h-14 w-full gap-2 text-base font-semibold" onClick={() => setTimeFor("day")}>
          <Plus className="h-5 w-5" /> Arbeitszeit erfassen
        </Button>
        <Button variant="outline" className="h-12 w-full gap-2 text-base" onClick={() => setVoiceOpen(true)}>
          <Mic className="h-5 w-5" /> Per Sprache erfassen
        </Button>
        {!entries.length && <p className="text-sm text-muted-foreground">Noch keine Einsätze erfasst.</p>}
        {entries.length > 0 && (
          <ul className="divide-y rounded-xl border bg-card">
            {[...entries].reverse().map((e) => (
              <li key={e.id} className="flex items-start gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    {e.worked_on ? formatDate(e.worked_on) : "Ohne Datum"} · {e.technician || technician} · <span className="tabular">{fmtH(Number(e.hours))}</span>
                    {e.labour_item_id && extraIds.has(e.labour_item_id) && <span className="ml-2 rounded bg-accent px-1.5 py-0.5 text-[11px] font-semibold text-primary">Nachverrechnen</span>}
                  </p>
                  {(e.labour_item_id && extraIds.has(e.labour_item_id)) && <p className="text-sm">{extra.find((l) => l.id === e.labour_item_id)?.description}</p>}
                  {e.notes?.trim() && <p className="text-sm text-muted-foreground">{e.notes}</p>}
                </div>
                <button type="button" aria-label="Eintrag löschen" className="flex h-10 w-10 shrink-0 items-center justify-center text-destructive" onClick={() => void removeEntry(e.id)}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3 rounded-xl border bg-card p-3">
        <div>
          <h3 className="text-base font-semibold">Nachverrechnen</h3>
          <p className="text-sm text-muted-foreground">Nur mit dem Kunden vereinbarte Zusatzarbeit und Zusatzmaterial – kommt zusätzlich zur Offerte auf die Schlussrechnung.</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" className="h-12" onClick={() => setTimeFor("extra")}><Plus className="h-4 w-4" /> Zusatzarbeit</Button>
          <Button variant="outline" className="h-12" onClick={() => setSearchOpen(true)}><Plus className="h-4 w-4" /> Zusatzmaterial</Button>
        </div>
        {extra.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {extra.map((l) => (
              <li key={l.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <span className="min-w-0 flex-1 font-medium">{l.description || "–"}</span>
                <span className="tabular">{fmtH(istHours(l.id))}</span>
                <button type="button" aria-label="Zusatzarbeit entfernen" className="flex h-10 w-8 items-center justify-center text-destructive" onClick={() => void removeExtraLabour(l.id)}><Trash2 className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
        )}
        {extraMaterials.length > 0 && (
          <ul className="divide-y rounded-lg border">
            {extraMaterials.map((m) => (
              <li key={m.id} className="flex items-center gap-2 px-3 py-2">
                <span className="min-w-0 flex-1 text-sm font-medium">
                  {m.description || "–"}
                  {missingPrice(m) && (
                    <button type="button" onClick={() => setProductFor(m)} className="mt-1 flex h-8 items-center gap-1 rounded-full border border-warning/60 bg-warning/10 px-3 text-xs font-medium">
                      <Tag className="h-3.5 w-3.5" /> Preis fehlt – ergänzen
                    </button>
                  )}
                </span>
                {qtyEditor(m)}
                <button type="button" aria-label="Entfernen" className="flex h-10 w-8 items-center justify-center text-destructive" onClick={() => void removeMaterial(m.id)}><Trash2 className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {unreviewed.length > 0 && active && !invoiced && (
        <section className="space-y-2 rounded-xl border border-warning/50 bg-warning/10 p-3 text-sm">
          <h3 className="font-semibold">Materialmengen prüfen</h3>
          <p>Diese Mengen wurden früher als Ist-Mengen erfasst. Bis zur Prüfung gilt die Offertmenge.</p>
          <ul className="divide-y rounded-lg border bg-card">
            {unreviewed.map((m) => (
              <li key={m.id} className="space-y-2 px-3 py-2.5">
                <p className="font-medium">{m.description || "–"}<span className="block text-xs font-normal text-muted-foreground">Offerte {Number(m.quantity)} {m.unit} · erfasst {Number(m.actual_quantity)} {m.unit}</span></p>
                <div className="grid grid-cols-2 gap-2">
                  <Button variant="outline" className="h-10" disabled={reviewing != null} onClick={() => void review(m, "internal")}>Nur intern</Button>
                  <Button variant="outline" className="h-10" disabled={reviewing != null} onClick={() => void review(m, "agreed")}>Vereinbart</Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {offerMaterials.length > 0 && (
        <details className="rounded-xl border bg-card">
          <summary className="flex h-12 cursor-pointer items-center justify-between px-3 text-sm font-semibold">
            <span>Material aus Offerte ({offerMaterials.length})</span>
            <span className="text-xs font-normal text-muted-foreground">{changedCount ? `${changedCount} vereinbarte Änderung${changedCount === 1 ? "" : "en"}` : "wie offeriert"}</span>
          </summary>
          <p className="border-t px-3 py-2 text-xs text-muted-foreground">
            {offerConfirmed
              ? "Verrechnet wird die offerierte Menge. Nur ändern, wenn mit dem Kunden eine Mehr- oder Mindermenge vereinbart ist. Ist-Material wird intern über Lieferantenrechnungen erfasst."
              : "Vereinbarte Mengenänderungen sind erst nach Bestätigung der Offerte möglich."}
          </p>
          <ul className="divide-y border-t">
            {offerMaterials.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span className="min-w-0 flex-1 text-sm">{m.description || "–"}<span className="block text-xs text-muted-foreground">Offerte {Number(m.quantity)} {m.unit}{stateOf(m) === "agreed" ? ` · vereinbart ${Number(shownQty(m))} ${m.unit}` : stateOf(m) === "internal" ? ` · intern ${Number(m.actual_quantity)} ${m.unit}` : stateOf(m) === "unreviewed" ? ` · erfasst ${Number(m.actual_quantity)} ${m.unit}` : ""}</span></span>
                {offerConfirmed && stateOf(m) !== "unreviewed" && (!confirmedRows || materials.data?.some((x) => x.id === m.id)) && qtyEditor(m)}
                {active && invoiced && stateOf(m) === "unreviewed" && (
                  <div className="grid w-full grid-cols-2 gap-2">
                    <Button variant="outline" className="h-10" disabled={reviewing != null} onClick={() => void review(m, "internal")}>Nur intern</Button>
                    <Button variant="outline" className="h-10" disabled={reviewing != null} onClick={() => void review(m, "agreed")}>Vereinbart</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      <section className="space-y-3">
        <button type="button" className="flex h-12 w-full items-center justify-center gap-2 rounded-lg border bg-card text-sm font-medium" onClick={onAddPhoto}>
          <Camera className="h-4 w-4" /> Foto
        </button>
        <PhotoGallery jobId={jobId} variant="service" title="Fotos & Dokumentation" />
        <NotesList jobId={jobId} hideEmpty />
        <DocumentList jobId={jobId} hideEmpty />
      </section>

      {productFor && (
        <ProductSearch open materialId={productFor.id} jobId={jobId} hint={productFor.description} position={{ ...productFor, quantity: productFor.actual_quantity ?? productFor.quantity }} onClose={() => setProductFor(null)} />
      )}

      <SupplierSearch
        open={searchOpen}
        title="Zusatzmaterial"
        onClose={() => setSearchOpen(false)}
        footer={
          <button type="button" onClick={() => { setSearchOpen(false); onEditMaterial({ job_id: jobId, quantity: 0, actual_quantity: 1, unit: "Stk", status: "Offen", source: EXECUTION_SOURCE }); }} className="h-11 w-full rounded-xl border border-dashed border-border text-sm font-medium text-primary">Manuell erfassen (ohne Katalog)</button>
        }
        onPick={async (hit) => {
          try {
            await addCatalogHitAsExtraMaterial(jobId, hit, 1);
            toast.success("Zusatzmaterial erfasst – Menge anpassen falls nötig");
            qc.invalidateQueries({ queryKey: ["materials", jobId] });
            setSearchOpen(false);
          } catch (e) {
            toast.error(e instanceof Error ? e.message : "Übernehmen fehlgeschlagen");
          }
        }}
      />

      <Sheet open={voiceOpen} onOpenChange={setVoiceOpen}>
        <SheetContent side="bottom" className="rounded-t-2xl">
          <SheetHeader><SheetTitle>Arbeitszeit per Sprache</SheetTitle></SheetHeader>
          <div className="p-4 pt-0">
            <p className="mb-2 text-sm text-muted-foreground">Z. B. «eineinhalb Stunden, Vorwand montiert» oder «Demontage drei Stunden, Montage 45 Minuten»</p>
            {voiceOpen && (
              <VoiceRecorder
                onCancel={() => setVoiceOpen(false)}
                onSave={async (_audio, transcript) => {
                  setVoiceOpen(false);
                  setVoiceReview(transcript);
                }}
              />
            )}
          </div>
        </SheetContent>
      </Sheet>

      <Sheet open={voiceReview != null} onOpenChange={(open) => !open && setVoiceReview(null)}>
        <SheetContent side="bottom" className="max-h-[92vh] overflow-y-auto rounded-t-2xl">
          <SheetHeader><SheetTitle>Erkannte Arbeitszeit prüfen</SheetTitle></SheetHeader>
          <div className="p-4 pt-0">
            {voiceReview != null && (
              <VoiceTimeReview
                transcript={voiceReview}
                technician={technician}
                onCancel={() => setVoiceReview(null)}
                onConfirm={async (rows, meta) => {
                  const entries = rows.map((row) => {
                    const hoursErr = hoursError(row.hours, { requirePositive: true });
                    if (hoursErr) throw new Error(hoursErr);
                    return {
                      labour_item_id: null,
                      hours: row.hours,
                      notes: row.activity || null,
                      technician: meta.technician,
                      worked_on: meta.date || null,
                    };
                  });
                  const replayed = await saveExecutionEntries(jobId, meta.operationId, { entries });
                  qc.invalidateQueries({ queryKey: ["labour_time_entries", jobId] });
                  toast.success(replayed ? ALREADY_SAVED : rows.length === 1 ? "Arbeitszeit erfasst" : `${rows.length} Arbeitszeiten erfasst`);
                  setVoiceReview(null);
                }}
              />
            )}
          </div>
        </SheetContent>
      </Sheet>

      {timeFor && (
        <TimeEntrySheet
          jobId={jobId}
          extra={timeFor === "extra"}
          technician={technician}
          onClose={() => setTimeFor(null)}
        />
      )}
    </div>
  );
}

function TimeEntrySheet({
  jobId,
  extra,
  technician,
  onClose,
}: {
  jobId: string;
  extra: boolean;
  technician: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const settings = useQuery(settingsQuery());
  const [description, setDescription] = useState("");
  const [hours, setHours] = useState(extra ? "1" : "8");
  const [note, setNote] = useState("");
  const dictation = useDictation((t) => setNote((n) => (n ? n + " " : "") + t));
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [tech, setTech] = useState(technician);
  const operation = useSaveOperation();

  async function save() {
    const hoursErr = hoursError(hours.replace(",", "."), { requirePositive: true });
    if (hoursErr) return toast.error(hoursErr);
    const h = Number(hours.replace(",", "."));
    let extraItem: ExecutionSave["entries"][number]["extra"] = null;
    if (extra) {
      if (!description.trim()) return toast.error("Beschreibung angeben");
      const defaultRate = settingsHourlyRate(settings.data);
      if (defaultRate == null) return toast.error("Standard-Stundensatz in den Einstellungen prüfen");
      extraItem = { description: description.trim(), hourly_rate: defaultRate, notes: note.trim() || null, sort_order: Date.now() % 1e9 };
    }
    await operation.run(async (operationId) => {
      try {
        const replayed = await saveExecutionEntries(jobId, operationId, {
          entries: [{
            labour_item_id: null,
            extra: extraItem,
            hours: h,
            notes: note.trim() || null,
            technician: tech.trim() || technician,
            worked_on: date || null,
          }],
        });
        qc.invalidateQueries({ queryKey: ["labour", jobId] });
        qc.invalidateQueries({ queryKey: ["labour_time_entries", jobId] });
        toast.success(replayed ? ALREADY_SAVED : extra ? "Zusatzarbeit erfasst" : "Arbeitszeit erfasst");
        onClose();
      } catch (e) {
        toast.error(e instanceof Error ? e.message : SAVE_FAILED);
      }
    });
  }

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="rounded-t-2xl">
        <SheetHeader><SheetTitle>{extra ? "Zusatzarbeit nachverrechnen" : "Arbeitszeit erfassen"}</SheetTitle></SheetHeader>
        <div className="space-y-3 p-4 pt-0">
          <p className="text-sm text-muted-foreground">{extra ? "Wird zusätzlich zur bestätigten Offerte verrechnet." : "Interne Kontrolle – der Offertbetrag bleibt unverändert."}</p>
          {extra && <Field label="Was wurde zusätzlich gemacht?"><Input className="h-12 text-base" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="z.B. Zusatzanschluss im Keller auf Kundenwunsch" /></Field>}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Stunden"><Input className="h-12 text-base" type="number" inputMode="decimal" step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} /></Field>
            <Field label="Datum"><Input className="h-12 text-base" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          </div>
          <Field label="Techniker"><Input className="h-12 text-base" value={tech} onChange={(e) => setTech(e.target.value)} /></Field>
          <Field label={extra ? "Notiz (optional)" : "Kurzer Rapport (optional)"}>
            {dictation.supported && (
              <button type="button" onClick={dictation.toggle} className={`mb-2 flex h-10 items-center gap-2 rounded-lg border px-3 text-sm font-medium ${dictation.active ? "border-destructive text-destructive" : "text-primary"}`}>
                <Mic className="h-4 w-4" /> {dictation.active ? "Diktat stoppen" : "Diktieren"}
              </button>
            )}
            <Textarea className="min-h-20 text-base" value={note} onChange={(e) => setNote(e.target.value)} placeholder={extra ? "" : "z.B. Altes Bad demontiert, Vorwand gestellt"} />
          </Field>
          <Button className="h-12 w-full font-semibold" disabled={operation.saving} onClick={() => void save()}>Speichern</Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function ProjectExecutionCapture({
  jobId,
  onPhotoFiles,
}: {
  jobId: string;
  onPhotoFiles: (files: FileList | File[] | null) => Promise<void> | void;
}) {
  const qc = useQueryClient();
  const run = useServerFn(extractProjectExecution);
  const settings = useQuery(settingsQuery());
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"sprache" | "foto" | "text" | null>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [labour, setLabour] = useState<Array<{ keep: boolean; labourItemId: string | null; description: string; hours: number | null; note: string; extra: boolean }>>([]);
  const [material, setMaterial] = useState<Array<{ keep: boolean; materialId: string | null; description: string; quantity: number; unit: string }>>([]);
  const hasProposal = labour.length + material.length > 0;

  const analysing = useRef(false);
  const operation = useSaveOperation();
  async function analyze(opts?: { extraText?: string; usePhotos?: boolean }) {
    if (analysing.current || operation.isRunning()) return;
    analysing.current = true;
    const extraText = opts?.extraText ?? prompt;
    setBusy(true);
    try {
      const r = await run({ data: { jobId, extraText: extraText || undefined, usePhotos: opts?.usePhotos } });
      if (r.warnings?.length) toast.warning(r.warnings.join(" "), { duration: 8000 });
      if (!r.labour.length && !r.material.length) {
        toast.message("Nichts erkannt – Beschreibung ergänzen");
        return;
      }
      operation.reset();
      // Anything that changes the invoice has to be chosen deliberately.
      setLabour(r.labour.map((x) => ({ keep: !x.extra, ...x })));
      setMaterial(r.material.map((x) => ({ keep: false, ...x })));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Auswertung fehlgeschlagen");
    } finally {
      analysing.current = false;
      setBusy(false);
    }
  }

  const images = useImageSourceChooser({
    multipleImages: true,
    onImage: async (files) => {
      if (!files?.length) return;
      setMode("foto");
      await onPhotoFiles(files);
      await analyze({ usePhotos: true, extraText: prompt });
    },
  });

  async function apply() {
    if (analysing.current) return;
    await operation.run(async (operationId) => {
      const technician = defaultTechnician(settings.data);
      const today = new Date().toISOString().slice(0, 10);
      try {
        const entries = labour.filter((r) => r.keep).map((row, i) => {
          const hoursErr = hoursError(row.hours, { requirePositive: true });
          if (hoursErr || row.hours == null) throw new Error(hoursErr ?? "Stunden angeben");
          let extraItem: ExecutionSave["entries"][number]["extra"] = null;
          if (row.extra) {
            const defaultRate = settingsHourlyRate(settings.data);
            if (defaultRate == null) throw new Error("Standard-Stundensatz in den Einstellungen prüfen");
            extraItem = { description: row.description, hourly_rate: defaultRate, notes: row.note || null, sort_order: (Date.now() % 1e9) + i };
          }
          return {
            labour_item_id: extraItem ? null : row.labourItemId,
            extra: extraItem,
            hours: row.hours,
            notes: row.note || (!extraItem && !row.labourItemId ? row.description : null),
            technician,
            worked_on: today,
          };
        });
        const materials = material.filter((r) => r.keep).map((row, i) => {
          const qtyErr = quantityError(row.quantity);
          if (qtyErr) throw new Error(qtyErr);
          return { material_id: row.materialId, description: row.description, quantity: row.quantity, unit: row.unit || "Stk", sort_order: (Date.now() % 1e9) + i };
        });
        const replayed = await saveExecutionEntries(jobId, operationId, { entries, materials });
        toast.success(replayed ? ALREADY_SAVED : "KI-Vorschläge übernommen");
        operation.reset();
        setLabour([]);
        setMaterial([]);
        setPrompt("");
        qc.invalidateQueries({ queryKey: ["labour", jobId] });
        qc.invalidateQueries({ queryKey: ["labour_time_entries", jobId] });
        qc.invalidateQueries({ queryKey: ["materials", jobId] });
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Übernehmen fehlgeschlagen");
      }
    });
  }

  const methodBtn = (id: "sprache" | "foto" | "text", icon: React.ReactNode, label: string, onClick: () => void) => (
    <button
      type="button"
      onClick={onClick}
      className={`flex h-20 flex-col items-center justify-center gap-1.5 rounded-lg border text-sm font-medium ${mode === id ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background"}`}
    >
      {icon}{label}
    </button>
  );

  return (
    <div className="space-y-3">
      <section className="space-y-4 rounded-xl border border-border/80 bg-card p-4">
        <div>
          <h3 className="text-lg font-semibold">Mit KI erfassen</h3>
          <p className="mt-1 text-sm text-muted-foreground">Einmal beschreiben – die KI ordnet IST-Stunden den Offertpositionen zu. Du prüfst und übernimmst.</p>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {methodBtn("sprache", <Mic className="h-6 w-6" />, "Sprache", () => { setMode("sprache"); setVoiceOpen(true); })}
          {methodBtn("foto", <Camera className="h-6 w-6" />, "Foto", () => { setMode("foto"); images.openChooser(); })}
          {methodBtn("text", <FileText className="h-6 w-6" />, "Text", () => setMode("text"))}
        </div>
        {images.chooser}
        {mode === "text" && (
          <div className="space-y-2">
            <Textarea className="min-h-24 text-base" value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="z.B. Demontage drei Stunden, Warmwasserleitung zweieinhalb Stunden, zusätzlich zwei Pressfittings…" />
            <Button className="h-12 w-full font-semibold" disabled={busy || !prompt.trim()} onClick={() => void analyze()}>
              <Sparkles className="h-4 w-4" /> {busy ? "Wird ausgewertet…" : "Auswerten"}
            </Button>
          </div>
        )}
        {mode === "sprache" && prompt && !voiceOpen && (
          <div className="space-y-2">
            <Field label="Transkript"><Textarea className="min-h-20 text-base" value={prompt} onChange={(e) => setPrompt(e.target.value)} /></Field>
            <Button className="h-12 w-full font-semibold" disabled={busy || !prompt.trim()} onClick={() => void analyze()}>
              <Sparkles className="h-4 w-4" /> {busy ? "Wird ausgewertet…" : "Auswerten"}
            </Button>
          </div>
        )}
        {mode === "foto" && busy && <p className="text-sm text-muted-foreground">Foto wird ausgewertet…</p>}
      </section>

      {hasProposal && (
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <h3 className="text-sm font-semibold">KI-Vorschläge</h3>
          <p className="text-sm font-medium text-primary">Entwurf – noch nicht gespeichert. Offerte-Stunden bleiben unverändert. Verrechenbare Änderungen nur anwählen, wenn sie vereinbart sind.</p>
          {labour.map((row, i) => (
            <label key={`l${i}`} className="flex items-start gap-3 rounded-lg border p-3 text-sm">
              <input type="checkbox" className="mt-1 h-5 w-5" checked={row.keep} onChange={(e) => setLabour(labour.map((r, j) => j === i ? { ...r, keep: e.target.checked } : r))} />
              <div className="min-w-0 flex-1 space-y-2">
                <p className="font-medium">{row.extra ? "Zusatzarbeit (wird verrechnet): " : ""}{row.description}</p>
                <Field label="IST-Stunden"><Input className="h-11 text-base" inputMode="decimal" value={row.hours ?? ""} placeholder="Stunden ergänzen" onChange={(e) => setLabour(labour.map((r, j) => j === i ? { ...r, hours: e.target.value.trim() === "" ? null : Number(e.target.value.replace(",", ".")) } : r))} /></Field>
                {row.hours == null && <p className="text-xs text-muted-foreground">Keine Stunden erkannt. Bitte vor dem Übernehmen ergänzen.</p>}
                <Field label="Notiz"><Input className="h-11 text-base" value={row.note} onChange={(e) => setLabour(labour.map((r, j) => j === i ? { ...r, note: e.target.value } : r))} /></Field>
              </div>
            </label>
          ))}
          {material.map((row, i) => (
            <label key={`m${i}`} className="flex items-start gap-3 rounded-lg border p-3 text-sm">
              <input type="checkbox" className="mt-1 h-5 w-5" checked={row.keep} onChange={(e) => setMaterial(material.map((r, j) => j === i ? { ...r, keep: e.target.checked } : r))} />
              <div className="min-w-0 flex-1 space-y-2">
                <p className="font-medium">{row.materialId ? "Vereinbarte Mengenänderung" : "Zusatzmaterial"}: {row.description}</p>
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Menge"><Input className="h-11 text-base" type="number" inputMode="decimal" value={row.quantity} onChange={(e) => setMaterial(material.map((r, j) => j === i ? { ...r, quantity: Number(e.target.value) } : r))} /></Field>
                  <Field label="Einheit"><Input className="h-11 text-base" value={row.unit} readOnly={!!row.materialId} onChange={(e) => setMaterial(material.map((r, j) => j === i ? { ...r, unit: e.target.value } : r))} /></Field>
                </div>
              </div>
            </label>
          ))}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" className="h-12" disabled={operation.saving} onClick={() => { operation.reset(); setLabour([]); setMaterial([]); }}><X className="h-4 w-4" /> Verwerfen</Button>
            <Button className="h-12 font-semibold" disabled={operation.saving || busy} onClick={() => void apply()}><Check className="h-4 w-4" /> Übernehmen</Button>
          </div>
        </section>
      )}

      <Sheet open={voiceOpen} onOpenChange={setVoiceOpen}>
        <SheetContent side="bottom" className="rounded-t-2xl">
          <SheetHeader><SheetTitle>Sprache für KI</SheetTitle></SheetHeader>
          <div className="p-4 pt-0">
            {voiceOpen && (
              <VoiceRecorder
                onSave={async (_audio, transcript) => {
                  setPrompt(transcript);
                  setVoiceOpen(false);
                  setMode("sprache");
                }}
                onCancel={() => setVoiceOpen(false)}
              />
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
