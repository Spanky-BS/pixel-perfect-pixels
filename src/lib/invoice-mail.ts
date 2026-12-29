import { formatCHF } from "@/lib/app";
import { formatISODate } from "@/lib/customer-invoice";
import { invoiceKindLabel, invoicePayable, type InvoiceSnapshot } from "@/lib/invoice-snapshot";

/** E-mail text that matches the attached invoice document. */
export function invoiceMailText(doc: InvoiceSnapshot, status: string) {
  if (doc.kind === "storno") {
    return `Im Anhang erhalten Sie unseren Stornobeleg ${doc.number} zu ${doc.cancels_number ?? "der ursprünglichen Rechnung"}. Die ursprüngliche Forderung ist damit aufgehoben.`;
  }
  const label = `${invoiceKindLabel(doc.kind)} ${doc.number}`;
  const amount = formatCHF(Number(doc.amount_due));
  if (status === "storniert") {
    return `Im Anhang erhalten Sie unsere ${label}. Diese Rechnung wurde storniert. Es ist kein Betrag mehr zu zahlen.`;
  }
  if (!invoicePayable(doc)) {
    return `Im Anhang erhalten Sie unsere ${label} über ${amount}. Es ist kein Betrag zu zahlen.\n\nVielen Dank für Ihren Auftrag.`;
  }
  if (status === "bezahlt") {
    return `Im Anhang erhalten Sie unsere ${label} über ${amount}. Diese Rechnung ist bereits bezahlt.\n\nVielen Dank für Ihren Auftrag.`;
  }
  const qr = doc.qr ? "\nDer QR-Einzahlungsschein befindet sich auf der letzten Seite." : "";
  return `Im Anhang erhalten Sie unsere ${label} über ${amount}, zahlbar bis ${formatISODate(doc.due_date)}.${qr}\n\nVielen Dank für Ihren Auftrag.`;
}
