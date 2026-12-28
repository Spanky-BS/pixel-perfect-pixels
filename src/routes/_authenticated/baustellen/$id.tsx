import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Camera, Mic, FileText, Package, Wrench, MapPin, Phone, Trash2, ChevronLeft, ChevronRight, MoreHorizontal, FileUp } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CustomerPicker, Field } from "@/components/CustomerForm";
import { nextSiteOnCustomerChange, partyChangeBlockReason, siteFromCustomer, siteFromParts } from "@/lib/job-party";
import { DocumentList, NotesList, PhotoAssignSheet, PhotoGallery, SourceFilesSheet, classifyUpload, useCaptureSheets, useDocumentUpload, useFileInputs, usePhotoUpload } from "@/components/job/CaptureSection";
import { MaterialEditor, MaterialList, useMaterials } from "@/components/job/MaterialList";
import { LabourEditor, LabourList, useLabour } from "@/components/job/LabourList";
import { customerInvoicesQuery, customersQuery, invalidateJobDocuments, quotationsQuery, rememberOfferBillingText, settingsQuery } from "@/lib/queries";
import { StatusStepper } from "@/components/job/StatusStepper";
import { ProjectWorkflowGuide } from "@/components/job/ProjectWorkflowGuide";
import { OpenQuestions } from "@/components/job/AiAnalysis";
import { CostEstimate } from "@/components/job/CostEstimate";
import { Row } from "@/components/job/Kalkulation";
import { Nachkalkulation } from "@/components/job/Nachkalkulation";
import { SupplierInvoices } from "@/components/job/SupplierInvoices";
import { ServiceJobView } from "@/components/job/ServiceJob";
import { OfferteWorkspace } from "@/components/job/Offerte";
import { AusfuehrungWorkspace } from "@/components/job/Ausfuehrung";
import { RechnungWorkspace, useCustomerInvoices } from "@/components/job/Rechnung";
import { DEFAULT_SERVICE_PHOTO_CATEGORY, JOB_TYPE_LABEL, PROJECT_STEPS, address, customerName, displayServiceStatus, formatDate, isOfferLocked, normalizeStatus, type Customer, type Job, type Labour, type Material } from "@/lib/app";
import { computeQuote, hasOfferConfirmation, offerReleaseBlockReason } from "@/lib/project-quote";
import { settingsHourlyRate } from "@/lib/money";
import { StatusBadge } from "@/components/Brand";
import { cancelJob, completeJob, isActiveJob, lifecycleLabel, lifecycleOf } from "@/lib/lifecycle";
import { unitSalesPrice } from "@/lib/products";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

