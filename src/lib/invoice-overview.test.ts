import { describe, expect, it } from "vitest";
import { invoiceTotals } from "@/lib/customer-invoice";
import { akontoBasisChanged } from "@/lib/invoice-snapshot";
import {
  canMarkPaid, filterInvoiceRows, invoiceClarification, invoiceOverviewRows, invoiceStatus, openInvoiceTotals,
  type OverviewInvoice, type OverviewJob,
} from "@/lib/invoice-overview";

const today = "2026-12-29";
const customer = { company_name: "Muster AG", first_name: null, last_name: null };
const jobs: Array<OverviewJob & { status: string; lifecycle_status?: string }> = [
  { id: "p", title: "Badumbau", job_type: "project", status: "Rechnung", customers: customer },
  { id: "s", title: "Ventil", job_type: "service", status: "Verrechnet", report_number: "RA-2026-007", customers: { company_name: null, first_name: "Eva", last_name: "Keller" } },
  { id: "done", title: "Küche", job_type: "project", status: "Abgeschlossen", lifecycle_status: "completed", customers: customer },
];

let n = 0;
function inv(extra: Partial<OverviewInvoice> = {}): OverviewInvoice {
  n += 1;
  return {
    id: `i${n}`, job_id: "p", kind: "schluss", number: `RE-2026-${String(n).padStart(3, "0")}`, invoice_date: "2026-12-01", due_date: "2026-12-31",
    title: "Badumbau", total: 1000, akonto_deducted: 0, amount_due: 1000, status: "offen", paid_at: null, released_at: "2026-12-01T10:00:00Z",
    billing_address: "Muster AG\nWeg 1", cancel_reason: null, cancels_invoice_id: null, created_at: "2026-12-01T10:00:00Z", ...extra,
  };
}
const rows = (list: OverviewInvoice[]) => invoiceOverviewRows(list, jobs, today);

describe("Rechnungsstatus und Fälligkeit", () => {
  it("ist am Fälligkeitstag offen und ab dem Folgetag überfällig", () => {
    expect(invoiceStatus(inv({ due_date: today }), today)).toBe("offen");
    expect(invoiceStatus(inv({ due_date: "2026-12-28" }), today)).toBe("ueberfaellig");
  });

  it("unterscheidet bezahlt, Entwurf und storniert", () => {
    expect(invoiceStatus(inv({ status: "bezahlt", due_date: "2026-01-01" }), today)).toBe("bezahlt");
    expect(invoiceStatus(inv({ released_at: null, due_date: "2026-01-01" }), today)).toBe("entwurf");
    expect(invoiceStatus(inv({ status: "storniert", due_date: "2026-01-01" }), today)).toBe("storniert");
    expect(invoiceStatus(inv({ kind: "storno", amount_due: -1000 }), today)).toBe("storniert");
  });

  it("markiert eine Rechnung ohne Restbetrag nicht als überfällig", () => {
    expect(invoiceStatus(inv({ due_date: "2026-12-01", akonto_deducted: 1000, amount_due: 0 }), today)).toBe("offen");
  });

  it("erlaubt die Zahlungsmarkierung nur für freigegebene, nicht stornierte Rechnungen", () => {
    expect(canMarkPaid(inv())).toBe(true);
    expect(canMarkPaid(inv({ status: "bezahlt" }))).toBe(true);
    expect(canMarkPaid(inv({ released_at: null }))).toBe(false);
    expect(canMarkPaid(inv({ status: "storniert" }))).toBe(false);
    expect(canMarkPaid(inv({ kind: "storno" }))).toBe(false);
  });
});

