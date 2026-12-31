import { isTravelLabour } from "@/lib/service-billing";

export const REPORT_PDF_BUCKET = "report-pdfs";
export const REPORT_PDF_FAILED = "Rapport-PDF konnte nicht gesichert werden. Bitte erneut versuchen.";

type JobLike = {
  problem_description?: string | null;
  customer_request?: string | null;
  completion_notes?: string | null;
  customer_id?: string | null;
  street?: string | null;
  zip?: string | null;
  city?: string | null;
  title?: string | null;
  signature_path?: string | null;
  report_number?: string | null;
  report_pdf_path?: string | null;
  report_content_hash?: string | null;
  report_issued_at?: string | null;
};

function text(value: unknown) {
  return String(value ?? "").trim();
}

function stableRows(rows: Record<string, unknown>[], keys: string[]) {
  return rows
    .map((row) => keys.map((key) => text(row[key])).join("\u001f"))
    .sort()
    .join("\u001e");
}

/** Leistungsstand des Rapports. Stammdaten der Firma und des Kundenstamms gehören nicht dazu. */
export function serviceReportPerformanceState(input: {
  job: JobLike;
  labour: Record<string, unknown>[];
  material: Record<string, unknown>[];
  extras: Record<string, unknown>[];
}) {
  const { job } = input;
  return [
    text(job.title),
    text(job.problem_description),
    text(job.customer_request),
    text(job.completion_notes),
    text(job.customer_id),
    text(job.street),
    text(job.zip),
    text(job.city),
    stableRows(input.labour.filter((row) => !isTravelLabour(row)), ["description", "hours", "hourly_rate", "technician"]),
    stableRows(input.material, ["description", "quantity", "unit", "sales_price"]),
    stableRows(input.extras, ["kind", "description", "quantity", "price"]),
  ].join("\n");
}

export function serviceReportContentHash(state: string) {
  let hash = 2166136261;
  for (let i = 0; i < state.length; i++) {
    hash ^= state.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function serviceReportPerformanceHash(input: Parameters<typeof serviceReportPerformanceState>[0]) {
  return serviceReportContentHash(serviceReportPerformanceState(input));
}

export function issuedServiceReportHash(performanceHash: string, reportNumber: string | null | undefined, signaturePath: string | null | undefined) {
  return serviceReportContentHash(`${performanceHash}\n${text(reportNumber)}\n${text(signaturePath)}`);
}

/**
 * Historische Rapporte mit Nummer, aber ohne gesichertes Original, werden nicht nachträglich zum Original.
 * Eine begonnene Ausgabe (`report_issued_at`) ohne Datei bleibt wiederholbar.
 */
export function mayStoreServiceReportOriginal(
  job: Pick<JobLike, "report_number" | "report_pdf_path" | "report_issued_at">,
  assignedNow: boolean,
) {
  if (job.report_pdf_path) return true;
  if (!job.report_number) return true;
  if (job.report_issued_at) return true;
  return assignedNow;
}

export function serviceReportOriginalMatches(job: Pick<JobLike, "report_pdf_path" | "report_content_hash">, issuedHash: string) {
  return !!job.report_pdf_path && job.report_content_hash === issuedHash;
}

export function reportPdfPath(userId: string, jobId: string, fileId: string) {
  return `${userId}/${jobId}/${fileId}.pdf`;
}
