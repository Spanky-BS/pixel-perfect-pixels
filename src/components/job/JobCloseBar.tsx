import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2 } from "lucide-react";
import { invoiceReleased } from "@/lib/invoice-snapshot";
import { isActiveJob } from "@/lib/lifecycle";
import { CLOSE_NEEDS_INVOICE, CLOSE_NEEDS_RELEASE, closeJobWithSentInvoice } from "@/lib/document-send";
import { invalidateJobDocuments } from "@/lib/queries";
import type { Job } from "@/lib/app";

type InvoiceLike = { id: string; kind: string; status: string; number: string; released_at?: string | null; sent_at?: string | null };

export function JobCloseBar({ job, invoices }: { job: Job; invoices: InvoiceLike[] | undefined }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const schluss = (invoices ?? []).find((i) => i.kind === "schluss" && i.status !== "storniert");
  const released = !!schluss && invoiceReleased(schluss);
  const label = job.job_type === "service" ? "Versendet – Auftrag abschliessen" : "Versendet – Projekt abschliessen";

  if (!isActiveJob(job)) {
    return schluss?.sent_at
      ? <p className="px-1 text-sm text-muted-foreground">Schlussrechnung versendet · Auftrag abgeschlossen</p>
      : null;
  }

  async function close() {
    if (!schluss) return toast.error(CLOSE_NEEDS_INVOICE);
    if (!released) return toast.error(CLOSE_NEEDS_RELEASE);
    setBusy(true);
    try {
      await closeJobWithSentInvoice(schluss.id);
      await invalidateJobDocuments(qc, job.id);
      toast.success(job.job_type === "service" ? "Auftrag abgeschlossen" : "Projekt abgeschlossen");
    } catch (e) {
      await invalidateJobDocuments(qc, job.id);
      toast.error(e instanceof Error ? e.message : "Auftrag konnte nicht abgeschlossen werden.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section data-workflow-target={job.job_type === "service" ? "service-billing" : "project-complete"} tabIndex={-1} className="space-y-2">
      {!schluss && <p className="px-1 text-sm text-muted-foreground">{CLOSE_NEEDS_INVOICE}</p>}
      {schluss && !released && <p className="px-1 text-sm text-muted-foreground">{CLOSE_NEEDS_RELEASE} Download oder E-Mail sichern das Original, ohne den Versand zu bestätigen.</p>}
      <button
        type="button"
        disabled={busy || !released}
        onClick={() => void close()}
        className="flex h-14 w-full items-center justify-center gap-2 rounded-xl bg-workflow text-base font-semibold text-workflow-foreground disabled:opacity-50"
      >
        <CheckCircle2 className="h-5 w-5" /> {label}
      </button>
    </section>
  );
}
