import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { buildPastJobs, type PastJob } from "@/lib/experience";

const MAX_JOBS = 60;

/** Finished jobs of the signed-in user (RLS) with their planned and actual hours. */
export async function loadPastJobs(sb: SupabaseClient<Database>, excludeJobId: string): Promise<PastJob[]> {
  const { data: jobs } = await sb
    .from("jobs")
    .select("id, title, job_type, status, lifecycle_status")
    .neq("id", excludeJobId)
    .neq("lifecycle_status", "cancelled")
    .order("updated_at", { ascending: false })
    .order("id")
    .limit(300);
  const done = (jobs ?? [])
    .filter((j) => j.lifecycle_status === "completed" || j.status === "Abgeschlossen" || j.status === "Verrechnet" || j.status === "Erledigt")
    .slice(0, MAX_JOBS);
  if (!done.length) return [];
  const ids = done.map((j) => j.id);
  const [labourItems, timeEntries, serviceLabour] = await Promise.all([
    allRows((from, to) => sb.from("labour_items").select("id, job_id, description, hours, source").in("job_id", ids).order("id").range(from, to)),
    allRows((from, to) => sb.from("labour_time_entries").select("id, job_id, hours, labour_item_id").in("job_id", ids).order("id").range(from, to)),
    allRows((from, to) => sb.from("service_labour_entries").select("id, job_id, description, hours").in("job_id", ids).order("id").range(from, to)),
  ]);
  return buildPastJobs({ jobs: done, labourItems, timeEntries, serviceLabour });
}

const PAGE = 500;

/** Reads every matching row: a cut-off list would understate the hours really worked. */
async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 20000; ) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    out.push(...rows);
    if (!rows.length) break;
    from += rows.length;
  }
  return out;
}
