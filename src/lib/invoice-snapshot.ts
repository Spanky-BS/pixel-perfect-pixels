import { address, customerName, defaultTechnician, type Customer, type Job } from "@/lib/app";
import { COMPANY } from "@/lib/company";
import { INVOICE_KIND_LABEL, ibanStatus, qrBillData, round2, type InvoiceLine } from "@/lib/customer-invoice";
import { customerAddressText, invoiceRecipientAddress } from "@/lib/job-party";
import { offerNumber } from "@/lib/offer-snapshot";
import type { Json } from "@/integrations/supabase/types";

export const INVOICE_PDF_BUCKET = "invoice-pdfs";

export type InvoiceKind = "akonto" | "schluss" | "storno";

export type InvoiceRecord = {
  id: string;
  job_id: string;
  kind: string;
  number: string;
  invoice_date: string;
  due_date: string;
  title: string;
  lines: unknown;
  net: number;
  vat_rate: number;
  vat: number;
  total: number;
  akonto_deducted: number;
  amount_due: number;
  status: string;
  paid_at?: string | null;
  sent_at?: string | null;
  billing_address?: string | null;
  terms_text?: string | null;
  rubric_texts?: unknown;
  created_at?: string;
  snapshot?: unknown;
  pdf_path?: string | null;
  released_at?: string | null;
  cancelled_at?: string | null;
  cancel_reason?: string | null;
  cancels_invoice_id?: string | null;
};

export type InvoiceSnapshot = {
  schema: 1;
  number: string;
  kind: InvoiceKind;
  job_id: string;
  job_type: string;
  invoice_date: string;
  due_date: string;
  title: string;
  site: string;
  billing_address: string;
  recipient_name: string;
  recipient: { name: string; street: string | null; zip: string | null; city: string | null; email: string | null };
  company: {
    name: string; street: string; zip_city: string; phone: string; email: string; website: string;
    logo_url: string; account_holder: string; technician: string; technician_phone: string;
  };
  lines: InvoiceLine[];
  rubric_texts: Record<string, string>;
  terms_text: string | null;
  net: number;
  vat_rate: number;
  vat: number;
  rounding: number;
  total: number;
  akonto_deducted: number;
  amount_due: number;
  offer_number: string | null;
  offer_version: number | null;
  quotation_id: string | null;
  report_number: string | null;
  qr: null | {
    iban: string;
    amount: number;
    creditor_name: string;
    message: string;
    reference: string | null;
    debtor: { name: string; street: string; zip: string; city: string } | null;
  };
  cancels_number: string | null;
  cancel_reason: string | null;
};

type JobLike = Pick<Job, "id" | "title" | "job_type"> & Partial<Pick<Job, "street" | "zip" | "city" | "report_number" | "created_at">> & {
  customers?: Partial<Customer> | null;
};
type SettingsLike = {
  company_name?: string | null;
  iban?: string | null;
  technician_phone?: string | null;
  default_technician?: string | null;
} | null | undefined;

function textsOf(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
}

function linesOf(value: unknown): InvoiceLine[] {
  return Array.isArray(value) ? value as InvoiceLine[] : [];
}

/** Nummerierte Altbelege ohne Freigabespalte gelten konservativ als freigegeben. */
export function invoiceReleased(inv: Pick<InvoiceRecord, "number" | "released_at">) {
  if (inv.released_at) return true;
  if (inv.released_at === undefined && inv.number && inv.number !== "ENTWURF") return true;
  return false;
}

export function akontoLockedBySchluss(
  inv: Pick<InvoiceRecord, "kind">,
  invoices: Array<Pick<InvoiceRecord, "kind" | "status" | "released_at" | "number">> | null | undefined,
) {
  return inv.kind === "akonto" && (invoices ?? []).some((row) => row.kind === "schluss" && invoiceReleased(row) && row.status !== "storniert");
}

export function invoiceEditable(
  inv: Pick<InvoiceRecord, "number" | "released_at" | "status" | "kind">,
  invoices?: Array<Pick<InvoiceRecord, "kind" | "status" | "released_at" | "number">> | null,
) {
  return inv.number !== "ENTWURF" && !invoiceReleased(inv) && inv.status !== "storniert" && inv.kind !== "storno" && !akontoLockedBySchluss(inv, invoices);
}

