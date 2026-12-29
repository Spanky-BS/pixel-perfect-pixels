import { describe, expect, it } from "vitest";
import { SwissQRBill } from "swissqrbill/svg";
import { companyProfile, signatureOf } from "./company";
import { ibanStatus, invoiceTotals, qrBillData, qrBillError, qrDataFromSnapshot, qrPayload, qrReferenceFor, qrText, splitStreet } from "./customer-invoice";
import { invoiceMailText } from "./invoice-mail";
import { buildInvoiceSnapshot, buildStornoSnapshot, invoicePaymentBlockReason, invoiceView, type InvoiceRecord } from "./invoice-snapshot";
import { invoiceRecipientParts } from "./job-party";
import { signature } from "./mail";
import { buildOfferSnapshot } from "./offer-snapshot";
import { buildServiceReport } from "./service-report";
import type { Job } from "./app";

const settings = {
  company_name: "Sanitär Muster", company_street: "Firmenweg 12a", company_zip: "4051", company_city: "Basel",
  company_phone: "061 000 00 00", company_email: "info@muster.ch", company_website: "www.muster.ch",
  account_holder: "M. Muster Sanitär", iban: "CH93 0076 2011 6238 5295 7",
  default_technician: "Max Muster", technician_phone: null, technician_street: "Privatweg 1", technician_zip: "8000", technician_city: "Zürich",
};
const customer = { company_name: "Kunde AG", first_name: "Anna", last_name: "Meier", street: "Kundenweg 5", zip: "4001", city: "Basel", email: "a@kunde.ch", phone: null };
const job = { id: "job", title: "Bad", job_type: "project", created_at: "2026-12-01T10:00:00Z", street: "Baustelle 9", zip: "4102", city: "Binningen", report_number: "RR-1", customers: customer };
const billing = "Kunde AG\nAnna Meier\nKundenweg 5\n4001 Basel";
const invoice: InvoiceRecord = {
  id: "inv", job_id: "job", kind: "schluss", number: "RE-2026-007", invoice_date: "2026-12-01", due_date: "2026-12-31", title: "Bad",
  lines: [], net: 1000, vat_rate: 8.1, vat: 81, total: 1081, akonto_deducted: 0, amount_due: 1081, status: "offen",
  billing_address: billing, terms_text: null, rubric_texts: {}, released_at: null,
};
const snap = (inv: Partial<InvoiceRecord> = {}, s: object = settings, j: object = job) =>
  buildInvoiceSnapshot({ invoice: { ...invoice, ...inv }, job: j as typeof job, settings: s });

describe("Auftrag 18: Absender", () => {
  it("verwendet dieselben Firmendaten in Offerte, Rechnung, Rapport und Signatur", () => {
    const offer = buildOfferSnapshot({ job, labour: [], materials: [], settings, billingText: "" });
    const inv = snap();
    const report = buildServiceReport({ job: { ...job, job_type: "service" } as unknown as Job, customer, settings, labour: [], material: [], extras: [] });
    expect(offer.company).toMatchObject({ name: "Sanitär Muster", street: "Firmenweg 12a", zip_city: "4051 Basel", phone: "061 000 00 00", email: "info@muster.ch", website: "www.muster.ch" });
    expect(inv.company).toMatchObject(offer.company);
    expect(report.company).toEqual(offer.company);
    expect(report.companyAddress).toBe("Firmenweg 12a, 4051 Basel");
    expect(signature(signatureOf(inv.company))).toBe("Freundliche Grüsse\nMax Muster\nSanitär Muster\n061 000 00 00\ninfo@muster.ch\nwww.muster.ch");
  });

  it("vermischt Monteur- und Firmendaten nicht und ersetzt fehlende Angaben nicht", () => {
    const partial = { company_name: "X", technician_street: "Privatweg 1", technician_phone: "079" };
    const empty = companyProfile(partial);
    expect(empty.document).toMatchObject({ street: "", zip_city: "", phone: "", email: "", website: "", technician_phone: "079" });
    expect(signatureOf(empty.document).phone).toBe("");
    expect(companyProfile({ ...settings, account_holder: "" }).accountHolder).toBe("Sanitär Muster");
  });

  it("verwendet in der E-Mail-Signatur die Firmentelefonnummer und im Rapport die Monteurtelefonnummer", () => {
    const s = { ...settings, company_phone: "061 000 00 00", technician_phone: "079 999 99 99" };
    const offer = buildOfferSnapshot({ job, labour: [], materials: [], settings: s, billingText: "" });
    const inv = snap({}, s);
    const report = buildServiceReport({ job: { ...job, job_type: "service" } as unknown as Job, customer, settings: s, labour: [], material: [], extras: [] });
    for (const company of [offer.company, inv.company, report.company]) {
      expect(company.phone).toBe("061 000 00 00");
      expect(signatureOf(company).phone).toBe(company.phone);
      expect(signature(signatureOf(company))).not.toContain("079 999 99 99");
    }
    expect(report.technicianPhone).toBe("079 999 99 99");
  });

  it("lässt gespeicherte Stände und Altbelege unverändert", () => {
    const stored = snap();
    const copy = structuredClone(stored);
    expect(invoiceView({ ...invoice, released_at: "2026-12-02", snapshot: stored })).toEqual(copy);
    expect(invoiceView({ ...invoice, released_at: "2026-12-02", snapshot: null }).company.name).toBe("Haustechnik Nordwestschweiz");
  });
});

