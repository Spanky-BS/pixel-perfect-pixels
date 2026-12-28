import { describe, expect, it } from "vitest";
import { round2 } from "./money";
import { buildInvoiceSnapshot, buildStornoSnapshot, historicalOriginalMissing, invoiceEditable, invoiceReleased, nextCreditNumber, releasedJobInvoices } from "./invoice-snapshot";

const invoice = {
  id: "inv", job_id: "job", kind: "schluss", number: "RE-2026-001", invoice_date: "2026-12-01", due_date: "2026-12-31",
  title: "Bad", lines: [{ kind: "arbeit", description: "Montage", qty: 2, unit: "h", price: 100, amount: 200 }],
  net: 200, vat_rate: 8.1, vat: 16.2, total: 216.2, akonto_deducted: 0, amount_due: 216.2, status: "offen",
  billing_address: "Muster AG\nWeg 1\n4051 Basel", terms_text: null, rubric_texts: {}, released_at: null,
};

describe("invoice snapshot", () => {
  it("hält eine neu erstellte Rechnung bis zur Freigabe bearbeitbar", () => {
    expect(invoiceReleased(invoice)).toBe(false);
    expect(invoiceEditable(invoice)).toBe(true);
    expect(invoiceReleased({ ...invoice, released_at: "2026-12-02T10:00:00Z" })).toBe(true);
    expect(invoiceEditable({ ...invoice, released_at: "2026-12-02T10:00:00Z" })).toBe(false);
  });

  it("behandelt Altbelege ohne Freigabespalte konservativ als freigegeben", () => {
    const legacy = { number: "RE-2026-001" };
    expect(invoiceReleased(legacy)).toBe(true);
    expect(historicalOriginalMissing({ ...legacy, pdf_path: null, snapshot: null })).toBe(true);
    expect(releasedJobInvoices([legacy])).toBe(true);
    expect(releasedJobInvoices([{ number: "RE-2026-002", released_at: null }])).toBe(false);
  });

  it("sichert Firma, Empfänger, QR und Beträge im Stand der Freigabe", () => {
    const snapshot = buildInvoiceSnapshot({
      invoice,
      job: { id: "job", title: "Bad", job_type: "project", created_at: "2026-12-01T10:00:00Z", street: "Weg 1", zip: "4051", city: "Basel", customers: { company_name: "Muster AG", first_name: "Anna", last_name: "Muster", street: "Weg 1", zip: "4051", city: "Basel", email: "a@example.com" } },
      settings: { company_name: "Firma A", iban: "CH9300762011623852957", default_technician: "T" },
      offer: { id: "q1", version: 1, number: "OF-2026-JOB" },
    });
    expect(snapshot).toMatchObject({
      number: "RE-2026-001", title: "Bad", site: "Weg 1, 4051 Basel", billing_address: "Muster AG\nWeg 1\n4051 Basel",
      company: { name: "Firma A" }, amount_due: 216.2, offer_version: 1,
    });
    expect(snapshot.qr?.iban).toBe("CH9300762011623852957");
    expect(snapshot.lines[0]).toMatchObject({ description: "Montage", amount: 200 });
  });

  it("vergibt eigene Stornonummern", () => {
    expect(nextCreditNumber(["RE-2026-001", "GS-2026-001"], 2026)).toBe("GS-2026-002");
  });

  it("hebt beim Storno Beträge, MWST und Akonto auf und lässt den QR-Zahlteil weg", () => {
    const original = buildInvoiceSnapshot({
      invoice: { ...invoice, akonto_deducted: 50, amount_due: 166.2, total: 216.2 },
      job: { id: "job", title: "Bad", job_type: "project", customers: { company_name: "Muster AG", street: "Weg 1", zip: "4051", city: "Basel" } },
      settings: { company_name: "Firma A", iban: "CH9300762011623852957" },
    });
    const credit = buildStornoSnapshot(original, "GS-2026-001", "Betrag falsch", "2026-12-28");
    expect(credit).toMatchObject({
      kind: "storno", number: "GS-2026-001", invoice_date: "2026-12-28", due_date: "2026-12-28",
      net: -200, vat: -16.2, total: -216.2, akonto_deducted: -50, amount_due: -166.2, qr: null, cancels_number: "RE-2026-001",
    });
    expect(credit.lines[0]).toMatchObject({ amount: -200, price: -100 });
    expect(round2(credit.total - credit.akonto_deducted)).toBe(credit.amount_due);
  });
});
