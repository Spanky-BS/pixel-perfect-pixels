import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Eye } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { PdfPreview } from "@/components/job/PdfPreview";
import { formatCHF, signedUrls, type Customer, type Job } from "@/lib/app";
import { customerInvoicesQuery, settingsQuery } from "@/lib/queries";
import { useServiceTotals } from "@/components/job/ServiceSections";
import {
  SERVICE_REPORT_CSS,
  buildServiceReport,
  canGenerateServiceReport,
  type ServiceReportModel,
} from "@/lib/service-report";
import { trimSignatureImage } from "@/lib/signature";
import { downloadFile, elementToPdf, stampServiceReportPages } from "@/lib/pdf";
import { greeting, sendPdfByMail, signature } from "@/lib/mail";
import { signatureOf } from "@/lib/company";
import { DocumentHeader } from "@/components/job/DocumentHeader";
import { documentRateBlockReason } from "@/lib/money";
import { serviceBill } from "@/lib/service-billing";
import { confirmMissingServiceDefaults, extrasForServiceDocuments } from "@/lib/service-defaults";
import { downloadServiceReportOriginal, storeServiceReportOriginal } from "@/lib/service-report-issue";
import {
  activeServiceSignaturePath,
  issuedServiceReportHash,
  mayStoreServiceReportOriginal,
  serviceReportOriginalMatches,
  serviceReportPerformanceHash,
} from "@/lib/service-report-state";

type JobForReport = Job & { customers?: Customer | null };

function money(n: number) {
  return formatCHF(n);
}

function qty(n: number) {
  return Number.isInteger(n) ? String(n) : n.toLocaleString("de-CH", { maximumFractionDigits: 2 });
}

function hours(n: number) {
  return `${n.toLocaleString("de-CH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} h`;
}

function SignatureMark({ src, alt, empty }: { src: string | null; alt: string; empty: string }) {
  return src ? (
    <div className="sr-sig-box">
      <img src={src} alt={alt} />
    </div>
  ) : (
    <div className="sr-sig-empty">{empty}</div>
  );
}