describe("Auftrag 18: QR-Zahlteil", () => {
  it.each([
    ["Projekt", { kind: "schluss" }, job],
    ["Akonto", { kind: "akonto" }, job],
    ["Regie", { kind: "schluss" }, { ...job, job_type: "service" }],
  ])("erzeugt für %s einen gültigen Zahlteil", (_label, inv, j) => {
    const doc = snap(inv, settings, j);
    expect(invoicePaymentBlockReason(doc, settings)).toBeNull();
    const data = qrDataFromSnapshot(doc.qr!, doc.company);
    const lines = qrPayload(data).split("\n");
    expect(lines).toHaveLength(31);
    expect(lines.slice(0, 11)).toEqual(["SPC", "0200", "1", "CH9300762011623852957", "S", "M. Muster Sanitär", "Firmenweg", "12a", "4051", "Basel", "CH"]);
    expect(lines.slice(18, 31)).toEqual(["1081.00", "CHF", "S", "Kunde AG", "Kundenweg", "5", "4001", "Basel", "CH", "NON", "", "Rechnung RE-2026-007", "EPD"]);
    const svg = new SwissQRBill(data, { language: "DE" }).toString();
    expect(svg).toContain("M. Muster Sanitär");
    expect(svg).not.toContain("Baustelle");
  });

  it("fordert bei der Schlussrechnung nur den Restbetrag nach Akonto", () => {
    const t = invoiceTotals(1000, 8.1, 500);
    const doc = snap({ akonto_deducted: t.akontoDeducted, amount_due: t.amountDue, total: t.total });
    expect(doc.qr?.amount).toBe(581);
    expect(invoicePaymentBlockReason(doc, settings)).toBeNull();
  });

  it("setzt mit QR-IBAN eine gültige Referenz zur Rechnungsnummer", () => {
    const s = { ...settings, iban: "CH4431999123000889012" };
    const doc = snap({}, s);
    expect(doc.qr).toMatchObject({ reference_type: "QRR", reference: qrReferenceFor("RE-2026-007") });
    expect(invoicePaymentBlockReason(doc, s)).toBeNull();
  });

  it("übernimmt eine abweichende Rechnungsadresse und rät nicht", () => {
    const other = snap({ billing_address: "Verwaltung AG\nz.H. Frau Meier\nHauptstrasse 1\n3000 Bern" });
    expect(other.qr?.debtor).toMatchObject({ name: "Verwaltung AG", street: "Hauptstrasse", building_number: "1", zip: "3000", city: "Bern" });
    expect(snap({ billing_address: "Verwaltung AG" }).qr?.debtor).toBeNull();
    expect(invoiceRecipientParts(null, null)).toBeNull();
    expect(snap({ billing_address: null }, settings, { ...job, customers: null }).qr?.debtor).toBeNull();
  });

  it("erzeugt die QR-Daten vollständig aus dem Snapshot", () => {
    const doc = snap();
    const changed = { ...doc, company: { ...doc.company, street: "Anders 1", zip_city: "8000 Zürich" } };
    expect(qrDataFromSnapshot(changed.qr!, changed.company).creditor.address).toBe("Firmenweg");
  });

  it("liest ältere Snapshots aus deren eigenen Firmendaten", () => {
    const legacy = { iban: "CH9300762011623852957", amount: 10, creditor_name: "Alt", message: "Rechnung RE-1", reference: null, debtor: { name: "K", street: "Weg 1", zip: "4051", city: "Basel" } };
    expect(qrDataFromSnapshot(legacy, { street: "Altgasse 2", zip_city: "4153 Reinach BL" }).creditor).toMatchObject({ address: "Altgasse 2", zip: "4153", city: "Reinach BL" });
  });

  it.each([
    [{ iban: null }, /fehlt die IBAN/],
    [{ iban: "CH9300762011623852958" }, /IBAN ist ungültig/],
    [{ company_zip: "" }, /PLZ fehlt/],
    [{ company_zip: "40" }, /PLZ ist ungültig/],
    [{ company_city: "" }, /Ort fehlt/],
    [{ company_name: "" }, /Firmenname/],
    [{ account_holder: "A".repeat(71) }, /länger als 70/],
  ])("sperrt die Freigabe bei fehlerhaften Zahlungsdaten %o", (patch, reason) => {
    const s = { ...settings, ...patch };
    const doc = snap({}, s);
    expect(doc.qr).toBeNull();
    expect(invoicePaymentBlockReason(doc, s)).toMatch(reason);
  });

  it("erkennt widersprüchliche QR-Daten", () => {
    const doc = snap();
    expect(invoicePaymentBlockReason({ ...doc, qr: { ...doc.qr!, amount: 1 } })).toMatch(/Rechnungsbetrag/);
    expect(invoicePaymentBlockReason({ ...doc, qr: { ...doc.qr!, message: "Rechnung RE-1" } })).toMatch(/Rechnungsnummer/);
  });

  it("prüft IBAN-Länge, Zeichensatz und Betrag", () => {
    expect(ibanStatus("CH930076201162385295")).toBe("invalid");
    expect(qrText("  Müller–Meier’s\nAG ")).toBe("Müller-Meier's AG");
    expect(splitStreet("Postfach 12")).toEqual({ street: "Postfach 12", buildingNumber: "" });
    const data = qrBillData({ iban: settings.iban, creditor: { name: "A", zip: "4051", city: "Basel" }, amount: 0, number: "RE-1" });
    expect(qrBillError(data)).toMatch(/Zahlbetrag/);
    const draft = qrBillData({ iban: "CH4431999123000889012", creditor: { name: "A", zip: "4051", city: "Basel" }, amount: 5, number: "ENTWURF" });
    expect(qrBillError(draft)).toMatch(/QR-Referenz/);
  });
});

