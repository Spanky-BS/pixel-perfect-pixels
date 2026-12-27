import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import type { Product } from "@/lib/products";
import { matchInvoiceLine } from "@/lib/invoice-match";
import { effectiveUnitEk, invoiceNetCost, type InvoiceNetResult } from "@/lib/invoice-cost";

export type SupplierInvoice = Tables<"supplier_invoices">;
export type SupplierInvoiceItem = Tables<"supplier_invoice_items">;
export type { InvoiceNetResult };

/** Full job overview: every uploaded supplier invoice. */
export function jobInvoicesQueryKey(jobId: string) {
  return ["supplier-invoices", jobId] as const;
}

/** Costed invoices only. Nested under the job key so one invalidation refreshes both views. */
export function costedJobInvoicesQueryKey(jobId: string) {
  return ["supplier-invoices", jobId, "costed"] as const;
}

export function isCostedInvoice(inv: { included_in_costs?: boolean | null; review_status?: string | null }) {
  return inv.included_in_costs === true && inv.review_status === "bestaetigt";
}

export function extractionLabel(s: string) {
  if (s === "wird_gelesen") return "Wird gelesen";
  if (s === "ausgelesen") return "Ausgelesen";
  if (s === "fehlgeschlagen") return "Lesen fehlgeschlagen";
  if (s === "manuelle_pruefung") return "Manuell prüfen";
  return "Ausstehend";
}

export function reviewLabel(s: string) {
  if (s === "bestaetigt") return "Bestätigt";
  return "Zur Prüfung";
}

export { effectiveUnitEk, invoiceNetCost, findCostDuplicate, invoiceIdentity } from "@/lib/invoice-cost";

export async function fetchJobInvoices(jobId: string, costedOnly = false) {
  let q = supabase.from("supplier_invoices").select("*").eq("job_id", jobId).order("created_at", { ascending: false });
  if (costedOnly) q = q.eq("included_in_costs", true).eq("review_status", "bestaetigt");
  const { data, error } = await q;
  if (error) throw error;
  const ids = (data ?? []).map((d) => d.id);
  if (!ids.length) return (data ?? []).map((inv) => ({ ...inv, supplier_invoice_items: [] as SupplierInvoiceItem[] }));
  const { data: its, error: iErr } = await supabase.from("supplier_invoice_items").select("*").in("invoice_id", ids);
  if (iErr) throw iErr;
  const by = new Map<string, SupplierInvoiceItem[]>();
  (its ?? []).forEach((it) => {
    const arr = by.get(it.invoice_id) ?? [];
    arr.push(it);
    by.set(it.invoice_id, arr);
  });
  return (data ?? []).map((inv) => ({ ...inv, supplier_invoice_items: by.get(inv.id) ?? [] }));
}

/** @deprecated use invoiceNetCost — never treat unknown gross as net */
export function invoiceNet(inv: Pick<SupplierInvoice, "net_total" | "gross_total" | "vat_amount">, items: Pick<SupplierInvoiceItem, "net_total">[]) {
  const r = invoiceNetCost(inv, items);
  return r.complete ? r.net : 0;
}

export type InvoiceMatchSave = {
  id?: string;
  match_kind?: string | null;
  matched_product_id?: string | null;
  product_id?: string | null;
  new_product?: string;
  price_decision?: string;
  review_status: string;
  price_mode: "none" | "history" | "observe" | "apply_master" | "date";
  price_product_id?: string | null;
  price?: number | null;
};

/** Plans the automatic product matching that is stored together with the confirmation. */
export function planInvoiceMatches(invoice: SupplierInvoice, items: SupplierInvoiceItem[], products: Product[]) {
  const remaining: SupplierInvoiceItem[] = [];
  const matches: InvoiceMatchSave[] = [];
  for (const item of items) {
    // An assignment that is already stored stays as it is.
    if (item.product_id || item.review_status === "erledigt") continue;
    const ek = effectiveUnitEk(item);
    const m = matchInvoiceLine(
      {
        description: item.description,
        manufacturer: item.manufacturer,
        manufacturer_article_no: item.manufacturer_article_no,
        supplier_article_no: item.supplier_article_no,
        supplier_name: invoice.supplier_name,
        unit_price: ek,
        unit: item.unit,
      },
      products,
    );
    const match: InvoiceMatchSave = {
      id: item.id,
      match_kind: m.kind,
      matched_product_id: m.product?.id ?? null,
      review_status: item.review_status,
      price_mode: "none",
    };
    const lowConfidence = item.confidence === "niedrig" || invoice.extraction_confidence === "niedrig";
    const missingArt = !item.manufacturer_article_no?.trim() && !item.supplier_article_no?.trim();
    if (m.kind === "exact_match" && m.product && ek != null && !lowConfidence && !missingArt) {
      Object.assign(match, { product_id: m.product.id, review_status: "erledigt", price_mode: "observe", price_product_id: m.product.id, price: ek });
    } else {
      remaining.push({ ...item, match_kind: m.kind, matched_product_id: m.product?.id ?? null });
    }
    matches.push(match);
  }
  return { matches, remaining };
}
