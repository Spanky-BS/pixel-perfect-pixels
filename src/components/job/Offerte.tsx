import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, ChevronRight, Download, Mail, Plus, Tag, XCircle } from "lucide-react";
import { elementToPdf, downloadFile } from "@/lib/pdf";
import { PdfPreview } from "@/components/job/PdfPreview";
import { greeting, sendPdfByMail, signature } from "@/lib/mail";
import { SERVICE_REPORT_CSS } from "@/lib/service-report";
import { supabase } from "@/integrations/supabase/client";
import { useLabour } from "@/components/job/LabourList";
import { useMaterials } from "@/components/job/MaterialList";
import { ProductSearch } from "@/components/job/ProductSearch";
import { Row } from "@/components/job/Kalkulation";
import { customerInvoicesQuery, invalidateJobDocuments, quotationsQuery, rememberOfferBillingText, settingsQuery } from "@/lib/queries";
import { COMPANY } from "@/lib/company";
import {
  STANDARD_WORK_POSITIONS,
  address,
  defaultTechnician,
  formatCHF,
  formatDate,
  isOfferLocked,
  isOfferMaterial,
  type Customer,
  type Job,
  type Labour,
  type Material,
} from "@/lib/app";
import { computeQuote, hasOfferConfirmation, offerReleaseBlockReason, quoteDiscountPercent, quotedLabour } from "@/lib/project-quote";
import { unitSalesPrice } from "@/lib/products";
import { isActiveJob } from "@/lib/lifecycle";
import { round5 } from "@/lib/customer-invoice";
import { documentRateBlockReason, isBillableQuantity, settingsHourlyRate } from "@/lib/money";
import { ExclusionsSection, OfferRubrics } from "@/components/job/OfferRubrics";
import { OFFER_BILLING_TEXT, hasOfferBillingMark, offerBillingText, offerRows, type OfferRow } from "@/lib/offer-editor";
import { effectiveExclusions, groupByRubric, rubricByCode } from "@/lib/rubrics";
import { JobHints } from "@/components/job/JobHints";
import { EstimateSuggestions } from "@/components/job/EstimateSuggestions";
import { useAnalyzeAndApply } from "@/components/job/AiAnalysis";
import type { HintSnapshot } from "@/lib/job-hints";

const seedingJobs = new Set<string>();

type JobWithCustomer = Job & { customers?: (Pick<Customer, "id" | "company_name" | "first_name" | "last_name"> & Partial<Customer>) | null | undefined };

