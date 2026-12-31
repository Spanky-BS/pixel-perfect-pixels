import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Download, Mail, XCircle } from "lucide-react";
import { elementToPdf, downloadFile } from "@/lib/pdf";
import { PdfPreview } from "@/components/job/PdfPreview";
import { greeting, sendPdfByMail, signature } from "@/lib/mail";
import { signatureOf } from "@/lib/company";
import { DocumentHeader } from "@/components/job/DocumentHeader";
import { SERVICE_REPORT_CSS } from "@/lib/service-report";
import { supabase } from "@/integrations/supabase/client";
import { useLabour } from "@/components/job/LabourList";
import { useMaterials } from "@/components/job/MaterialList";
import { ProductSearch } from "@/components/job/ProductSearch";
import { Row } from "@/components/job/Kalkulation";
import { customerInvoicesQuery, invalidateJobDocuments, quotationsQuery, rememberOfferBillingText, settingsQuery } from "@/lib/queries";
import {
  STANDARD_WORK_POSITIONS,
  formatCHF,
  formatDate,
  isOfferLocked,
  isOfferMaterial,
  type Customer,
  type Job,
  type Labour,
  type Material,
} from "@/lib/app";
import { computeQuote, hasOfferConfirmation, offerReleaseBlockReason, quotedLabour } from "@/lib/project-quote";
import { isActiveJob } from "@/lib/lifecycle";
import { round5 } from "@/lib/customer-invoice";
import { documentRateBlockReason, isBillableQuantity, settingsHourlyRate } from "@/lib/money";
import { ExclusionsSection, OfferRubrics } from "@/components/job/OfferRubrics";
import { OFFER_BILLING_TEXT, hasOfferBillingMark, offerBillingText, offerRows } from "@/lib/offer-editor";
import { buildOfferSnapshot, canonical, confirmedOffer, legacyConfirmation, offerDocumentNumber, offerNumber, offerVersions, parseOfferSnapshot, sameOfferContent, snapshotRows, type OfferSnapshot, type OfferVersion, type QuotationLike } from "@/lib/offer-snapshot";
import { OFFER_RELEASE_CONFLICT, OFFER_RELEASE_FAILED, offerInputsCurrent, releaseOffer } from "@/lib/offer-release";
import { downloadOfferPdf, mayStoreOfferOriginal, storeOfferOriginal } from "@/lib/offer-pdf";
import { setOfferSent } from "@/lib/document-send";
import { groupByRubric, rubricByCode } from "@/lib/rubrics";
import { JobHints } from "@/components/job/JobHints";
import { EstimateSuggestions } from "@/components/job/EstimateSuggestions";
import { useAnalyzeAndApply } from "@/components/job/AiAnalysis";
import type { HintSnapshot } from "@/lib/job-hints";

export { offerNumber };

const seedingJobs = new Set<string>();

type JobWithCustomer = Job & { customers?: (Pick<Customer, "id" | "company_name" | "first_name" | "last_name"> & Partial<Customer>) | null | undefined };

