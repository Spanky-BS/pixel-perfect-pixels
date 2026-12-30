/**
 * Creates customer invoices through one database transaction (migration 0030).
 * Number and invoice are stored together; creating a final invoice does not close the job. The operation id doubles as the invoice id,
 * so a retry after a lost response finds the stored invoice instead of creating another one.
 */
import { supabase } from "@/integrations/supabase/client";
import { SAVE_FAILED, SaveError, operationSaved, runSave, toJson } from "@/lib/batch-save";

export const BILLING_LOAD_FAILED = "Abrechnungsdaten konnten nicht vollständig geladen werden. Bitte erneut versuchen.";
export const INVOICE_ALREADY_EXISTS = "Es gibt bereits eine Schlussrechnung.";
export const AKONTO_AFTER_SCHLUSS = "Nach einer freigegebenen Schlussrechnung kann keine Akontorechnung mehr erstellt werden.";

export type NewInvoice = {
  kind: "akonto" | "schluss";
  invoice_date: string;
  due_date: string;
  title: string;
  lines: unknown;
  net: number;
  vat_rate: number;
  vat: number;
  total: number;
  akonto_deducted?: number;
  amount_due: number;
  billing_address: string | null;
  terms_text?: string | null;
  rubric_texts?: unknown;
};

type Result<T> = { data: T | null; error: unknown };

/** Rejects a failed or missing answer of a billing query. */
export function loaded<T>(result: Result<T>): T {
  if (result.error || result.data == null) throw new Error(BILLING_LOAD_FAILED);
  return result.data;
}

/** The job together with its customer, read fresh before an invoice is stored. */
export function readInvoiceJob(jobId: string) {
  return supabase.from("jobs").select("*, customers(*)").eq("id", jobId).maybeSingle();
}

export function loadedJob<T extends { customer_id?: string | null; customers?: unknown }>(result: Result<T>): T {
  const job = loaded(result);
  if (job.customer_id && !job.customers) throw new Error(BILLING_LOAD_FAILED);
  return job;
}

/** Runs billing reads and reports every failure with the same understandable message. */
export async function readBillingData<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch {
    throw new Error(BILLING_LOAD_FAILED);
  }
}

/** Stores one invoice. Resolves true when this operation had already been stored before. */
export async function createCustomerInvoice(jobId: string, operationId: string, payload: NewInvoice): Promise<boolean> {
  try {
    return await runSave(() => supabase.rpc("create_customer_invoice", { p_job_id: jobId, p_operation_id: operationId, p_payload: toJson(payload) }));
  } catch (e) {
    if (e instanceof SaveError && e.rejected) throw e;
    // The response may have been lost after the invoice was stored.
    if (await operationSaved(operationId)) return false;
    throw e;
  }
}

/**
 * State of an earlier attempt whose outcome stayed unknown.
 * "open" means nothing was stored (or that invoice was deleted meanwhile) and saving may continue.
 */
export async function earlierInvoiceAttempt(operationId: string): Promise<"open" | "stored" | "gone"> {
  const stored = await operationSaved(operationId);
  if (stored === null) throw new SaveError("Speicherstand unbekannt");
  if (!stored) return "open";
  try {
    const { data, error } = await supabase.from("customer_invoices").select("id").eq("id", operationId).maybeSingle();
    if (error) throw error;
    return data ? "stored" : "gone";
  } catch {
    throw new SaveError("Speicherstand unbekannt");
  }
}

export function invoiceCreateMessage(error: unknown) {
  if (error instanceof SaveError) return error.rejected ? error.detail : SAVE_FAILED;
  return error instanceof Error ? error.message : SAVE_FAILED;
}
