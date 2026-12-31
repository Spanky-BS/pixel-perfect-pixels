import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { requireUserId } from "@/lib/app";
import {
  INVOICE_AKONTO_CHANGED, INVOICE_AKONTO_DRAFTS, INVOICE_PDF_BUCKET, INVOICE_RELEASE_CONFLICT, INVOICE_RELEASE_FAILED, JOB_DELETE_BLOCKED, JOB_DELETE_CLOSED, JOB_DELETE_ORIGINALS,
  invoicePaymentBlockReason, invoicePdfPath, releasedJobInvoices, snapshotJson, type InvoiceRecord, type InvoiceSnapshot,
} from "@/lib/invoice-snapshot";
import { isActiveJob } from "@/lib/lifecycle";
import type { Job } from "@/lib/app";

function releaseError(message: string) {
  if (/inzwischen geändert/.test(message)) return INVOICE_RELEASE_CONFLICT;
  if (/Akontorechnungen haben sich geändert/.test(message)) return INVOICE_AKONTO_CHANGED;
  if (/nicht freigegebene Akontorechnungen/.test(message)) return INVOICE_AKONTO_DRAFTS;
  return message || INVOICE_RELEASE_FAILED;
}

export async function uploadInvoicePdf(jobId: string, invoiceId: string, file: File) {
  const uid = await requireUserId();
  const path = invoicePdfPath(uid, jobId, invoiceId);
  const { error } = await supabase.storage.from(INVOICE_PDF_BUCKET).upload(path, file, { contentType: "application/pdf", upsert: false });
  if (error) throw new Error(error.message);
  return path;
}

export async function downloadInvoicePdf(path: string, filename: string) {
  const { data, error } = await supabase.storage.from(INVOICE_PDF_BUCKET).download(path);
  if (error || !data) throw new Error(error?.message || "Original-PDF konnte nicht geladen werden.");
  return new File([data], filename, { type: "application/pdf" });
}

async function readInvoice(id: string) {
  const { data, error } = await supabase.from("customer_invoices").select("*").eq("id", id).maybeSingle();
  if (error || !data) throw new Error(INVOICE_RELEASE_FAILED);
  return data as InvoiceRecord;
}

/** Speichert Stand und Original, bevor Download oder E-Mail übergeben werden. Wiederholung liefert denselben Beleg. */
export async function releaseCustomerInvoice(invoice: InvoiceRecord, snapshot: InvoiceSnapshot, file: File): Promise<InvoiceRecord> {
  if (invoice.released_at && invoice.pdf_path) return invoice;
  const blocked = invoicePaymentBlockReason(snapshot);
  if (blocked) throw new Error(blocked);
  let path = "";
  try {
    path = await uploadInvoicePdf(invoice.job_id, invoice.id, file);
  } catch {
    throw new Error(INVOICE_RELEASE_FAILED);
  }
  const { data, error } = await supabase.rpc("release_customer_invoice", {
    p_invoice_id: invoice.id,
    p_snapshot: snapshotJson(snapshot),
    p_pdf_path: path,
  });
  if (!error && data) return data as InvoiceRecord;
  const landed = await readInvoice(invoice.id);
  if (landed.released_at && landed.pdf_path) return landed;
  throw new Error(releaseError(error?.message || ""));
}

export async function completeInvoicePdf(invoice: InvoiceRecord, file: File): Promise<InvoiceRecord> {
  if (invoice.pdf_path) return invoice;
  try {
    const path = await uploadInvoicePdf(invoice.job_id, invoice.id, file);
    const { data, error } = await supabase.rpc("complete_invoice_pdf", { p_invoice_id: invoice.id, p_pdf_path: path });
    if (!error && data) return data as InvoiceRecord;
  } catch {
    // Wie bei der Freigabe: nach verlorener Antwort den gespeicherten Stand lesen.
  }
  const landed = await readInvoice(invoice.id);
  if (landed.pdf_path) return landed;
  throw new Error(INVOICE_RELEASE_FAILED);
}

export async function cancelCustomerInvoice(invoice: InvoiceRecord, reason: string, creditNumber: string, snapshot: InvoiceSnapshot) {
  const { data, error } = await supabase.rpc("cancel_customer_invoice", {
    p_invoice_id: invoice.id,
    p_reason: reason,
    p_credit_number: creditNumber,
    p_snapshot: snapshot as unknown as Json,
  });
  if (!error && data) return data as InvoiceRecord;
  const { data: rows } = await supabase.from("customer_invoices").select("*").eq("cancels_invoice_id", invoice.id);
  // There is at most one credit note per invoice; the database assigns its number.
  const hit = (rows ?? []).find((row) => row.cancels_invoice_id === invoice.id);
  if (hit) return hit as InvoiceRecord;
  throw new Error(error?.message || "Stornierung fehlgeschlagen. Bitte erneut versuchen.");
}

export async function deleteJobIfAllowed(jobId: string) {
  const [{ data, error }, job, offers] = await Promise.all([
    supabase.from("customer_invoices").select("number, released_at").eq("job_id", jobId),
    supabase.from("jobs").select("status, job_type, lifecycle_status, report_pdf_path, report_pdf_history").eq("id", jobId).maybeSingle(),
    supabase.from("quotations").select("pdf_path").eq("job_id", jobId),
  ]);
  if (error) throw new Error("Rechnungsstatus konnte nicht geprüft werden.");
  if (job.error || !job.data) throw new Error("Auftrag konnte nicht geprüft werden.");
  if (offers.error) throw new Error("Offertstatus konnte nicht geprüft werden.");
  if (releasedJobInvoices(data ?? [])) throw new Error(JOB_DELETE_BLOCKED);
  if (!isActiveJob(job.data as Job)) throw new Error(JOB_DELETE_CLOSED);
  if (job.data.report_pdf_path || (job.data.report_pdf_history ?? []).length > 0 || (offers.data ?? []).some((row) => row.pdf_path)) {
    throw new Error(JOB_DELETE_ORIGINALS);
  }
  const removed = await supabase.from("jobs").delete().eq("id", jobId);
  if (removed.error) throw new Error(removed.error.message);
}
