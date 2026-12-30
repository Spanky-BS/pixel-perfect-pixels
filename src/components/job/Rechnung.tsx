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
import { companyProfile, signatureOf } from "@/lib/company";
import { DocumentHeader } from "@/components/job/DocumentHeader";
import { invoiceMailText } from "@/lib/invoice-mail";
import { address, customerName, formatCHF, formatDate, type Customer, type Job } from "@/lib/app";
import { isActiveJob } from "@/lib/lifecycle";
import { OFFER_NOT_CONFIRMED, computeQuote, hasOfferConfirmation } from "@/lib/project-quote";
import { groupByRubric } from "@/lib/rubrics";
import { canonical, confirmedOffer, confirmedPositions, legacyConfirmation, type OfferSnapshot } from "@/lib/offer-snapshot";
import { SERVICE_REPORT_CSS } from "@/lib/service-report";
import { appendQrBillPage, downloadFile, elementToPdf } from "@/lib/pdf";
import { PdfPreview } from "@/components/job/PdfPreview";
import { greeting, sendPdfByMail, signature } from "@/lib/mail";
import {
  addDays, formatISODate, ibanStatus, invoiceLinesFromActuals, invoiceTotals,
  qrDataFromSnapshot, round2, sumLines, todayISO, type InvoiceLine,
} from "@/lib/customer-invoice";
import { documentRateBlockReason, settingsHourlyRate } from "@/lib/money";
import { customerAddressText } from "@/lib/job-party";
import {
  INVOICE_AKONTO_CHANGED, INVOICE_INCOMPLETE, INVOICE_MASTER_INCOMPLETE, INVOICE_ORIGINAL_MISSING, INVOICE_RELEASE_CONFLICT,
  INVOICE_AKONTO_DRAFTS, STORNO_AKONTO_BLOCKED, akontoBasisChanged, akontoDeduction, hasAkontoDrafts, buildInvoiceSnapshot, buildStornoSnapshot,
  historicalOriginalMissing, invoiceEditable, invoiceHasOriginal, invoiceKindLabel, invoiceReleased, invoiceStandChanged, invoiceView,
  invoicePayable, invoicePaymentBlockReason, settingsPaymentIssue, parseInvoiceSnapshot, type InvoiceRecord, type InvoiceSettings, type InvoiceSnapshot,
} from "@/lib/invoice-snapshot";
import { cancelCustomerInvoice, completeInvoicePdf, downloadInvoicePdf, releaseCustomerInvoice } from "@/lib/invoice-release";
import { setInvoiceSent } from "@/lib/document-send";
import { useInvoiceCreate } from "@/components/job/useInvoiceCreate";
import { ClarificationNote, InvoiceStatusBadge, PaymentError, useInvoicePayment } from "@/components/InvoicePayment";
import { invoiceClarification, invoiceStatus } from "@/lib/invoice-overview";
import {
  AKONTO_AFTER_SCHLUSS, BILLING_LOAD_FAILED, INVOICE_ALREADY_EXISTS, loaded, loadedJob, readBillingData, readInvoiceJob, type NewInvoice,
} from "@/lib/invoice-create";
import type { Database } from "@/integrations/supabase/types";

type Invoice = Database["public"]["Tables"]["customer_invoices"]["Row"];
type JobWithCustomer = Job & { customers?: Partial<Customer> | null };

export { BILLING_LOAD_FAILED };
export const AKONTO_BASIS_CHANGED = "Abrechnungsdaten wurden aktualisiert. Bitte prüfen und erneut erstellen.";
export const LEGACY_OFFER_UNSECURED = "Diese ältere Offerte hat noch keinen festen Stand. Bitte zuerst im Schritt «Offerte» den angezeigten Stand prüfen und sichern.";

function readBilling(jobId: string) {
  return readBillingData(async () => {
    const [job, quotations, labour, materials, times, invoices, settings] = await Promise.all([
      readInvoiceJob(jobId),
      supabase.from("quotations").select("*").eq("job_id", jobId),
      supabase.from("labour_items").select("*").eq("job_id", jobId).order("sort_order").order("created_at"),
      supabase.from("material_requirements").select("*, products(*)").eq("job_id", jobId).order("sort_order").order("created_at"),
      supabase.from("labour_time_entries").select("*").eq("job_id", jobId),
      supabase.from("customer_invoices").select("*").eq("job_id", jobId),
      supabase.from("settings").select("*").maybeSingle(),
    ]);
    const fresh = {
      job: loadedJob(job), quotations: loaded(quotations), labour: loaded(labour), materials: loaded(materials),
      times: loaded(times), invoices: loaded(invoices), settings: loaded(settings),
    };
    // A confirmed version that cannot be read must not fall back to current draft prices.
    if (fresh.quotations.some((q) => q.status === "Bestätigt" && q.version != null) && !confirmedOffer(fresh.quotations)) {
      throw new Error(BILLING_LOAD_FAILED);
    }
    return fresh;
  });
}

/** In-memory only: never calls numbering, storage or status updates. */
export function invoiceDraft(input: Pick<Invoice, "job_id" | "title" | "lines" | "net" | "vat_rate" | "vat" | "total" | "amount_due"> & Partial<Invoice>): Invoice {
  return {
    id: "draft", user_id: "", kind: "schluss", number: "ENTWURF", status: "offen", created_at: "", invoice_date: todayISO(),
    due_date: addDays(todayISO(), 30), akonto_deducted: 0, billing_address: null, terms_text: null, rubric_texts: {}, sent_at: null, paid_at: null,
    snapshot: null, pdf_path: null, released_at: null, cancelled_at: null, cancel_reason: null, cancels_invoice_id: null, invoice_akonto_locked: null, ...input,
  };
}