export const Route = createFileRoute("/_authenticated/baustellen/$id")({
  head: () => ({
    meta: [
      { title: "Auftrag – Haustechnik Nordwestschweiz" },
      { name: "description", content: "Baustelle mit Fotos, Notizen, Material und Arbeitsleistungen." },
      { property: "og:title", content: "Auftrag – Haustechnik Nordwestschweiz" },
      { property: "og:description", content: "Baustelle mit Fotos, Notizen, Material und Arbeitsleistungen." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: JobPage,
});

function JobPage() {
  const { id } = Route.useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [selectedWorkflowStep, setSelectedWorkflowStep] = useState<string | null>(null);
  const [mat, setMat] = useState<(Partial<Material> & { job_id: string }) | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [assignPhotoIds, setAssignPhotoIds] = useState<string[]>([]);
  const [lab, setLab] = useState<(Partial<Labour> & { job_id: string }) | null>(null);
  const settings = useQuery(settingsQuery());

  const job = useQuery({
    queryKey: ["job", id],
    queryFn: async () => {
      const { data, error } = await supabase.from("jobs").select("*, customers(*)").eq("id", id).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const isProject = !!job.data && job.data.job_type !== "service";
  const offerQuotes = useQuery({ ...quotationsQuery(id), enabled: isProject });
  const offerInvoices = useQuery({ ...customerInvoicesQuery(id), enabled: isProject });
  const jobTypeRef = useRef(job.data?.job_type);
  jobTypeRef.current = job.data?.job_type;

  const viewStepRef = useRef(selectedWorkflowStep);
  viewStepRef.current = selectedWorkflowStep;
  const persistedRef = useRef<string | null>(null);
  persistedRef.current = job.data ? normalizeStatus(job.data.job_type, job.data.status) : null;
  const photos = usePhotoUpload(id, {
    defaultCategory: job.data?.job_type === "service" ? DEFAULT_SERVICE_PHOTO_CATEGORY : null,
    onUploaded: (ids) => {
      const step = viewStepRef.current ?? persistedRef.current;
      if (jobTypeRef.current === "service" || step === "Ausführung") setAssignPhotoIds(ids);
    },
  });
  const documents = useDocumentUpload(id);
  async function onDocuments(list: FileList | null) {
    if (jobTypeRef.current !== "service") return documents(list);
    if (!list?.length) return;
    const images = Array.from(list).filter((f) => classifyUpload(f) === "Bild");
    const rest = Array.from(list).filter((f) => classifyUpload(f) !== "Bild");
    if (images.length) await photos(images);
    if (rest.length) {
      const dt = new DataTransfer();
      rest.forEach((f) => dt.items.add(f));
      await documents(dt.files);
    }
  }
  const files = useFileInputs({ onCamera: photos, onDocuments });
  const capture = useCaptureSheets(id);

  async function setStatus(status: string) {
    const { error } = await supabase.from("jobs").update({ status }).eq("id", id);
    if (error) return toast.error(error.message);
    qc.invalidateQueries({ queryKey: ["job", id] });
    qc.invalidateQueries({ queryKey: ["jobs"] });
  }

  if (job.isLoading) return <p className="text-sm text-muted-foreground">Laden…</p>;
  if (!job.data) return <p className="text-sm">Auftrag nicht gefunden.</p>;
  const j = job.data;
  const c = j.customers;
  const service = j.job_type === "service";
  const persisted = normalizeStatus(j.job_type, j.status);
  const viewStep = selectedWorkflowStep ?? persisted;
  const offerConfirmed = hasOfferConfirmation(offerQuotes.data);
  const hasFinalInvoice = (offerInvoices.data ?? []).some((i) => i.kind === "schluss" && i.status !== "storniert");
  const offerLocked = isOfferLocked(j.status) && (offerConfirmed || hasFinalInvoice || !offerQuotes.data || !offerInvoices.data);

  const addMaterial = () => { setMat({ job_id: id, quantity: 1, unit: "Stk", status: "Offen" }); };
  const addLabour = () => {
    const rate = settingsHourlyRate(settings.data);
    if (rate == null) return toast.error("Stundenansatz aus den Einstellungen wird noch geladen.");
    setLab({ job_id: id, hours: 1, hourly_rate: rate });
  };

  const captureTiles = (
    <section className="surface space-y-3 p-3">
      <div className="flex items-baseline justify-between px-1 pt-1">
        <h2 className="text-[15px] font-semibold">Erfassen</h2>
        <p className="text-xs text-muted-foreground">KI wertet bei Grobkosten aus</p>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <CaptureBtn onClick={capture.openVoice} icon={<Mic className="h-6 w-6" strokeWidth={1.75} />}>Sprache</CaptureBtn>
        <CaptureBtn onClick={files.openCamera} icon={<Camera className="h-6 w-6" strokeWidth={1.75} />}>Foto</CaptureBtn>
        <CaptureBtn onClick={capture.openText} icon={<FileText className="h-6 w-6" strokeWidth={1.75} />}>Text</CaptureBtn>
      </div>
      <button onClick={files.openUpload} className="flex h-11 w-full items-center justify-center gap-2 rounded-lg text-sm font-medium text-primary active:bg-muted">
        <FileUp className="h-4 w-4" /> Unterlage hochladen (PDF, Plan, Excel)
      </button>
    </section>
  );

  const mapsUrl = address(j) ? `https://maps.apple.com/?q=${encodeURIComponent(address(j))}` : null;

  return (
    <div className="space-y-4">
      <div className="-mt-2 flex items-center justify-between">
        <Link to="/baustellen" className="-ml-1 inline-flex h-10 items-center text-sm font-medium text-muted-foreground">
          <ChevronLeft className="h-5 w-5" /> Aufträge
        </Link>
        {isActiveJob(j) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label="Weitere Aktionen" className="flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground active:bg-muted">
                <MoreHorizontal className="h-5 w-5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {!service && (
                <>
                  <DropdownMenuItem onClick={files.openUpload}><FileUp className="mr-2 h-4 w-4" />Unterlage hochladen</DropdownMenuItem>
                  {!offerLocked && (
                    <>
                      <DropdownMenuItem onClick={addMaterial}><Package className="mr-2 h-4 w-4" />Material manuell</DropdownMenuItem>
                      <DropdownMenuItem onClick={addLabour}><Wrench className="mr-2 h-4 w-4" />Arbeit manuell</DropdownMenuItem>
                    </>
                  )}
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem className="text-destructive" onClick={() => setCancelOpen(true)}>
                {service ? "Auftrag absagen" : "Projekt absagen"}
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-destructive"
                onClick={async () => {
                  if (!confirm("Auftrag inkl. aller Fotos, Notizen und Positionen löschen?")) return;
                  const { error } = await supabase.from("jobs").delete().eq("id", id);
                  if (error) return toast.error(error.message);
                  qc.invalidateQueries({ queryKey: ["jobs"] });
                  navigate({ to: "/baustellen" });
                }}
              >
                <Trash2 className="mr-2 h-4 w-4" />Auftrag löschen
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <header className="space-y-3">
        <div>
          {service ? (
            <div className="mb-1 flex items-center gap-1.5">
              <span className="rounded-md bg-warning/15 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-foreground">{JOB_TYPE_LABEL.service}</span>
              <StatusBadge status={displayServiceStatus(j.status)} />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {c ? <Link to="/kunden/$id" params={{ id: c.id }} className="font-medium text-primary">{customerName(c)}</Link> : "Ohne Kunde"}
            </p>
          )}
          <h1 className="mt-0.5 text-[26px] font-semibold leading-tight tracking-tight">{j.title}</h1>
        </div>
        {!service && (mapsUrl || c?.phone) && (
          <div className="flex flex-wrap gap-2">
            {mapsUrl && (
              <a href={mapsUrl} className="flex h-9 min-w-0 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-sm active:bg-muted">
                <MapPin className="h-4 w-4 shrink-0 text-primary" /> <span className="truncate">{address(j)}</span>
              </a>
            )}
            {c?.phone && (
              <a href={`tel:${c.phone}`} className="flex h-9 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-sm active:bg-muted">
                <Phone className="h-4 w-4 text-primary" /> Anrufen
              </a>
            )}
          </div>
        )}
        {!service && (
          <StatusStepper
            type={j.job_type}
            status={j.status}
            selected={viewStep}
            onSelect={setSelectedWorkflowStep}
          />
        )}
        {!service && !isActiveJob(j) && (
          <p className="rounded-lg bg-muted px-3 py-2 text-sm font-semibold">
            {lifecycleLabel(lifecycleOf(j))}
            {j.cancellation_reason ? ` – ${j.cancellation_reason}` : ""}
            {lifecycleOf(j) === "completed" && j.completed_at ? ` · ${formatDate(j.completed_at, true)}` : ""}
            {lifecycleOf(j) === "cancelled" && j.cancelled_at ? ` · ${formatDate(j.cancelled_at, true)}` : ""}
          </p>
        )}
        {!service && j.appointment_at && <p className="text-sm text-muted-foreground">Termin {formatDate(j.appointment_at, true)}</p>}
        {!service && j.internal_notes && <p className="rounded-lg bg-muted px-3 py-2 text-sm"><span className="font-semibold">Intern: </span>{j.internal_notes}</p>}
      </header>
      {files.inputs}
      {capture.sheets}
      <PhotoAssignSheet key={assignPhotoIds.join(",")} jobId={id} photoIds={assignPhotoIds} onClose={() => setAssignPhotoIds([])} />

      {!service && (
        <ProjectStepContent
          step={viewStep}
          job={j}
          jobId={id}
          captureTiles={captureTiles}
          onAddMaterial={addMaterial}
          onAddLabour={addLabour}
          onEditMaterial={setMat}
          onEditLabour={setLab}
          onViewSources={() => setSourcesOpen(true)}
          onAddPhoto={files.openCamera}
          onPhotoFiles={photos}
          onConfirmOffer={async () => {
            const vatRate = Number(settings.data?.vat_rate ?? 8.1);
            const [{ data: lab, error: labErr }, { data: mat, error: matErr }] = await Promise.all([
              supabase.from("labour_items").select("*").eq("job_id", id),
              supabase.from("material_requirements").select("*, products(*)").eq("job_id", id),
            ]);
            if (labErr || matErr || !lab || !mat) { toast.error("Offertpositionen konnten nicht geprüft werden. Bitte erneut versuchen."); return; }
            const totals = computeQuote(lab, mat, vatRate, Number(settings.data?.default_material_markup ?? 0), Number(j.offer_discount_percent));
            const blocked = offerReleaseBlockReason(totals);
            if (blocked) { toast.error(blocked); return; }
            try {
              await rememberOfferBillingText(id);
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "Offerttext konnte nicht gespeichert werden.");
              return;
            }
            const { error: qErr } = await supabase.from("quotations").insert({
              job_id: id,
              status: "Bestätigt",
              total: totals.total,
            });
            if (qErr) { toast.error(qErr.message); return; }
            await invalidateJobDocuments(qc, id);
            if (!isOfferLocked(j.status)) await setStatus("Ausführung");
            setSelectedWorkflowStep(isOfferLocked(j.status) ? persisted : "Ausführung");
            toast.success(isOfferLocked(j.status) ? "Offerte bestätigt" : "Offerte bestätigt – Ausführung");
          }}
          onComplete={async () => {
            if (!confirm("Projekt wirklich abschliessen? Es erscheint danach im Archiv.")) return;
            try {
              await completeJob(id);
              toast.success("Projekt abgeschlossen");
              qc.invalidateQueries({ queryKey: ["job", id] });
              qc.invalidateQueries({ queryKey: ["jobs"] });
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "Abschliessen fehlgeschlagen");
            }
          }}
          onDeleted={() => navigate({ to: "/baustellen" })}
          onWantsOffer={async () => {
            const curIdx = PROJECT_STEPS.indexOf(persisted as (typeof PROJECT_STEPS)[number]);
            if (curIdx < PROJECT_STEPS.indexOf("Offerte")) await setStatus("Offerte");
            setSelectedWorkflowStep("Offerte");
            toast.success("Kunde will Offerte – weiter mit der Offerte");
          }}
          onSkipEstimate={() => setSelectedWorkflowStep("Offerte")}
          onDeclined={() => { setCancelReason("Kunde hat nach Grobkosten abgesagt"); setCancelOpen(true); }}
          onDeclinedOffer={() => { setCancelReason("Offerte abgelehnt"); setCancelOpen(true); }}
        />
      )}

      {!service && (
        <JobDetails job={j} onDeleted={() => navigate({ to: "/baustellen" })} />
      )}

      {service && (
        <ServiceJobView
          job={j}
          onUpload={files.openUpload}
          onCamera={files.openCamera}
          onVoice={capture.openVoice}
          onText={capture.openText}
          onPhotoFiles={photos}
          onDeleted={() => navigate({ to: "/baustellen" })}
        />
      )}

      {!service && isActiveJob(j) && <ProjectWorkflowGuide jobId={id} step={viewStep} persisted={persisted} onSelect={setSelectedWorkflowStep} />}

      <MaterialEditor key={mat ? (mat.id ?? "new" + (mat.description ?? "")) : "mat-none"} draft={mat} onClose={() => {
        setMat(null);
      }} />
      <LabourEditor key={lab ? (lab.id ?? "new" + (lab.description ?? "")) : "lab-none"} draft={lab} onClose={() => {
        setLab(null);
      }} />
      <SourceFilesSheet jobId={id} open={sourcesOpen} onClose={() => setSourcesOpen(false)} />
      <Sheet open={cancelOpen} onOpenChange={setCancelOpen}>
        <SheetContent side="bottom" className="rounded-t-2xl">
          <SheetHeader><SheetTitle>{service ? "Auftrag absagen" : "Projekt absagen"}</SheetTitle></SheetHeader>
          <div className="space-y-3 p-4 pt-0">
            <p className="text-sm text-muted-foreground">{service ? "Der Auftrag wird abgesagt und erscheint im Archiv. Alle Daten bleiben erhalten." : "Kunde hat die Offerte abgelehnt oder das Projekt wird beendet. Alle Daten bleiben im Archiv."}</p>
            <Field label="Grund (optional)">
              <Textarea className="min-h-20 text-base" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} placeholder="z.B. Offerte abgelehnt" />
            </Field>
            <Button
              variant="outline"
              className="h-12 w-full text-destructive"
              onClick={async () => {
                if (!confirm(service ? "Auftrag absagen und ins Archiv verschieben?" : "Projekt absagen und ins Archiv verschieben?")) return;
                try {
                  await cancelJob(id, cancelReason.trim() || null);
                  if (service) {
                    await supabase.from("jobs").update({ status: "Abgesagt" }).eq("id", id);
                  }
                  toast.success(service ? "Auftrag abgesagt" : "Projekt abgesagt");
                  setCancelOpen(false);
                  qc.invalidateQueries({ queryKey: ["job", id] });
                  qc.invalidateQueries({ queryKey: ["jobs"] });
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : "Absagen fehlgeschlagen");
                }
              }}
            >
              Absagen und archivieren
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function ProjectStepContent({
  step,
  job,
  jobId,
  captureTiles,
  onAddMaterial,
  onAddLabour,
  onEditMaterial,
  onEditLabour,
  onViewSources,
  onAddPhoto,
  onPhotoFiles,
  onConfirmOffer,
  onComplete,
  onDeleted,
  onWantsOffer,
  onSkipEstimate,
  onDeclined,
  onDeclinedOffer,
}: {
  step: string;
  job: Job & { customers?: (Partial<Customer> & { id: string; company_name: string | null; first_name: string | null; last_name: string | null }) | null };
  jobId: string;
  captureTiles: React.ReactNode;
  onAddMaterial: () => void;
  onAddLabour: () => void;
  onEditMaterial: (d: Partial<Material> & { job_id: string }) => void;
  onEditLabour: (d: Partial<Labour> & { job_id: string }) => void;
  onViewSources: () => void;
  onAddPhoto: () => void;
  onPhotoFiles: (files: FileList | File[] | null) => Promise<void> | void;
  onConfirmOffer: () => Promise<void>;
  onComplete: () => void;
  onDeleted: () => void;
  onWantsOffer: () => void;
  onSkipEstimate: () => void;
  onDeclined: () => void;
  onDeclinedOffer: () => void;
}) {
  switch (step) {
    case "Begehung":
      return (
        <div className="space-y-5 pb-16">
          {captureTiles}
          <CaptureSummary jobId={jobId} />
          <NotesList jobId={jobId} hideEmpty />
          <PhotoGallery jobId={jobId} hideEmpty />
          <DocumentList jobId={jobId} hideEmpty />
        </div>
      );
    case "Analyse":
    case "Grobkosten":
      return (
        <CostEstimate jobId={jobId} onWantsOffer={onWantsOffer} onSkipEstimate={onSkipEstimate} onDeclined={onDeclined} questions={<OpenQuestions jobId={jobId} />} />
      );
    case "Produktauswahl":
    case "Kalkulation":
    case "Offerte":
      return (
        <OfferteWorkspace
          job={job}
          jobId={jobId}
          onEditLabour={onEditLabour}
          onEditMaterial={onEditMaterial}
          onViewSources={onViewSources}
          onConfirmed={() => void onConfirmOffer()}
          onDeclined={onDeclinedOffer}
        />
      );
    case "Auftrag":
    case "Ausführung":
      return (
        <AusfuehrungWorkspace
          jobId={jobId}
          materialChanges={job.offer_text_rows}
          active={isActiveJob(job)}
          onAddPhoto={onAddPhoto}
          onEditMaterial={onEditMaterial}
          onPhotoFiles={onPhotoFiles}
        />
      );
    case "Rechnung":
      return <AbrechnungStep job={job} />;
    case "Abgeschlossen":
      return (
        <div className="space-y-4">
          <section className="space-y-2 rounded-xl border bg-card p-4">
            <h2 className="section-title">Abschluss</h2>
            <p className="text-sm text-muted-foreground">Ansicht – das Projekt ist erst abgeschlossen, wenn Sie unten bestätigen.</p>
            <Row label="Projekt" value={job.title} />
            <Row label="Kunde" value={customerName(job.customers)} />
            <Row label="Adresse" value={address(job) || "–"} />
            <Row label="Workflow" value={job.status} />
            <Row label="Lebenszyklus" value={lifecycleLabel(lifecycleOf(job))} />
            {job.completed_at && <Row label="Abgeschlossen" value={formatDate(job.completed_at, true)} />}
            {job.cancelled_at && <Row label="Abgesagt" value={formatDate(job.cancelled_at, true)} />}
          </section>
          {isActiveJob(job) && <CompletionChecklist jobId={jobId} onComplete={onComplete} />}
        </div>
      );
    default:
      return (
        <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">
          Unbekannter Schritt «{step}». Projektstatus: {job.status}
        </p>
      );
  }
}

function AbrechnungStep({ job }: { job: Job & { customers?: Partial<Customer> | null } }) {
  return (
    <div className="space-y-4">
      <RechnungWorkspace job={job} />
      <details className="group rounded-xl border border-border bg-card">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between px-4 text-sm font-medium text-muted-foreground">
          Intern: Lieferantenrechnungen & Nachkalkulation
          <span className="text-xs group-open:hidden">anzeigen</span>
        </summary>
        <div className="space-y-4 border-t border-border p-3">
          <SupplierInvoices jobId={job.id} />
          <Nachkalkulation jobId={job.id} />
        </div>
      </details>
    </div>
  );
}

function CompletionChecklist({ jobId, onComplete }: { jobId: string; onComplete: () => void }) {
  const materials = useMaterials(jobId);
  const labour = useLabour(jobId);
  const open = useQuery({
    queryKey: ["open", jobId],
    queryFn: async () => {
      const { data, error } = await supabase.from("open_questions").select("id, status").eq("job_id", jobId);
      if (error) throw error;
      return data;
    },
  });
  const openCount = (open.data ?? []).filter((o) => o.status === "offen").length;
  const unpriced = (materials.data ?? []).filter((m) => m.source !== "execution" && m.source !== "estimate").filter((m) => {
    const raw = (m as { products?: { purchase_price: number | null; sales_price: number | null; markup: number | null } | { purchase_price: number | null; sales_price: number | null; markup: number | null }[] | null }).products;
    const p = Array.isArray(raw) ? raw[0] : raw;
    return !p || unitSalesPrice(p) == null;
  }).length;
  const noLabour = !(labour.data ?? []).length;
  const invoices = useCustomerInvoices(jobId);
  const hasSchluss = (invoices.data ?? []).some((i) => i.kind === "schluss" && i.status !== "storniert");
  const warnings = [
    openCount ? `${openCount} offene Punkte vorhanden` : null,
    unpriced ? `${unpriced} Materialpositionen ohne Preis` : null,
    noLabour ? "Keine Arbeitszeiten erfasst" : null,
    hasSchluss ? null : "Noch keine Schlussrechnung erstellt",
  ].filter(Boolean) as string[];
  return (
    <section data-workflow-target="project-complete" tabIndex={-1} className="space-y-3 rounded-xl border bg-card p-4">
      {warnings.length > 0 && (
        <div className="space-y-1 rounded-lg border border-warning bg-warning/15 p-3 text-sm">
          {warnings.map((w) => <p key={w}>{w}</p>)}
        </div>
      )}
      <Button className="h-14 w-full text-base font-semibold" onClick={onComplete}>Projekt abschliessen</Button>
    </section>
  );
}

function CaptureBtn({ onClick, icon, children }: { onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className="flex h-20 flex-col items-center justify-center gap-1.5 rounded-xl border border-border bg-muted/50 text-sm font-medium text-foreground transition-opacity active:opacity-80"
    >
      <span className="text-primary">{icon}</span>{children}
    </button>
  );
}

/** Single empty hint when nothing has been captured; reads the lists' cached queries. */
function CaptureSummary({ jobId }: { jobId: string }) {
  const photos = useQuery<unknown[]>({ queryKey: ["photos", jobId], queryFn: skipToken });
  const notes = useQuery<unknown[]>({ queryKey: ["notes", jobId], queryFn: skipToken });
  const docs = useQuery<unknown[]>({ queryKey: ["documents", jobId], queryFn: skipToken });
  if (!photos.data || !notes.data || !docs.data) return null;
  if (photos.data.length + notes.data.length + docs.data.length > 0) return null;
  return <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">Noch nichts erfasst. Starte mit Sprache, Foto oder Text.</p>;
}

export function JobDetails({ job, onDeleted }: { job: { id: string; title: string; street: string | null; zip: string | null; city: string | null; notes: string | null; internal_notes: string | null; customer_id: string | null; status: string; job_type: string; report_number?: string | null }; onDeleted: () => void }) {
  const qc = useQueryClient();
  const customers = useQuery(customersQuery());
  const invoices = useQuery(customerInvoicesQuery(job.id));
  const quotations = useQuery(quotationsQuery(job.id));
  const lockReason = partyChangeBlockReason({ jobType: job.job_type, status: job.status, reportNumber: job.report_number ?? null, invoices: invoices.data, quotations: quotations.data });
  const [customerId, setCustomerId] = useState(job.customer_id ?? "");
  const [d, setD] = useState({ title: job.title, street: job.street ?? "", zip: job.zip ?? "", city: job.city ?? "", notes: job.notes ?? "", internal_notes: job.internal_notes ?? "" });
  function pickCustomer(id: string) {
    if (lockReason) return toast.error(lockReason);
    const previous = customers.data?.find((c) => c.id === customerId) ?? null;
    const next = customers.data?.find((c) => c.id === id) ?? null;
    const site = siteFromParts(d);
    const decision = nextSiteOnCustomerChange({ site, previousCustomer: previous, nextCustomer: next });
    if (decision.needsConfirm && !confirm("Der Einsatzort weicht von der Kundenadresse ab. Durch die Adresse des neuen Kunden ersetzen?")) {
      setCustomerId(id);
      return;
    }
    setCustomerId(id);
    const adopted = decision.needsConfirm ? siteFromCustomer(next) : decision.site;
    setD({ ...d, street: adopted.street, zip: adopted.zip, city: adopted.city });
  }
  async function save() {
    const siteChanged = d.street !== (job.street ?? "") || d.zip !== (job.zip ?? "") || d.city !== (job.city ?? "");
    const customerChanged = (customerId || null) !== job.customer_id;
    if ((siteChanged || customerChanged) && (invoices.isLoading || quotations.isLoading)) return toast.error("Belegstatus wird noch geladen. Bitte danach speichern.");
    if ((siteChanged || customerChanged) && (invoices.isError || quotations.isError)) return toast.error("Belegstatus konnte nicht geprüft werden.");
    if ((siteChanged || customerChanged) && lockReason) return toast.error(lockReason);
    const { error } = await supabase.from("jobs").update({ ...d, customer_id: customerId || null }).eq("id", job.id);
    if (error) return toast.error(error.message);
    toast.success("Gespeichert");
    await invalidateJobDocuments(qc, job.id);
  }
  async function remove() {
    if (!confirm("Auftrag inkl. aller Fotos, Notizen und Positionen löschen?")) return;
    await supabase.from("jobs").delete().eq("id", job.id);
    qc.invalidateQueries({ queryKey: ["jobs"] });
    onDeleted();
  }
  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      <Field label="Projekttitel"><Input className="h-12 text-base" value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} /></Field>
      <Field label="Kunde">
        <CustomerPicker customers={customers.data ?? []} value={customerId} onChange={pickCustomer} emptyLabel="Ohne Kunde" disabled={!!lockReason} />
      </Field>
      {lockReason && <p className="text-sm text-muted-foreground">{lockReason}</p>}
      <Field label="Strasse (Einsatzort)"><Input className="h-12 text-base" value={d.street} disabled={!!lockReason} onChange={(e) => setD({ ...d, street: e.target.value })} /></Field>
      <div className="grid grid-cols-[6rem_1fr] gap-3">
        <Field label="PLZ"><Input className="h-12 text-base" value={d.zip} disabled={!!lockReason} onChange={(e) => setD({ ...d, zip: e.target.value })} /></Field>
        <Field label="Ort"><Input className="h-12 text-base" value={d.city} disabled={!!lockReason} onChange={(e) => setD({ ...d, city: e.target.value })} /></Field>
      </div>
      <Field label="Notizen"><Textarea className="min-h-24 text-base" value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} /></Field>
      <Field label="Interne Notizen"><Textarea className="min-h-20 text-base" value={d.internal_notes} onChange={(e) => setD({ ...d, internal_notes: e.target.value })} /></Field>
      <Button className="h-12 w-full font-semibold" onClick={save}>Speichern</Button>
      <Button variant="outline" className="h-12 w-full text-destructive" onClick={remove}><Trash2 className="h-4 w-4" /> Auftrag löschen</Button>
    </div>
  );
}
