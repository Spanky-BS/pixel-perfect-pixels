import { supabase } from "@/integrations/supabase/client";
import { requireUserId } from "@/lib/app";
import { REPORT_PDF_BUCKET, REPORT_PDF_FAILED, reportPdfPath } from "@/lib/service-report-state";

export async function downloadServiceReportOriginal(path: string, filename: string) {
  const { data, error } = await supabase.storage.from(REPORT_PDF_BUCKET).download(path);
  if (error || !data) throw new Error(error?.message || "Original-PDF konnte nicht geladen werden.");
  return new File([data], filename, { type: "application/pdf" });
}

/** Speichert ein Original. Bestehende Dateien werden nicht überschrieben, ausser der Leistungsstand eines laufenden Auftrags hat sich geändert. */
export async function storeServiceReportOriginal(jobId: string, file: File, contentHash: string) {
  const uid = await requireUserId();
  const path = reportPdfPath(uid, jobId, crypto.randomUUID());
  const uploaded = await supabase.storage.from(REPORT_PDF_BUCKET).upload(path, file, { contentType: "application/pdf", upsert: false });
  if (uploaded.error) throw new Error(REPORT_PDF_FAILED);
  const { data, error } = await supabase.rpc("issue_service_report_original", {
    p_job_id: jobId,
    p_pdf_path: path,
    p_content_hash: contentHash,
  });
  if (!error && data) return data;
  const landed = await supabase.from("jobs").select("report_pdf_path, report_content_hash").eq("id", jobId).maybeSingle();
  if (landed.data?.report_pdf_path && landed.data.report_content_hash === contentHash) return landed.data;
  throw new Error(error?.message || REPORT_PDF_FAILED);
}