describe("Auftrag 18: Storno, CHF 0 und E-Mail", () => {
  it("lässt den QR-Zahlteil bei Storno und CHF 0 weg", () => {
    const zero = snap({ akonto_deducted: 1081, amount_due: 0 }, { ...settings, iban: null });
    expect(zero.qr).toBeNull();
    expect(invoicePaymentBlockReason(zero, { ...settings, iban: null })).toBeNull();
    const credit = buildStornoSnapshot(snap(), "GS-2026-001", "Fehler", "2026-12-02");
    expect(credit.qr).toBeNull();
    expect(invoiceMailText(credit, "offen")).toMatch(/Stornobeleg GS-2026-001 zu RE-2026-007/);
    expect(invoiceMailText(zero, "offen")).toMatch(/kein Betrag zu zahlen/);
    expect(invoiceMailText(zero, "offen")).not.toMatch(/QR|zahlbar bis/);
  });

  it("passt den E-Mail-Text an den tatsächlichen Beleg an", () => {
    const doc = snap();
    expect(invoiceMailText(doc, "offen")).toMatch(/zahlbar bis 31\.12\.2026\.\nDer QR-Einzahlungsschein/);
    expect(invoiceMailText({ ...doc, qr: null }, "offen")).not.toMatch(/QR/);
    expect(invoiceMailText(doc, "bezahlt")).toMatch(/bereits bezahlt/);
    expect(invoiceMailText(doc, "storniert")).toMatch(/storniert/);
    expect(invoiceMailText(doc, "storniert")).not.toMatch(/QR/);
  });
});