const STAND_KEYS = ["number", "kind", "invoice_date", "due_date", "title", "net", "vat_rate", "vat", "total", "akonto_deducted", "amount_due"] as const;

function standText(value: unknown) {
  return value == null ? "" : String(value);
}

function standJson(value: unknown) {
  return JSON.stringify(value ?? null);
}

/** True when the stored invoice stand no longer matches the stand the user is releasing. */
export function invoiceStandChanged(current: InvoiceRecord, seen: InvoiceRecord) {
  if (STAND_KEYS.some((key) => standText(current[key]) !== standText(seen[key]))) return true;
  if (standText(current.billing_address) !== standText(seen.billing_address) || standText(current.terms_text) !== standText(seen.terms_text)) return true;
  return standJson(current.lines) !== standJson(seen.lines) || standJson(current.rubric_texts ?? {}) !== standJson(seen.rubric_texts ?? {});
}

export function invoiceSnapshotMatches(inv: InvoiceRecord, snapshot: Pick<InvoiceSnapshot, "number" | "kind" | "invoice_date" | "due_date" | "title" | "lines" | "net" | "vat_rate" | "vat" | "total" | "akonto_deducted" | "amount_due" | "billing_address" | "terms_text" | "rubric_texts">) {
  return snapshot.number === inv.number && snapshot.kind === inv.kind
    && snapshot.invoice_date === inv.invoice_date && snapshot.due_date === inv.due_date
    && standText(snapshot.title) === standText(inv.title)
    && Number(snapshot.net) === Number(inv.net) && Number(snapshot.vat_rate) === Number(inv.vat_rate)
    && Number(snapshot.vat) === Number(inv.vat) && Number(snapshot.total) === Number(inv.total)
    && Number(snapshot.akonto_deducted) === Number(inv.akonto_deducted) && Number(snapshot.amount_due) === Number(inv.amount_due)
    && (!standText(inv.billing_address) || standText(snapshot.billing_address) === standText(inv.billing_address))
    && standText(snapshot.terms_text) === standText(inv.terms_text)
    && standJson(snapshot.lines) === standJson(inv.lines)
    && standJson(snapshot.rubric_texts ?? {}) === standJson(inv.rubric_texts ?? {});
}

type AkontoRow = Pick<InvoiceRecord, "kind" | "status" | "number" | "released_at">;

/** Only released, not cancelled Akontos are deducted, whether paid or not. */
export function deductibleAkonto(row: AkontoRow) {
  return row.kind === "akonto" && row.status !== "storniert" && invoiceReleased(row);
}

export function akontoDeduction(invoices: Array<AkontoRow & Pick<InvoiceRecord, "total">>) {
  return round2(invoices.filter(deductibleAkonto).reduce((total, row) => total + Number(row.total), 0));
}

/** Akonto drafts must be released or deleted before the final invoice is released. */
export function hasAkontoDrafts(invoices: AkontoRow[]) {
  return invoices.some((row) => row.kind === "akonto" && row.status !== "storniert" && !invoiceReleased(row));
}

export function akontoBasisChanged(inv: Pick<InvoiceRecord, "kind" | "akonto_deducted">, invoices: Array<AkontoRow & Pick<InvoiceRecord, "total">>) {
  if (inv.kind !== "schluss") return false;
  return Math.abs(akontoDeduction(invoices) - Number(inv.akonto_deducted)) >= 0.01;
}

export function invoiceHasOriginal(inv: Pick<InvoiceRecord, "pdf_path">) {
  return !!inv.pdf_path;
}

export function historicalOriginalMissing(inv: Pick<InvoiceRecord, "number" | "released_at" | "pdf_path" | "snapshot">) {
  return invoiceReleased(inv) && !inv.pdf_path;
}

export function releasedJobInvoices(invoices: Array<Pick<InvoiceRecord, "released_at" | "number">> | null | undefined) {
  return (invoices ?? []).some((inv) => invoiceReleased(inv));
}

