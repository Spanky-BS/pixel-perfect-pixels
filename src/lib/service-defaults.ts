import { supabase } from "@/integrations/supabase/client";
import { VEHICLE_KIND } from "@/lib/app";
import { missingServiceExtras } from "@/lib/service-billing";

export type ServiceDefaultRow = { kind: string; description: string; quantity: number; price: number };

/** Standard-Fahrzeugpauschale nur vorschlagen, solange weder Pauschale noch alte Anfahrt gespeichert ist. */
export function missingVehicleExtra(rows: Record<string, unknown>[], vehicleFee: number): ServiceDefaultRow | null {
  if (rows.some((row) => row["kind"] === VEHICLE_KIND || row["kind"] === "Anfahrt")) return null;
  const price = Number.isFinite(vehicleFee) ? vehicleFee : 0;
  return { kind: VEHICLE_KIND, description: VEHICLE_KIND, quantity: 1, price };
}

export function missingConfirmedServiceDefaults(rows: Record<string, unknown>[], vehicleFee: number): ServiceDefaultRow[] {
  const vehicle = missingVehicleExtra(rows, vehicleFee);
  return [...(vehicle ? [vehicle] : []), ...missingServiceExtras(rows)];
}

/** Anzeigevorschlag ohne Speichern. Bestehende und bewusst auf 0 gesetzte Zeilen bleiben unverändert. */
export function withProposedServiceExtras(rows: Record<string, unknown>[], vehicleFee: number): Record<string, unknown>[] {
  return [...rows, ...missingConfirmedServiceDefaults(rows, vehicleFee)];
}

/** Vorschläge nur, solange Standardbeträge noch bestätigt werden dürfen. Erledigte Aufträge bleiben unverändert. */
export function extrasForServiceDocuments(
  rows: Record<string, unknown>[],
  vehicleFee: number,
  job: { status?: string | null; lifecycle_status?: string | null },
  invoices: { status?: string | null }[],
) {
  return canConfirmServiceDefaults(job, invoices) ? withProposedServiceExtras(rows, vehicleFee) : rows;
}

export function canConfirmServiceDefaults(job: { status?: string | null; lifecycle_status?: string | null }, invoices: { status?: string | null }[]) {
  if (["Verrechnet", "Erledigt", "Abgesagt"].includes(String(job.status ?? ""))) return false;
  if (job.lifecycle_status && job.lifecycle_status !== "active") return false;
  return !invoices.some((invoice) => invoice.status !== "storniert");
}

/**
 * Speichert fehlende Standardpauschalen erst in einer bestehenden Bestätigungsaktion.
 * Bereits vorhandene Beträge, auch CHF 0, werden nicht überschrieben oder erneut angelegt.
 */
export async function confirmMissingServiceDefaults(jobId: string) {
  const [job, invoices, extras, settings] = await Promise.all([
    supabase.from("jobs").select("status, lifecycle_status").eq("id", jobId).single(),
    supabase.from("customer_invoices").select("id, status").eq("job_id", jobId).neq("status", "storniert").limit(1),
    supabase.from("service_additional_costs").select("kind, description, quantity, price").eq("job_id", jobId),
    supabase.from("settings").select("vehicle_fee").maybeSingle(),
  ]);
  if (job.error) throw job.error;
  if (invoices.error) throw invoices.error;
  if (extras.error) throw extras.error;
  if (settings.error) throw settings.error;
  if (!canConfirmServiceDefaults(job.data, invoices.data ?? [])) return false;
  const missing = missingConfirmedServiceDefaults(extras.data ?? [], Number(settings.data?.vehicle_fee ?? 0));
  if (!missing.length) return false;
  const { error } = await supabase.from("service_additional_costs").insert(missing.map((row) => ({ ...row, job_id: jobId })));
  if (error) throw error;
  return true;
}
