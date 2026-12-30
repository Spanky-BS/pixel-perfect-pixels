import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileText, FileUp, CheckCircle2, Camera, Mic, Pencil } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { TablesUpdate } from "@/integrations/supabase/types";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Field } from "@/components/CustomerForm";
import { DocumentList, NotesList, PhotoGallery } from "@/components/job/CaptureSection";
import { ServiceAiCapture } from "@/components/job/ServiceAiCapture";
import { VoiceRecorder } from "@/components/job/VoiceRecorder";
import { VoiceTimeReview } from "@/components/job/VoiceTimeReview";
import { ALREADY_SAVED, saveServiceCapture } from "@/lib/batch-save";
import { JobHints } from "@/components/job/JobHints";
import type { HintSnapshot } from "@/lib/job-hints";
import {
  ServiceExtras,
  ServiceLabour,
  ServiceMaterial,
  ServiceOrder,
  ServiceVehicleFee,
  SignaturePad,
  useServiceTotals,
} from "@/components/job/ServiceSections";
import { Row } from "@/components/job/Kalkulation";
import { ServiceReportAction } from "@/components/job/ServiceReport";
import { address, customerName, defaultTechnician, displayServiceStatus, formatCHF, formatDate, signedUrls, uploadMedia, type Customer, type Job } from "@/lib/app";
import { isTravelLabour, serviceBill, serviceInvoiceLines, serviceInvoiceLabelsChanged } from "@/lib/service-billing";
import { confirmMissingServiceDefaults, extrasForServiceDocuments } from "@/lib/service-defaults";
import { invalidateServiceSignature } from "@/lib/service-report-issue";
import { activeServiceSignaturePath, serviceReportPerformanceHash } from "@/lib/service-report-state";
import { documentRateBlockReason, hoursError, settingsHourlyRate } from "@/lib/money";
import { customerAddressText } from "@/lib/job-party";
import { InvoiceRow, invoiceDraft, useCustomerInvoices } from "@/components/job/Rechnung";
import { JobCloseBar } from "@/components/job/JobCloseBar";
import { useInvoiceCreate } from "@/components/job/useInvoiceCreate";
import { BILLING_LOAD_FAILED, INVOICE_ALREADY_EXISTS, loaded, loadedJob, readBillingData, readInvoiceJob, type NewInvoice } from "@/lib/invoice-create";
import { addDays, ibanStatus, invoiceTotals, sumLines, todayISO } from "@/lib/customer-invoice";
import { invoiceEditable, settingsPaymentIssue } from "@/lib/invoice-snapshot";
import { cancelJob, isActiveJob } from "@/lib/lifecycle";
import { invalidateJobDocuments, settingsQuery } from "@/lib/queries";
import { StepBar } from "@/components/job/StatusStepper";
import { WorkflowGuide } from "@/components/job/WorkflowGuide";
import { serviceGuidance } from "@/lib/workflow-guidance";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";

type Section = "auftrag" | "erfassung" | "abrechnung";
const SECTIONS: [Section, string][] = [
  ["auftrag", "Auftrag"],
  ["erfassung", "Vor Ort"],
  ["abrechnung", "Abrechnung"],
];

type ServiceJob = Job & { customers?: Customer | null };

