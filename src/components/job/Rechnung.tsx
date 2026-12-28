import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Circle, Download, Mail, Pencil, Plus, Receipt, RefreshCw, Trash2 } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { SwissQRBill } from "swissqrbill/svg";
import { supabase } from "@/integrations/supabase/client";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/CustomerForm";
import { useLabour } from "@/components/job/LabourList";
import { useMaterials } from "@/components/job/MaterialList";
import { useTimeEntries } from "@/components/job/Ausfuehrung";
import { offerNumber } from "@/components/job/Offerte";
import { customerInvoicesQuery, invalidateJobDocuments, quotationsQuery, settingsQuery } from "@/lib/queries";
import { COMPANY } from "@/lib/company";
import { PROJECT_STEPS, address, isOfferLocked, customerName, defaultTechnician, formatCHF, normalizeStatus, type Customer, type Job } from "@/lib/app";
import { isActiveJob } from "@/lib/lifecycle";
import { OFFER_NOT_CONFIRMED, computeQuote, hasOfferConfirmation } from "@/lib/project-quote";
import { groupByRubric } from "@/lib/rubrics";
import { canonical, confirmedOffer, confirmedPositions, legacyConfirmation, type OfferSnapshot } from "@/lib/offer-snapshot";
import { SERVICE_REPORT_CSS } from "@/lib/service-report";
import { appendQrBillPage, downloadFile, elementToPdf } from "@/lib/pdf";
import { PdfPreview } from "@/components/job/PdfPreview";
import { greeting, sendPdfByMail, signature } from "@/lib/mail";
import {
  INVOICE_KIND_LABEL, addDays, formatISODate, ibanStatus, invoiceLinesFromActuals, invoiceTotals,
  nextInvoiceNumber, qrBillData, round2, sumLines, todayISO, type InvoiceLine,
} from "@/lib/customer-invoice";
import { documentRateBlockReason, settingsHourlyRate } from "@/lib/money";
import { customerAddressText, invoiceRecipientAddress } from "@/lib/job-party";
import type { Database } from "@/integrations/supabase/types";

type Invoice = Database["public"]["Tables"]["customer_invoices"]["Row"];
type JobWithCustomer = Job & { customers?: Partial<Customer> | null };

export const BILLING_LOAD_FAILED = "Abrechnungsdaten konnten nicht vollständig geladen werden. Bitte erneut versuchen.";
export const LEGACY_OFFER_UNSECURED = "Diese ältere Offerte hat noch keinen festen Stand. Bitte zuerst im Schritt «Offerte» den angezeigten Stand prüfen und sichern.";

async function readBilling(jobId: string) {
  const [job, quotations, labour, materials, times, invoices, settings] = await Promise.all([
    supabase.from("jobs").select("*").eq("id", jobId).maybeSingle(),
    supabase.from("quotations").select("*").eq("job_id", jobId),
    supabase.from("labour_items").select("*").eq("job_id", jobId),
    supabase.from("material_requirements").select("*, products(*)").eq("job_id", jobId),
    supabase.from("labour_time_entries").select("*").eq("job_id", jobId),
    supabase.from("customer_invoices").select("*").eq("job_id", jobId),
    supabase.from("settings").select("*").maybeSingle(),
  ]);
  if (job.error || !job.data || quotations.error || !quotations.data || labour.error || !labour.data || materials.error || !materials.data
    || times.error || !times.data || invoices.error || !invoices.data || settings.error || !settings.data) {
    throw new Error(BILLING_LOAD_FAILED);
  }
  return { job: job.data, quotations: quotations.data, labour: labour.data, materials: materials.data, times: times.data, invoices: invoices.data, settings: settings.data };
}

/** In-memory only: never calls numbering, storage or status updates. */
export function invoiceDraft(input: Pick<Invoice, "job_id" | "title" | "lines" | "net" | "vat_rate" | "vat" | "total" | "amount_due"> & Partial<Invoice>): Invoice {
  return { id: "draft", user_id: "", kind: "schluss", number: "ENTWURF", status: "offen", created_at: "", invoice_date: todayISO(), due_date: addDays(todayISO(), 30), akonto_deducted: 0, billing_address: null, terms_text: null, rubric_texts: {}, sent_at: null, paid_at: null, ...input };
}

export function useCustomerInvoices(jobId: string) {
  return useQuery(customerInvoicesQuery(jobId));
}

async function newNumber() {
  const { data } = await supabase.from("customer_invoices").select("number");
  return nextInvoiceNumber((data ?? []).map((r) => r.number), new Date().getFullYear());
}