export function offerNumber(job: Pick<Job, "id" | "created_at">) {
  return `OF-${new Date(job.created_at).getFullYear()}-${job.id.slice(0, 6).toUpperCase()}`;
}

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
  const sent = useQuery(quotationsQuery(jobId));
  const invoices = useQuery({ ...customerInvoicesQuery(jobId), enabled: statusLocked });
  // Older projects could reach a later status without a recorded confirmation. While they are
  // active and not finally invoiced, the offer can still be completed and confirmed.
  const unconfirmedLegacy = statusLocked && isActiveJob(job) && !!sent.data && !!invoices.data && !hasOfferConfirmation(sent.data)
    && !invoices.data.some((i) => i.kind === "schluss" && i.status !== "storniert");
  const locked = statusLocked && !unconfirmedLegacy;
  const quoted = quotedLabour(labour.data);
  const offerMaterials = (materials.data ?? []).filter(isOfferMaterial);
  const vatRate = Number(settings.data?.vat_rate ?? 8.1);
  const markup = Number(settings.data?.default_material_markup ?? 0);
  const validDays = Number(settings.data?.offer_valid_days ?? 30);
  const offerDiscount = quoteDiscountPercent(job);
  const totals = computeQuote(labour.data, offerMaterials, vatRate, markup, offerDiscount);
  const lastSent = (sent.data ?? []).find((q) => q.status === "Versendet");
  const rate = settingsHourlyRate(settings.data);
  const rows = offerRows(quoted, offerMaterials, markup, job.offer_text_rows);
  const texts = (job.offer_rubric_texts && typeof job.offer_rubric_texts === "object" && !Array.isArray(job.offer_rubric_texts) ? job.offer_rubric_texts : {}) as Record<string, string>;
  const exclusions = effectiveExclusions(job.offer_exclusions, settings.data?.offer_exclusions);
  const itemized = job.offer_pricing_mode === "itemized";
  // Any stored quotation counts as issued, because cancelling rewrites its status.
  const billingText = offerBillingText({ textRows: job.offer_text_rows, issued: statusLocked || (sent.data ?? []).length > 0 });
  const billingKnown = statusLocked || hasOfferBillingMark(job.offer_text_rows) || sent.data != null;
  const positionsKnown = labour.data != null && materials.data != null;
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
            <span className="text-[11px] font-medium opacity-70 tabular">{offerNumber(job)}</span>
          </div>
          <div className="mt-1 text-[34px] font-semibold leading-none tracking-tight tabular">{formatCHF(round5(totals.total))}</div>
          <div className="mt-2 text-sm opacity-80 tabular">Netto {formatCHF(totals.subtotal)} · MWST {vatRate}% {formatCHF(totals.vat)}{totals.roundingDiff !== 0 ? ` · Rundung ${formatCHF(totals.roundingDiff)}` : ""}</div>
          {totals.unpriced > 0 && <div className="mt-1 text-sm font-medium">{totals.unpriced} Materialposition{totals.unpriced === 1 ? "" : "en"} ohne Preis – Total unvollständig</div>}
        </div>
        <div className="flex items-center justify-between border-t border-primary-foreground/15 px-5 py-2.5 text-sm">
          <span className="opacity-80">{locked ? "Vom Kunden bestätigt" : `Gültig ${validDays} Tage`}</span>
          <span className="opacity-80">{lastSent ? `Versendet ${formatDate(lastSent.created_at)}` : "Noch nicht versendet"}</span>
        </div>
      </section>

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
      <EstimateSuggestions jobId={jobId} mode="offer" locked={statusLocked} customerRequest={job.customer_request} />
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
        storedTextRows={job.offer_text_rows}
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
              className={`h-9 rounded-md px-3 ${job.offer_pricing_mode === m || (m === "rubric" && !itemized) ? "bg-primary text-primary-foreground" : ""}`}>
              {m === "rubric" ? "Pauschal" : "Einzeln"}
            </button>
          ))}
        </div>
      </section>

      {(sent.isError || labour.isError || materials.isError) && <p className="px-1 text-xs text-destructive">Offertdaten konnten nicht geladen werden. Bitte Seite neu laden.</p>}
      <OffertePdfActions
        job={job}
        rows={rows}
        texts={texts}
        exclusions={exclusions}
        itemized={itemized}
        vatRate={vatRate}
        validDays={validDays}
        totals={totals}
        discountPercent={offerDiscount}
        settings={settings.data}
        billingText={billingText}
        ready={billingKnown && positionsKnown}
        onSent={async () => {
          if (billingText === OFFER_BILLING_TEXT && !hasOfferBillingMark(job.offer_text_rows)) await rememberOfferBillingText(jobId);
          const { error } = await supabase.from("quotations").insert({ job_id: jobId, status: "Versendet", total: round5(totals.total) });
          if (error) throw new Error("Versand konnte nicht vermerkt werden.");
          await invalidateJobDocuments(qc, jobId);
        }}
      />

      {!locked && (
        <section data-workflow-target="offer-decision" tabIndex={-1} className="surface space-y-3 p-4">
          <div>
            <h3 className="text-[15px] font-semibold">Kundenentscheid</h3>
            <p className="text-xs text-muted-foreground">Bei Zusage startet die Ausführung. Abgerechnet wird gemäss bestätigter Offerte, zuzüglich vereinbarter Änderungen und Zusatzleistungen.</p>
          </div>
          {totals.unpriced > 0 && <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm">{offerReleaseBlockReason({ unpriced: totals.unpriced, unresolvedRates: 0, invalidQuantities: 0 })}</p>}
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <button
              onClick={() => {
                if (!positionsKnown) return toast.error("Offertpositionen werden noch geladen.");
                const blocked = offerReleaseBlockReason(totals);
                if (blocked) return toast.error(blocked);
                if (confirm(unconfirmedLegacy ? "Offerte vom Kunden bestätigt?" : "Offerte vom Kunden bestätigt? Das Projekt wechselt in die Ausführung.")) onConfirmed();
              }}
              className="flex h-12 items-center justify-center gap-2 rounded-xl bg-workflow text-[15px] font-semibold text-workflow-foreground"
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

type SettingsRow = { company_name?: string | null; default_technician?: string | null; technician_phone?: string | null } | null | undefined;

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

function OffertePdfActions({
  job, rows, texts, exclusions, itemized, vatRate, validDays, totals, discountPercent, settings, billingText, ready, onSent,
}: {
  job: JobWithCustomer;
  rows: OfferRow[];
  texts: Record<string, string>;
  exclusions: string[];
  itemized: boolean;
  vatRate: number;
  validDays: number;
  totals: ReturnType<typeof computeQuote>;
  discountPercent: number;
  settings: SettingsRow;
  billingText: string;
  ready: boolean;
  onSent: () => Promise<void>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const company = settings?.company_name?.trim() || COMPANY.name;
  const c = job.customers;
  const today = formatDate(new Date().toISOString());
  const nr = offerNumber(job);
  const filename = `Offerte_${nr}_${(job.title || "Projekt").replace(/[^\w\-äöüÄÖÜ]+/g, "_")}`;
  const contact = c ? [c.first_name, c.last_name].filter(Boolean).join(" ") : "";
  const custLines = c ? [c.company_name, contact, c.street, [c.zip, c.city].filter(Boolean).join(" ")].filter(Boolean) : ["–"];
  const groups = groupByRubric(rows.filter((r) => r.kind === "text" || r.kind === "heading" || r.kind === "material" || (r.kind === "arbeit" && (Number(r.row.hours) > 0 || r.amount == null))), (r) => r.amount ?? 0);

  async function makePdf() {
    if (!ref.current) throw new Error("Offerte nicht bereit");
    return elementToPdf(ref.current, filename);
  }

  async function run(mode: "download" | "mail", previewFile?: File) {
    if (!ref.current || !ready) return;
    const blocked = mode === "mail" ? offerReleaseBlockReason(totals) : documentRateBlockReason(totals.unresolvedRates, totals.invalidQuantities);
    if (blocked) {
      toast.error(blocked);
      return;
    }
    setBusy(true);
    const t = toast.loading("PDF wird erstellt…");
    try {
      const file = previewFile ?? await makePdf();
      toast.dismiss(t);
      if (mode === "download") {
        downloadFile(file);
        toast.success("PDF gespeichert");
        return;
      }
      const ok = await sendPdfByMail(file, {
        to: c?.email,
        subject: `Offerte ${nr} – ${job.title}`,
        body: `${greeting(c)}\n\nIm Anhang erhalten Sie unsere Offerte ${nr} für «${job.title}».\nDie Offerte ist ${validDays} Tage gültig. Für Fragen stehe ich Ihnen gerne zur Verfügung.\n\n${signature({ technician: defaultTechnician(settings), company, phone: settings?.technician_phone || COMPANY.phone })}`,
      });
      if (ok) await onSent();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "PDF fehlgeschlagen", { id: t });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PdfPreview title={`Offerte ${nr}`} makeFile={makePdf} onMail={(file) => run("mail", file)} disabled={busy || !ready} />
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
      <div aria-hidden style={{ position: "fixed", left: "-10000px", top: 0, width: "190mm" }}>
        <style>{SERVICE_REPORT_CSS}</style>
        <div ref={ref} className="sr-page" style={{ background: "#fff", padding: "0" }}>
          <header className="sr-header">
            <img className="sr-logo" src={COMPANY.logoUrl} alt={company} />
            <div className="sr-co">
              <strong>{company}</strong>
              {COMPANY.street}, {COMPANY.zipCity}<br />
              {COMPANY.phone}<br />
              {COMPANY.email}<br />
              {COMPANY.website}
            </div>
          </header>
          <h1 className="sr-title">Offerte</h1>
          <p className="sr-sub">{job.title}</p>
          <div className="sr-grid">
            <div className="sr-box">
              <h3>Kunde</h3>
              <p style={{ margin: 0 }}>{custLines.map((l, i) => <span key={i}>{l}<br /></span>)}</p>
            </div>
            <div className="sr-box">
              <h3>Offerte</h3>
              <dl>
                <dt>Offertnummer:</dt><dd>{nr}</dd>
                <dt>Datum:</dt><dd>{today}</dd>
                <dt>Objekt:</dt><dd>{address(job) || "–"}</dd>
                <dt>Gültig:</dt><dd>{validDays} Tage</dd>
              </dl>
            </div>
          </div>
          {groups.map((g) => {
            const single = g.rubrics.length === 1 && g.rubrics[0]!.rubric.code === g.group;
            return (
              <section key={g.group} className="of-group">
                <h2 className="of-group-h"><span>{g.group}</span>{g.title}</h2>
                {g.rubrics.map((rg) => (
                  <div key={rg.rubric.code} className="of-rub">
                    {!single && <h3 className="of-rub-h"><span>{rg.rubric.code}</span>{rg.rubric.title}</h3>}
                    {texts[rg.rubric.code]?.trim() && <p className="of-text">{texts[rg.rubric.code]}</p>}
                    {rg.items.map((r) => {
                      if (r.kind === "heading") return <h4 key={r.id} className="of-free-h">{r.description}</h4>;
                      if (r.kind === "text") return <p key={r.id} className="of-free-text">{r.description}</p>;
                      if (!itemized && texts[rg.rubric.code]?.trim()) return null;
                      return (
                        <table key={r.id} className="sr-table of-items"><tbody><tr>
                          <td>{r.description || "–"}</td>
                          <td className="num">{r.kind === "arbeit" ? "" : `${Number(r.row.quantity).toLocaleString("de-CH")} ${r.row.unit}`}</td>
                          {itemized && <td className="num">{r.amount != null ? formatCHF(r.amount) : "–"}</td>}
                        </tr></tbody></table>
                      );
                    })}
                    <div className="of-sum"><span>Total {rg.rubric.code} {rg.rubric.title}</span><span>{formatCHF(rg.total)}</span></div>
                  </div>
                ))}
                {!single && <div className="of-gsum"><span>Total {g.group} {g.title}</span><span>{formatCHF(g.total)}</span></div>}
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
          <footer className="sr-foot"><span>{company}</span><span>{nr}</span></footer>
        </div>
      </div>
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

