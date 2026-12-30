import { supabase } from "@/integrations/supabase/client";
import type { Job } from "@/lib/app";
import type { InvoiceRecord } from "@/lib/invoice-snapshot";
import type { QuotationLike } from "@/lib/offer-snapshot";

export const SEND_MARK_FAILED = "Versandstatus konnte nicht gespeichert werden. Bitte erneut versuchen.";
export const CLOSE_FAILED = "Auftrag konnte nicht abgeschlossen werden. Bitte erneut versuchen.";
export const CLOSE_NEEDS_RELEASE = "Schlussrechnung zuerst freigeben.";
export const CLOSE_NEEDS_INVOICE = "Noch keine Schlussrechnung erstellt.";

async function readQuotation(id: string) {
  const { data, error } = await supabase.from("quotations").select("*").eq("id", id).maybeSingle();
  if (error || !data) return null;
  return data as QuotationLike;
}

async function readInvoice(id: string) {
  const { data, error } = await supabase.from("customer_invoices").select("*").eq("id", id).maybeSingle();
  if (error || !data) return null;
  return data as InvoiceRecord;
}

async function readJob(id: string) {
  const { data, error } = await supabase.from("jobs").select("*").eq("id", id).maybeSingle();
  if (error || !data) return null;
  return data as Job;
}

function sendError(message: string, fallback: string) {
  if (/freigeben|storniert|Schlussrechnung|Abgesagte|nicht gefunden|gespeicherte Offertversionen/i.test(message)) return message;
  return fallback;
}

/** Marks or corrects the send status of one stored offer version. */
export async function setOfferSent(quotationId: string, sent: boolean): Promise<QuotationLike> {
  let message = "";
  try {
    const res = await supabase.rpc("set_offer_sent", { p_quotation_id: quotationId, p_sent: sent });
    if (!res.error && res.data) return res.data as QuotationLike;
    message = res.error?.message ?? "";
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  const landed = await readQuotation(quotationId);
  if (landed && (!!landed.sent_at === sent)) return landed;
  throw new Error(sendError(message, SEND_MARK_FAILED));
}

/** Marks or corrects the send status of one released invoice. Unmarking a final invoice reopens a closed job. */
export async function setInvoiceSent(invoiceId: string, sent: boolean): Promise<InvoiceRecord> {
  let message = "";
  try {
    const res = await supabase.rpc("set_invoice_sent", { p_invoice_id: invoiceId, p_sent: sent });
    if (!res.error && res.data) return res.data as InvoiceRecord;
    message = res.error?.message ?? "";
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  const landed = await readInvoice(invoiceId);
  if (landed && (!!landed.sent_at === sent)) {
    if (!sent && landed.kind === "schluss") {
      const job = await readJob(landed.job_id);
      const stillClosed = job && (job.job_type === "service" ? job.status === "Verrechnet" : job.lifecycle_status === "completed" || job.status === "Abgeschlossen");
      if (stillClosed && job?.lifecycle_status !== "cancelled" && job?.status !== "Abgesagt") throw new Error(SEND_MARK_FAILED);
    }
    return landed;
  }
  throw new Error(sendError(message, SEND_MARK_FAILED));
}

/** Marks the released final invoice as sent and closes the job in one transaction. */
export async function closeJobWithSentInvoice(invoiceId: string): Promise<Job> {
  let message = "";
  try {
    const res = await supabase.rpc("close_job_with_sent_invoice", { p_invoice_id: invoiceId });
    if (!res.error && res.data) return res.data as Job;
    message = res.error?.message ?? "";
  } catch (e) {
    message = e instanceof Error ? e.message : String(e);
  }
  const invoice = await readInvoice(invoiceId);
  const job = invoice ? await readJob(invoice.job_id) : null;
  const closed = !!job && (job.job_type === "service" ? job.status === "Verrechnet" : job.lifecycle_status === "completed" || job.status === "Abgeschlossen");
  if (invoice?.sent_at && closed) return job!;
  throw new Error(sendError(message, CLOSE_FAILED));
}