export const JOB_DELETE_BLOCKED = "Dieser Auftrag hat eine freigegebene Rechnung und kann deshalb nicht gelöscht werden.";
export const INVOICE_RELEASE_FAILED = "Rechnung konnte nicht freigegeben werden. Bitte erneut versuchen.";
export const INVOICE_RELEASE_CONFLICT = "Die Rechnung wurde inzwischen geändert. Bitte den aktuellen Stand prüfen.";
export const INVOICE_AKONTO_CHANGED = "Die Akontorechnungen haben sich geändert. Bitte die Schlussrechnung neu berechnen.";
export const INVOICE_AKONTO_DRAFTS = "Es gibt noch nicht freigegebene Akontorechnungen. Bitte diese zuerst freigeben oder löschen.";
export const INVOICE_MASTER_INCOMPLETE = "Abrechnungsdaten konnten nicht vollständig geladen werden. Bitte erneut versuchen.";
export const INVOICE_ORIGINAL_MISSING = "Für diese ältere Rechnung ist kein gesichertes Original-PDF vorhanden.";
export const INVOICE_INCOMPLETE = "Die Rechnung ist noch nicht vollständig gesichert. Bitte die Sicherung erneut versuchen.";
export const STORNO_AKONTO_BLOCKED = "Diese Akontorechnung ist bereits in einer Schlussrechnung berücksichtigt. Bitte zuerst die Schlussrechnung stornieren.";

export function invoiceKindLabel(kind: string) {
  if (kind === "storno") return "Storno";
  return INVOICE_KIND_LABEL[kind as "akonto" | "schluss"] ?? "Rechnung";
}

export function parseInvoiceSnapshot(value: unknown): InvoiceSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const s = value as InvoiceSnapshot;
  return s.schema === 1 && Array.isArray(s.lines) && s.company && s.number ? s : null;
}

export function invoicePdfPath(userId: string, jobId: string, invoiceId: string, attempt: string = crypto.randomUUID()) {
  return `${userId}/${jobId}/${invoiceId}/${attempt}.pdf`;
}

export function buildInvoiceSnapshot(input: {
  invoice: InvoiceRecord;
  job: JobLike;
  settings: SettingsLike;
  offer?: { id: string; version: number; number: string } | null;
  cancelsNumber?: string | null;
  cancelReason?: string | null;
}): InvoiceSnapshot {
  const { invoice, job, settings } = input;
  const customer = job.customers;
  const billing = invoiceRecipientAddress(invoice.billing_address, customer) || customerAddressText(customer);
  const companyName = settings?.company_name?.trim() || COMPANY.name;
  const qrOk = ibanStatus(settings?.iban) === "ok";
  const debtor = customer?.street?.trim() && customer.zip?.trim() && customer.city?.trim()
    ? { name: customerName(customer as Customer), street: customer.street, zip: customer.zip, city: customer.city }
    : null;
  const qr = qrOk ? qrBillData({
    iban: settings!.iban!,
    companyName: COMPANY.accountHolder,
    amount: Number(invoice.amount_due),
    number: invoice.number,
    debtor: customer ? { name: customerName(customer as Customer), street: customer.street, zip: customer.zip, city: customer.city } : null,
  }) : null;
  const kind = (invoice.kind === "storno" || invoice.kind === "akonto" ? invoice.kind : "schluss") as InvoiceKind;
  const payable = kind !== "storno" && Number(invoice.amount_due) > 0;
  return {
    schema: 1,
    number: invoice.number,
    kind,
    job_id: invoice.job_id,
    job_type: job.job_type,
    invoice_date: invoice.invoice_date,
    due_date: invoice.due_date,
    title: invoice.title || job.title,
    site: address(job),
    billing_address: billing,
    recipient_name: customer ? customerName(customer as Customer) : "",
    recipient: {
      name: customer ? customerName(customer as Customer) : "",
      street: customer?.street ?? null,
      zip: customer?.zip ?? null,
      city: customer?.city ?? null,
      email: customer?.email ?? null,
    },
    company: {
      name: companyName,
      street: COMPANY.street,
      zip_city: COMPANY.zipCity,
      phone: COMPANY.phone,
      email: COMPANY.email,
      website: COMPANY.website,
      logo_url: COMPANY.logoUrl,
      account_holder: COMPANY.accountHolder,
      technician: defaultTechnician(settings),
      technician_phone: settings?.technician_phone || COMPANY.phone,
    },
    lines: linesOf(invoice.lines),
    rubric_texts: textsOf(invoice.rubric_texts),
    terms_text: invoice.terms_text ?? null,
    net: Number(invoice.net),
    vat_rate: Number(invoice.vat_rate),
    vat: Number(invoice.vat),
    rounding: round2(Number(invoice.total) - round2(Number(invoice.net) + Number(invoice.vat))),
    total: Number(invoice.total),
    akonto_deducted: Number(invoice.akonto_deducted),
    amount_due: Number(invoice.amount_due),
    offer_number: input.offer?.number ?? (job.job_type === "service" || !job.created_at ? null : offerNumber({ id: job.id, created_at: job.created_at })),
    offer_version: input.offer?.version ?? null,
    quotation_id: input.offer?.id ?? null,
    report_number: job.report_number ?? null,
    qr: payable && qr ? {
      iban: qr.creditor.account,
      amount: Number(qr.amount ?? invoice.amount_due),
      creditor_name: qr.creditor.name,
      message: qr.message ?? `Rechnung ${invoice.number}`,
      reference: qr.reference ?? null,
      debtor,
    } : null,
    cancels_number: input.cancelsNumber ?? null,
    cancel_reason: input.cancelReason ?? null,
  };
}

