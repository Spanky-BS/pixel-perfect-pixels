import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import { offerInputs, parseOfferSnapshot, sameOfferContent, type OfferSnapshot, type QuotationLike } from "@/lib/offer-snapshot";

export type OfferRelease = {
  jobId: string;
  action: "send" | "confirm" | "secure";
  /** Newest version the user saw, 0 when there was none. */
  expectedVersion: number;
} & ({ quotationId: string; snapshot?: undefined } | { snapshot: OfferSnapshot; quotationId?: undefined });

export const OFFER_RELEASE_FAILED = "Offertstand konnte nicht gespeichert werden. Bitte erneut versuchen.";
export const OFFER_RELEASE_CONFLICT = "Die Offerte wurde inzwischen geändert. Bitte den aktuellen Stand prüfen.";

function landed(rows: QuotationLike[], r: OfferRelease) {
  const versions = rows.filter((q) => q.version != null).sort((a, b) => Number(b.version) - Number(a.version));
  if (r.quotationId) return versions.find((q) => q.id === r.quotationId && (r.action === "send" || q.status === "Bestätigt"));
  const q = r.action === "send" ? versions[0] : versions.find((v) => v.status === "Bestätigt");
  const s = q ? parseOfferSnapshot(q.snapshot) : null;
  return s && r.snapshot && sameOfferContent(s, r.snapshot) ? q : undefined;
}

/** Whether the stored offer inputs still match what is shown. */
export async function offerInputsCurrent(jobId: string, inputs: string) {
  const [job, labour, materials] = await Promise.all([
    supabase.from("jobs").select("*").eq("id", jobId).maybeSingle(),
    supabase.from("labour_items").select("*").eq("job_id", jobId).order("sort_order").order("created_at"),
    supabase.from("material_requirements").select("*, products(*)").eq("job_id", jobId).order("sort_order").order("created_at"),
  ]);
  if (job.error || labour.error || materials.error || !job.data) throw new Error("Offertpositionen konnten nicht geprüft werden. Bitte erneut versuchen.");
  return offerInputs(job.data, labour.data ?? [], materials.data ?? []) === inputs;
}

/** Stores or confirms one offer version atomically. Repeating the same release stores nothing twice. */
export async function releaseOffer(r: OfferRelease): Promise<QuotationLike> {
  let error: { message: string } | null = null;
  try {
    const res = await supabase.rpc("release_offer", {
      p_job_id: r.jobId,
      p_action: r.action,
      p_expected_version: r.expectedVersion,
      ...(r.quotationId ? { p_quotation_id: r.quotationId } : { p_snapshot: r.snapshot as unknown as Json }),
    });
    if (!res.error && res.data) return res.data as QuotationLike;
    error = res.error ?? { message: "empty" };
  } catch (e) {
    error = { message: e instanceof Error ? e.message : String(e) };
  }
  if (/inzwischen geändert|bereits bestätigt/.test(error.message)) throw new Error(OFFER_RELEASE_CONFLICT);
  // The response may have been lost after the release landed.
  try {
    const { data } = await supabase.from("quotations").select("*").eq("job_id", r.jobId);
    const hit = data ? landed(data, r) : undefined;
    if (hit) return hit;
  } catch {
    // Reported below.
  }
  throw new Error(OFFER_RELEASE_FAILED);
}
