import { address, customerName, formatCHF, type Customer, type Job } from "@/lib/app";
import { todayISO } from "@/lib/customer-invoice";
import { invoiceReleased, type InvoiceRecord } from "@/lib/invoice-snapshot";
import { isActiveJob } from "@/lib/lifecycle";
import { round2, sumAmounts } from "@/lib/money";

export type InvoiceStatus = "offen" | "ueberfaellig" | "bezahlt" | "entwurf" | "storniert";
export type InvoiceType = "projekt" | "regie" | "akonto";

export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = {
  offen: "Offen",
  ueberfaellig: "Überfällig",
  bezahlt: "Bezahlt",
  entwurf: "Entwurf",
  storniert: "Storniert",
};

export const INVOICE_TYPE_LABEL: Record<InvoiceType, string> = { projekt: "Projekt", regie: "Regie", akonto: "Akonto" };

export type OverviewInvoice = Pick<InvoiceRecord, "id" | "job_id" | "kind" | "number" | "invoice_date" | "due_date" | "title" | "total" | "akonto_deducted" | "amount_due" | "status">
  & Pick<InvoiceRecord, "paid_at" | "released_at" | "billing_address" | "cancel_reason" | "cancels_invoice_id" | "created_at">;

export type OverviewJob = Pick<Job, "id" | "title" | "job_type" | "status">
  & Partial<Pick<Job, "street" | "zip" | "city" | "report_number" | "lifecycle_status">>
  & { customers?: Pick<Customer, "company_name" | "first_name" | "last_name"> | null };

export type Clarification = { kind: "ueberzahlung" | "bezahlt_storniert"; amount: number; text: string };

export type OverviewRow = {
  invoice: OverviewInvoice;
  status: InvoiceStatus;
  type: InvoiceType;
  customer: string;
  jobTitle: string;
  jobClosed: boolean;
  amount: number;
  creditNumber: string | null;
  clarification: Clarification | null;
  search: string;
};

type StatusInput = Pick<OverviewInvoice, "kind" | "number" | "status" | "released_at" | "due_date" | "amount_due">;

/** Shared by the job view and the overview. An invoice is overdue from the day after its due date. */
export function invoiceStatus(inv: StatusInput, today = todayISO()): InvoiceStatus {
  if (inv.status === "storniert" || inv.kind === "storno") return "storniert";
  if (!invoiceReleased(inv)) return "entwurf";
  if (inv.status === "bezahlt") return "bezahlt";
  if (Number(inv.amount_due) > 0 && inv.due_date < today) return "ueberfaellig";
  return "offen";
}

export function canMarkPaid(inv: Pick<OverviewInvoice, "kind" | "number" | "status" | "released_at">) {
  return inv.kind !== "storno" && invoiceReleased(inv) && (inv.status === "offen" || inv.status === "bezahlt");
}

export function isOpenStatus(status: InvoiceStatus) {
  return status === "offen" || status === "ueberfaellig";
}

/** Cases to clarify by hand; they never change the open totals. */
export function invoiceClarification(inv: OverviewInvoice): Clarification | null {
  if (inv.kind === "storno" || !invoiceReleased(inv)) return null;
  if (inv.status === "storniert") {
    if (!inv.paid_at) return null;
    const amount = round2(Number(inv.amount_due));
    return { kind: "bezahlt_storniert", amount, text: `Vor dem Storno als bezahlt markiert (${formatCHF(amount)}).` };
  }
  const excess = round2(Math.max(Number(inv.akonto_deducted) - Number(inv.total), -Number(inv.amount_due)));
  if (excess <= 0) return null;
  return { kind: "ueberzahlung", amount: excess, text: `Überzahlung: Akontos liegen ${formatCHF(excess)} über der Schlussrechnung.` };
}

const ORDER: Record<InvoiceStatus, number> = { ueberfaellig: 0, offen: 1, entwurf: 2, bezahlt: 3, storniert: 4 };

export function invoiceOverviewRows(invoices: OverviewInvoice[], jobs: OverviewJob[], today = todayISO()): OverviewRow[] {
  const jobById = new Map(jobs.map((j) => [j.id, j]));
  const ids = new Set(invoices.map((i) => i.id));
  const credits = new Map<string, string>();
  for (const inv of invoices) if (inv.kind === "storno" && inv.cancels_invoice_id) credits.set(inv.cancels_invoice_id, inv.number);

  return invoices
    // A credit note is shown on the invoice it cancels.
    .filter((inv) => inv.kind !== "storno" || !inv.cancels_invoice_id || !ids.has(inv.cancels_invoice_id))
    .map((invoice): OverviewRow => {
      const job = jobById.get(invoice.job_id);
      const billing = invoice.billing_address?.trim().split("\n")[0]?.trim() ?? "";
      const customer = job?.customers ? customerName(job.customers) : billing || customerName(null);
      const jobTitle = job?.title || invoice.title || "Auftrag";
      const type: InvoiceType = invoice.kind === "akonto" ? "akonto" : job?.job_type === "service" ? "regie" : "projekt";
      const creditNumber = credits.get(invoice.id) ?? null;
      return {
        invoice,
        status: invoiceStatus(invoice, today),
        type,
        customer,
        jobTitle,
        jobClosed: !!job && !isActiveJob(job),
        amount: round2(Number(invoice.amount_due)),
        creditNumber,
        clarification: invoiceClarification(invoice),
        search: [customer, jobTitle, invoice.number, invoice.title, creditNumber, job?.report_number, job ? address(job) : "", invoice.billing_address]
          .filter(Boolean).join(" ").toLowerCase(),
      };
    })
    .sort((a, b) => {
      const byStatus = ORDER[a.status] - ORDER[b.status];
      if (byStatus) return byStatus;
      if (isOpenStatus(a.status)) return a.invoice.due_date.localeCompare(b.invoice.due_date) || a.invoice.number.localeCompare(b.invoice.number);
      return b.invoice.invoice_date.localeCompare(a.invoice.invoice_date) || b.invoice.number.localeCompare(a.invoice.number);
    });
}

/** Open receivables. amount_due of a final invoice already excludes its Akontos. */
export function openInvoiceTotals(rows: Array<Pick<OverviewRow, "status" | "amount">>) {
  const open = rows.filter((r) => isOpenStatus(r.status) && r.amount > 0);
  const overdue = open.filter((r) => r.status === "ueberfaellig");
  return {
    open: sumAmounts(open.map((r) => r.amount)),
    overdue: sumAmounts(overdue.map((r) => r.amount)),
    openCount: open.length,
    overdueCount: overdue.length,
  };
}

export function filterInvoiceRows(rows: OverviewRow[], filter: { query?: string; status?: InvoiceStatus | "alle"; type?: InvoiceType | "alle" }) {
  const terms = (filter.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) =>
    (!filter.status || filter.status === "alle" || r.status === filter.status)
    && (!filter.type || filter.type === "alle" || r.type === filter.type)
    && terms.every((t) => r.search.includes(t)));
}
