import { supabase } from "@/integrations/supabase/client";
import { requireUserId } from "@/lib/app";
import { REPORT_PDF_BUCKET, reportPdfPath } from "@/lib/service-report-state";

export async function invalidateServiceSignature(jobId: string) {
  const current = await supabase.from("jobs").select("signature_path").eq("id", jobId).maybeSingle();
  if (current.error) throw current.error;
  if (!current.data?.signature_path) return;
  const { error } = await supabase.from("jobs").update({ signature_path: null, signature_content_hash: null }).eq("id", jobId);
  if (error) throw error;
}

export async function downloadServiceReportOriginal(path: string, filename: string) {
  const { data, error } = await supabase.storage.from(REPORT_PDF_BUCKET).download(path);
  if (error || !data) throw new Error(error?.message || "Original-PDF konnte nicht geladen werden.");
  return new File([data], filename, { type: "application/pdf" });
}

/** Speichert ein neues Original. Bestehende Dateien werden nicht überschrieben. */
export async function storeServiceReportOriginal(jobId: string, file: File, contentHash: string) {
  const uid = await requireUserId();
  const path = reportPdfPath(uid, jobId, crypto.randomUUID());
  const uploaded = await supabase.storage.from(REPORT_PDF_BUCKET).upload(path, file, { contentType: "application/pdf", upsert: false });
  if (uploaded.error) throw new Error(uploaded.error.message);
  const { data, error } = await supabase.rpc("issue_service_report_original", {
    p_job_id: jobId,
    p_pdf_path: path,
    p_content_hash: contentHash,
  });
  if (!error && data) return data;
  const landed = await supabase.from("jobs").select("report_pdf_path, report_content_hash").eq("id", jobId).maybeSingle();
  if (landed.data?.report_pdf_path && landed.data.report_content_hash === contentHash) return landed.data;
  throw new Error(error?.message || "Original-PDF konnte nicht gesichert werden.");
}