export function ServiceJobView({
  job,
  onUpload,
  onCamera,
  onVoice,
  onText,
  onPhotoFiles,
  startWithBilling = false,
}: {
  job: ServiceJob;
  startWithBilling?: boolean;
  onUpload: () => void;
  onCamera: () => void;
  onVoice: () => void;
  onText: () => void;
  onPhotoFiles: (files: FileList | File[] | null) => Promise<void> | void;
  onDeleted: () => void;
}) {
  const [section, setSection] = useState<Section>(startWithBilling ? "abrechnung" : "auftrag");
  const qc = useQueryClient();
  const settings = useQuery(settingsQuery());
  const [labourStart, setLabourStart] = useState<"work" | null>(null);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceReview, setVoiceReview] = useState<string | null>(null);
  const [matStart, setMatStart] = useState(false);
  const [extraStart, setExtraStart] = useState<string | null>(null);
  const [vehicleStart, setVehicleStart] = useState(false);
  const totals = useServiceTotals(job.id);
  const invoices = useCustomerInvoices(job.id);
  const st = displayServiceStatus(job.status);
  const billed = (invoices.data ?? []).some((i) => i.status !== "storniert") || st === "Verrechnet";
  const doneMap: Record<Section, boolean> = {
    auftrag: !!(job.customer_request || job.problem_description || job.customer_id),
    erfassung: st === "Erledigt" || st === "Verrechnet",
    abrechnung: billed,
  };
  const hintSnapshot: HintSnapshot | null = totals.lab.data && totals.mat.data ? {
    stage: "regie",
    hasCustomer: !!job.customer_id,
    labour: totals.lab.data.map((r) => ({ description: String(r["description"] ?? ""), hours: Number(r["hours"]), rate: Number(r["hourly_rate"]) })),
    material: totals.mat.data.map((r) => ({ description: String(r["description"] ?? ""), quantity: Number(r["quantity"]), price: Number(r["sales_price"]) })),
  } : null;
  const serviceSteps = SECTIONS.map(([k, l]) => ({ key: k, label: l, done: doneMap[k] }));
  const previous = SECTIONS[SECTIONS.findIndex(([key]) => key === section) - 1]?.[0];

  return (
    <>
      <div className="sticky top-14 z-20 -mx-4 bg-background px-4 py-2">
        <StepBar label="Service-Phasen" fill steps={serviceSteps} selected={section} onSelect={(k) => setSection(k as Section)} />
      </div>
      {section === "auftrag" && <ServiceAuftrag job={job} />}
      {section === "erfassung" && (
        <div className="space-y-6">
          <ServiceAiCapture jobId={job.id} onPhotoFiles={onPhotoFiles} />

          <section className="space-y-1">
            <div className="flex items-start justify-between gap-3">
              <h2 className="min-w-0 flex-1 text-base font-semibold leading-snug">Ausgeführte Arbeiten & Arbeitszeit</h2>
              <div className="flex shrink-0 items-center gap-3">
                <button type="button" className="inline-flex h-10 items-center text-sm font-medium text-primary" onClick={() => setVoiceOpen(true)}>
                  Per Sprache
                </button>
                <button type="button" className="inline-flex h-10 items-center text-sm font-medium text-primary" onClick={() => setLabourStart("work")}>
                  + Hinzufügen
                </button>
              </div>
            </div>
            <div className="rounded-lg border border-border/80 bg-card px-3">
              <ServiceLabour jobId={job.id} hideQuickActions startWith={labourStart} onStarted={() => setLabourStart(null)} />
            </div>
          </section>

          <section className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold">Material</h2>
              <button type="button" className="inline-flex h-10 items-center text-sm font-medium text-primary" onClick={() => setMatStart(true)}>
                + Hinzufügen
              </button>
            </div>
            <div className="rounded-lg border border-border/80 bg-card px-3">
              <ServiceMaterial jobId={job.id} hideQuickActions startWith={matStart} onStarted={() => setMatStart(false)} />
            </div>
          </section>

          <section className="space-y-1">
            <div className="flex items-start justify-between gap-3">
              <h2 className="min-w-0 flex-1 text-base font-semibold leading-snug">Fahrzeugpauschale / Zusatzkosten</h2>
              <button type="button" className="inline-flex h-10 shrink-0 items-center text-sm font-medium text-primary" onClick={() => setExtraStart("Sonstiges")}>
                + Hinzufügen
              </button>
            </div>
            <div className="rounded-lg border border-border/80 bg-card px-3">
              <ServiceVehicleFee jobId={job.id} startEdit={vehicleStart} onStarted={() => setVehicleStart(false)} proposeDefaults={!billed && st !== "Erledigt" && st !== "Abgesagt"} />
              <ServiceExtras jobId={job.id} hideQuickActions startWith={extraStart} onStarted={() => setExtraStart(null)} proposeDefaults={!billed && st !== "Erledigt" && st !== "Abgesagt"} />
            </div>
          </section>

          {!billed && <JobHints jobId={job.id} stage="regie" snapshot={hintSnapshot} />}

          <section className="space-y-3">
            <h2 className="text-base font-semibold">Fotos & Dokumentation</h2>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="flex h-12 items-center justify-center gap-2 rounded-lg border bg-card text-sm font-medium" onClick={onCamera}>
                <Camera className="h-4 w-4" /> Foto
              </button>
              <button type="button" className="flex h-12 items-center justify-center gap-2 rounded-lg border bg-card text-sm font-medium" onClick={onUpload}>
                <FileUp className="h-4 w-4" /> Datei
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" className="flex h-11 items-center justify-center gap-1.5 text-sm font-medium text-muted-foreground" onClick={onVoice}>
                <Mic className="h-4 w-4" /> Sprachnotiz
              </button>
              <button type="button" className="flex h-11 items-center justify-center gap-1.5 text-sm font-medium text-muted-foreground" onClick={onText}>
                <FileText className="h-4 w-4" /> Textnotiz
              </button>
            </div>
            <PhotoGallery jobId={job.id} variant="service" hideEmpty />
            <NotesList jobId={job.id} hideEmpty />
            <DocumentList jobId={job.id} hideEmpty />
          </section>
          <ServiceRapport job={job} />
        </div>
      )}
      {section === "abrechnung" && <ServiceBilling job={job} />}
      {isActiveJob(job) && <WorkflowGuide step={section} action={serviceGuidance(section, (invoices.data ?? []).some((invoice) => invoice.kind === "schluss" && invoice.status !== "storniert"))} {...(previous ? { previous } : {})} onSelect={(key) => setSection(key as Section)} />}
      <Sheet open={voiceOpen} onOpenChange={setVoiceOpen}>
        <SheetContent side="bottom" className="rounded-t-2xl">
          <SheetHeader><SheetTitle>Arbeitszeit per Sprache</SheetTitle></SheetHeader>
          <div className="p-4 pt-0">
            <p className="mb-2 text-sm text-muted-foreground">Z. B. «eineinhalb Stunden, Siphon ersetzt» oder «45 Minuten Dichtung gewechselt»</p>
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
                technician={defaultTechnician(settings.data)}
                showDate={false}
                onCancel={() => setVoiceReview(null)}
                onConfirm={async (rows, meta) => {
                  const rate = settingsHourlyRate(settings.data, "service");
                  if (rate == null) throw new Error("Stundenansatz aus den Einstellungen prüfen");
                  const startAt = new Date().toISOString();
                  const labour = rows.map((row) => {
                    const hoursErr = hoursError(row.hours, { requirePositive: true });
                    if (hoursErr) throw new Error(hoursErr);
                    return { description: row.activity || "Service Sanitär", hours: row.hours, hourly_rate: rate, technician: meta.technician, start_at: startAt };
                  });
                  const replayed = await saveServiceCapture(job.id, meta.operationId, { labour });
                  qc.invalidateQueries({ queryKey: ["service_labour_entries", job.id] });
                  toast.success(replayed ? ALREADY_SAVED : rows.length === 1 ? "Arbeitszeit erfasst" : `${rows.length} Arbeitszeiten erfasst`);
                  setVoiceReview(null);
                }}
              />
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

function ServiceAuftrag({ job }: { job: ServiceJob }) {
  const [editing, setEditing] = useState(false);
  const c = job.customers;
  const person = [c?.first_name, c?.last_name].filter(Boolean).join(" ");
  const wish = (job.customer_request || job.problem_description || "").trim();
  const showProblem = !!(
    job.problem_description?.trim() &&
    job.customer_request?.trim() &&
    job.customer_request.trim() !== job.problem_description.trim()
  );

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3 pt-1">
        <div>
          <h2 className="text-lg font-semibold">Auftrag</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">Briefing vor dem Einsatz</p>
        </div>
        <button
          type="button"
          className="inline-flex h-10 shrink-0 items-center gap-1.5 px-2 text-sm font-medium text-primary"
          onClick={() => setEditing(true)}
        >
          <Pencil className="h-4 w-4" /> Bearbeiten
        </button>
      </div>

      <section className="bg-card">
        <h3 className="px-0 pb-2 text-sm font-semibold text-muted-foreground">Auftragsinformationen</h3>
        <dl className="border-y border-border/80">
          <InfoRow label="Kunde">
            {c ? (
              <Link to="/kunden/$id" params={{ id: c.id }} className="font-medium text-primary">
                {customerName(c)}
              </Link>
            ) : (
              "Ohne Kunde"
            )}
          </InfoRow>
          <InfoRow label="Einsatzort">
            {address(job) ? (
              <a href={`https://maps.apple.com/?q=${encodeURIComponent(address(job))}`} className="font-medium">
                {address(job)}
              </a>
            ) : (
              "–"
            )}
          </InfoRow>
          <InfoRow label="Kontakt">
            {c?.phone || (c?.company_name && person) ? (
              <span className="font-medium">
                {c?.company_name && person ? <span>{person}{c.phone ? " · " : ""}</span> : null}
                {c?.phone ? <a href={`tel:${c.phone}`} className="text-primary">{c.phone}</a> : null}
              </span>
            ) : (
              "–"
            )}
          </InfoRow>
          <InfoRow label="Termin">
            {job.appointment_at ? formatDate(job.appointment_at, true).replace(",", " ·") : "Noch nicht gesetzt"}
          </InfoRow>
          {job.report_number && <InfoRow label="Rapport">{job.report_number}</InfoRow>}
        </dl>

        <div className="space-y-1.5 py-4">
          <h3 className="text-sm font-semibold text-muted-foreground">Kundenwunsch</h3>
          {wish ? (
            <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{showProblem ? job.customer_request : wish}</p>
          ) : (
            <p className="text-sm text-muted-foreground">Noch kein Kundenwunsch erfasst.</p>
          )}
          {showProblem && (
            <div className="space-y-1 pt-3">
              <h4 className="text-sm font-medium text-muted-foreground">Problem</h4>
              <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{job.problem_description}</p>
            </div>
          )}
        </div>

        <div className="space-y-1.5 border-t border-border/80 py-4">
          <h3 className="text-sm font-semibold text-muted-foreground">Interne Notiz</h3>
          {job.internal_notes?.trim() ? (
            <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{job.internal_notes}</p>
          ) : (
            <p className="text-sm text-muted-foreground">Keine interne Notiz.</p>
          )}
        </div>
      </section>

      <Sheet open={editing} onOpenChange={setEditing}>
        <SheetContent side="bottom" className="max-h-[92vh] overflow-y-auto rounded-t-2xl">
          <SheetHeader><SheetTitle>Auftrag bearbeiten</SheetTitle></SheetHeader>
          <div className="p-4 pt-0">
            <ServiceOrder key={job.updated_at} job={job} onSaved={() => setEditing(false)} />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[6.75rem_1fr] items-baseline gap-x-3 border-b border-border/60 py-2.5 text-sm last:border-b-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function readServiceBilling(jobId: string) {
  return readBillingData(async () => {
    const [job, lab, mat, ext, invoices, settings] = await Promise.all([
      readInvoiceJob(jobId),
      supabase.from("service_labour_entries").select("*").eq("job_id", jobId).order("created_at"),
      supabase.from("service_material_entries").select("*").eq("job_id", jobId).order("created_at"),
      supabase.from("service_additional_costs").select("*").eq("job_id", jobId).order("created_at"),
      supabase.from("customer_invoices").select("*").eq("job_id", jobId),
      supabase.from("settings").select("*").maybeSingle(),
    ]);
    return { job: loadedJob(job), lab: loaded(lab), mat: loaded(mat), ext: loaded(ext), invoices: loaded(invoices), settings: loaded(settings) };
  });
}

export function ServiceBilling({ job }: { job: ServiceJob }) {
  const qc = useQueryClient();
  const settings = useQuery(settingsQuery());
  const t = useServiceTotals(job.id);
  const invoices = useCustomerInvoices(job.id);
  const s = settings.data;
  const vatRate = Number(s?.vat_rate ?? 8.1);
  const list = invoices.data ?? [];
  const billingExtras = extrasForServiceDocuments(t.ext.data ?? [], Number(s?.vehicle_fee ?? 0), job, list);
  const b = serviceBill(t.lab.data ?? [], t.mat.data ?? [], billingExtras, vatRate);
  const lines = serviceInvoiceLines(t.lab.data ?? [], t.mat.data ?? [], billingExtras);
  const totals = invoiceTotals(sumLines(lines), vatRate, 0);
  const inv = list.find((i) => i.kind === "schluss" && i.status !== "storniert");
  const editable = !!inv && invoiceEditable(inv);
  const outdated = editable && (Math.abs(Number(inv.amount_due) - totals.amountDue) >= 0.01 || serviceInvoiceLabelsChanged(inv.lines, lines));
  const iban = ibanStatus(s?.iban);
  const paymentIssue = iban === "ok" ? settingsPaymentIssue(s) : null;
  const refresh = () => {
    void invalidateJobDocuments(qc, job.id);
  };
  const creator = useInvoiceCreate(job.id, () => invalidateJobDocuments(qc, job.id));
  const busy = creator.saving;
  const billingReady = [t.lab, t.mat, t.ext, invoices, settings].every((q) => q.data != null && !q.isError);
  const amounts = { lines: lines as never, net: totals.net, vat_rate: vatRate, vat: totals.vat, total: totals.total, akonto_deducted: 0, amount_due: totals.amountDue };

  useEffect(() => {
    let live = true;
    void confirmMissingServiceDefaults(job.id).then((changed) => {
      if (live && changed) void qc.invalidateQueries({ queryKey: ["service_additional_costs", job.id] });
    }).catch((e) => { if (live) toast.error(e instanceof Error ? e.message : "Pauschalen konnten nicht bestätigt werden."); });
    return () => { live = false; };
  }, [job.id, qc]);

  async function create() {
    await creator.create("Rechnung erstellt", async (): Promise<NewInvoice | null> => {
      const stop = (message: string) => { toast.error(message); return null; };
      try {
        await confirmMissingServiceDefaults(job.id);
      } catch {
        return stop(BILLING_LOAD_FAILED);
      }
      const fresh = await readServiceBilling(job.id);
      if (fresh.invoices.some((i) => i.kind === "schluss" && i.status !== "storniert")) {
        refresh();
        return stop(INVOICE_ALREADY_EXISTS);
      }
      const freshVat = Number(fresh.settings.vat_rate ?? 8.1);
      const bill = serviceBill(fresh.lab, fresh.mat, fresh.ext, freshVat);
      const blocked = documentRateBlockReason(bill.unresolvedRates, bill.invalidQuantities);
      if (blocked) return stop(blocked);
      const freshLines = serviceInvoiceLines(fresh.lab, fresh.mat, fresh.ext);
      if (!freshLines.length) return stop("Noch keine Arbeit oder kein Material erfasst");
      const sum = invoiceTotals(sumLines(freshLines), freshVat, 0);
      const today = todayISO();
      const days = Number(fresh.settings.invoice_payment_days ?? 30);
      return {
        kind: "schluss", title: fresh.job.title,
        invoice_date: today, due_date: addDays(today, days),
        billing_address: customerAddressText(fresh.job.customers) || null,
        lines: freshLines, net: sum.net, vat_rate: freshVat, vat: sum.vat, total: sum.total, akonto_deducted: 0, amount_due: sum.amountDue,
      };
    });
  }
  async function recalc() {
    if (!inv || !invoiceEditable(inv)) return;
    if (!billingReady) return toast.error(BILLING_LOAD_FAILED);
    const blocked = documentRateBlockReason(b.unresolvedRates, b.invalidQuantities);
    if (blocked) return toast.error(blocked);
    if (!confirm("Rechnung mit den aktuellen Positionen neu berechnen?")) return;
    const { error } = await supabase.from("customer_invoices").update(amounts).eq("id", inv.id);
    if (error) return toast.error(error.message);
    toast.success("Rechnung aktualisiert");
    refresh();
  }

  return (
    <section data-workflow-target="service-billing" tabIndex={-1} className="space-y-3 rounded-xl border bg-card p-4">
      <h2 className="section-title">Abrechnung</h2>
      <p className="text-sm text-muted-foreground">Aus den erfassten Regie-Positionen (Ist-Werte).</p>
      <Row label={`Arbeit (${b.workHours} h)`} value={formatCHF(b.workCHF)} />
      <Row label="Material" value={formatCHF(b.materialCHF)} />
      <Row label="Fahrzeugpauschale" value={formatCHF(b.vehicleCHF)} />
      <Row label="Zusatzkosten" value={formatCHF(b.extrasCHF)} />
      <div className="border-t pt-2">
        <Row label="Zwischensumme" value={formatCHF(totals.net)} />
        <Row label={`MWST ${vatRate}%`} value={formatCHF(totals.vat)} />
        {totals.roundingDiff !== 0 && <Row label="Rundungsdifferenz" value={formatCHF(totals.roundingDiff)} />}
        <Row label="Total CHF" value={formatCHF(totals.total)} bold />
      {b.unresolvedRates > 0 && <p className="text-xs text-muted-foreground">{b.unresolvedRates} Arbeitsposition ohne gültigen Stundenansatz – vor der Rechnung klären.</p>}
      {b.invalidQuantities > 0 && <p className="text-xs text-muted-foreground">{b.invalidQuantities} Position mit negativen Stunden, Mengen oder Beträgen – vor der Rechnung korrigieren.</p>}
      </div>
      {s && iban !== "ok" && (
        <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
          Ohne gültige IBAN kann die Rechnung nicht freigegeben werden. <Link to="/einstellungen" className="font-medium text-primary">IBAN erfassen</Link>
        </p>
      )}
      {paymentIssue && (
        <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
          {paymentIssue} <Link to="/einstellungen" className="font-medium text-primary">Prüfen</Link>
        </p>
      )}
      {list.length > 0 && (
        <div className="list-group -mx-4 border-t">
          {list.map((row) => <InvoiceRow key={row.id} inv={row} job={job} onChange={refresh} />)}
          {inv && outdated && (
            <div className="px-4 pb-1">
              <Button variant="outline" className="h-11 w-full" onClick={() => void recalc()}>Positionen geändert – Rechnung neu berechnen</Button>
            </div>
          )}
        </div>
      )}
      {!inv && (
        <>
        <InvoiceRow inv={invoiceDraft({ job_id: job.id, title: job.title, ...amounts, due_date: addDays(todayISO(), Number(s?.invoice_payment_days ?? 30)) })} job={job} onChange={() => {}} draft disabled={busy || !lines.length || t.lab.isLoading || t.mat.isLoading || t.ext.isLoading} />
        <Button data-workflow-target="service-invoice" className="h-12 w-full bg-workflow text-workflow-foreground hover:bg-workflow/90 font-semibold" disabled={busy} onClick={() => void create()}>
          <FileText className="h-4 w-4" /> QR-Rechnung erstellen
        </Button>
        </>
      )}
      <JobCloseBar job={job} invoices={list} />
    </section>
  );
}

function ServiceRapport({ job }: { job: ServiceJob }) {
  const qc = useQueryClient();
  const settings = useQuery(settingsQuery());
  const t = useServiceTotals(job.id);
  const invoices = useCustomerInvoices(job.id);
  const [notes, setNotes] = useState(job.completion_notes ?? "");
  const [sigOpen, setSigOpen] = useState(false);
  const proposedExtras = extrasForServiceDocuments(t.ext.data ?? [], Number(settings.data?.vehicle_fee ?? 0), job, invoices.data ?? []);
  const signaturePath = activeServiceSignaturePath(job, serviceReportPerformanceHash({
    job: { ...job, completion_notes: notes },
    customer: job.customers ?? null,
    labour: t.lab.data ?? [],
    material: t.mat.data ?? [],
    extras: proposedExtras,
  }));
  const sig = useQuery({
    queryKey: ["sig", signaturePath],
    enabled: !!signaturePath,
    queryFn: async () => (await signedUrls([signaturePath!]))[signaturePath!] ?? null,
  });
  const status = displayServiceStatus(job.status);
  const vatRate = Number(settings.data?.vat_rate ?? 8.1);
  const b = serviceBill(t.lab.data ?? [], t.mat.data ?? [], proposedExtras, vatRate);
  const work = (t.lab.data ?? []).filter((r) => !isTravelLabour(r));
  const warnings = [
    !work.length ? "Keine Arbeitszeit erfasst" : null,
    b.unresolvedRates > 0 ? "Stundenansatz fehlt oder ist ungültig" : null,
    b.invalidQuantities > 0 ? "Negative Stunden, Mengen oder Beträge sind ungültig" : null,
  ].filter(Boolean) as string[];

  async function patch(v: TablesUpdate<"jobs">) {
    const { error } = await supabase.from("jobs").update(v).eq("id", job.id);
    if (error) throw error;
    qc.invalidateQueries({ queryKey: ["job", job.id] });
    qc.invalidateQueries({ queryKey: ["jobs"] });
  }

  async function markDone() {
    await confirmMissingServiceDefaults(job.id);
    qc.invalidateQueries({ queryKey: ["service_additional_costs", job.id] });
    await patch({ status: "Erledigt", completion_notes: notes, lifecycle_status: "active", completed_at: new Date().toISOString() });
    toast.success("Auftrag erledigt – bleibt in den aktiven Aufträgen");
  }
  async function markCancelled() {
    if (!confirm("Auftrag absagen und ins Archiv verschieben?")) return;
    await cancelJob(job.id, null);
    await patch({ status: "Abgesagt" });
    toast.success("Auftrag abgesagt");
  }

  return (
    <div className="space-y-4 border-t pt-5">
      <div>
        <h2 className="section-title">Rapport & Unterschrift</h2>
        <p className="mt-1 text-sm text-muted-foreground">Vor der Abrechnung den Rapport prüfen und bei Bedarf unterschreiben lassen.</p>
      </div>
      <Field label="Rapportnotiz">
        <Textarea className="min-h-24 text-base" value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => {
          if (notes === (job.completion_notes ?? "")) return;
          void patch({ completion_notes: notes }).then(() => invalidateServiceSignature(job.id)).catch((e) => toast.error(e instanceof Error ? e.message : "Fehler"));
        }} />
      </Field>
      {job.report_number && (
        <section className="rounded-xl border bg-card p-4 text-sm">
          <p><span className="font-semibold">Rapportnummer: </span>{job.report_number}</p>
        </section>
      )}
      <section className="space-y-2">
        <h2 className="section-title">Unterschrift Kunde (optional)</h2>
        {sig.data ? <img src={sig.data} alt="Unterschrift" className="h-32 w-full rounded-xl border bg-card object-contain" /> : null}
        <Button variant="outline" className="h-12 w-full" onClick={() => setSigOpen(true)}>{signaturePath ? "Neu unterschreiben" : "Unterschrift erfassen"}</Button>
      </section>
      <section data-workflow-target="service-complete" tabIndex={-1} className="space-y-4">
      <ServiceReportAction job={job} />
      {warnings.length > 0 && (
        <div className="space-y-1 rounded-lg border border-warning bg-warning/15 p-3 text-sm">
          {warnings.map((w) => <p key={w}>{w}</p>)}
        </div>
      )}
      <section className="rounded-xl border bg-card p-4">
        <Row label="Zu verrechnen" value={formatCHF(b.total)} bold />
      </section>
      {(status === "Erledigt" || status === "Verrechnet") && <p className="flex items-center gap-2 text-sm text-muted-foreground"><CheckCircle2 className="h-4 w-4" /> Vor-Ort-Arbeit erledigt{status === "Verrechnet" ? " · Rechnung erstellt" : " · bereit zur Abrechnung"}</p>}
      {status === "Offen" && (
        <Button className="h-14 w-full bg-workflow text-workflow-foreground hover:bg-workflow/90 text-base font-semibold" onClick={() => void markDone().catch((e) => toast.error(e instanceof Error ? e.message : "Fehler"))}>
          <CheckCircle2 className="h-5 w-5" /> Auftrag erledigt
        </Button>
      )}
      </section>
      {status !== "Abgesagt" && status !== "Verrechnet" && (
        <button type="button" className="h-12 w-full rounded-lg border text-sm font-semibold text-destructive" onClick={() => void markCancelled().catch((e) => toast.error(e instanceof Error ? e.message : "Fehler"))}>
          Auftrag absagen
        </button>
      )}
      <Sheet open={sigOpen} onOpenChange={setSigOpen}>
        <SheetContent side="bottom" className="rounded-t-2xl">
          <SheetHeader><SheetTitle>Unterschrift</SheetTitle></SheetHeader>
          {sigOpen && (
            <SignaturePad
              onSave={async (blob) => {
                try {
                  if (notes !== (job.completion_notes ?? "")) await patch({ completion_notes: notes });
                  await confirmMissingServiceDefaults(job.id);
                  const [labour, material, extras, fresh] = await Promise.all([
                    supabase.from("service_labour_entries").select("*").eq("job_id", job.id),
                    supabase.from("service_material_entries").select("*").eq("job_id", job.id),
                    supabase.from("service_additional_costs").select("*").eq("job_id", job.id),
                    supabase.from("jobs").select("*, customers(*)").eq("id", job.id).single(),
                  ]);
                  if (labour.error || material.error || extras.error || fresh.error || !fresh.data) throw new Error("Leistungsstand konnte nicht gelesen werden.");
                  const path = await uploadMedia(job.id, blob, "png");
                  await patch({
                    signature_path: path,
                    signature_content_hash: serviceReportPerformanceHash({
                      job: { ...fresh.data, completion_notes: notes },
                      customer: fresh.data.customers ?? job.customers ?? null,
                      labour: labour.data ?? [],
                      material: material.data ?? [],
                      extras: extras.data ?? [],
                    }),
                  });
                  qc.invalidateQueries({ queryKey: ["service_additional_costs", job.id] });
                  setSigOpen(false);
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : "Fehler");
                }
              }}
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