export function OfferteWorkspace({
  job,
  jobId,
  onEditLabour,
  onEditMaterial,
  onViewSources,
  onConfirmed,
  onDeclined,
}: {
  job: JobWithCustomer;
  jobId: string;
  onEditLabour: (d: Partial<Labour> & { job_id: string }) => void;
  onEditMaterial: (d: Partial<Material> & { job_id: string }) => void;
  onViewSources: () => void;
  onConfirmed: () => void;
  onDeclined: () => void;
}) {
  const qc = useQueryClient();
  const statusLocked = isOfferLocked(job.status);
  const ai = useAnalyzeAndApply(jobId);
  const settings = useQuery(settingsQuery());
  const labour = useLabour(jobId);
  const materials = useMaterials(jobId);
  const [productFor, setProductFor] = useState<Material | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [releasing, setReleasing] = useState(false);
  const releasingRef = useRef(false);
  const [issuedAt] = useState(() => new Date().toISOString());
  const sent = useQuery(quotationsQuery(jobId));
  const invoices = useQuery({ ...customerInvoicesQuery(jobId), enabled: statusLocked });
  const versions = offerVersions(sent.data);
  const latest = versions[0] ?? null;
  const confirmed = confirmedOffer(sent.data);
  const legacy = legacyConfirmation(sent.data);
  const noFinalInvoice = !!invoices.data && !invoices.data.some((i) => i.kind === "schluss" && i.status !== "storniert");
  // Older projects could reach a later status without a recorded confirmation. While they are
  // active and not finally invoiced, the offer can still be completed and confirmed.
  const unconfirmedLegacy = statusLocked && isActiveJob(job) && !!sent.data && !hasOfferConfirmation(sent.data) && noFinalInvoice;
  const locked = !!confirmed || (statusLocked && !unconfirmedLegacy);
  const quoted = quotedLabour(labour.data);
  const offerMaterials = (materials.data ?? []).filter(isOfferMaterial);
  const markup = Number(settings.data?.default_material_markup ?? 0);
  const rate = settingsHourlyRate(settings.data);
  const liveRows = offerRows(quoted, offerMaterials, markup, job.offer_text_rows);
  // Any stored quotation counts as issued, because cancelling rewrites its status.
  const billingText = latest?.snapshot.billing_text ?? offerBillingText({ textRows: job.offer_text_rows, issued: statusLocked || (sent.data ?? []).length > 0 });
  const billingKnown = statusLocked || hasOfferBillingMark(job.offer_text_rows) || sent.data != null;
  const positionsKnown = labour.data != null && materials.data != null;
  const ready = billingKnown && sent.data != null && (!!confirmed || (positionsKnown && settings.data !== undefined));
  const draft = buildOfferSnapshot({ job, labour: labour.data ?? [], materials: materials.data ?? [], settings: settings.data, billingText, version: (latest?.version ?? 0) + 1, issuedAt });
  // A sent offer stays as sent until the offer itself is edited; master-data changes do not touch it.
  const unchanged = !!latest && latest.status === "Versendet" && (latest.snapshot.inputs === draft.inputs || sameOfferContent(latest.snapshot, draft));
  const archived = !isActiveJob(job) && !!latest;
  const stored = confirmed ?? (locked || archived ? (versions.find((v) => v.confirmedAt) ?? latest) : unchanged ? latest : null);
  const doc = stored?.snapshot ?? draft;
  const { totals, vat_rate: vatRate, valid_days: validDays, discount_percent: offerDiscount, rubric_texts: texts, exclusions, itemized } = doc;
  const rows = stored ? snapshotRows(doc, jobId, locked ? undefined : liveRows) : liveRows;
  const expectedVersion = latest?.version ?? 0;
  const candidates = versions.filter((v) => v.status === "Versendet");
  const needsChoice = candidates.length > 1 || (candidates.length === 1 && !stored);
  const chosen = choice === "draft" && !stored ? "draft" : candidates.find((v) => v.id === choice) ?? null;

  async function release(action: "send" | "confirm" | "secure", target: OfferVersion | OfferSnapshot): Promise<QuotationLike> {
    if ("snapshot" in target) {
      return releaseOffer({ jobId, action, expectedVersion, quotationId: target.id });
    }
    if (!settings.data) throw new Error("Einstellungen konnten nicht geladen werden. Bitte erneut versuchen.");
    if (!(await offerInputsCurrent(jobId, target.inputs))) {
      await Promise.all(["job", "labour", "materials"].map((k) => qc.invalidateQueries({ queryKey: [k, jobId] })));
      throw new Error(OFFER_RELEASE_CONFLICT);
    }
    if (target.billing_text === OFFER_BILLING_TEXT && !hasOfferBillingMark(job.offer_text_rows)) await rememberOfferBillingText(jobId);
    return releaseOffer({ jobId, action, expectedVersion, snapshot: target });
  }

  async function decide(action: "confirm" | "secure", target: OfferVersion | OfferSnapshot) {
    if (releasingRef.current) return;
    releasingRef.current = true;
    setReleasing(true);
    try {
      await release(action, target);
      await invalidateJobDocuments(qc, jobId);
      if (action === "confirm") onConfirmed();
      else toast.success("Offertstand gesichert");
    } catch (e) {
      await invalidateJobDocuments(qc, jobId);
      toast.error(e instanceof Error ? e.message : "Offertstand konnte nicht gespeichert werden.");
    } finally {
      releasingRef.current = false;
      setReleasing(false);
    }
  }

  function confirmOffer() {
    if (!ready) return toast.error("Offertpositionen werden noch geladen.");
    if (needsChoice && !chosen) return toast.error("Bitte die bestätigte Offertversion auswählen.");
    const target = needsChoice ? (chosen === "draft" ? draft : chosen!) : stored ?? draft;
    const blocked = offerReleaseBlockReason(("snapshot" in target ? target.snapshot : target).totals);
    if (blocked) return toast.error(blocked);
    const label = needsChoice && "snapshot" in target ? `Version ${target.version} der Offerte` : "Offerte";
    if (confirm(unconfirmedLegacy ? `${label} vom Kunden bestätigt?` : `${label} vom Kunden bestätigt? Das Projekt wechselt in die Ausführung.`)) void decide("confirm", target);
  }

  function secureLegacy() {
    if (!ready) return toast.error("Offertpositionen werden noch geladen.");
    const blocked = offerReleaseBlockReason(draft.totals);
    if (blocked) return toast.error(blocked);
    const previous = legacy?.total != null ? ` Damals bestätigt wurden ${formatCHF(Number(legacy.total))}.` : "";
    const differs = legacy?.total != null && Math.abs(Number(legacy.total) - draft.totals.total) >= 0.01 ? " Der angezeigte Betrag weicht davon ab." : "";
    if (confirm(`Den angezeigten Stand von ${formatCHF(draft.totals.total)} als verbindliche Offerte sichern?${previous}${differs}`)) void decide("secure", { ...draft, origin: "legacy" });
  }
  const unpricedNames = rows.flatMap((r) => (r.kind === "material" && r.amount == null && isBillableQuantity(r.row.quantity) ? [r.description || "Material"] : []));

  const priced = rows.filter((r) => r.kind === "arbeit" || r.kind === "material");
  const snapshot: HintSnapshot | null = labour.data && materials.data ? {
    stage: "offerte",
    hasCustomer: !!job.customer_id,
    labour: quoted.map((l) => ({ description: l.description, hours: Number(l.hours), rate: Number(l.hourly_rate) })),
    material: rows.flatMap((r) => (r.kind === "material" ? [{ description: r.description, quantity: Number(r.row.quantity), price: r.amount }] : [])),
    rubricsWithoutText: itemized ? [] : Array.from(new Set(priced.map((r) => r.rubric))).filter((code) => !texts[code]?.trim()).map((code) => rubricByCode(code)?.title ?? code),
    otherText: rows.flatMap((r) => (r.kind === "text" || r.kind === "heading" ? [r.description] : [])),
  } : null;

  async function seedDefaults() {
    if (seedingJobs.has(jobId)) return;
    if (rate == null) return toast.error("Stundenansatz aus den Einstellungen wird noch geladen.");
    seedingJobs.add(jobId);
    try {
      const { data: existing } = await supabase.from("labour_items").select("description").eq("job_id", jobId);
      const have = new Set((existing ?? []).map((l) => l.description.trim().toLowerCase()));
      const missing = STANDARD_WORK_POSITIONS.filter((t) => !have.has(t.toLowerCase()));
      if (!missing.length) return;
      const { error } = await supabase.from("labour_items").insert(
        missing.map((title, i) => ({ job_id: jobId, description: title, hours: 0, hourly_rate: rate, notes: "", source: "manual", sort_order: i })),
      );
      if (error) return toast.error(error.message);
      qc.invalidateQueries({ queryKey: ["labour", jobId] });
    } finally {
      seedingJobs.delete(jobId);
    }
  }

  return (
    <div className="space-y-4 pb-4">
      <section className="overflow-hidden rounded-xl bg-primary text-primary-foreground" style={{ background: "var(--gradient-primary)", boxShadow: "var(--shadow-primary)" }}>
        <div className="p-5 pb-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-[0.08em] opacity-70">Offerte · inkl. MWST</span>
            <span className="text-[11px] font-medium opacity-70 tabular">{doc.number}</span>
          </div>
          <div className="mt-1 text-[34px] font-semibold leading-none tracking-tight tabular">{formatCHF(round5(totals.total))}</div>
          <div className="mt-2 text-sm opacity-80 tabular">Netto {formatCHF(totals.subtotal)} · MWST {vatRate}% {formatCHF(totals.vat)}{totals.roundingDiff !== 0 ? ` · Rundung ${formatCHF(totals.roundingDiff)}` : ""}</div>
          {totals.unpriced > 0 && <div className="mt-1 text-sm font-medium">{totals.unpriced} Materialposition{totals.unpriced === 1 ? "" : "en"} ohne Preis – Total unvollständig</div>}
        </div>
        <div className="flex items-center justify-between border-t border-primary-foreground/15 px-5 py-2.5 text-sm">
          <span className="opacity-80">{locked ? "Vom Kunden bestätigt" : `Gültig ${validDays} Tage`}</span>
          <span className="opacity-80">{stored?.sentAt ? `Versendet ${formatDate(stored.sentAt)}` : "Noch nicht versendet"}</span>
        </div>
      </section>

      {versions.length > 1 && <OfferVersionList versions={versions} />}
      {legacy && statusLocked && isActiveJob(job) && noFinalInvoice && (
        <div className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">
          <p>Für diese ältere Offerte ist kein fester Offertstand gespeichert. Angezeigt werden die aktuellen Daten{legacy.total != null ? `. Damals bestätigt wurden ${formatCHF(Number(legacy.total))}` : ""}{legacy.total != null && ready && Math.abs(Number(legacy.total) - draft.totals.total) >= 0.01 ? ". Der angezeigte Betrag weicht davon ab" : ""}.</p>
          <button type="button" disabled={releasing || !ready} onClick={secureLegacy} className="mt-2 h-10 rounded-lg border border-border bg-card px-3 text-sm font-medium disabled:opacity-60">Angezeigten Stand sichern</button>
        </div>
      )}
      {unconfirmedLegacy && (
        <p className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">Für dieses Projekt ist keine Offertbestätigung gespeichert. Bitte die Offerte prüfen und unten bestätigen.</p>
      )}
      {!locked && totals.unpriced > 0 && (
        <div className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">
          <p className="font-medium">{totals.unpriced} Materialposition{totals.unpriced === 1 ? "" : "en"} ohne Preis: {unpricedNames.map((n) => `«${n}»`).join(", ")}</p>
          <p className="mt-1">Vor dem Versand oder der Bestätigung über «Produkt» einen Preis zuordnen. Für kostenloses Material CHF 0 erfassen. Nicht enthaltene Positionen über das Menü der Position löschen.</p>
        </div>
      )}
      {!locked && totals.unresolvedRates > 0 && (
        <p className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">{totals.unresolvedRates} Arbeitsposition{totals.unresolvedRates === 1 ? "" : "en"} ohne gültigen Stundenansatz. Bitte vor dem Versand oder der Bestätigung klären.</p>
      )}
      {!locked && totals.invalidQuantities > 0 && (
        <p className="rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">{totals.invalidQuantities} Position{totals.invalidQuantities === 1 ? "" : "en"} mit negativen Stunden, Mengen oder Beträgen. Bitte vor dem Versand oder der Bestätigung korrigieren.</p>
      )}

      {!locked && <JobHints jobId={jobId} stage="offerte" snapshot={snapshot} />}
      <EstimateSuggestions jobId={jobId} mode="offer" locked={statusLocked || !!confirmed} customerRequest={job.customer_request} />
      {!locked && !labour.isLoading && !materials.isLoading && quoted.length === 0 && offerMaterials.length === 0 && (
        <button type="button" disabled={ai.busy} onClick={() => void ai.analyze()} className="h-11 w-full rounded-xl border border-border bg-card text-sm font-medium text-primary disabled:opacity-60">
          {ai.busy ? "Begehung wird ausgewertet…" : "Vorschlag aus der Begehung erstellen"}
        </button>
      )}

      {!locked && !labour.isLoading && quoted.length === 0 && (
        <button type="button" onClick={() => void seedDefaults()} className="min-h-11 w-full rounded-xl border border-border bg-card px-3 text-sm font-medium text-foreground">Standard-Arbeiten hinzufügen</button>
      )}

      <OfferRubrics
        jobId={jobId}
        rows={rows}
        texts={texts}
        locked={locked}
        rate={rate}
        onEditLabour={onEditLabour}
        onEditMaterial={onEditMaterial}
        onPickProduct={setProductFor}
      />
      {!locked && (
        <button type="button" onClick={onViewSources} className="h-11 w-full rounded-xl border border-border bg-card text-sm font-medium text-primary">Unterlagen der Begehung ansehen</button>
      )}

      <ExclusionsSection jobId={jobId} list={exclusions} locked={locked} />

      <OfferDiscountEditor
        jobId={jobId}
        value={offerDiscount}
        locked={locked}
        subtotal={totals.subtotalBeforeDiscount}
        discountTotal={totals.discountTotal}
        net={totals.subtotal}
      />

      <section className="surface flex items-center justify-between gap-3 p-4">
        <div className="min-w-0">
          <div className="text-[15px] font-semibold">Preise im PDF</div>
          <div className="text-xs text-muted-foreground">{itemized ? "Einzelpreise pro Position sichtbar" : "Kunde sieht nur das Total pro Rubrik"}</div>
        </div>
        <div className="flex shrink-0 rounded-lg border border-border p-0.5 text-sm">
          {(["rubric", "itemized"] as const).map((m) => (
            <button key={m} disabled={locked} onClick={async () => { await supabase.from("jobs").update({ offer_pricing_mode: m }).eq("id", jobId); qc.invalidateQueries({ queryKey: ["job", jobId] }); }}
              className={`h-9 rounded-md px-3 ${(m === "itemized") === itemized ? "bg-primary text-primary-foreground" : ""}`}>
              {m === "rubric" ? "Pauschal" : "Einzeln"}
            </button>
          ))}
        </div>
      </section>

      {(sent.isError || labour.isError || materials.isError) && <p className="px-1 text-xs text-destructive">Offertdaten konnten nicht geladen werden. Bitte Seite neu laden.</p>}
      {!locked && latest && !stored && (
        <p className="px-1 text-xs text-muted-foreground">Geändert seit Version {latest.version}. Beim Senden entsteht automatisch Version {latest.version + 1}.</p>
      )}
      <OffertePdfActions
        doc={doc}
        ready={ready}
        stored={stored}
        onRelease={async (shown) => {
          if (stored) {
            const { data, error } = await supabase.from("quotations").select("*").eq("id", stored.id).maybeSingle();
            if (error || !data) throw new Error(OFFER_RELEASE_FAILED);
            return data as QuotationLike;
          }
          if (locked) {
            return { id: legacy?.id ?? "legacy", job_id: jobId, status: "Bestätigt", created_at: legacy?.created_at ?? "", snapshot: shown, version: null, pdf_path: null, pdf_issued_at: null };
          }
          const row = await release("send", shown);
          await invalidateJobDocuments(qc, jobId);
          return row;
        }}
        onStored={() => invalidateJobDocuments(qc, jobId)}
      />
      <OfferSendActions
        sentAt={stored?.sentAt ?? null}
        disabled={!ready || releasing}
        onMark={async () => {
          if (!ready) {
            toast.error("Offertpositionen werden noch geladen.");
            return;
          }
          const blocked = offerReleaseBlockReason((stored?.snapshot ?? draft).totals);
          if (blocked) {
            toast.error(blocked);
            return;
          }
          if (releasingRef.current) return;
          releasingRef.current = true;
          setReleasing(true);
          try {
            let id = stored?.id;
            if (!id) {
              const row = await release("send", draft);
              id = row.id;
            }
            if (!id) throw new Error("Offertstand konnte nicht gespeichert werden. Bitte erneut versuchen.");
            await setOfferSent(id, true);
            await invalidateJobDocuments(qc, jobId);
            toast.success("Offerte als versendet markiert");
          } catch (e) {
            await invalidateJobDocuments(qc, jobId);
            toast.error(e instanceof Error ? e.message : "Versandstatus konnte nicht gespeichert werden.");
          } finally {
            releasingRef.current = false;
            setReleasing(false);
          }
        }}
        onUnmark={async () => {
          if (!stored?.id) return;
          if (releasingRef.current) return;
          releasingRef.current = true;
          setReleasing(true);
          try {
            await setOfferSent(stored.id, false);
            await invalidateJobDocuments(qc, jobId);
            toast.success("Versandmarkierung zurückgenommen");
          } catch (e) {
            await invalidateJobDocuments(qc, jobId);
            toast.error(e instanceof Error ? e.message : "Versandstatus konnte nicht gespeichert werden.");
          } finally {
            releasingRef.current = false;
            setReleasing(false);
          }
        }}
      />

      {!locked && !archived && (
        <section data-workflow-target="offer-decision" tabIndex={-1} className="surface space-y-3 p-4">
          <div>
            <h3 className="text-[15px] font-semibold">Kundenentscheid</h3>
            <p className="text-xs text-muted-foreground">Bei Zusage startet die Ausführung. Abgerechnet wird gemäss bestätigter Offerte, zuzüglich vereinbarter Änderungen und Zusatzleistungen.</p>
          </div>
          {totals.unpriced > 0 && <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm">{offerReleaseBlockReason({ unpriced: totals.unpriced, unresolvedRates: 0, invalidQuantities: 0 })}</p>}
          {needsChoice && (
            <fieldset className="space-y-1.5">
              <legend className="mb-1 text-sm font-medium">Welchen Stand hat der Kunde bestätigt?</legend>
              {[...(stored ? [] : [{ key: "draft", label: "Aktueller Entwurf (nicht versendet)", total: draft.totals.total }]),
                ...candidates.map((v) => ({ key: v.id, label: `Version ${v.version} · ${formatDate(v.snapshot.issued_at)}`, total: v.snapshot.totals.total }))].map((o) => (
                <label key={o.key} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm ${choice === o.key ? "border-primary bg-primary/10" : "border-border"}`}>
                  <input type="radio" name="offer-version" checked={choice === o.key} onChange={() => setChoice(o.key)} />
                  <span className="min-w-0 flex-1">{o.label}</span>
                  <span className="shrink-0 tabular">{formatCHF(o.total)}</span>
                </label>
              ))}
            </fieldset>
          )}
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <button
              disabled={releasing}
              onClick={confirmOffer}
              className="flex h-12 items-center justify-center gap-2 rounded-xl bg-workflow text-[15px] font-semibold text-workflow-foreground disabled:opacity-60"
            ><CheckCircle2 className="h-5 w-5" /> Kunde hat bestätigt</button>
            <button onClick={onDeclined} className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-border px-4 text-sm font-medium text-destructive">
              <XCircle className="h-4 w-4" /> Abgesagt
            </button>
          </div>
        </section>
      )}

      {productFor && (
        <ProductSearch open materialId={productFor.id} jobId={jobId} hint={productFor.description} position={productFor} onClose={() => setProductFor(null)} />
      )}
    </div>
  );
}

function OfferDiscountEditor({ jobId, value, locked, subtotal, discountTotal, net }: {
  jobId: string;
  value: number;
  locked: boolean;
  subtotal: number;
  discountTotal: number;
  net: number;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  async function save() {
    const parsed = Number(draft.replace(",", "."));
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      setDraft(String(value));
      toast.error("Rabatt zwischen 0 und 100 % eingeben");
      return;
    }
    if (parsed === value) return;
    const { error } = await supabase.from("jobs").update({ offer_discount_percent: parsed }).eq("id", jobId);
    if (error) {
      setDraft(String(value));
      toast.error(error.message);
      return;
    }
    await qc.invalidateQueries({ queryKey: ["job", jobId] });
    toast.success(parsed > 0 ? "Offertenrabatt gespeichert" : "Offertenrabatt entfernt");
  }

  return (
    <section className="surface space-y-3 p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold">Rabatt auf die gesamte Offerte</h3>
          <p className="text-xs text-muted-foreground">Wird einmal vor MWST und Schlusstotal ausgewiesen.</p>
        </div>
        {locked ? (
          <span className="shrink-0 text-sm font-semibold tabular">{value.toLocaleString("de-CH")} %</span>
        ) : (
          <label className="flex h-11 shrink-0 items-center gap-1 rounded-lg border border-border bg-card px-3 text-sm">
            <input
              aria-label="Offertenrabatt in Prozent"
              inputMode="decimal"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => void save()}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              className="w-12 bg-transparent text-right font-semibold tabular outline-none"
            />
            <span>%</span>
          </label>
        )}
      </div>
      {discountTotal > 0 && (
        <div className="border-t border-border pt-2">
          <Row label="Zwischensumme" value={formatCHF(subtotal)} />
          <Row label={`Rabatt ${value.toLocaleString("de-CH")} %`} value={`−${formatCHF(discountTotal)}`} />
          <Row label="Netto nach Rabatt" value={formatCHF(net)} bold />
        </div>
      )}
    </section>
  );
}

const pdfFilename = (doc: OfferSnapshot) => `Offerte_${doc.number}${doc.version > 1 ? `_V${doc.version}` : ""}_${(doc.title || "Projekt").replace(/[^\w\-äöüÄÖÜ]+/g, "_")}`;

/** Renders an offer exclusively from one snapshot. */
function OfferDocument({ doc, pageRef }: { doc: OfferSnapshot; pageRef: React.RefObject<HTMLDivElement | null> }) {
  const { company: co, customer: c, totals, rubric_texts: texts, exclusions, itemized, vat_rate: vatRate, valid_days: validDays, discount_percent: discountPercent, billing_text: billingText } = doc;
  const company = co.name;
  const today = formatDate(doc.issued_at);
  const contact = c ? [c.first_name, c.last_name].filter(Boolean).join(" ") : "";
  const custLines = c ? [c.company_name, contact, c.street, [c.zip, c.city].filter(Boolean).join(" ")].filter(Boolean) : ["–"];
  const groups = groupByRubric(doc.rows.filter((r) => r.kind !== "arbeit" || Number(r.quantity) > 0 || r.amount == null), (r) => r.amount ?? 0);
  const rubricTitle = (r: { code: string; title: string }) => doc.rubrics?.[r.code]?.title ?? r.title;
  const groupTitle = (g: (typeof groups)[number]) => doc.rubrics?.[g.rubrics[0]!.rubric.code]?.group_title ?? g.title;
  return (
    <div aria-hidden style={{ position: "fixed", left: "-10000px", top: 0, width: "190mm" }}>
      <style>{SERVICE_REPORT_CSS}</style>
        <div ref={pageRef} className="sr-page" style={{ background: "#fff", padding: "0" }}>
          <DocumentHeader company={co} />
          <h1 className="sr-title">Offerte</h1>
          <p className="sr-sub">{doc.title}</p>
          <div className="sr-grid">
            <div className="sr-box">
              <h3>Kunde</h3>
              <p style={{ margin: 0 }}>{custLines.map((l, i) => <span key={i}>{l}<br /></span>)}</p>
            </div>
            <div className="sr-box">
              <h3>Offerte</h3>
              <dl>
                <dt>Offertnummer:</dt><dd>{offerDocumentNumber(doc)}</dd>
                <dt>Datum:</dt><dd>{today}</dd>
                <dt>Objekt:</dt><dd>{doc.site || "–"}</dd>
                <dt>Gültig:</dt><dd>{validDays} Tage</dd>
              </dl>
            </div>
          </div>
          {groups.map((g) => {
            const single = g.rubrics.length === 1 && g.rubrics[0]!.rubric.code === g.group;
            return (
              <section key={g.group} className="of-group">
                <h2 className="of-group-h"><span>{g.group}</span>{groupTitle(g)}</h2>
                {g.rubrics.map((rg) => (
                  <div key={rg.rubric.code} className="of-rub">
                    {!single && <h3 className="of-rub-h"><span>{rg.rubric.code}</span>{rubricTitle(rg.rubric)}</h3>}
                    {texts[rg.rubric.code]?.trim() && <p className="of-text">{texts[rg.rubric.code]}</p>}
                    {rg.items.map((r) => {
                      if (r.kind === "heading") return <h4 key={r.id} className="of-free-h">{r.description}</h4>;
                      if (r.kind === "text") return <p key={r.id} className="of-free-text">{r.description}</p>;
                      if (!itemized && texts[rg.rubric.code]?.trim()) return null;
                      return (
                        <table key={r.id} className="sr-table of-items"><tbody><tr>
                          <td>{r.description || "–"}</td>
                          <td className="num">{r.kind === "arbeit" ? "" : `${Number(r.quantity).toLocaleString("de-CH")} ${r.unit}`}</td>
                          {itemized && <td className="num">{r.amount != null ? formatCHF(r.amount) : "–"}</td>}
                        </tr></tbody></table>
                      );
                    })}
                    <div className="of-sum"><span>Total {rg.rubric.code} {rubricTitle(rg.rubric)}</span><span>{formatCHF(rg.total)}</span></div>
                  </div>
                ))}
                {!single && <div className="of-gsum"><span>Total {g.group} {groupTitle(g)}</span><span>{formatCHF(g.total)}</span></div>}
              </section>
            );
          })}
          {exclusions.length > 0 && (
            <section className="sr-sec" style={{ breakInside: "avoid" }}>
              <h3>Nicht enthaltene Leistungen &amp; Annahmen</h3>
              <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>{exclusions.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </section>
          )}
          <div className="sr-tot">
            <h3>Zusammenfassung</h3>
            <table><tbody>
              {totals.discountTotal > 0 && <tr><td>Zwischensumme vor Rabatt:</td><td className="num">{formatCHF(totals.subtotalBeforeDiscount)}</td></tr>}
              {totals.discountTotal > 0 && <tr><td>Rabatt ({discountPercent.toLocaleString("de-CH")} %):</td><td className="num">−{formatCHF(totals.discountTotal)}</td></tr>}
              <tr><td>Zwischensumme netto:</td><td className="num">{formatCHF(totals.subtotal)}</td></tr>
              <tr><td>MWST {vatRate}%:</td><td className="num">{formatCHF(totals.vat)}</td></tr>
              {totals.roundingDiff !== 0 && <tr><td>Zwischentotal inkl. MWST:</td><td className="num">{formatCHF(totals.gross)}</td></tr>}
              {totals.roundingDiff !== 0 && <tr><td>Rundungsdifferenz:</td><td className="num">{formatCHF(totals.roundingDiff)}</td></tr>}
              <tr className="grand"><td>Totalbetrag inkl. MWST:</td><td className="num">{formatCHF(totals.total)}</td></tr>
            </tbody></table>
          </div>
          <p style={{ marginTop: 14 }}>Wir danken für Ihre Anfrage und freuen uns auf Ihren Auftrag. Preise in CHF. {billingText} Die Offerte ist {validDays} Tage gültig.</p>
          <div className="sr-sig">
            <div><div className="sr-sig-empty" /><div className="sr-line">Ort / Datum / Unterschrift Kunde</div></div>
            <div><div className="sr-sig-empty" /><div className="sr-line">{company}</div></div>
          </div>
          <footer className="sr-foot"><span>{company}</span><span>{offerDocumentNumber(doc)}</span></footer>
        </div>
    </div>
  );
}

function OfferVersionList({ versions }: { versions: OfferVersion[] }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<OfferVersion | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const confirmed = versions.find((v) => v.status === "Bestätigt" || v.confirmedAt);
  const status = (v: OfferVersion, i: number) => `${v === confirmed ? "bestätigt" : !confirmed && i === 0 ? "aktuell" : "frühere Version"}${v.sentAt ? " · versendet" : ""}`;
  async function previewVersion(version: OfferVersion) {
    if (version.pdfPath) return downloadOfferPdf(version.pdfPath, `${pdfFilename(version.snapshot)}.pdf`);
    if (!ref.current) throw new Error("Offerte nicht bereit");
    return elementToPdf(ref.current, pdfFilename(version.snapshot));
  }
  async function downloadVersion(version: OfferVersion, previewFile: File) {
    const { data, error } = await supabase.from("quotations").select("*").eq("id", version.id).maybeSingle();
    if (error || !data) throw new Error(OFFER_RELEASE_FAILED);
    const row = data as QuotationLike;
    const filename = `${pdfFilename(version.snapshot)}.pdf`;
    if (row.pdf_path) {
      downloadFile(await downloadOfferPdf(row.pdf_path, filename));
      toast.success("PDF gespeichert");
      return;
    }
    if (!mayStoreOfferOriginal(row)) {
      downloadFile(previewFile);
      toast.success("PDF gespeichert");
      return;
    }
    const saved = await storeOfferOriginal(row, previewFile);
    if (row.job_id) await invalidateJobDocuments(qc, row.job_id);
    if (!saved.pdf_path) throw new Error("Offert-PDF konnte nicht gesichert werden. Bitte erneut versuchen.");
    downloadFile(await downloadOfferPdf(saved.pdf_path, filename));
    toast.success("PDF gespeichert");
  }
  return (
    <>
    <ul aria-label="Offertversionen" className="divide-y divide-border rounded-xl border border-border bg-card text-sm">
      {versions.map((v, i) => (
        <li key={v.id}>
          <button type="button" onClick={() => setOpen(v)} className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left">
            <span className="min-w-0 flex-1">
              <span className="font-medium">Version {v.version}</span>
              <span className="text-muted-foreground"> · {status(v, i)} · {formatDate(v.snapshot.issued_at)}</span>
            </span>
            <span className="shrink-0 tabular">{formatCHF(v.snapshot.totals.total)}</span>
            <span className="shrink-0 text-xs font-medium text-primary">PDF</span>
          </button>
        </li>
      ))}
    </ul>
      {open && (
        <>
          <PdfPreview key={open.id} open onOpenChange={(o) => { if (!o) setOpen(null); }} title={`Offerte ${open.snapshot.number} · Version ${open.version}`} description={open.pdfPath ? "Gesichertes Original dieser Version." : "Gespeicherter Stand dieser Version."}
            makeFile={() => previewVersion(open)} onDownload={(file) => downloadVersion(open, file)} />
          <OfferDocument doc={open.snapshot} pageRef={ref} />
        </>
      )}
    </>
  );
}

function OfferSendActions({ sentAt, disabled, onMark, onUnmark }: {
  sentAt: string | null;
  disabled: boolean;
  onMark: () => Promise<void>;
  onUnmark: () => Promise<void>;
}) {
  return (
    <div className="grid grid-cols-1 gap-2">
      {sentAt ? (
        <button type="button" disabled={disabled} onClick={() => void onUnmark()} className="flex h-11 items-center justify-center rounded-xl border border-border bg-card text-sm font-medium disabled:opacity-60">
          Versand zurücknehmen
        </button>
      ) : (
        <button type="button" disabled={disabled} onClick={() => void onMark()} className="flex h-11 items-center justify-center rounded-xl border border-border bg-card text-sm font-medium disabled:opacity-60">
          Als versendet markieren
        </button>
      )}
    </div>
  );
}

export const OFFER_PREVIEW_STALE = "Die PDF-Vorschau ist nicht mehr aktuell. Bitte die Offerte erneut senden.";

function OffertePdfActions({ doc, ready, stored, onRelease, onStored }: {
  doc: OfferSnapshot;
  ready: boolean;
  stored: OfferVersion | null;
  onRelease: (shown: OfferSnapshot) => Promise<QuotationLike>;
  onStored: () => Promise<unknown> | unknown;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [pdfDoc, setPdfDoc] = useState<OfferSnapshot | null>(null);
  const running = useRef(false);
  const sources = useRef(new WeakMap<File, OfferSnapshot>());
  const renderDoc = pdfDoc ?? doc;
  const { totals, itemized, number: nr } = doc;

  async function pdfOf(snapshot: OfferSnapshot) {
    flushSync(() => setPdfDoc(snapshot));
    try {
      if (!ref.current) throw new Error("Offerte nicht bereit");
      const file = await elementToPdf(ref.current, pdfFilename(snapshot));
      sources.current.set(file, snapshot);
      return file;
    } finally {
      flushSync(() => setPdfDoc(null));
    }
  }

  function snapshotOf(row: QuotationLike) {
    const snapshot = parseOfferSnapshot(row.snapshot);
    if (!snapshot) throw new Error(OFFER_RELEASE_FAILED);
    return snapshot;
  }

  async function originalOf(row: QuotationLike, snapshot: OfferSnapshot, rendered?: File) {
    if (row.pdf_path) return downloadOfferPdf(row.pdf_path, `${pdfFilename(snapshot)}.pdf`);
    if (!mayStoreOfferOriginal(row)) return rendered ?? await pdfOf(snapshot);
    const saved = await storeOfferOriginal(row, rendered ?? await pdfOf(snapshot));
    await onStored();
    if (!saved.pdf_path) throw new Error("Offert-PDF konnte nicht gesichert werden. Bitte erneut versuchen.");
    return downloadOfferPdf(saved.pdf_path, `${pdfFilename(snapshot)}.pdf`);
  }

  async function currentStored() {
    if (!stored) return null;
    const { data, error } = await supabase.from("quotations").select("*").eq("id", stored.id).maybeSingle();
    if (error || !data) throw new Error(OFFER_RELEASE_FAILED);
    return data as QuotationLike;
  }

  async function makePdf() {
    if (stored?.pdfPath) return downloadOfferPdf(stored.pdfPath, `${pdfFilename(doc)}.pdf`);
    return pdfOf(doc);
  }

  async function run(mode: "download" | "mail", previewFile?: File) {
    if (!ready || running.current) return;
    const preview = previewFile ? sources.current.get(previewFile) : undefined;
    if (previewFile && !stored?.pdfPath && (!preview || canonical(preview) !== canonical(doc))) {
      toast.error(OFFER_PREVIEW_STALE);
      return;
    }
    const shown = preview ?? doc;
    const blocked = mode === "mail" ? offerReleaseBlockReason(shown.totals) : documentRateBlockReason(shown.totals.unresolvedRates, shown.totals.invalidQuantities);
    if (blocked) {
      toast.error(blocked);
      return;
    }
    running.current = true;
    setBusy(true);
    const t = toast.loading(stored?.pdfPath ? "Original-PDF wird geladen…" : "PDF wird erstellt…");
    try {
      if (mode === "download") {
        const row = await currentStored();
        const file = row ? await originalOf(row, doc, previewFile && !row.pdf_path ? previewFile : undefined) : (previewFile ?? await makePdf());
        toast.dismiss(t);
        downloadFile(file);
        toast.success("PDF gespeichert");
        return;
      }
      // Store first, then render the PDF from the snapshot the database actually kept.
      const row = await onRelease(shown);
      const issued = snapshotOf(row);
      const file = await originalOf(row, issued);
      toast.dismiss(t);
      const c = issued.customer;
      await sendPdfByMail(file, {
        to: c?.email,
        subject: `Offerte ${issued.number} – ${issued.title}`,
        body: `${greeting(c)}\n\nIm Anhang erhalten Sie unsere Offerte ${offerDocumentNumber(issued)} für «${issued.title}».\nDie Offerte ist ${issued.valid_days} Tage gültig. Für Fragen stehe ich Ihnen gerne zur Verfügung.\n\n${signature(signatureOf(issued.company))}`,
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "PDF fehlgeschlagen", { id: t });
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <PdfPreview title={`Offerte ${nr}`} {...(stored ? { description: stored.pdfPath ? "Gesichertes Original dieser Offerte." : "Gespeicherter Stand dieser Offerte." } : {})} makeFile={makePdf} onDownload={(file) => run("download", file)} onMail={(file) => run("mail", file)} disabled={busy || !ready} />
      <div className="grid grid-cols-2 gap-2">
        <button disabled={busy || !ready} onClick={() => void run("download")} className="flex h-12 items-center justify-center gap-2 rounded-xl border border-border bg-card text-sm font-medium disabled:opacity-60" style={{ boxShadow: "var(--shadow-card)" }}>
          <Download className="h-4 w-4 text-primary" /> PDF herunterladen
        </button>
        <button disabled={busy || !ready} onClick={() => void run("mail")} className="flex h-12 items-center justify-center gap-2 rounded-xl border border-border bg-card text-sm font-medium disabled:opacity-60" style={{ boxShadow: "var(--shadow-card)" }}>
          <Mail className="h-4 w-4 text-primary" /> Per E-Mail senden
        </button>
      </div>
      {totals.unpriced > 0 && <p className="px-1 text-xs text-muted-foreground">{itemized ? "Material ohne Preis erscheint im PDF mit «–»." : "Material ohne Preis fehlt im Rubriktotal des PDF."} Vorschau und Download sind möglich, der Versand erst mit vollständigen Preisen.</p>}
      {totals.unresolvedRates > 0 && <p className="px-1 text-xs text-muted-foreground">Positionen ohne gültigen Stundenansatz erscheinen im PDF mit «–».</p>}
      <OfferDocument doc={renderDoc} pageRef={ref} />
    </>
  );
}

export function QuoteTotalsCard({ jobId, offerDiscount = 0 }: { jobId: string; offerDiscount?: number }) {
  const settings = useQuery(settingsQuery());
  const labour = useLabour(jobId);
  const materials = useMaterials(jobId);
  const vatRate = Number(settings.data?.vat_rate ?? 8.1);
  const totals = computeQuote(labour.data, materials.data, vatRate, Number(settings.data?.default_material_markup ?? 0), offerDiscount);
  return (
    <section className="surface p-4">
      <h3 className="mb-2 text-sm font-semibold">Offerte (SOLL)</h3>
      <Row label="Arbeit" value={`${totals.hours.toLocaleString("de-CH")} h · ${formatCHF(totals.labourTotal)}`} />
      <Row label="Material" value={formatCHF(totals.materialTotal)} />
      {totals.discountTotal > 0 && <Row label={`Rabatt ${offerDiscount.toLocaleString("de-CH")} %`} value={`−${formatCHF(totals.discountTotal)}`} />}
      <Row label={`MWST ${vatRate}%`} value={formatCHF(totals.vat)} />
      {totals.roundingDiff !== 0 && <Row label="Rundungsdifferenz" value={formatCHF(totals.roundingDiff)} />}
      <Row label="Total CHF" value={formatCHF(totals.total)} bold />
      {totals.unresolvedRates > 0 && <p className="mt-2 text-xs text-muted-foreground">{totals.unresolvedRates} Position ohne gültigen Stundenansatz.</p>}
      {totals.unpriced > 0 && <p className="mt-2 text-xs text-muted-foreground">{totals.unpriced} Materialposition{totals.unpriced === 1 ? "" : "en"} ohne Preis.</p>}
    </section>
  );
}

