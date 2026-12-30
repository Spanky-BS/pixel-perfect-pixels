import { isTravelLabour } from "@/lib/service-billing";

export const REPORT_PDF_BUCKET = "report-pdfs";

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
  signature_content_hash?: string | null;
  report_number?: string | null;
  report_pdf_path?: string | null;
  report_content_hash?: string | null;
  report_issued_at?: string | null;
};

type CustomerLike = {
  company_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  phone?: string | null;
  email?: string | null;
  street?: string | null;
  zip?: string | null;
  city?: string | null;
} | null;

function text(value: unknown) {
  return String(value ?? "").trim();
}

function stableRows(rows: Record<string, unknown>[], keys: string[]) {
  return rows
    .map((row) => keys.map((key) => text(row[key])).join("\u001f"))
    .sort()
    .join("\u001e");
}

/** Leistungsstand, den die Kundenunterschrift bestätigt. Interne Notizen gehören nicht dazu. */
export function serviceReportPerformanceState(input: {
  job: JobLike;
  customer?: CustomerLike;
  labour: Record<string, unknown>[];
  material: Record<string, unknown>[];
  extras: Record<string, unknown>[];
}) {
  const { job, customer } = input;
  return [
    text(job.title),
    text(job.problem_description),
    text(job.customer_request),
    text(job.completion_notes),
    text(job.customer_id),
    text(job.street),
    text(job.zip),
    text(job.city),
    text(customer?.company_name),
    text(customer?.first_name),
    text(customer?.last_name),
    text(customer?.phone),
    text(customer?.email),
    text(customer?.street),
    text(customer?.zip),
    text(customer?.city),
    stableRows(input.labour.filter((row) => !isTravelLabour(row)), ["description", "hours", "hourly_rate", "technician"]),
    stableRows(input.material, ["description", "quantity", "unit", "sales_price"]),
    stableRows(input.extras, ["kind", "description", "quantity", "price"]),
  ].join("\n");
}

/** Kurzer, stabiler Änderungsfingerabdruck. Kein kryptografischer Nachweis. */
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
 * Unterschrift gilt nur für den gespeicherten Leistungsstand.
 * Ohne Hash bleibt eine ältere Unterschrift sichtbar, bis sich der Inhalt ändert und die App sie löst.
 */
export function activeServiceSignaturePath(job: Pick<JobLike, "signature_path" | "signature_content_hash">, performanceHash: string) {
  if (!job.signature_path) return null;
  if (!job.signature_content_hash) return job.signature_path;
  return job.signature_content_hash === performanceHash ? job.signature_path : null;
}

/**
 * Historische Rapporte mit Nummer, aber ohne gesichertes Original, werden nicht nachträglich zum Original.
 * Eine begonnene Ausgabe (`report_issued_at`) ohne Datei bleibt wiederholbar, auch nach erneutem Öffnen.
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