describe("Rechnungsübersicht", () => {
  it("zeigt Projekt-, Regie- und Akontorechnungen auch aus abgeschlossenen Aufträgen", () => {
    const list = rows([inv({ kind: "akonto" }), inv({ job_id: "s" }), inv({ job_id: "done" })]);
    expect(list.map((r) => r.type).sort()).toEqual(["akonto", "projekt", "regie"]);
    expect(list.find((r) => r.invoice.job_id === "done")).toMatchObject({ jobTitle: "Küche", customer: "Muster AG", status: "offen" });
    expect(list.find((r) => r.type === "regie")).toMatchObject({ customer: "Eva Keller", status: "offen" });
  });

  it("sucht nach Kunde, Auftrag und Nummer und filtert nach Status und Art", () => {
    const list = rows([inv({ number: "RE-2026-100", kind: "akonto" }), inv({ number: "RE-2026-200", job_id: "s", status: "bezahlt" })]);
    expect(filterInvoiceRows(list, { query: "keller" })).toHaveLength(1);
    expect(filterInvoiceRows(list, { query: "RA-2026" })[0]!.invoice.number).toBe("RE-2026-200");
    expect(filterInvoiceRows(list, { query: "muster 100" })[0]!.invoice.number).toBe("RE-2026-100");
    expect(filterInvoiceRows(list, { status: "bezahlt" })).toHaveLength(1);
    expect(filterInvoiceRows(list, { type: "akonto" })).toHaveLength(1);
  });

  it("zählt Entwürfe, bezahlte und stornierte Rechnungen nicht als offen", () => {
    const cancelled = inv({ status: "storniert", due_date: "2026-12-01" });
    const credit = inv({ kind: "storno", number: "GS-2026-001", amount_due: -1000, total: -1000, cancels_invoice_id: cancelled.id });
    const list = rows([
      inv({ amount_due: 200 }), inv({ amount_due: 300, due_date: "2026-12-20" }),
      inv({ released_at: null, due_date: "2026-12-01" }), inv({ status: "bezahlt" }), cancelled, credit,
    ]);
    expect(openInvoiceTotals(list)).toEqual({ open: 500, overdue: 300, openCount: 2, overdueCount: 1 });
    expect(list.some((r) => r.invoice.kind === "storno")).toBe(false);
    expect(list.find((r) => r.invoice.id === cancelled.id)!.creditNumber).toBe("GS-2026-001");
    expect(filterInvoiceRows(list, { query: "GS-2026-001" })).toHaveLength(1);
  });
});

describe("Akonto in der Übersicht", () => {
  const akonto = (extra: Partial<OverviewInvoice> = {}) => inv({ kind: "akonto", total: 1081, amount_due: 1081, ...extra });
  const t = invoiceTotals(5000, 8.1, 1081);
  const schluss = () => inv({ total: t.total, akonto_deducted: t.akontoDeducted, amount_due: t.amountDue });

  it("zieht Akontos unabhängig vom Zahlungsstatus ab", () => {
    const final = schluss();
    expect(akontoBasisChanged(final, [akonto()])).toBe(false);
    expect(akontoBasisChanged(final, [akonto({ status: "bezahlt", paid_at: "2026-12-05T10:00:00Z" })])).toBe(false);
    expect(akontoBasisChanged(final, [akonto({ status: "storniert" })])).toBe(true);
    expect(akontoBasisChanged(final, [akonto({ released_at: null })])).toBe(true);
    expect(final.amount_due).toBe(4324);
  });

  it("zählt unbezahlte Akontos und den Rest der Schlussrechnung ohne Doppelzählung", () => {
    expect(openInvoiceTotals(rows([akonto(), schluss()])).open).toBe(t.total);
    expect(openInvoiceTotals(rows([akonto({ status: "bezahlt", paid_at: "2026-12-05T10:00:00Z" }), schluss()])).open).toBe(t.amountDue);
  });

  it("meldet Überzahlungen als Klärfall und verrechnet sie nicht", () => {
    const over = invoiceTotals(500, 8.1, 1081);
    const final = inv({ total: over.total, akonto_deducted: 1081, amount_due: over.amountDue });
    expect(invoiceClarification(final)).toMatchObject({ kind: "ueberzahlung", amount: 540.5 });
    expect(openInvoiceTotals(rows([akonto(), final])).open).toBe(1081);
    expect(invoiceClarification({ ...final, released_at: null })).toBeNull();
    expect(invoiceClarification(schluss())).toBeNull();
  });

  it("meldet bezahlte stornierte Rechnungen als Klärfall", () => {
    const paidCancelled = inv({ status: "storniert", paid_at: "2026-12-10T10:00:00Z" });
    expect(invoiceClarification(paidCancelled)).toMatchObject({ kind: "bezahlt_storniert", amount: 1000 });
    expect(invoiceClarification(inv({ status: "storniert" }))).toBeNull();
    expect(openInvoiceTotals(rows([paidCancelled, inv({ amount_due: 400 })])).open).toBe(400);
  });
});
