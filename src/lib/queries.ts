import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { JobWithCustomer } from "@/components/JobCard";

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