export function useCustomerInvoices(jobId: string) {
  return useQuery(customerInvoicesQuery(jobId));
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
  const [condOpen, setCondOpen] = useState(false);

  const s = settings.data;
  const vatRate = Number(s?.vat_rate ?? 8.1);
  const markup = Number(s?.default_material_markup ?? 0);
  const payDays = Number(s?.invoice_payment_days ?? 30);
  const iban = ibanStatus(s?.iban);
  const paymentIssue = iban === "ok" ? settingsPaymentIssue(s) : null;
  const list = invoices.data ?? [];
  const akontos = list.filter((i) => i.kind === "akonto" && i.status !== "storniert");
  const schluss = list.find((i) => i.kind === "schluss" && i.status !== "storniert");
  const schlussEditable = !!schluss && invoiceEditable(schluss);
  // A released final invoice keeps the deduction it was issued with.
  const akontoSum = schluss && invoiceReleased(schluss) ? Number(schluss.akonto_deducted) : akontoDeduction(list);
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
    legacyActuals: !!schluss,
  });
  const preview = invoiceTotals(sumLines(actual.lines), vatRate, akontoSum);
  const quote = offer?.totals ?? computeQuote(labour.data, materials.data as never, vatRate, markup, Number(job.offer_discount_percent ?? 0));
  const offerNet = round2(quote.subtotal);
  const changes = round2(preview.net - offerNet - actual.extraNet);
  const refresh = () => {
    void invalidateJobDocuments(qc, jobId);
  };
  const creator = useInvoiceCreate(jobId, () => invalidateJobDocuments(qc, jobId));
  const creating = creator.saving;

  const reviewHint = `${actual.unreviewedChanges} Materialmenge${actual.unreviewedChanges === 1 ? "" : "n"} aus der Ausführung noch nicht geprüft. Bitte im Schritt «Ausführung» entscheiden, ob die Abweichung vereinbart ist.`;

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
      if (!invoiceEditable(schluss)) return toast.error("Freigegebene Rechnungen können nicht verändert werden.");
      const { error } = await supabase.from("customer_invoices").update(cond).eq("id", schluss.id);
      if (error) return toast.error(error.message);
      toast.success("Konditionen gespeichert");
      setCondOpen(false);
      return refresh();
    }
    await creator.create("Schlussrechnung erstellt", async (): Promise<NewInvoice | null> => {
      const stop = (message: string) => { toast.error(message); return null; };
      const fresh = await readBilling(jobId);
      if (!hasOfferConfirmation(fresh.quotations)) return stop(OFFER_NOT_CONFIRMED);
      const freshBasis = confirmedOffer(fresh.quotations);
      if ((freshBasis?.id ?? null) !== (basis?.id ?? null)) {
        refresh();
        return stop("Die Offerte wurde inzwischen geändert. Bitte den aktuellen Stand prüfen.");
      }
      if (!freshBasis && legacyConfirmation(fresh.quotations)) return stop(LEGACY_OFFER_UNSECURED);
      if (fresh.invoices.some((i) => i.kind === "schluss" && i.status !== "storniert")) {
        refresh();
        return stop(INVOICE_ALREADY_EXISTS);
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
      const freshPreview = invoiceTotals(sumLines(freshActual.lines), freshVat, akontoDeduction(fresh.invoices));
      const freshVatChanged = !!freshOffer && freshOffer.vat_rate !== freshVat;
      const freshVatHint = freshOffer && freshVatChanged ? `Die Offerte wurde mit ${freshOffer.vat_rate}% MWST bestätigt. Die Rechnung verwendet den aktuellen Satz von ${freshVat}%.` : "";
      const freshReview = `${freshActual.unreviewedChanges} Materialmenge${freshActual.unreviewedChanges === 1 ? "" : "n"} aus der Ausführung noch nicht geprüft. Bitte im Schritt «Ausführung» entscheiden, ob die Abweichung vereinbart ist.`;
      if (freshVatChanged && !confirm(`${freshVatHint} Trotzdem erstellen?`)) return null;
      if (freshActual.unreviewedChanges > 0) return stop(freshReview);
      const blocked = documentRateBlockReason(freshActual.unresolvedRates, freshActual.invalidQuantities);
      if (blocked) return stop(blocked);
      if (!freshActual.lines.length) return stop("Noch keine Stunden oder kein Material erfasst");
      if (freshActual.unpriced && !confirm(`${freshActual.unpriced} Material ohne Preis wird nicht verrechnet. Trotzdem erstellen?`)) return null;
      const seenAddress = customerAddressText(job.customers);
      const otherAddress = cond.billing_address && cond.billing_address !== seenAddress ? cond.billing_address : null;
      return {
        kind: "schluss",
        ...cond,
        billing_address: otherAddress || customerAddressText(fresh.job.customers) || null,
        title: freshOffer?.title ?? fresh.job.title,
        rubric_texts: freshOffer ? freshOffer.rubric_texts : fresh.job.offer_rubric_texts ?? {},
        lines: freshActual.lines,
        net: freshPreview.net,
        vat_rate: freshVat,
        vat: freshPreview.vat,
        total: freshPreview.total,
        akonto_deducted: freshPreview.akontoDeducted,
        amount_due: freshPreview.amountDue,
      };
    }, () => setCondOpen(false));
  }

  async function recalc() {
    if (!schluss || !invoiceEditable(schluss)) return;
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
  const outdated = !!schluss && schlussEditable && (Math.abs(Number(schluss.amount_due) - preview.amountDue) >= 0.01 || (offer ? canonical(schluss.rubric_texts ?? {}) !== canonical(offer.rubric_texts) : JSON.stringify(schluss.rubric_texts ?? {}) !== JSON.stringify(job.offer_rubric_texts ?? {})));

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

      {(iban !== "ok" || paymentIssue || actual.unpriced > 0 || actual.unresolvedRates > 0 || actual.invalidQuantities > 0) && (
        <div className="flex gap-2.5 rounded-xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <div className="space-y-0.5">
            {iban === "missing" && <p>Für den QR-Einzahlungsschein fehlt die IBAN. <Link to="/einstellungen" className="font-medium text-primary">In Einstellungen erfassen</Link></p>}
            {iban === "invalid" && <p>Die IBAN in den Einstellungen ist ungültig. <Link to="/einstellungen" className="font-medium text-primary">Prüfen</Link></p>}
            {paymentIssue && <p>{paymentIssue} <Link to="/einstellungen" className="font-medium text-primary">Prüfen</Link></p>}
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
          <button onClick={() => {
            if (schluss && invoiceReleased(schluss)) return toast.error(AKONTO_AFTER_SCHLUSS);
            setAkontoOpen(true);
          }} className="flex h-12 items-center justify-center gap-2 rounded-xl border border-border bg-card text-sm font-medium" style={{ boxShadow: "var(--shadow-card)" }}>
            <Plus className="h-4 w-4 text-primary" /> Akontorechnung
          </button>
          {schlussEditable ? (
            <button data-workflow-target="project-invoice" onClick={() => setCondOpen(true)} disabled={creating} className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary text-sm font-semibold text-primary-foreground disabled:opacity-50">
              <Pencil className="h-4 w-4" /> Konditionen
            </button>
          ) : !schluss ? (
            <button
              data-workflow-target="project-invoice"
              onClick={() => {
                if (!billingReady) return toast.error(billingFailed ? BILLING_LOAD_FAILED : "Abrechnungsdaten werden noch geladen.");
                if (quotations.data && !confirmed) return toast.error(OFFER_NOT_CONFIRMED);
                if (legacy && !offer) return toast.error(LEGACY_OFFER_UNSECURED);
                if (actual.unreviewedChanges > 0) return toast.error(reviewHint);
                setCondOpen(true);
              }}
              disabled={creating || !billingReady || !actual.lines.length}
              className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary text-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              <Receipt className="h-4 w-4" /> Schlussrechnung
            </button>
          ) : <div />}
        </div>
        {outdated && (
          <button onClick={() => void recalc()} className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-warning/60 bg-warning/10 text-sm font-medium">
            <RefreshCw className="h-4 w-4" /> Zahlen geändert – Schlussrechnung neu berechnen
          </button>
        )}
      </section>

      <ConditionsSheet
        open={condOpen}
        onClose={() => setCondOpen(false)}
        job={job}
        invoice={schlussEditable ? schluss ?? null : null}
        defaultDays={payDays}
        busy={creating}
        onSave={(c) => void saveSchluss(c)}
        draft={invoiceDraft({ job_id: job.id, title: offer?.title ?? job.title, ...amounts })}
      />
      <AkontoSheet confirmed={offer} open={akontoOpen} onClose={() => setAkontoOpen(false)} job={job} count={akontos.length} />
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
  const billing = other && addr.trim() ? addr.trim() : customerAddressText(job.customers) || invoice?.billing_address?.trim() || null;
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
          {date && <InvoiceRow inv={{ ...(invoice ?? draft), invoice_date: date, due_date: addDays(date, d), billing_address: billing, terms_text: terms.trim() || null }} job={job} onChange={() => {}} draft />}
          <button
            disabled={busy || !date}
            onClick={() => onSave({ invoice_date: date, due_date: addDays(date, d), billing_address: billing, terms_text: terms.trim() || null })}
            className="flex h-12 w-full items-center justify-center rounded-xl bg-primary text-[15px] font-semibold text-primary-foreground disabled:opacity-50"
          >
            {invoice ? "Speichern" : "Schlussrechnung erstellen"}
          </button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function AkontoSheet({ confirmed, open, onClose, job, count }: { confirmed: OfferSnapshot | null; open: boolean; onClose: () => void; job: JobWithCustomer; count: number }) {
  const qc = useQueryClient();
  const creator = useInvoiceCreate(job.id, () => invalidateJobDocuments(qc, job.id));
  const settings = useQuery(settingsQuery());
  const labour = useLabour(job.id);
  const materials = useMaterials(job.id);
  const [amount, setAmount] = useState("");
  const busy = creator.saving;
  const vatRate = Number(settings.data?.vat_rate ?? 8.1);
  const days = Number(settings.data?.akonto_payment_days ?? 14);
  const offer = confirmed?.totals ?? computeQuote(labour.data, materials.data, vatRate, Number(settings.data?.default_material_markup ?? 0), Number(job.offer_discount_percent));
  const net = Number(amount) || 0;
  const t = invoiceTotals(net, vatRate);

  async function create() {
    await creator.create("Akontorechnung erstellt", async (): Promise<NewInvoice | null> => {
      const stop = (message: string) => { toast.error(message); return null; };
      const fresh = await readBilling(job.id);
      if (fresh.invoices.some((i) => i.kind === "schluss" && i.status !== "storniert" && invoiceReleased(i))) {
        void invalidateJobDocuments(qc, job.id);
        onClose();
        return stop(AKONTO_AFTER_SCHLUSS);
      }
      const freshVat = Number(fresh.settings.vat_rate ?? 8.1);
      const freshDays = Number(fresh.settings.akonto_payment_days ?? 14);
      const markup = Number(fresh.settings.default_material_markup ?? 0);
      const freshOffer = confirmedOffer(fresh.quotations)?.snapshot ?? null;
      const basis = freshOffer?.totals ?? computeQuote(fresh.labour, fresh.materials, freshVat, markup, Number(fresh.job.offer_discount_percent));
      const blocked = documentRateBlockReason(basis.unresolvedRates, basis.invalidQuantities);
      if (blocked) return stop(blocked);
      if (!(net > 0)) return stop("Betrag eingeben");
      if (freshVat !== vatRate || freshDays !== days || canonical(basis) !== canonical(offer)) {
        // Create only from the basis shown in this sheet.
        void Promise.all(["settings", "labour", "materials"].map((key) => qc.invalidateQueries({ queryKey: [key] })));
        void invalidateJobDocuments(qc, job.id);
        return stop(AKONTO_BASIS_CHANGED);
      }
      const totals = invoiceTotals(net, freshVat);
      const date = todayISO();
      const nr = fresh.invoices.filter((i) => i.kind === "akonto" && i.status !== "storniert").length + 1;
      const line: InvoiceLine = { kind: "akonto", description: `Akontozahlung ${nr} gemäss Offerte ${offerNumber(fresh.job)}`, qty: 1, unit: "", price: totals.net, amount: totals.net };
      return {
        kind: "akonto", invoice_date: date, due_date: addDays(date, freshDays),
        title: `Akontozahlung ${nr} – ${fresh.job.title}`, lines: [line], net: totals.net, vat_rate: freshVat, vat: totals.vat, total: totals.total, amount_due: totals.total,
        billing_address: customerAddressText(fresh.job.customers) || null,
      };
    }, () => { setAmount(""); onClose(); });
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

function liveSnapshot(inv: Invoice, job: JobWithCustomer, settings: InvoiceSettings, offer: { id: string; version: number } | null) {
  return buildInvoiceSnapshot({
    invoice: inv as InvoiceRecord,
    job,
    settings,
    offer: offer ? { id: offer.id, version: offer.version, number: offerNumber(job) } : (job.job_type === "service" ? null : { id: "", version: 0, number: offerNumber(job) }),
  });
}

export function InvoiceRow({ inv, job, onChange, draft = false, disabled = false }: { inv: Invoice; job: JobWithCustomer; onChange: () => void; draft?: boolean; disabled?: boolean }) {
  const settings = useQuery(settingsQuery());
  const quotations = useQuery(quotationsQuery(job.id));
  const invoices = useCustomerInvoices(job.id);
  const ref = useRef<HTMLDivElement>(null);
  const [render, setRender] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stornoOpen, setStornoOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [printed, setPrinted] = useState<InvoiceSnapshot | null>(null);
  const [printDraft, setPrintDraft] = useState(false);
  const payment = useInvoicePayment(inv);
  const clarification = draft ? null : invoiceClarification(inv);
  const paid = inv.status === "bezahlt";
  const cancelled = inv.status === "storniert";
  const released = !draft && invoiceReleased(inv);
  const editable = !draft && invoiceEditable(inv, invoices.data);
  const missingOriginal = released && historicalOriginalMissing(inv);
  const incomplete = released && inv.kind === "storno" && !invoiceHasOriginal(inv);
  const s = settings.data;
  const offer = confirmedOffer(quotations.data);
  const view = released
    ? invoiceView(inv as InvoiceRecord)
    : liveSnapshot(inv, job, s, offer);
  const shown = printed ?? view;
  const filename = `Rechnung_${inv.number}`;
  const previewDraft = draft || !released;
  const label = invoiceKindLabel(inv.kind);
  const paymentBlock = !released && s ? invoicePaymentBlockReason(view, s) : null;

  async function renderPdf(doc: InvoiceSnapshot, asDraft: boolean) {
    flushSync(() => { setPrinted(doc); setPrintDraft(asDraft); setRender(true); });
    if (!ref.current) throw new Error("PDF nicht bereit");
    const heading = `${asDraft ? "Entwurf · " : ""}${invoiceKindLabel(doc.kind)} ${doc.number}`;
    const qr = doc.qr && invoicePayable(doc) ? doc.qr : null;
    return elementToPdf(ref.current, filename, qr ? async (pdf) => {
      const svg = new SwissQRBill(qrDataFromSnapshot(qr, doc.company), { language: "DE" }).toString();
      await appendQrBillPage(pdf, svg, `Zahlteil · ${heading}`);
    } : undefined);
  }

  async function makePdf() {
    if (released && inv.pdf_path) return downloadInvoicePdf(inv.pdf_path, `${filename}.pdf`);
    if (missingOriginal && inv.kind !== "storno") {
      return renderPdf(invoiceView(inv as InvoiceRecord, { job_type: job.job_type, site: "", billing_address: inv.billing_address ?? "" }), true);
    }
    return renderPdf(view, previewDraft);
  }

  async function ensureReleased() {
    if (released && inv.pdf_path) return { invoice: inv, file: await downloadInvoicePdf(inv.pdf_path, `${filename}.pdf`) };
    if (incomplete) {
      const file = await renderPdf(view, false);
      const saved = await completeInvoicePdf(inv as InvoiceRecord, file);
      onChange();
      return { invoice: saved, file: saved.pdf_path ? await downloadInvoicePdf(saved.pdf_path, `${filename}.pdf`) : file };
    }
    if (missingOriginal) throw new Error(INVOICE_ORIGINAL_MISSING);
    const [freshInvoice, freshJob, freshSettings, freshQuotations, freshInvoices] = await Promise.all([
      supabase.from("customer_invoices").select("*").eq("id", inv.id).maybeSingle(),
      supabase.from("jobs").select("*, customers(*)").eq("id", job.id).maybeSingle(),
      supabase.from("settings").select("*").maybeSingle(),
      supabase.from("quotations").select("*").eq("job_id", job.id),
      supabase.from("customer_invoices").select("*").eq("job_id", job.id),
    ]);
    if (freshInvoice.error || !freshInvoice.data || freshJob.error || !freshJob.data || freshSettings.error || !freshSettings.data
      || freshQuotations.error || !freshQuotations.data || freshInvoices.error || !freshInvoices.data) {
      throw new Error(INVOICE_MASTER_INCOMPLETE);
    }
    const current = freshInvoice.data as Invoice;
    if (invoiceStandChanged(current as InvoiceRecord, inv as InvoiceRecord)) {
      onChange();
      throw new Error(INVOICE_RELEASE_CONFLICT);
    }
    if (current.kind === "schluss" && !invoiceReleased(current) && hasAkontoDrafts(freshInvoices.data)) {
      onChange();
      throw new Error(INVOICE_AKONTO_DRAFTS);
    }
    if (akontoBasisChanged(current, freshInvoices.data)) {
      onChange();
      throw new Error(INVOICE_AKONTO_CHANGED);
    }
    const freshOffer = confirmedOffer(freshQuotations.data);
    const snapshot = liveSnapshot(current, freshJob.data as JobWithCustomer, freshSettings.data, freshOffer);
    const blocked = invoiceReleased(current) ? null : invoicePaymentBlockReason(snapshot, freshSettings.data);
    if (blocked) throw new Error(`${blocked} Bitte die Einstellungen prüfen.`);
    const file = await renderPdf(snapshot, false);
    try {
      const saved = await releaseCustomerInvoice(current as InvoiceRecord, snapshot, file);
      if (!saved.pdf_path) throw new Error(INVOICE_INCOMPLETE);
      onChange();
      return { invoice: saved, file: await downloadInvoicePdf(saved.pdf_path, `${filename}.pdf`) };
    } catch (e) {
      if (e instanceof Error && (e.message === INVOICE_RELEASE_CONFLICT || e.message === INVOICE_AKONTO_CHANGED || e.message === INVOICE_AKONTO_DRAFTS)) onChange();
      throw e;
    }
  }

  async function run(mode: "download" | "mail", previewFile?: File) {
    setBusy(true);
    const t = toast.loading(released && inv.pdf_path ? "Original-PDF wird geladen…" : "PDF wird erstellt…");
    try {
      const ready = previewFile && released && inv.pdf_path
        ? { invoice: inv, file: previewFile }
        : await ensureReleased();
      toast.dismiss(t);
      if (mode === "download") { downloadFile(ready.file); toast.success("PDF gespeichert"); return; }
      const mailView = parseInvoiceSnapshot(ready.invoice.snapshot) ?? view;
      const company = mailView.company.technician ? mailView.company : { ...mailView.company, technician: companyProfile(s).document.technician };
      await sendPdfByMail(ready.file, {
        to: mailView.recipient?.email ?? job.customers?.email,
        subject: `${invoiceKindLabel(ready.invoice.kind)} ${ready.invoice.number} – ${mailView.title}`,
        body: `${greeting(job.customers)}\n\n${invoiceMailText(mailView, ready.invoice.status)}\n\n${signature(signatureOf(company))}`,
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "PDF fehlgeschlagen", { id: t });
    } finally {
      setBusy(false);
    }
  }

  async function togglePaid() {
    if (cancelled || inv.kind === "storno" || !released) return;
    await payment.toggle();
  }
  async function markSent(sent: boolean) {
    if (!released || cancelled || inv.kind === "storno") return;
    setBusy(true);
    try {
      await setInvoiceSent(inv.id, sent);
      toast.success(sent ? "Als versendet markiert" : "Versandmarkierung zurückgenommen");
      onChange();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Versandstatus konnte nicht gespeichert werden.");
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!editable) return toast.error("Freigegebene Rechnungen können nicht gelöscht werden.");
    if (!confirm(`${label} ${inv.number} löschen?`)) return;
    const { error } = await supabase.from("customer_invoices").delete().eq("id", inv.id);
    if (error) return toast.error(error.message);
    onChange();
  }
  async function saveOpenInvoice(next: { invoice_date: string; due_date: string; billing_address: string | null; terms_text: string | null; net?: number }) {
    if (!editable) return toast.error("Freigegebene Rechnungen können nicht verändert werden.");
    const patch: Database["public"]["Tables"]["customer_invoices"]["Update"] = {
      invoice_date: next.invoice_date, due_date: next.due_date, billing_address: next.billing_address, terms_text: next.terms_text,
    };
    if (inv.kind === "akonto" && next.net != null) {
      if (!(next.net > 0)) return toast.error("Betrag eingeben");
      const totals = invoiceTotals(next.net, Number(inv.vat_rate));
      const line = Array.isArray(inv.lines) && inv.lines[0] && typeof inv.lines[0] === "object"
        ? { ...(inv.lines[0] as InvoiceLine), price: totals.net, amount: totals.net }
        : { kind: "akonto" as const, description: inv.title, qty: 1, unit: "", price: totals.net, amount: totals.net };
      Object.assign(patch, { lines: [line], net: totals.net, vat: totals.vat, total: totals.total, amount_due: totals.amountDue });
    }
    const { error } = await supabase.from("customer_invoices").update(patch).eq("id", inv.id);
    if (error) return toast.error(error.message);
    toast.success("Rechnung aktualisiert");
    setEditOpen(false);
    onChange();
  }
  async function storno() {
    const text = reason.trim();
    if (!text) return toast.error("Bitte einen Stornogrund angeben.");
    if (inv.kind === "akonto" && (invoices.data ?? []).some((i) => i.kind === "schluss" && invoiceReleased(i) && i.status !== "storniert")) {
      return toast.error(STORNO_AKONTO_BLOCKED);
    }
    setBusy(true);
    try {
      // The database assigns the GS number when it stores the credit note.
      const creditNumber = `GS-${new Date().getFullYear()}-000`;
      const original = parseInvoiceSnapshot(inv.snapshot) ?? invoiceView(inv as InvoiceRecord, view);
      const snapshot = buildStornoSnapshot(original, creditNumber, text, todayISO());
      const credit = await cancelCustomerInvoice(inv as InvoiceRecord, text, creditNumber, snapshot);
      const stored = parseInvoiceSnapshot(credit.snapshot) ?? { ...snapshot, number: credit.number, invoice_date: credit.invoice_date, due_date: credit.due_date };
      const file = await renderPdf(stored, false);
      await completeInvoicePdf(credit, file);
      toast.success("Rechnung storniert");
      setStornoOpen(false);
      setReason("");
      onChange();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Stornierung fehlgeschlagen");
    } finally {
      setBusy(false);
    }
  }

  const lines = shown.lines;
  const offerLines = lines.filter((l) => (l.kind === "arbeit" || l.kind === "material") && !l.extra);
  const extraLines = lines.filter((l) => (l.kind === "arbeit" || l.kind === "material") && l.extra);
  const akontoLines = lines.filter((l) => l.kind === "akonto");
  const rabatt = sumLines(lines.filter((l) => l.kind === "rabatt"));
  const texts = shown.rubric_texts;
  const custLines = (shown.billing_address || "–").split("\n");
  const payDaysInv = daysBetween(shown.invoice_date, shown.due_date);
  const pageDraft = printed ? printDraft : previewDraft;
  const pageLabel = invoiceKindLabel(shown.kind);
  const nothingDue = shown.payment_layout === 2 && shown.kind !== "storno" && !invoicePayable(shown);

  return (
    <div className={draft ? "" : "px-4 py-3"}>
      {!draft && <>
      <div className="flex items-start gap-3">
        {inv.kind !== "storno" && !cancelled && (released || paid) ? (
          <button type="button" onClick={() => void togglePaid()} disabled={!released || payment.saving} aria-label={paid ? "Als offen markieren" : "Als bezahlt markieren"} className="-ml-1 mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center disabled:opacity-60">
            {paid ? <CheckCircle2 className="h-5 w-5 text-success" /> : <Circle className="h-5 w-5 text-muted-foreground" />}
          </button>
        ) : <span className="mt-1 h-5 w-5 shrink-0" />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[15px] font-medium">
            <span>{label} <span className="text-muted-foreground tabular">{inv.number}</span></span>
            {inv.kind !== "storno" && <InvoiceStatusBadge status={invoiceStatus(inv)} />}
          </div>
          <div className="text-xs text-muted-foreground tabular">
            {formatISODate(inv.invoice_date)} · {cancelled ? "storniert" : paid ? `bezahlt${inv.paid_at ? ` am ${formatDate(inv.paid_at)}` : ""}` : `fällig ${formatISODate(inv.due_date)}`}{inv.sent_at ? " · versendet" : ""}{released ? "" : " · noch nicht freigegeben"}
          </div>
          <PaymentError error={payment.error} />
          {clarification && <ClarificationNote clarification={clarification} />}
          {paymentBlock && <p className="mt-1 text-xs text-destructive">{paymentBlock} Freigabe erst nach Korrektur in den <Link to="/einstellungen" className="font-medium text-primary">Einstellungen</Link>.</p>}
          {missingOriginal && inv.kind !== "storno" && <p className="mt-1 text-xs text-muted-foreground">{INVOICE_ORIGINAL_MISSING}</p>}
          {incomplete && <p className="mt-1 text-xs text-muted-foreground">{INVOICE_INCOMPLETE}</p>}
          {inv.kind === "storno" && <p className="mt-1 text-xs text-muted-foreground">Korrekturbeleg{view.cancels_number ? ` zu ${view.cancels_number}` : ""}{inv.cancel_reason ? ` · ${inv.cancel_reason}` : ""}</p>}
          {cancelled && inv.cancel_reason && <p className="mt-1 text-xs text-muted-foreground">Storniert: {inv.cancel_reason}</p>}
        </div>
        <span className="shrink-0 text-[15px] font-semibold tabular">{formatCHF(Number(inv.amount_due))}</span>
      </div>
      <div className="mt-2 flex gap-1.5 pl-8">
        <button disabled={busy || (missingOriginal && inv.kind !== "storno") || (!released && (!s || settings.isError))} onClick={() => void run("download")} className="flex h-9 items-center gap-1.5 rounded-full border border-border px-3 text-sm font-medium disabled:opacity-50"><Download className="h-4 w-4 text-primary" />PDF</button>
        <button disabled={busy || (missingOriginal && inv.kind !== "storno") || incomplete || (!released && (!s || settings.isError))} onClick={() => void run("mail")} className="flex h-9 items-center gap-1.5 rounded-full border border-border px-3 text-sm font-medium disabled:opacity-50"><Mail className="h-4 w-4 text-primary" />E-Mail</button>
        {editable && (inv.kind === "akonto" || job.job_type === "service") && (
          <button type="button" onClick={() => setEditOpen(true)} className="flex h-9 items-center rounded-full px-3 text-sm font-medium">Konditionen</button>
        )}
        {editable && <button onClick={() => void remove()} aria-label="Löschen" className="ml-auto flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground active:bg-destructive/10"><Trash2 className="h-4 w-4" /></button>}
        {released && !cancelled && inv.kind === "akonto" && (
          <button type="button" disabled={busy} onClick={() => void markSent(!inv.sent_at)} className="flex h-9 items-center rounded-full px-3 text-sm font-medium disabled:opacity-50">
            {inv.sent_at ? "Versand zurücknehmen" : "Als versendet markieren"}
          </button>
        )}
        {released && !cancelled && inv.kind === "schluss" && inv.sent_at && (
          <button type="button" disabled={busy} onClick={() => void markSent(false)} className="flex h-9 items-center rounded-full px-3 text-sm font-medium disabled:opacity-50">
            Versand zurücknehmen
          </button>
        )}
        {released && !cancelled && inv.kind !== "storno" && (
          <button type="button" onClick={() => setStornoOpen(true)} className="ml-auto flex h-9 items-center rounded-full px-3 text-sm font-medium text-destructive">Stornieren</button>
        )}
      </div>
      </>}
      <div className={draft ? "" : "mt-3"}>
        <PdfPreview
          title={previewDraft ? `${label} · Entwurf` : `${label} ${inv.number}`}
          description={previewDraft ? "Unverbindlicher Entwurf. Die Rechnung wird erst beim Download oder Versand gesichert." : missingOriginal ? INVOICE_ORIGINAL_MISSING : "Gesichertes Original dieser Rechnung."}
          makeFile={makePdf}
          {...(!draft && (!missingOriginal || inv.kind === "storno") ? { onMail: (file: File) => run("mail", file) } : {})}
          draft={previewDraft}
          disabled={disabled || busy || settings.isLoading}
        />
      </div>
      {render && (
        <div aria-hidden style={{ position: "fixed", left: "-10000px", top: 0, width: "190mm" }}>
          <style>{SERVICE_REPORT_CSS}</style>
          <div ref={ref} className="sr-page" style={{ background: "#fff", padding: "0" }}>
            <DocumentHeader company={shown.company} />
            <h1 className="sr-title">{pageDraft ? `Entwurf · ${pageLabel}` : pageLabel}</h1>
            <p className="sr-sub">{shown.title}</p>
            <div className="sr-grid">
              <div className="sr-box">
                <h3>Rechnungsadresse</h3>
                <p style={{ margin: 0 }}>{custLines.map((l, i) => <span key={i}>{l}<br /></span>)}</p>
              </div>
              <div className="sr-box">
                <h3>Rechnung</h3>
                <dl>
                  <dt>Rechnungsnr.:</dt><dd>{shown.number}</dd>
                  <dt>Datum:</dt><dd>{formatISODate(shown.invoice_date)}</dd>
                  {shown.kind !== "storno" && !nothingDue && <><dt>Zahlbar bis:</dt><dd>{formatISODate(shown.due_date)}</dd></>}
                  <dt>Objekt:</dt><dd>{shown.site || "–"}</dd>
                  {shown.job_type !== "service" && shown.offer_number && <><dt>Offerte:</dt><dd>{shown.offer_version ? `${shown.offer_number} · Version ${shown.offer_version}` : shown.offer_number}</dd></>}
                  {shown.job_type === "service" && shown.report_number && <><dt>Rapport:</dt><dd>{shown.report_number}</dd></>}
                  {shown.cancels_number && <><dt>Bezug:</dt><dd>{shown.cancels_number}</dd></>}
                </dl>
              </div>
            </div>
            {shown.job_type === "service" ? <>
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
                {extraLines.length > 0 && shown.job_type !== "service" && <tr><td>Nachverrechnung:</td><td className="num">{formatCHF(sumLines(extraLines))}</td></tr>}
                <tr><td>Total netto:</td><td className="num">{formatCHF(shown.net)}</td></tr>
                <tr><td>MWST {shown.vat_rate}%:</td><td className="num">{formatCHF(shown.vat)}</td></tr>
                {shown.rounding !== 0 && <tr><td>Zwischentotal inkl. MWST:</td><td className="num">{formatCHF(round2(shown.net + shown.vat))}</td></tr>}
                {shown.rounding !== 0 && <tr><td>Rundungsdifferenz:</td><td className="num">{formatCHF(shown.rounding)}</td></tr>}
                <tr><td>Total inkl. MWST:</td><td className="num">{formatCHF(shown.total)}</td></tr>
                {shown.akonto_deducted !== 0 && <tr><td>{shown.akonto_deducted > 0 ? "abzüglich Akontozahlungen:" : "Akontozahlungen aufgehoben:"}</td><td className="num">{shown.akonto_deducted > 0 ? `− ${formatCHF(shown.akonto_deducted)}` : formatCHF(-shown.akonto_deducted)}</td></tr>}
                <tr className="grand"><td>{shown.kind === "storno" ? "Stornobetrag:" : "Zu bezahlen:"}</td><td className="num">{formatCHF(shown.amount_due)}</td></tr>
              </tbody></table>
            </div>
            <p style={{ marginTop: 14 }}>
              {shown.terms_text && <>{shown.terms_text}<br /></>}
              {shown.cancel_reason && <>Stornogrund: {shown.cancel_reason}<br /></>}
              {shown.kind === "storno"
                ? <>Die ursprüngliche Forderung{shown.cancels_number ? ` aus ${shown.cancels_number}` : ""} ist aufgehoben. Es ist kein Betrag zu zahlen.</>
                : nothingDue
                ? <>Es ist kein Betrag zu zahlen. Vielen Dank für Ihren Auftrag.</>
                : <>Zahlbar innert {payDaysInv} Tagen bis {formatISODate(shown.due_date)}.{shown.qr ? " Der QR-Einzahlungsschein befindet sich auf der letzten Seite." : ""} Vielen Dank für Ihren Auftrag.</>}
            </p>
            <footer className="sr-foot"><span>{shown.company.name}</span><span>{shown.number}</span></footer>
          </div>
        </div>
      )}
      <OpenInvoiceSheet
        open={editOpen}
        invoice={inv}
        job={job}
        onClose={() => setEditOpen(false)}
        onSave={(next) => void saveOpenInvoice(next)}
      />
      <Sheet open={stornoOpen} onOpenChange={setStornoOpen}>
        <SheetContent side="bottom" className="rounded-t-2xl">
          <SheetHeader><SheetTitle>Rechnung stornieren</SheetTitle></SheetHeader>
          <div className="space-y-4 p-4 pt-0">
            <p className="text-sm text-muted-foreground">Die Originalrechnung und ihr PDF bleiben erhalten. Danach kann eine korrigierte Rechnung erstellt werden.</p>
            <Field label="Stornogrund">
              <Textarea className="min-h-24 text-base" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="z.B. falscher Betrag" />
            </Field>
            <button disabled={busy || !reason.trim()} onClick={() => void storno()} className="flex h-12 w-full items-center justify-center rounded-xl bg-primary text-[15px] font-semibold text-primary-foreground disabled:opacity-50">
              Stornierung bestätigen
            </button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function OpenInvoiceSheet({ open, invoice, job, onClose, onSave }: {
  open: boolean; invoice: Invoice; job: JobWithCustomer; onClose: () => void;
  onSave: (next: { invoice_date: string; due_date: string; billing_address: string | null; terms_text: string | null; net?: number }) => void;
}) {
  const [date, setDate] = useState(invoice.invoice_date);
  const [days, setDays] = useState(String(daysBetween(invoice.invoice_date, invoice.due_date)));
  const [addr, setAddr] = useState(invoice.billing_address ?? "");
  const [terms, setTerms] = useState(invoice.terms_text ?? "");
  const [net, setNet] = useState(String(invoice.net));
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setDate(invoice.invoice_date);
      setDays(String(daysBetween(invoice.invoice_date, invoice.due_date)));
      setAddr(invoice.billing_address ?? customerAddressText(job.customers));
      setTerms(invoice.terms_text ?? "");
      setNet(String(invoice.net));
    }
  }
  const d = Math.max(0, Number(days) || 0);
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="max-h-[92vh] overflow-y-auto rounded-t-2xl">
        <SheetHeader><SheetTitle>{invoiceKindLabel(invoice.kind)} {invoice.number}</SheetTitle></SheetHeader>
        <div className="space-y-4 p-4 pt-0">
          {invoice.kind === "akonto" && (
            <Field label="Betrag netto CHF">
              <Input className="h-12 text-base tabular" type="number" inputMode="decimal" aria-label="Betrag netto CHF" value={net} onChange={(e) => setNet(e.target.value)} />
            </Field>
          )}
          <Field label="Rechnungsdatum">
            <Input className="h-12 text-base" type="date" aria-label="Rechnungsdatum" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Zahlungsfrist">
            <Input className="h-12 text-base tabular" type="number" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} aria-label="Tage" />
            <p className="mt-1 text-xs text-muted-foreground">Zahlbar bis {formatISODate(addDays(date, d))}</p>
          </Field>
          <Field label="Rechnungsadresse">
            <Textarea className="min-h-24 text-base" value={addr} onChange={(e) => setAddr(e.target.value)} />
          </Field>
          <Field label="Bemerkung / Konditionen (optional)">
            <Textarea className="min-h-20 text-base" aria-label="Bemerkung / Konditionen" value={terms} onChange={(e) => setTerms(e.target.value)} />
          </Field>
          <button
            disabled={!date}
            onClick={() => onSave({
              invoice_date: date, due_date: addDays(date, d),
              billing_address: addr.trim() || customerAddressText(job.customers) || null,
              terms_text: terms.trim() || null,
              ...(invoice.kind === "akonto" ? { net: Number(net) || 0 } : {}),
            })}
            className="flex h-12 w-full items-center justify-center rounded-xl bg-primary text-[15px] font-semibold text-primary-foreground disabled:opacity-50"
          >
            Speichern
          </button>
        </div>
      </SheetContent>
    </Sheet>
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
