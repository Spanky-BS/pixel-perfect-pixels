import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import type { JobWithCustomer } from "@/components/JobCard";
import { isOfferLocked } from "@/lib/app";
import { hasOfferBillingMark, withOfferBillingMark } from "@/lib/offer-editor";
import { withMaterialChange, type MaterialChangeDecision } from "@/lib/material-change";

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

export const quotationsQuery = (jobId: string) =>
  queryOptions({
    queryKey: quotationsQueryKey(jobId),
    queryFn: async () => {
      const { data, error } = await supabase.from("quotations").select("*").eq("job_id", jobId).order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

/**
 * Remembers the current billing wording before an offer is issued for the first time.
 * Already issued offers are left untouched. Throws when the state cannot be read or stored.
 */
export async function rememberOfferBillingText(jobId: string) {
  const [job, quotes] = await Promise.all([
    supabase.from("jobs").select("status, offer_text_rows").eq("id", jobId).maybeSingle(),
    supabase.from("quotations").select("id").eq("job_id", jobId),
  ]);
  if (job.error || quotes.error || !job.data) throw new Error("Offertstatus konnte nicht geprüft werden. Bitte erneut versuchen.");
  if (hasOfferBillingMark(job.data.offer_text_rows) || (quotes.data ?? []).length > 0 || isOfferLocked(job.data.status)) return;
  const { error } = await supabase.from("jobs").update({ offer_text_rows: withOfferBillingMark(job.data.offer_text_rows) as NonNullable<Json> }).eq("id", jobId);
  if (error) throw new Error("Offerttext konnte nicht gespeichert werden. Bitte erneut versuchen.");
}

export async function saveMaterialChange(jobId: string, materialId: string, decision: MaterialChangeDecision | null, quantity = 0, billed?: number) {
  const { data, error } = await supabase.from("jobs").select("offer_text_rows").eq("id", jobId).maybeSingle();
  if (error || !data) throw new Error("Mengenänderung konnte nicht gespeichert werden. Bitte erneut versuchen.");
  const next = withMaterialChange(data.offer_text_rows, materialId, decision, quantity, billed);
  const saved = await supabase.from("jobs").update({ offer_text_rows: next as NonNullable<Json> }).eq("id", jobId);
  if (saved.error) throw new Error("Mengenänderung konnte nicht gespeichert werden. Bitte erneut versuchen.");
  return next;
}

/** Nach Kundenzuordnung, Offertenversand, Bestätigung und Rechnungsausstellung dieselben Beleg-Caches aktualisieren. */
export function invalidateJobDocuments(qc: QueryClient, jobId: string) {
  return Promise.all([
    qc.invalidateQueries({ queryKey: customerInvoicesQueryKey(jobId) }),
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