function TotalsBox({ model }: { model: ServiceReportModel }) {
  return (
    <div className="sr-tot">
      <h3>Zusammenfassung</h3>
      <table>
        <tbody>
          <tr><td>Zwischensumme netto:</td><td className="num">{money(model.bill.subtotal)}</td></tr>
          <tr><td>MWST {model.vatRate}%:</td><td className="num">{money(model.bill.vat)}</td></tr>
          {model.bill.roundingDiff !== 0 && <tr><td>Zwischentotal inkl. MWST:</td><td className="num">{money(model.bill.gross)}</td></tr>}
          {model.bill.roundingDiff !== 0 && <tr><td>Rundungsdifferenz:</td><td className="num">{money(model.bill.roundingDiff)}</td></tr>}
          <tr className="grand"><td>Totalbetrag:</td><td className="num">{money(model.bill.total)}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

export function ServiceReportDocument({ model }: { model: ServiceReportModel }) {
  return (
    <div className="sr-page">
      <DocumentHeader company={model.company} />
      <h1 className="sr-title">Regierapport</h1>
      <p className="sr-sub">Digitaler Service-Rapport</p>

      <div className="sr-grid">
        <div className="sr-box">
          <h3>Regierapport</h3>
          <dl>
            <dt>Rapportnummer:</dt><dd>{model.rapportNr}</dd>
            <dt>Datum:</dt><dd>{model.createdAt}</dd>
            <dt>Ausführungsdatum:</dt><dd>{model.executedAt}</dd>
            <dt>Monteur:</dt><dd>{model.technician}</dd>
          </dl>
        </div>
        <div className="sr-box">
          <h3>Kunde &amp; Einsatzort</h3>
          <dl>
            <dt>Kunde:</dt><dd>{model.customerName}</dd>
            <dt>Ansprechpartner:</dt><dd>{model.contactPerson}</dd>
            <dt>Einsatzort:</dt><dd>{model.site}</dd>
            <dt>Telefon:</dt><dd>{model.phone}</dd>
            {model.email !== "–" && <><dt>E-Mail:</dt><dd>{model.email}</dd></>}
          </dl>
        </div>
      </div>

      <section className="sr-sec">
        <h3>Auftrag / Problemstellung</h3>
        <p>{model.problem}</p>
      </section>

      {model.notes ? (
        <section className="sr-sec">
          <h3>Rapportnotiz</h3>
          <p>{model.notes}</p>
        </section>
      ) : null}

      {model.labour.length > 0 && (
        <section className="sr-sec">
          <h3>Ausgeführte Arbeiten &amp; Arbeitszeit</h3>
          <table className="sr-table">
            <thead>
              <tr>
                <th>Ausgeführte Arbeit</th>
                <th>Mitarbeiter</th>
                <th className="num">Stunden</th>
                <th className="num">Ansatz</th>
                <th className="num">Betrag</th>
              </tr>
            </thead>
            <tbody>
              {model.labour.map((r, i) => (
                <tr key={i}>
                  <td>{r.description}</td>
                  <td>{r.technician}</td>
                  <td className="num">{hours(r.hours)}</td>
                  <td className="num">{r.rate == null ? "–" : money(r.rate)}</td>
                  <td className="num">{r.rate == null ? "–" : money(r.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={4}>Arbeitszeit total:</td>
                <td className="num">{money(model.bill.workCHF)}</td>
              </tr>
            </tfoot>
          </table>
        </section>
      )}

      {model.material.length > 0 && (
        <section className="sr-sec">
          <h3>Material</h3>
          <table className="sr-table">
            <thead>
              <tr>
                <th>Position</th>
                <th className="num">Menge</th>
                <th>Einheit</th>
                <th className="num">Einzelpreis</th>
                <th className="num">Betrag</th>
              </tr>
            </thead>
            <tbody>
              {model.material.map((r, i) => (
                <tr key={i}>
                  <td>{r.name}</td>
                  <td className="num">{qty(r.qty)}</td>
                  <td>{r.unit}</td>
                  <td className="num">{money(r.price)}</td>
                  <td className="num">{money(r.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={4}>Material total:</td>
                <td className="num">{money(model.bill.materialCHF)}</td>
              </tr>
            </tfoot>
          </table>
        </section>
      )}

      {model.extras.length > 0 && (
        <section className="sr-sec">
          <h3>Pauschalen &amp; Zusatzkosten</h3>
          <table className="sr-table">
            <thead>
              <tr>
                <th>Position</th>
                <th className="num">Betrag</th>
              </tr>
            </thead>
            <tbody>
              {model.extras.map((r, i) => (
                <tr key={i}>
                  <td>{r.name}</td>
                  <td className="num">{money(r.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>Zuschläge total:</td>
                <td className="num">{money(model.bill.vehicleCHF + model.bill.extrasCHF)}</td>
              </tr>
            </tfoot>
          </table>
        </section>
      )}

      <TotalsBox model={model} />

      <h3 style={{ fontSize: "8.5pt", color: "#1e4d8c", margin: "14px 0 6px" }}>Unterschriften</h3>
      <p style={{ margin: "0 0 8px" }}>Arbeit ordnungsgemäss und vollständig ausgeführt.</p>
      <div className="sr-sig">
        <div>
          <SignatureMark src={model.signatureUrl} alt="Kundenunterschrift" empty="Keine Unterschrift hinterlegt" />
          <div className="sr-line">
            Kundenunterschrift<br />
            {model.signatureUrl ? <>Datum / Uhrzeit: {model.signedAt}<br />{model.signerName}</> : null}
          </div>
        </div>
        <div>
          <SignatureMark src={model.technicianSignatureUrl} alt="Monteurunterschrift" empty="Keine Unterschrift hinterlegt" />
          <div className="sr-line">
            {model.technicianRole || "Monteur"}<br />
            {model.technician}
            {model.technicianPhone !== "–" ? <><br />{model.technicianPhone}</> : null}
          </div>
        </div>
      </div>

      <footer className="sr-foot">
        <span>Digital erstellt via {model.companyName} Service-App</span>
        <span className="sr-page-label" />
      </footer>
    </div>
  );
}

function wrapHtml(inner: string, title: string) {
  return `<!DOCTYPE html><html lang="de-CH"><head><meta charset="utf-8"/><title>${title}</title><style>${SERVICE_REPORT_CSS}</style></head><body>${inner}</body></html>`;
}

function printHtml(html: string) {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  Object.assign(iframe.style, { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0" });
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  if (!doc) {
    iframe.remove();
    throw new Error("Druckfenster nicht verfügbar");
  }
  doc.open();
  doc.write(html);
  doc.close();
  const run = () => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    window.setTimeout(() => iframe.remove(), 1500);
  };
  const imgs = Array.from(doc.images);
  if (!imgs.length) {
    run();
    return;
  }
  let n = 0;
  imgs.forEach((img) => {
    const done = () => {
      n += 1;
      if (n >= imgs.length) run();
    };
    if (img.complete) done();
    else {
      img.addEventListener("load", done);
      img.addEventListener("error", done);
    }
  });
}

function printPdf(file: File) {
  const url = URL.createObjectURL(file);
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  Object.assign(iframe.style, { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0" });
  iframe.src = url;
  const cleanup = () => {
    iframe.remove();
    URL.revokeObjectURL(url);
  };
  iframe.onload = () => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    window.setTimeout(cleanup, 1500);
  };
  iframe.onerror = () => {
    cleanup();
  };
  document.body.appendChild(iframe);
}

function downloadHtml(html: string, filename: string) {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${filename}.html`;
  a.click();
  URL.revokeObjectURL(url);
}

export function ServiceReportAction({ job }: { job: JobForReport }) {
  const qc = useQueryClient();
  const settings = useQuery(settingsQuery());
  const t = useServiceTotals(job.id);
  const invoices = useQuery(customerInvoicesQuery(job.id));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rapportNr, setRapportNr] = useState(job.report_number);
  const [issuedHere, setIssuedHere] = useState(false);
  const pageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setRapportNr(job.report_number);
  }, [job.report_number]);

  const proposedExtras = extrasForServiceDocuments(t.ext.data ?? [], Number(settings.data?.vehicle_fee ?? 0), job, invoices.data ?? []);
  const performanceHash = serviceReportPerformanceHash({
    job,
    customer: job.customers ?? null,
    labour: t.lab.data ?? [],
    material: t.mat.data ?? [],
    extras: proposedExtras,
  });
  const [signatureCleared, setSignatureCleared] = useState(false);
  const signaturePath = signatureCleared ? null : activeServiceSignaturePath(job, performanceHash);
  const ready = canGenerateServiceReport({
    labour: t.lab.data ?? [],
    material: t.mat.data ?? [],
    extras: proposedExtras,
    signaturePath,
  });
  const bill = serviceBill(t.lab.data ?? [], t.mat.data ?? [], proposedExtras, Number(settings.data?.vat_rate ?? 8.1));
  const releaseBlocked = documentRateBlockReason(bill.unresolvedRates, bill.invalidQuantities);
  const issuedHash = issuedServiceReportHash(performanceHash, rapportNr ?? job.report_number, signaturePath);
  const originalCurrent = serviceReportOriginalMatches(job, issuedHash);

  const sig = useQuery({
    queryKey: ["sig", signaturePath],
    enabled: open && !!signaturePath,
    queryFn: async () => (await signedUrls([signaturePath!]))[signaturePath!] ?? null,
  });
  const techPath = settings.data?.technician_signature_path ?? null;
  const techSig = useQuery({
    queryKey: ["sig", techPath],
    enabled: open && !!techPath,
    queryFn: async () => (await signedUrls([techPath!]))[techPath!] ?? null,
  });
  const [customerSig, setCustomerSig] = useState<string | null>(null);
  const [techSigUrl, setTechSigUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!sig.data) {
      setCustomerSig(null);
      return;
    }
    let live = true;
    void trimSignatureImage(sig.data).then((u) => { if (live) setCustomerSig(u); });
    return () => { live = false; };
  }, [sig.data]);
  useEffect(() => {
    if (!techSig.data) {
      setTechSigUrl(null);
      return;
    }
    let live = true;
    void trimSignatureImage(techSig.data).then((u) => { if (live) setTechSigUrl(u); });
    return () => { live = false; };
  }, [techSig.data]);

  const [reportCreatedAt, setReportCreatedAt] = useState(job.report_created_at);
  useEffect(() => {
    setReportCreatedAt(job.report_created_at);
  }, [job.report_created_at]);

  const model = useMemo(() => {
    if (!open) return null;
    return buildServiceReport({
      job: {
        ...job,
        report_number: rapportNr ?? job.report_number ?? "ENTWURF",
        report_created_at: reportCreatedAt ?? job.report_created_at,
      },
      customer: job.customers ?? null,
      settings: settings.data ?? null,
      labour: t.lab.data ?? [],
      material: t.mat.data ?? [],
      extras: proposedExtras,
      signatureUrl: signaturePath ? customerSig : null,
      technicianSignatureUrl: techSigUrl,
    });
  }, [open, job, rapportNr, reportCreatedAt, settings.data, t.lab.data, t.mat.data, proposedExtras, signaturePath, customerSig, techSigUrl]);

  const loading = open && (
    settings.isLoading || invoices.isLoading || t.lab.isLoading || t.mat.isLoading || t.ext.isLoading
    || (!!signaturePath && (sig.isLoading || (!!sig.data && customerSig == null)))
    || (!!techPath && (techSig.isLoading || (!!techSig.data && techSigUrl == null)))
  );

  async function finalizeReport() {
    if (releaseBlocked) throw new Error(releaseBlocked);
    if (!settings.data) throw new Error("Einstellungen konnten nicht geladen werden. Bitte erneut versuchen.");
    const assignedNow = !(rapportNr || job.report_number);
    await confirmMissingServiceDefaults(job.id);
    void qc.invalidateQueries({ queryKey: ["service_additional_costs", job.id] });
    const current = await supabase.from("jobs").select("signature_path").eq("id", job.id).maybeSingle();
    if (!current.data?.signature_path) flushSync(() => { setSignatureCleared(true); setCustomerSig(null); });
    if (!assignedNow) return { nr: (rapportNr ?? job.report_number)!, assignedNow: false };
    const { data, error } = await supabase.rpc("assign_service_report_number", { p_job_id: job.id });
    if (error) throw error;
    const { data: row, error: readError } = await supabase.from("jobs").select("report_number, report_created_at").eq("id", job.id).single();
    if (readError) throw readError;
    const nr = row.report_number ?? data;
    flushSync(() => { setRapportNr(nr); setReportCreatedAt(row.report_created_at); setIssuedHere(true); });
    void qc.invalidateQueries({ queryKey: ["job", job.id] });
    void qc.invalidateQueries({ queryKey: ["jobs"] });
    return { nr, assignedNow: true };
  }

  function htmlOf() {
    const inner = pageRef.current?.innerHTML;
    if (!inner || !model) throw new Error("Rapport nicht bereit");
    return wrapHtml(inner, model.filename);
  }

  async function onPrint() {
    setBusy(true);
    try {
      const securedOriginal = originalCurrent && !!job.report_pdf_path;
      const file = await makePdf(true);
      if (securedOriginal) printPdf(file);
      else printHtml(htmlOf());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Drucken fehlgeschlagen");
    } finally {
      setBusy(false);
    }
  }

  async function renderPdf(filename: string) {
    if (!pageRef.current || !model) throw new Error("Rapport nicht bereit");
    return elementToPdf(pageRef.current, filename, (pdf) => { stampServiceReportPages(pdf); });
  }

  async function makePdf(finalize = false) {
    if (!finalize) {
      if (originalCurrent && job.report_pdf_path) {
        return downloadServiceReportOriginal(job.report_pdf_path, `Regierapport-${job.report_number ?? "original"}.pdf`);
      }
      return renderPdf(model?.filename ?? "Regierapport");
    }
    if (originalCurrent && job.report_pdf_path && (rapportNr || job.report_number)) {
      return downloadServiceReportOriginal(job.report_pdf_path, `Regierapport-${rapportNr ?? job.report_number}.pdf`);
    }
    const issued = await finalizeReport();
    await qc.invalidateQueries({ queryKey: ["service_additional_costs", job.id] });
    await qc.invalidateQueries({ queryKey: ["job", job.id] });
    const file = await renderPdf(`Regierapport-${issued.nr}`);
    if (mayStoreServiceReportOriginal({ report_number: job.report_number, report_pdf_path: job.report_pdf_path, report_issued_at: job.report_issued_at }, issued.assignedNow || issuedHere || !!job.report_pdf_path || !!job.report_issued_at)) {
      const [{ data: labour }, { data: material }, { data: extras }, { data: fresh }] = await Promise.all([
        supabase.from("service_labour_entries").select("*").eq("job_id", job.id),
        supabase.from("service_material_entries").select("*").eq("job_id", job.id),
        supabase.from("service_additional_costs").select("*").eq("job_id", job.id),
        supabase.from("jobs").select("*, customers(*)").eq("id", job.id).single(),
      ]);
      const hash = issuedServiceReportHash(
        serviceReportPerformanceHash({ job: fresh ?? job, customer: fresh?.customers ?? job.customers ?? null, labour: labour ?? [], material: material ?? [], extras: extras ?? [] }),
        issued.nr,
        fresh?.signature_path ?? signaturePath,
      );
      await storeServiceReportOriginal(job.id, file, hash);
      void qc.invalidateQueries({ queryKey: ["job", job.id] });
    }
    return file;
  }

  async function onDownload() {
    setBusy(true);
    const toastId = toast.loading("PDF wird erstellt…");
    try {
      downloadFile(await makePdf(true));
      toast.success("PDF gespeichert", { id: toastId });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Download fehlgeschlagen", { id: toastId });
    } finally {
      setBusy(false);
    }
  }

  async function onShare() {
    if (!model) return;
    setBusy(true);
    const toastId = toast.loading("PDF wird erstellt…");
    try {
      const file = await makePdf(true);
      const nr = file.name.replace(/^Regierapport-/, "").replace(/\.pdf$/, "");
      toast.dismiss(toastId);
      const company = model.company;
      const sender = { ...company, technician: model.technician };
      await sendPdfByMail(file, {
        to: job.customers?.email,
        subject: `Regierapport ${nr} – ${model.title}`,
        body: `${greeting(job.customers)}\n\nIm Anhang erhalten Sie unseren Regierapport ${nr} für «${model.title}».\n\n${signature(signatureOf(sender))}`,
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Teilen fehlgeschlagen", { id: toastId });
    } finally {
      setBusy(false);
    }
  }

  if (!ready) return null;

  return (
    <>
      <Button variant="outline" className="h-12 w-full text-base font-semibold" disabled={busy} onClick={() => setOpen(true)}>
        <Eye className="h-5 w-5" /> Regierapport · PDF-Vorschau
      </Button>
      {open && model && <div aria-hidden style={{ position: "fixed", left: "-10000px", top: 0, width: "190mm" }}>
        <style>{SERVICE_REPORT_CSS}</style>
        <div ref={pageRef} style={{ background: "#fff" }}><ServiceReportDocument model={model} /></div>
      </div>}
      <PdfPreview title="Regierapport" description={originalCurrent ? "Gesichertes Original – unverändert und durch das Anschauen nicht versendet." : rapportNr || job.report_number ? "Aktueller Stand – wird durch das Anschauen nicht versendet." : "Vorschau – Rapportnummer erst beim Speichern, Teilen oder Drucken."} open={open} onOpenChange={setOpen} ready={!loading && !!model} makeFile={() => makePdf()} onDownload={() => onDownload()} onMail={() => onShare()} onPrint={onPrint} />
    </>
  );
}
