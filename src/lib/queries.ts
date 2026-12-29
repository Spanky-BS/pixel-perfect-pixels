import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import type { JobWithCustomer } from "@/components/JobCard";
import { isOfferLocked } from "@/lib/app";
import { hasOfferBillingMark, storedOfferTextRows, withOfferBillingMark, type OfferTextRow } from "@/lib/offer-editor";
import { sameMaterialChange, storedMaterialChange, withMaterialChangeEntry, type MaterialChangeEntry } from "@/lib/material-change";
import { confirmedOffer } from "@/lib/offer-snapshot";
import type { OverviewInvoice } from "@/lib/invoice-overview";

export const customerInvoicesQueryKey = (jobId: string) => ["customer_invoices", jobId] as const;
export const quotationsQueryKey = (jobId: string) => ["quotations", jobId] as const;

export const customerInvoicesQuery = (jobId: string) =>
  queryOptions({
    queryKey: customerInvoicesQueryKey(jobId),
    queryFn: async () => {
      const { data, error } = await supabase.from("customer_invoices").select("*").eq("job_id", jobId).order("created_at");
      if (error) throw error;
      return data;
    },
  });

export const invoiceOverviewQueryKey = ["customer_invoices_overview"] as const;
const OVERVIEW_COLUMNS = "id, job_id, kind, number, invoice_date, due_date, title, total, akonto_deducted, amount_due, status, paid_at, released_at, billing_address, cancel_reason, cancels_invoice_id, created_at";
const OVERVIEW_PAGE = 500;

/** All customer invoices of the user, across active and archived jobs. */
export const invoiceOverviewQuery = () =>
  queryOptions({
    queryKey: invoiceOverviewQueryKey,
    queryFn: async () => {
      const all: OverviewInvoice[] = [];
      for (let from = 0; ; from += OVERVIEW_PAGE) {
        const { data, error } = await supabase.from("customer_invoices").select(OVERVIEW_COLUMNS)
          .order("id").range(from, from + OVERVIEW_PAGE - 1);
        if (error) throw error;
        all.push(...data);
        if (data.length < OVERVIEW_PAGE) return all;
      }
    },
  });