/** Anzeige aus gespeichertem Stand; ohne Snapshot nur die bereits gespeicherten Rechnungsfelder. */
export function invoiceView(inv: InvoiceRecord, fallback?: Partial<InvoiceSnapshot> | null): InvoiceSnapshot {
  const stored = parseInvoiceSnapshot(inv.snapshot);
  if (stored) return stored;
  const lines = linesOf(inv.lines);
  return {
    schema: 1,
    number: inv.number,
    kind: (inv.kind === "storno" || inv.kind === "akonto" ? inv.kind : "schluss") as InvoiceKind,
    job_id: inv.job_id,
    job_type: fallback?.job_type ?? "project",
    invoice_date: inv.invoice_date,
    due_date: inv.due_date,
    title: inv.title,
    site: fallback?.site ?? "",
    billing_address: inv.billing_address?.trim() || fallback?.billing_address || "",
    recipient_name: fallback?.recipient_name ?? "",
    recipient: fallback?.recipient ?? { name: "", street: null, zip: null, city: null, email: null },
    company: fallback?.company ?? {
      name: COMPANY.name, street: COMPANY.street, zip_city: COMPANY.zipCity, phone: COMPANY.phone, email: COMPANY.email,
      website: COMPANY.website, logo_url: COMPANY.logoUrl, account_holder: COMPANY.accountHolder, technician: "", technician_phone: COMPANY.phone,
    },
    lines,
    rubric_texts: textsOf(inv.rubric_texts),
    terms_text: inv.terms_text ?? null,
    net: Number(inv.net),
    vat_rate: Number(inv.vat_rate),
    vat: Number(inv.vat),
    rounding: round2(Number(inv.total) - round2(Number(inv.net) + Number(inv.vat))),
    total: Number(inv.total),
    akonto_deducted: Number(inv.akonto_deducted),
    amount_due: Number(inv.amount_due),
    offer_number: fallback?.offer_number ?? null,
    offer_version: fallback?.offer_version ?? null,
    quotation_id: fallback?.quotation_id ?? null,
    report_number: fallback?.report_number ?? null,
    qr: null,
    cancels_number: fallback?.cancels_number ?? null,
    cancel_reason: inv.cancel_reason ?? null,
  };
}

/** Korrekturbeleg hebt die ursprüngliche Forderung auf und fordert keine neue Zahlung. */
export function buildStornoSnapshot(original: InvoiceSnapshot, creditNumber: string, reason: string, issuedOn: string): InvoiceSnapshot {
  const flip = (n: number) => round2(-Number(n));
  return {
    ...original,
    number: creditNumber,
    kind: "storno",
    invoice_date: issuedOn,
    due_date: issuedOn,
    title: `Storno ${original.number}`,
    lines: original.lines.map((line) => ({ ...line, price: flip(line.price), amount: flip(line.amount) })),
    net: flip(original.net),
    vat: flip(original.vat),
    rounding: flip(original.rounding),
    total: flip(original.total),
    akonto_deducted: flip(original.akonto_deducted),
    amount_due: flip(original.amount_due),
    qr: null,
    cancels_number: original.number,
    cancel_reason: reason,
  };
}

export function snapshotJson(snapshot: InvoiceSnapshot): Json {
  return snapshot as unknown as Json;
}