export function RechnungWorkspace({ job }: { job: JobWithCustomer }) {
  const jobId = job.id;
  const qc = useQueryClient();
  const settings = useQuery(settingsQuery());
  const labour = useLabour(jobId);
  const materials = useMaterials(jobId);
  const times = useTimeEntries(jobId);
  const invoices = useCustomerInvoices(jobId);
  const quotations = useQuery(quotationsQuery(jobId));
  const confirmed = hasOfferConfirmation(quotations.data);
  const basis = confirmedOffer(quotations.data);
  const offer = basis?.snapshot ?? null;
  const legacy = legacyConfirmation(quotations.data);
  const billingReady = !!quotations.data && !!labour.data && !!materials.data && !!times.data && !!invoices.data && settings.data != null
    && !quotations.isError && !labour.isError && !materials.isError && !times.isError && !invoices.isError && !settings.isError;
  const billingFailed = quotations.isError || labour.isError || materials.isError || times.isError || invoices.isError || settings.isError;
  const [akontoOpen, setAkontoOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [condOpen, setCondOpen] = useState(false);

  const s = settings.data;
  const vatRate = Number(s?.vat_rate ?? 8.1);
  const markup = Number(s?.default_material_markup ?? 0);
  const payDays = Number(s?.invoice_payment_days ?? 30);
  const iban = ibanStatus(s?.iban);
  const list = invoices.data ?? [];
  const akontos = list.filter((i) => i.kind === "akonto" && i.status !== "storniert");
  const akontoSum = round2(akontos.reduce((sum, i) => sum + Number(i.total), 0));
  const schluss = list.find((i) => i.kind === "schluss" && i.status !== "storniert");
  const positions = offer
    ? confirmedPositions(offer, jobId, labour.data ?? [], materials.data ?? [])
    : { labour: labour.data ?? [], materials: materials.data ?? [] };
  const vatChanged = !!offer && settings.data !== undefined && offer.vat_rate !== vatRate;
  const vatHint = offer && vatChanged ? `Die Offerte wurde mit ${offer.vat_rate}% MWST bestätigt. Die Rechnung verwendet den aktuellen Satz von ${vatRate}%.` : "";
  const actual = invoiceLinesFromActuals({
    labour: positions.labour,
    times: times.data ?? [],
    materials: positions.materials as never,
    defaultRate: settingsHourlyRate(s) ?? 0,
    markup,
    discountPercent: offer ? offer.discount_percent : Number(job.offer_discount_percent ?? 0),
    materialChanges: job.offer_text_rows,
    // An invoice issued earlier keeps being compared with the quantities it was built from.
    legacyActuals: !!schluss,
  });
  const preview = invoiceTotals(sumLines(actual.lines), vatRate, akontoSum);
  const quote = offer?.totals ?? computeQuote(labour.data, materials.data as never, vatRate, markup, Number(job.offer_discount_percent ?? 0));
  const offerNet = round2(quote.subtotal);
  const changes = round2(preview.net - offerNet - actual.extraNet);
  const refresh = () => {
    void invalidateJobDocuments(qc, jobId);
  };

  const reviewHint = `${actual.unreviewedChanges} Materialmenge${actual.unreviewedChanges === 1 ? "" : "n"} aus der Ausführung noch nicht geprüft. Bitte im Schritt «Ausführung» entscheiden, ob die Abweichung vereinbart ist.`;

  async function moveToRechnung(offerConfirmed = confirmed) {
    const cur = PROJECT_STEPS.indexOf(normalizeStatus(job.job_type, job.status) as (typeof PROJECT_STEPS)[number]);
    // Moving on locks the offer, so only a confirmed offer advances.
    if (offerConfirmed && cur >= 0 && cur < PROJECT_STEPS.indexOf("Rechnung")) {
      await supabase.from("jobs").update({ status: "Rechnung" }).eq("id", jobId);
      qc.invalidateQueries({ queryKey: ["jobs"] });
    }
  }

  const amounts = {
    lines: actual.lines as never,
    net: preview.net,
    vat_rate: vatRate,
    vat: preview.vat,
    total: preview.total,
    akonto_deducted: preview.akontoDeducted,
    amount_due: preview.amountDue,
    rubric_texts: (offer ? offer.rubric_texts : job.offer_rubric_texts ?? {}) as never,
  };

  async function saveSchluss(cond: Conditions) {
    if (schluss) {
      const { error } = await supabase.from("customer_invoices").update(cond).eq("id", schluss.id);
      if (error) return toast.error(error.message);
      toast.success("Konditionen gespeichert");
      setCondOpen(false);
      return refresh();
    }
    let fresh: Awaited<ReturnType<typeof readBilling>>;
    try {
      fresh = await readBilling(jobId);
    } catch (e) {
      return toast.error(e instanceof Error ? e.message : BILLING_LOAD_FAILED);
    }
    if (!hasOfferConfirmation(fresh.quotations)) return toast.error(OFFER_NOT_CONFIRMED);
    const freshBasis = confirmedOffer(fresh.quotations);
    if ((freshBasis?.id ?? null) !== (basis?.id ?? null)) {
      refresh();
      return toast.error("Die Offerte wurde inzwischen geändert. Bitte den aktuellen Stand prüfen.");
    }
    if (!freshBasis && legacyConfirmation(fresh.quotations)) return toast.error(LEGACY_OFFER_UNSECURED);
    if (fresh.invoices.some((i) => i.kind === "schluss" && i.status !== "storniert")) {
      refresh();
      return toast.error("Es gibt bereits eine Schlussrechnung.");
    }
    const freshOffer = freshBasis?.snapshot ?? null;
    const freshVat = Number(fresh.settings.vat_rate ?? 8.1);
    const freshMarkup = Number(fresh.settings.default_material_markup ?? 0);
    const freshPositions = freshOffer
      ? confirmedPositions(freshOffer, jobId, fresh.labour, fresh.materials)
      : { labour: fresh.labour, materials: fresh.materials };
    const freshActual = invoiceLinesFromActuals({
      labour: freshPositions.labour,
      times: fresh.times,
      materials: freshPositions.materials as never,
      defaultRate: settingsHourlyRate(fresh.settings) ?? 0,
      markup: freshMarkup,
      discountPercent: freshOffer ? freshOffer.discount_percent : Number(fresh.job.offer_discount_percent ?? 0),
      materialChanges: fresh.job.offer_text_rows,
    });
    const freshAkontos = fresh.invoices.filter((i) => i.kind === "akonto" && i.status !== "storniert");
    const freshPreview = invoiceTotals(sumLines(freshActual.lines), freshVat, round2(freshAkontos.reduce((sum, i) => sum + Number(i.total), 0)));
    const freshVatChanged = !!freshOffer && freshOffer.vat_rate !== freshVat;
    const freshVatHint = freshOffer && freshVatChanged ? `Die Offerte wurde mit ${freshOffer.vat_rate}% MWST bestätigt. Die Rechnung verwendet den aktuellen Satz von ${freshVat}%.` : "";
    const freshReview = `${freshActual.unreviewedChanges} Materialmenge${freshActual.unreviewedChanges === 1 ? "" : "n"} aus der Ausführung noch nicht geprüft. Bitte im Schritt «Ausführung» entscheiden, ob die Abweichung vereinbart ist.`;
    if (freshVatChanged && !confirm(`${freshVatHint} Trotzdem erstellen?`)) return;
    if (freshActual.unreviewedChanges > 0) return toast.error(freshReview);
    const blocked = documentRateBlockReason(freshActual.unresolvedRates, freshActual.invalidQuantities);
    if (blocked) return toast.error(blocked);
    if (!freshActual.lines.length) return toast.error("Noch keine Stunden oder kein Material erfasst");
    if (freshActual.unpriced && !confirm(`${freshActual.unpriced} Material ohne Preis wird nicht verrechnet. Trotzdem erstellen?`)) return;
    setCreating(true);
    try {
      const { error } = await supabase.from("customer_invoices").insert({
        job_id: jobId,
        kind: "schluss",
        number: await newNumber(),
        ...cond,
        billing_address: cond.billing_address || customerAddressText(job.customers) || null,
        title: freshOffer?.title ?? fresh.job.title,
        rubric_texts: (freshOffer ? freshOffer.rubric_texts : fresh.job.offer_rubric_texts ?? {}) as never,
        lines: freshActual.lines,
        net: freshPreview.net,
        vat_rate: freshVat,
        vat: freshPreview.vat,
        total: freshPreview.total,
        akonto_deducted: freshPreview.akontoDeducted,
        amount_due: freshPreview.amountDue,
      });
      if (error) return toast.error(error.message);
      await moveToRechnung(true);
      toast.success("Schlussrechnung erstellt");
      setCondOpen(false);
      refresh();
    } finally {
      setCreating(false);
    }
  }

  async function recalc() {
    if (!schluss) return;
    if (!billingReady) return toast.error(BILLING_LOAD_FAILED);
    if (actual.unreviewedChanges > 0) return toast.error(reviewHint);
    const blocked = documentRateBlockReason(actual.unresolvedRates, actual.invalidQuantities);
    if (blocked) return toast.error(blocked);
    if (!confirm(`Schlussrechnung mit den aktuellen Zahlen aus Offerte und Ausführung neu berechnen?${vatHint ? `\n${vatHint}` : ""}`)) return;
    const { error } = await supabase.from("customer_invoices").update(amounts).eq("id", schluss.id);
    if (error) return toast.error(error.message);
    toast.success("Schlussrechnung aktualisiert");
    refresh();
  }
  const outdated = !!schluss && (Math.abs(Number(schluss.amount_due) - preview.amountDue) >= 0.01 || (offer ? canonical(schluss.rubric_texts ?? {}) !== canonical(offer.rubric_texts) : JSON.stringify(schluss.rubric_texts ?? {}) !== JSON.stringify(job.offer_rubric_texts ?? {})));

  return (
    <div className="space-y-4 pb-4">
      <section className="overflow-hidden rounded-xl bg-primary text-primary-foreground" style={{ background: "var(--gradient-primary)", boxShadow: "var(--shadow-primary)" }}>
        <div className="p-5 pb-4">
          <div className="text-[11px] font-semibold uppercase tracking-[0.08em] opacity-70">Offerte + Nachverrechnung · inkl. MWST</div>
          <div className="mt-1 text-[34px] font-semibold leading-none tracking-tight tabular">{formatCHF(preview.total)}</div>
          <div className="mt-2 text-sm opacity-80 tabular">Netto {formatCHF(preview.net)} · MWST {vatRate}% {formatCHF(preview.vat)}{preview.roundingDiff !== 0 ? ` · Rundung ${formatCHF(preview.roundingDiff)}` : ""}</div>
        </div>
        {akontoSum > 0 && (
          <div className="flex items-center justify-between border-t border-primary-foreground/15 px-5 py-2.5 text-sm tabular">
            <span className="opacity-80">− Akonto {formatCHF(akontoSum)}</span>
            <span className="font-semibold">Rest {formatCHF(preview.amountDue)}</span>
          </div>
        )}
      </section>

      {!schluss && isActiveJob(job) && invoices.data && quotations.data && !confirmed && (
        <div className="flex gap-2.5 rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <p>{OFFER_NOT_CONFIRMED} Die Schlussrechnung kann erst danach erstellt werden. Akontorechnungen sind weiterhin möglich.</p>
        </div>
      )}
      {!schluss && vatChanged && (
        <div className="flex gap-2.5 rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <p>{vatHint}</p>
        </div>
      )}
      {!schluss && legacy && isActiveJob(job) && invoices.data && (
        <p className="px-1 text-xs text-muted-foreground">Ältere Offerte ohne festen Offertstand: Die Beträge stammen aus den aktuellen Daten{legacy.total != null ? `. Damals bestätigt wurden ${formatCHF(Number(legacy.total))}` : ""}. Vor der Schlussrechnung den Stand im Schritt «Offerte» prüfen und sichern.</p>
      )}
      {billingFailed && <p className="px-1 text-xs text-destructive">{quotations.isError ? "Offertstatus konnte nicht geladen werden. Bitte Seite neu laden." : BILLING_LOAD_FAILED}</p>}
      {!schluss && isActiveJob(job) && actual.unreviewedChanges > 0 && (
        <div className="flex gap-2.5 rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <p>{reviewHint}</p>
        </div>
      )}

      {(iban !== "ok" || actual.unpriced > 0 || actual.unresolvedRates > 0 || actual.invalidQuantities > 0) && (
        <div className="flex gap-2.5 rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <div className="space-y-0.5">
            {iban === "missing" && <p>Für den QR-Einzahlungsschein fehlt die IBAN. <Link to="/einstellungen" className="font-medium text-primary">In Einstellungen erfassen</Link></p>}
            {iban === "invalid" && <p>Die IBAN in den Einstellungen ist ungültig. <Link to="/einstellungen" className="font-medium text-primary">Prüfen</Link></p>}
            {actual.unpriced > 0 && <p>{actual.unpriced} Material ohne Preis – wird nicht verrechnet.</p>}
            {actual.unresolvedRates > 0 && <p>{actual.unresolvedRates} Arbeitsposition ohne gültigen Stundenansatz – vor der Rechnung klären.</p>}
            {actual.invalidQuantities > 0 && <p>{actual.invalidQuantities} Position mit negativen Stunden, Mengen oder Beträgen – vor der Rechnung korrigieren.</p>}
          </div>
        </div>
      )}

      <p className="px-1 text-sm text-muted-foreground">Abgerechnet wird gemäss bestätigter Offerte, zuzüglich vereinbarter Änderungen und Zusatzleistungen. Erfasste Arbeitszeit dient nur der internen Kontrolle.</p>
      <section className="list-group">
        <SumRow label={confirmed || schluss || !quotations.data ? "Bestätigte Offerte" : "Offerte (nicht bestätigt)"} hint={quote.discountTotal > 0 ? `inkl. Rabatt ${formatCHF(quote.discountTotal)}` : undefined} value={offerNet} />
        {Math.abs(changes) >= 0.01 && <SumRow label="Mengenänderungen Material" hint={actual.unreviewedChanges > 0 && schluss ? "Mengen aus der Ausführung" : "Vereinbarte Änderungen aus der Ausführung"} value={changes} />}
        <SumRow label="Nachverrechnung aus Ausführung" hint="Vereinbarte Zusatzarbeit & Zusatzmaterial" value={actual.extraNet} />
        <SumRow label={`MWST ${vatRate}%`} value={preview.vat} />
        {preview.roundingDiff !== 0 && <SumRow label="Rundungsdifferenz" value={preview.roundingDiff} />}
        {akontoSum > 0 && <SumRow label="Bereits verrechnete Akontos" value={-akontoSum} />}
        <div className="flex min-h-12 items-center justify-between px-4 py-3">
          <span className="text-[15px] font-semibold">Rechnungsbetrag</span>
          <span className="text-[17px] font-semibold tabular">{formatCHF(preview.amountDue)}</span>
        </div>
      </section>

      <section className="space-y-2">
        <h2 className="section-title px-1">Rechnungen</h2>
        <div className="list-group">
          {!list.length && <p className="px-4 py-4 text-sm text-muted-foreground">Noch keine Rechnung erstellt.</p>}
          {list.map((inv) => <InvoiceRow key={inv.id} inv={inv} job={job} onChange={refresh} />)}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button onClick={() => setAkontoOpen(true)} className="flex h-12 items-center justify-center gap-2 rounded-xl border border-border bg-card text-sm font-medium" style={{ boxShadow: "var(--shadow-card)" }}>
            <Plus className="h-4 w-4 text-primary" /> Akontorechnung
          </button>
          <button
            data-workflow-target="project-invoice"
            onClick={() => {
              if (!schluss && !billingReady) return toast.error(billingFailed ? BILLING_LOAD_FAILED : "Abrechnungsdaten werden noch geladen.");
              if (!schluss && quotations.data && !confirmed) return toast.error(OFFER_NOT_CONFIRMED);
              if (!schluss && legacy && !offer) return toast.error(LEGACY_OFFER_UNSECURED);
              if (!schluss && actual.unreviewedChanges > 0) return toast.error(reviewHint);
              setCondOpen(true);
            }}
            disabled={creating || (!schluss && (!billingReady || !actual.lines.length))}
            className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary text-sm font-semibold text-primary-foreground disabled:opacity-50"
          >
            {schluss ? <><Pencil className="h-4 w-4" /> Konditionen</> : <><Receipt className="h-4 w-4" /> Schlussrechnung</>}
          </button>
        </div>
        {outdated && schluss?.status !== "bezahlt" && (
          <button onClick={() => void recalc()} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-warning/60 bg-warning/10 text-sm font-medium">
            <RefreshCw className="h-4 w-4" /> Zahlen geändert – Schlussrechnung neu berechnen
          </button>
        )}
      </section>

      <ConditionsSheet
        open={condOpen}
        onClose={() => setCondOpen(false)}
        job={job}
        invoice={schluss ?? null}
        defaultDays={payDays}
        busy={creating}
        onSave={(c) => void saveSchluss(c)}
        draft={invoiceDraft({ job_id: job.id, title: offer?.title ?? job.title, ...amounts })}
      />
      <AkontoSheet confirmed={offer} open={akontoOpen} onClose={() => setAkontoOpen(false)} job={job} count={akontos.length} onCreated={async () => { await moveToRechnung(); refresh(); }} />
    </div>
  );
}

function SumRow({ label, hint, value }: { label: string; hint?: string | undefined; value: number }) {
  return (
    <div className="flex min-h-12 items-center gap-3 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-[15px]">{label}</div>
        {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
      </div>
      <span className="shrink-0 text-[15px] font-medium tabular">{formatCHF(value)}</span>
    </div>
  );
}

type Conditions = { invoice_date: string; due_date: string; billing_address: string | null; terms_text: string | null };

function daysBetween(a: string, b: string) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
}

function ConditionsSheet({ open, onClose, job, invoice, defaultDays, busy, onSave, draft }: {
  open: boolean; onClose: () => void; job: JobWithCustomer; invoice: Invoice | null; defaultDays: number; busy: boolean; onSave: (c: Conditions) => void;
  draft: Invoice;
}) {
  const [date, setDate] = useState(todayISO());
  const [days, setDays] = useState(String(defaultDays));
  const [other, setOther] = useState(false);
  const [addr, setAddr] = useState("");
  const [terms, setTerms] = useState("");
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setDate(invoice?.invoice_date ?? todayISO());
      setDays(String(invoice ? daysBetween(invoice.invoice_date, invoice.due_date) : defaultDays));
      const recipient = customerAddressText(job.customers);
      const stored = invoice?.billing_address?.trim() ?? "";
      setOther(!!stored && stored !== recipient);
      setAddr(stored || recipient);
      setTerms(invoice?.terms_text ?? "");
    }
  }
  const d = Math.max(0, Number(days) || 0);
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="max-h-[92vh] overflow-y-auto rounded-t-2xl">
        <SheetHeader><SheetTitle>{invoice ? `Schlussrechnung ${invoice.number}` : "Schlussrechnung erstellen"}</SheetTitle></SheetHeader>
        <div className="space-y-4 p-4 pt-0">
          <Field label="Rechnungsdatum">
            <Input className="h-12 text-base" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Zahlungsfrist">
            <div className="flex flex-wrap gap-1.5">
              {[10, 14, 30, 60].map((n) => (
                <button key={n} type="button" onClick={() => setDays(String(n))} className={`h-10 rounded-full border px-4 text-sm ${d === n ? "border-primary bg-primary text-primary-foreground" : "border-border bg-muted/50"}`}>
                  {n} Tage
                </button>
              ))}
              <Input className="h-10 w-24 text-base tabular" type="number" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} aria-label="Tage" />
            </div>
            <p className="mt-1 text-xs text-muted-foreground">Zahlbar bis {formatISODate(addDays(date, d))}</p>
          </Field>
          <Field label="Rechnungsadresse">
            <div className="grid grid-cols-2 gap-1.5">
              <button type="button" onClick={() => { setOther(false); setAddr(customerAddressText(job.customers)); }} className={`h-10 rounded-lg border text-sm ${!other ? "border-primary bg-primary/10 font-medium text-primary" : "border-border"}`}>Wie Kunde</button>
              <button type="button" onClick={() => setOther(true)} className={`h-10 rounded-lg border text-sm ${other ? "border-primary bg-primary/10 font-medium text-primary" : "border-border"}`}>Abweichend</button>
            </div>
            {other ? (
              <Textarea className="mt-2 min-h-28 text-base" value={addr} onChange={(e) => setAddr(e.target.value)} placeholder={"z.B. Verwaltung Muster AG\nz.H. Frau Meier\nHauptstrasse 1\n4051 Basel"} />
            ) : (
              <p className="mt-2 whitespace-pre-line rounded-lg bg-muted/60 px-3 py-2 text-sm">{customerAddressText(job.customers) || "Kein Kunde hinterlegt"}</p>
            )}
          </Field>
          <Field label="Bemerkung / Konditionen (optional)">
            <Textarea className="min-h-20 text-base" value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="z.B. Zahlbar netto ohne Abzug. Bei Zahlung innert 10 Tagen 2% Skonto." />
          </Field>
          {date && <InvoiceRow inv={{ ...(invoice ?? draft), invoice_date: date, due_date: addDays(date, d), billing_address: other && addr.trim() ? addr.trim() : invoiceRecipientAddress(invoice?.billing_address, job.customers) || null, terms_text: terms.trim() || null }} job={job} onChange={() => {}} draft />}
          <button
            disabled={busy || !date}
            onClick={() => onSave({ invoice_date: date, due_date: addDays(date, d), billing_address: other && addr.trim() ? addr.trim() : (invoice?.billing_address?.trim() || customerAddressText(job.customers) || null), terms_text: terms.trim() || null })}
            className="flex h-12 w-full items-center justify-center rounded-xl bg-primary text-[15px] font-semibold text-primary-foreground disabled:opacity-50"
          >
            {invoice ? "Speichern" : "Schlussrechnung erstellen"}
          </button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function AkontoSheet({ confirmed, open, onClose, job, count, onCreated }: { confirmed: OfferSnapshot | null; open: boolean; onClose: () => void; job: JobWithCustomer; count: number; onCreated: () => Promise<void> }) {
  const settings = useQuery(settingsQuery());
  const labour = useLabour(job.id);
  const materials = useMaterials(job.id);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const vatRate = Number(settings.data?.vat_rate ?? 8.1);
  const days = Number(settings.data?.akonto_payment_days ?? 14);
  const offer = confirmed?.totals ?? computeQuote(labour.data, materials.data, vatRate, Number(settings.data?.default_material_markup ?? 0), Number(job.offer_discount_percent));
  const net = Number(amount) || 0;
  const t = invoiceTotals(net, vatRate);

  async function create() {
    const blocked = documentRateBlockReason(offer.unresolvedRates, offer.invalidQuantities);
    if (blocked) return toast.error(blocked);
    if (!(net > 0)) return toast.error("Betrag eingeben");
    setBusy(true);
    try {
      const date = todayISO();
      const nr = count + 1;
      const line: InvoiceLine = { kind: "akonto", description: `Akontozahlung ${nr} gemäss Offerte ${offerNumber(job)}`, qty: 1, unit: "", price: t.net, amount: t.net };
      const { error } = await supabase.from("customer_invoices").insert({
        job_id: job.id, kind: "akonto", number: await newNumber(), invoice_date: date, due_date: addDays(date, days),
        title: `Akontozahlung ${nr} – ${job.title}`, lines: [line], net: t.net, vat_rate: vatRate, vat: t.vat, total: t.total, amount_due: t.total,
        billing_address: customerAddressText(job.customers) || null,
      });
      if (error) return toast.error(error.message);
      toast.success("Akontorechnung erstellt");
      setAmount("");
      await onCreated();
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="rounded-t-2xl">
        <SheetHeader><SheetTitle>Akontorechnung</SheetTitle></SheetHeader>
        <div className="space-y-4 p-4 pt-0">
          <p className="text-sm text-muted-foreground">Zahlbar innert {days} Tagen. Wird in der Schlussrechnung abgezogen.</p>
          {offer.subtotal > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {[30, 40, 50].map((p) => (
                <button key={p} type="button" onClick={() => setAmount(String(round2((offer.subtotal * p) / 100)))} className="h-9 rounded-full border border-border bg-muted/50 px-3 text-sm">
                  {p}% der Offerte
                </button>
              ))}
            </div>
          )}
          <Field label="Betrag netto CHF">
            <Input className="h-12 text-base tabular" type="number" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="z.B. 5000" />
          </Field>
          <div className="rounded-lg bg-muted/60 px-3 py-2 text-sm tabular">
            <div className="flex justify-between"><span className="text-muted-foreground">MWST {vatRate}%</span><span>{formatCHF(t.vat)}</span></div>
            {t.roundingDiff !== 0 && <div className="flex justify-between"><span className="text-muted-foreground">Rundungsdifferenz</span><span>{formatCHF(t.roundingDiff)}</span></div>}
            <div className="flex justify-between font-semibold"><span>Total</span><span>{formatCHF(t.total)}</span></div>
          </div>
          <InvoiceRow inv={invoiceDraft({ job_id: job.id, kind: "akonto", title: `Akontozahlung ${count + 1} – ${job.title}`, lines: [{ kind: "akonto", description: `Akontozahlung ${count + 1} gemäss Offerte ${offerNumber(job)}`, qty: 1, unit: "", price: t.net, amount: t.net }], net: t.net, vat_rate: vatRate, vat: t.vat, total: t.total, amount_due: t.total, due_date: addDays(todayISO(), days) })} job={job} onChange={() => {}} draft disabled={!(net > 0)} />
          <button disabled={busy || !(net > 0)} onClick={() => void create()} className="flex h-12 w-full items-center justify-center rounded-xl bg-primary text-[15px] font-semibold text-primary-foreground disabled:opacity-50">
            Akontorechnung erstellen
          </button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export function InvoiceRow({ inv, job, onChange, draft = false, disabled = false }: { inv: Invoice; job: JobWithCustomer; onChange: () => void; draft?: boolean; disabled?: boolean }) {
  const settings = useQuery(settingsQuery());
  const ref = useRef<HTMLDivElement>(null);
  const [render, setRender] = useState(false);
  const [busy, setBusy] = useState(false);
  const paid = inv.status === "bezahlt";
  const s = settings.data;
  const company = s?.company_name?.trim() || COMPANY.name;
  const c = job.customers;
  const filename = `Rechnung_${inv.number}`;

  async function makePdf() {
    flushSync(() => setRender(true));
    if (!ref.current) throw new Error("PDF nicht bereit");
    const okIban = ibanStatus(s?.iban) === "ok";
    return elementToPdf(ref.current, filename, okIban ? async (pdf) => {
      const svg = new SwissQRBill(qrBillData({
        iban: s!.iban!, companyName: COMPANY.accountHolder, amount: Number(inv.amount_due), number: inv.number,
        debtor: c ? { name: customerName(c as Customer), street: c.street, zip: c.zip, city: c.city } : null,
      }), { language: "DE" }).toString();
      await appendQrBillPage(pdf, svg, `Zahlteil · ${INVOICE_KIND_LABEL[inv.kind as "akonto" | "schluss"]} ${inv.number}`);
    } : undefined);
  }

  async function run(mode: "download" | "mail", previewFile?: File) {
    setBusy(true);
    const t = toast.loading("PDF wird erstellt…");
    try {
      const file = previewFile ?? await makePdf();
      toast.dismiss(t);
      if (mode === "download") { downloadFile(file); toast.success("PDF gespeichert"); return; }
      const ok = await sendPdfByMail(file, {
        to: c?.email,
        subject: `${INVOICE_KIND_LABEL[inv.kind as "akonto" | "schluss"]} ${inv.number} – ${job.title}`,
        body: `${greeting(c)}\n\nIm Anhang erhalten Sie unsere ${INVOICE_KIND_LABEL[inv.kind as "akonto" | "schluss"]} ${inv.number} über ${formatCHF(Number(inv.amount_due))}, zahlbar bis ${formatISODate(inv.due_date)}.\nDer QR-Einzahlungsschein befindet sich auf der letzten Seite.\n\nVielen Dank für Ihren Auftrag.\n\n${signature({ technician: defaultTechnician(s), company, phone: s?.technician_phone || COMPANY.phone })}`,
      });
      if (ok) { await supabase.from("customer_invoices").update({ sent_at: new Date().toISOString() }).eq("id", inv.id); onChange(); }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "PDF fehlgeschlagen", { id: t });
    } finally {
      setBusy(false);
    }
  }

  async function togglePaid() {
    await supabase.from("customer_invoices").update(paid ? { status: "offen", paid_at: null } : { status: "bezahlt", paid_at: new Date().toISOString() }).eq("id", inv.id);
    onChange();
  }
  async function remove() {
    if (!confirm(`${INVOICE_KIND_LABEL[inv.kind as "akonto" | "schluss"]} ${inv.number} löschen?`)) return;
    await supabase.from("customer_invoices").delete().eq("id", inv.id);
    onChange();
  }

  const lines = (inv.lines as unknown as InvoiceLine[]) ?? [];
  const offerLines = lines.filter((l) => (l.kind === "arbeit" || l.kind === "material") && !l.extra);
  const extraLines = lines.filter((l) => (l.kind === "arbeit" || l.kind === "material") && l.extra);
  const akontoLines = lines.filter((l) => l.kind === "akonto");
  const rabatt = sumLines(lines.filter((l) => l.kind === "rabatt"));
  const texts = (inv.rubric_texts ?? {}) as Record<string, string>;
  const recipient = invoiceRecipientAddress(inv.billing_address, c);
  const custLines = recipient ? recipient.split("\n") : ["–"];
  const payDaysInv = daysBetween(inv.invoice_date, inv.due_date);
  const label = INVOICE_KIND_LABEL[inv.kind as "akonto" | "schluss"];

  return (
    <div className={draft ? "" : "px-4 py-3"}>
      {!draft && <>
      <div className="flex items-start gap-3">
        <button type="button" onClick={() => void togglePaid()} aria-label={paid ? "Als offen markieren" : "Als bezahlt markieren"} className="-ml-1 mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center">
          {paid ? <CheckCircle2 className="h-5 w-5 text-success" /> : <Circle className="h-5 w-5 text-muted-foreground" />}
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-medium">{label} <span className="text-muted-foreground tabular">{inv.number}</span></div>
          <div className="text-xs text-muted-foreground tabular">
            {formatISODate(inv.invoice_date)} · {paid ? "bezahlt" : `fällig ${formatISODate(inv.due_date)}`}{inv.sent_at ? " · versendet" : ""}
          </div>
        </div>
        <span className="shrink-0 text-[15px] font-semibold tabular">{formatCHF(Number(inv.amount_due))}</span>
      </div>
      <div className="mt-2 flex gap-1.5 pl-8">
        <button disabled={busy} onClick={() => void run("download")} className="flex h-9 items-center gap-1.5 rounded-full border border-border px-3 text-sm font-medium disabled:opacity-50"><Download className="h-4 w-4 text-primary" />PDF</button>
        <button disabled={busy} onClick={() => void run("mail")} className="flex h-9 items-center gap-1.5 rounded-full border border-border px-3 text-sm font-medium disabled:opacity-50"><Mail className="h-4 w-4 text-primary" />E-Mail</button>
        <button onClick={() => void remove()} aria-label="Löschen" className="ml-auto flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground active:bg-destructive/10"><Trash2 className="h-4 w-4" /></button>
      </div>
      </>}
      <div className={draft ? "" : "mt-3"}>
        <PdfPreview title={draft ? `${label} · Entwurf` : `${label} ${inv.number}`} makeFile={makePdf} {...(!draft ? { onMail: (file: File) => run("mail", file) } : {})} draft={draft} disabled={disabled || busy || settings.isLoading} />
      </div>
      {render && (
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
            <h1 className="sr-title">{draft ? `Entwurf · ${label}` : label}</h1>
            <p className="sr-sub">{job.title}</p>
            <div className="sr-grid">
              <div className="sr-box">
                <h3>Rechnungsadresse</h3>
                <p style={{ margin: 0 }}>{custLines.map((l, i) => <span key={i}>{l}<br /></span>)}</p>
              </div>
              <div className="sr-box">
                <h3>Rechnung</h3>
                <dl>
                  <dt>Rechnungsnr.:</dt><dd>{inv.number}</dd>
                  <dt>Datum:</dt><dd>{formatISODate(inv.invoice_date)}</dd>
                  <dt>Zahlbar bis:</dt><dd>{formatISODate(inv.due_date)}</dd>
                  <dt>Objekt:</dt><dd>{address(job) || "–"}</dd>
                  {job.job_type !== "service" && <><dt>Offerte:</dt><dd>{offerNumber(job)}</dd></>}
                  {job.job_type === "service" && job.report_number && <><dt>Rapport:</dt><dd>{job.report_number}</dd></>}
                </dl>
              </div>
            </div>
            {job.job_type === "service" ? <>
              <InvoiceTable title="Arbeit" qtyLabel="Std." lines={offerLines.filter((l) => l.kind === "arbeit")} />
              <InvoiceTable title="Material" qtyLabel="Menge" lines={offerLines.filter((l) => l.kind === "material")} />
              <InvoiceTable title="Fahrzeug & Zusatzkosten" qtyLabel="Menge" lines={extraLines} />
            </> : <>
              <RubricInvoiceTables lines={offerLines} texts={texts} />
              <InvoiceTable title="Nachverrechnung Ausführung" qtyLabel="Menge" lines={extraLines} />
            </>}
            <InvoiceTable title="Leistung" qtyLabel="" lines={akontoLines} />
            <div className="sr-tot">
              <h3>Zusammenfassung</h3>
              <table><tbody>
                {rabatt !== 0 && <tr><td>Offerte vor Rabatt:</td><td className="num">{formatCHF(sumLines(offerLines))}</td></tr>}
                {rabatt !== 0 && <tr><td>Rabatt:</td><td className="num">−{formatCHF(-rabatt)}</td></tr>}
                {extraLines.length > 0 && job.job_type !== "service" && <tr><td>Nachverrechnung:</td><td className="num">{formatCHF(sumLines(extraLines))}</td></tr>}
                <tr><td>Total netto:</td><td className="num">{formatCHF(Number(inv.net))}</td></tr>
                <tr><td>MWST {Number(inv.vat_rate)}%:</td><td className="num">{formatCHF(Number(inv.vat))}</td></tr>
                {round2(Number(inv.total) - round2(Number(inv.net) + Number(inv.vat))) !== 0 && <tr><td>Zwischentotal inkl. MWST:</td><td className="num">{formatCHF(round2(Number(inv.net) + Number(inv.vat)))}</td></tr>}
                {round2(Number(inv.total) - round2(Number(inv.net) + Number(inv.vat))) !== 0 && <tr><td>Rundungsdifferenz:</td><td className="num">{formatCHF(round2(Number(inv.total) - round2(Number(inv.net) + Number(inv.vat))))}</td></tr>}
                <tr><td>Total inkl. MWST:</td><td className="num">{formatCHF(Number(inv.total))}</td></tr>
                {Number(inv.akonto_deducted) > 0 && <tr><td>abzüglich Akontozahlungen:</td><td className="num">− {formatCHF(Number(inv.akonto_deducted))}</td></tr>}
                <tr className="grand"><td>Zu bezahlen:</td><td className="num">{formatCHF(Number(inv.amount_due))}</td></tr>
              </tbody></table>
            </div>
            <p style={{ marginTop: 14 }}>
              {inv.terms_text && <>{inv.terms_text}<br /></>}
              Zahlbar innert {payDaysInv} Tagen bis {formatISODate(inv.due_date)}.
              {ibanStatus(s?.iban) === "ok" ? " Der QR-Einzahlungsschein befindet sich auf der letzten Seite." : ""} Vielen Dank für Ihren Auftrag.
            </p>
            <footer className="sr-foot"><span>{company}</span><span>{inv.number}</span></footer>
          </div>
        </div>
      )}
    </div>
  );
}

function RubricInvoiceTables({ lines, texts }: { lines: InvoiceLine[]; texts: Record<string, string> }) {
  const groups = groupByRubric(lines, (l) => l.amount);
  return (
    <>
      {groups.map((g) => {
        const single = g.rubrics.length === 1 && g.rubrics[0]!.rubric.code === g.group;
        return (
          <section key={g.group} className="of-group">
            <h2 className="of-group-h"><span>{g.group}</span>{g.title}</h2>
            {g.rubrics.map((rg) => {
              const text = texts[rg.rubric.code]?.trim();
              return (
                <div key={rg.rubric.code} className="of-rub">
                  {!single && <h3 className="of-rub-h"><span>{rg.rubric.code}</span>{rg.rubric.title}</h3>}
                  {text ? <p className="of-text">{text}</p> : rg.items.map((l, i) => (
                    <table key={i} className="sr-table of-items"><tbody><tr>
                      <td>{l.description || "–"}</td>
                      <td className="num">{l.kind === "arbeit" ? "" : `${l.qty.toLocaleString("de-CH")} ${l.unit}`}</td>
                    </tr></tbody></table>
                  ))}
                  <div className="of-sum"><span>Total {rg.rubric.code} {rg.rubric.title}</span><span>{formatCHF(rg.total)}</span></div>
                </div>
              );
            })}
            {!single && <div className="of-gsum"><span>Total {g.group} {g.title}</span><span>{formatCHF(g.total)}</span></div>}
          </section>
        );
      })}
    </>
  );
}

function InvoiceTable({ title, qtyLabel, lines }: { title: string; qtyLabel: string; lines: InvoiceLine[] }) {
  if (!lines.length) return null;
  const total = sumLines(lines);
  return (
    <section className="sr-sec">
      <h3>{title}</h3>
      <table className="sr-table">
        <thead><tr><th>Beschreibung</th><th className="num">{qtyLabel}</th><th className="num">Ansatz</th><th className="num">Betrag</th></tr></thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td>{l.description}</td>
              <td className="num">{l.unit ? `${l.qty.toLocaleString("de-CH")} ${l.unit === "h" ? "" : l.unit}` : ""}</td>
              <td className="num">{formatCHF(l.price)}</td>
              <td className="num">{formatCHF(l.amount)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={3}>Total {title}:</td><td className="num">{formatCHF(total)}</td></tr></tfoot>
      </table>
    </section>
  );
}