export const quotationsQuery = (jobId: string) =>
  queryOptions({
    queryKey: quotationsQueryKey(jobId),
    queryFn: async () => {
      const { data, error } = await supabase.from("quotations").select("*").eq("job_id", jobId).order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

const OFFER_STATUS_FAILED = "Offertstatus konnte nicht geprüft werden. Bitte erneut versuchen.";
const OFFER_TEXT_FAILED = "Offerttext konnte nicht gespeichert werden. Bitte erneut versuchen.";
const MATERIAL_CHANGE_FAILED = "Mengenänderung konnte nicht gespeichert werden. Bitte erneut versuchen.";
export const MATERIAL_CHANGE_CONFLICT = "Diese Menge wurde inzwischen geändert. Bitte den aktuellen Stand prüfen.";

/**
 * Remembers the current billing wording before an offer is issued for the first time.
 * Already issued offers are left untouched. Throws when the state cannot be read or stored.
 */
export async function rememberOfferBillingText(jobId: string) {
  const quotes = await supabase.from("quotations").select("id").eq("job_id", jobId);
  if (quotes.error) throw new Error(OFFER_STATUS_FAILED);
  await updateOfferTextRows(jobId, (rows, status) => {
    if (hasOfferBillingMark(rows) || (quotes.data ?? []).length > 0 || isOfferLocked(status)) return null;
    return withOfferBillingMark(rows);
  }, { read: OFFER_STATUS_FAILED, write: OFFER_TEXT_FAILED });
}

/** Stable JSON text, because jsonb returns keys in its own order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

async function readOfferTextRows(jobId: string) {
  try {
    const { data, error } = await supabase.from("jobs").select("status, offer_text_rows, updated_at").eq("id", jobId).maybeSingle();
    return error ? null : data;
  } catch {
    return null;
  }
}

/**
 * Changes jobs.offer_text_rows in one conditional update. The write only lands while the job is
 * unchanged since it was read (updated_at); otherwise the change is applied to the newer state.
 * `change` returns null when nothing needs to be stored.
 */
async function updateOfferTextRows(
  jobId: string,
  change: (rows: unknown, status: string) => unknown[] | null,
  failed: { read: string; write: string },
): Promise<unknown> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const job = await readOfferTextRows(jobId);
    if (!job) throw new Error(failed.read);
    const next = change(job.offer_text_rows, job.status);
    if (next == null || canonical(next) === canonical(job.offer_text_rows)) return job.offer_text_rows;
    let saved: { data: Array<{ offer_text_rows: unknown }> | null; error: unknown };
    try {
      saved = await supabase.from("jobs").update({ offer_text_rows: next as NonNullable<Json> })
        .eq("id", jobId).eq("updated_at", job.updated_at).select("offer_text_rows");
    } catch (error) {
      saved = { data: null, error };
    }
    if (saved.error) {
      // The response may have been lost after the write landed.
      const after = await readOfferTextRows(jobId);
      if (after && canonical(after.offer_text_rows) === canonical(next)) return after.offer_text_rows;
      throw new Error(failed.write);
    }
    if (saved.data?.length) return saved.data[0]!.offer_text_rows;
  }
  throw new Error(failed.write);
}

/** Stores the visible offer text rows and keeps the hidden entries currently stored. */
export function saveOfferTextRows(jobId: string, rows: OfferTextRow[]) {
  return updateOfferTextRows(jobId, (current) => storedOfferTextRows(rows, current), { read: OFFER_TEXT_FAILED, write: OFFER_TEXT_FAILED });
}

/**
 * Stores decision and agreed quantity of one offer position in a single write.
 * `seen` is the state the user saw; a different stored state is not overwritten.
 * Repeating the same change is harmless.
 */
export async function saveMaterialChange(jobId: string, materialId: string, entry: MaterialChangeEntry | null, seen: { entry: MaterialChangeEntry | null; actual: number | string | null }) {
  let material: { actual_quantity: number | null } | null = null;
  let readFailed = false;
  try {
    const { data, error } = await supabase.from("material_requirements").select("actual_quantity").eq("id", materialId).eq("job_id", jobId).maybeSingle();
    if (error) readFailed = true;
    else material = data;
  } catch {
    readFailed = true;
  }
  if (readFailed) throw new Error(MATERIAL_CHANGE_FAILED);
  if (material) {
    const actual = material.actual_quantity == null ? null : Number(material.actual_quantity);
    if (actual !== (seen.actual == null ? null : Number(seen.actual))) throw new Error(MATERIAL_CHANGE_CONFLICT);
  } else {
    // A confirmed earlier version can still bill a position that the current draft no longer holds.
    if (seen.actual != null && seen.actual !== "") throw new Error(MATERIAL_CHANGE_CONFLICT);
    let quotations: Parameters<typeof confirmedOffer>[0] = null;
    try {
      const { data, error } = await supabase.from("quotations").select("*").eq("job_id", jobId);
      if (!error) quotations = data;
    } catch {
      quotations = null;
    }
    const row = confirmedOffer(quotations)?.snapshot.rows.find((r) => r.kind === "material" && r.id === materialId);
    if (!quotations) throw new Error(MATERIAL_CHANGE_FAILED);
    if (!row) throw new Error(MATERIAL_CHANGE_FAILED);
  }
  return updateOfferTextRows(jobId, (rows) => {
    const current = storedMaterialChange(rows, materialId);
    if (sameMaterialChange(current, entry)) return null;
    if (!sameMaterialChange(current, seen.entry)) throw new Error(MATERIAL_CHANGE_CONFLICT);
    return withMaterialChangeEntry(rows, materialId, entry);
  }, { read: MATERIAL_CHANGE_FAILED, write: MATERIAL_CHANGE_FAILED });
}

/** Nach Kundenzuordnung, Offertenversand, Bestätigung und Rechnungsausstellung dieselben Beleg-Caches aktualisieren. */
export function invalidateJobDocuments(qc: QueryClient, jobId: string) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: customerInvoicesQueryKey(jobId) }),
    qc.invalidateQueries({ queryKey: invoiceOverviewQueryKey }),
    qc.invalidateQueries({ queryKey: quotationsQueryKey(jobId) }),
    qc.invalidateQueries({ queryKey: ["customer-documents"] }),
    qc.invalidateQueries({ queryKey: ["job", jobId] }),
    qc.invalidateQueries({ queryKey: ["jobs"] }),
    qc.invalidateQueries({ queryKey: ["customer-jobs"] }),
  ]);
}

export const jobsQuery = () =>
  queryOptions({
    queryKey: ["jobs"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("jobs")
        .select("*, customers(company_name, first_name, last_name)")
        .order("updated_at", { ascending: false });
      if (error) throw error;
      return data as JobWithCustomer[];
    },
  });

export const customersQuery = () =>
  queryOptions({
    queryKey: ["customers"],
    queryFn: async () => {
      const { data, error } = await supabase.from("customers").select("*").order("company_name").order("last_name");
      if (error) throw error;
      return data;
    },
  });

export const categoriesQuery = () =>
  queryOptions({
    queryKey: ["categories"],
    queryFn: async () => {
      const { data, error } = await supabase.from("material_categories").select("*").order("sort_order");
      if (error) throw error;
      return data;
    },
  });

export const settingsQuery = () =>
  queryOptions({
    queryKey: ["settings"],
    queryFn: async () => {
      const { data, error } = await supabase.from("settings").select("*").maybeSingle();
      if (error) throw error;
      return data;
    },
  });

export const productsQuery = () =>
  queryOptions({
    queryKey: ["products"],
    queryFn: async () => {
      const { data, error } = await supabase.from("products").select("*").eq("active", true).order("name");
      if (error) throw error;
      return data;
    },
  });
