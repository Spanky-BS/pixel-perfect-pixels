import type { QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { canMarkPaid, type OverviewInvoice } from "@/lib/invoice-overview";
import { customerInvoicesQueryKey, invalidateJobDocuments, invoiceOverviewQueryKey } from "@/lib/queries";

type Invoice = Database["public"]["Tables"]["customer_invoices"]["Row"];
type PayableInvoice = Pick<OverviewInvoice, "id" | "job_id" | "kind" | "number" | "status" | "released_at">;

export const PAYMENT_SAVE_FAILED = "Zahlungsstatus konnte nicht gespeichert werden. Bitte erneut versuchen.";
export const PAYMENT_NOT_ALLOWED = "Nur freigegebene, nicht stornierte Rechnungen können als bezahlt markiert werden.";
export const PAYMENT_CONFLICT = "Die Rechnung wurde inzwischen geändert. Bitte den aktuellen Stand prüfen.";

/** Stores only status and paid_at; the job itself stays untouched. */
export async function saveInvoicePayment(inv: PayableInvoice, paid: boolean, now = new Date()): Promise<Invoice> {
  if (!canMarkPaid(inv)) throw new Error(PAYMENT_NOT_ALLOWED);
  const status = paid ? "bezahlt" : "offen";
  let failed = false;
  try {
    const { data, error } = await supabase.from("customer_invoices")
      .update({ status, paid_at: paid ? now.toISOString() : null })
      .eq("id", inv.id)
      .eq("status", paid ? "offen" : "bezahlt")
      .select("*");
    if (!error && data?.length) return data[0]!;
    failed = !!error;
  } catch {
    failed = true;
  }
  // The response may have been lost, or another device already changed the status.
  let current: Invoice | null = null;
  try {
    const { data, error } = await supabase.from("customer_invoices").select("*").eq("id", inv.id).maybeSingle();
    if (!error) current = data;
  } catch {
    current = null;
  }
  if (current && current.status === status) return current;
  throw new Error(failed || !current ? PAYMENT_SAVE_FAILED : PAYMENT_CONFLICT);
}

/** Writes the stored payment state into the job and overview caches at once. */
export async function setInvoicePaid(qc: QueryClient, inv: PayableInvoice, paid: boolean, at = new Date()) {
  try {
    const saved = await saveInvoicePayment(inv, paid, at);
    const patch = <T extends { id: string }>(rows: T[] | undefined) =>
      rows?.map((row) => (row.id === saved.id ? { ...row, status: saved.status, paid_at: saved.paid_at } : row));
    qc.setQueryData<Invoice[]>(customerInvoicesQueryKey(inv.job_id), patch);
    qc.setQueryData<OverviewInvoice[]>(invoiceOverviewQueryKey, patch);
    return saved;
  } finally {
    void invalidateJobDocuments(qc, inv.job_id);
  }
}
