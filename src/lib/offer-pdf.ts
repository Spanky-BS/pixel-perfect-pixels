import { supabase } from "@/integrations/supabase/client";
import { requireUserId } from "@/lib/app";
import type { QuotationLike } from "@/lib/offer-snapshot";

export const OFFER_PDF_BUCKET = "offer-pdfs";
export const OFFER_PDF_FAILED = "Offert-PDF konnte nicht gesichert werden. Bitte erneut versuchen.";

export function offerPdfPath(userId: string, jobId: string, quotationId: string, attempt: string = crypto.randomUUID()) {
  return `${userId}/${jobId}/${quotationId}/${attempt}.pdf`;
}

export function offerHasOriginal(q: Pick<QuotationLike, "pdf_path">) {
  return !!q.pdf_path;
}

/** Neue Versionen dürfen ein Original erhalten; historische Stände ohne pdf_issued_at nicht. */
export function mayStoreOfferOriginal(q: Pick<QuotationLike, "version" | "pdf_path" | "pdf_issued_at">) {
  return q.version != null && (!!q.pdf_path || !!q.pdf_issued_at);
}

export async function downloadOfferPdf(path: string, filename: string) {
  const { data, error } = await supabase.storage.from(OFFER_PDF_BUCKET).download(path);
  if (error || !data) throw new Error(error?.message || "Original-PDF konnte nicht geladen werden.");
  return new File([data], filename, { type: "application/pdf" });
}

async function readQuotation(id: string) {
  const { data, error } = await supabase.from("quotations").select("*").eq("id", id).maybeSingle();
  if (error || !data) return null;
  return data as QuotationLike;
}

/** Speichert das ausgegebene PDF einmal. Wiederholung liefert denselben Beleg. */
export async function storeOfferOriginal(quotation: QuotationLike, file: File): Promise<QuotationLike> {
  if (quotation.pdf_path) return quotation;
  if (!mayStoreOfferOriginal(quotation) || !quotation.job_id) throw new Error(OFFER_PDF_FAILED);
  const uid = await requireUserId();
  const path = offerPdfPath(uid, quotation.job_id, quotation.id);
  const uploaded = await supabase.storage.from(OFFER_PDF_BUCKET).upload(path, file, { contentType: "application/pdf", upsert: false });
  if (uploaded.error) throw new Error(OFFER_PDF_FAILED);
  const { data, error } = await supabase.rpc("complete_offer_pdf", { p_quotation_id: quotation.id, p_pdf_path: path });
  if (!error && data) return data as QuotationLike;
  const landed = await readQuotation(quotation.id);
  if (landed?.pdf_path) return landed;
  throw new Error(error?.message || OFFER_PDF_FAILED);
}
