import { describe, expect, it } from "vitest";
import {
  activeServiceSignaturePath,
  issuedServiceReportHash,
  mayStoreServiceReportOriginal,
  serviceReportOriginalMatches,
  serviceReportPerformanceHash,
} from "./service-report-state";
import { extrasForServiceDocuments, missingConfirmedServiceDefaults, withProposedServiceExtras, canConfirmServiceDefaults } from "./service-defaults";
import { stampServiceReportPages } from "./pdf";

const base = {
  job: { title: "WC", problem_description: "WC verstopft.", customer_request: "Heute", completion_notes: "Siphon geprüft.", customer_id: "c", street: "Weg 1", zip: "4051", city: "Basel" },
  customer: { company_name: "Muster AG", first_name: "Ada", last_name: "Muster", phone: "061", email: null, street: "Weg 1", zip: "4051", city: "Basel" },
  labour: [{ description: "Siphon", hours: 1, hourly_rate: 130, technician: "Timo" }],
  material: [{ description: "Dichtung", quantity: 1, unit: "Stk", sales_price: 12 }],
  extras: [{ kind: "Kleinmaterial", description: "Kleinmaterial", quantity: 1, price: 10 }],
};

describe("Regierapport-Stand", () => {
  it("ändert den Fingerabdruck wenn sich die unterschriebene Leistung ändert", () => {
    const before = serviceReportPerformanceHash(base);
    const after = serviceReportPerformanceHash({ ...base, labour: [{ ...base.labour[0], hours: 2 }] });
    expect(after).not.toBe(before);
    expect(serviceReportPerformanceHash(base)).toBe(before);
  });

  it("übernimmt eine Unterschrift nur für denselben Leistungsstand", () => {
    const hash = serviceReportPerformanceHash(base);
    expect(activeServiceSignaturePath({ signature_path: "sig.png", signature_content_hash: hash }, hash)).toBe("sig.png");
    expect(activeServiceSignaturePath({ signature_path: "sig.png", signature_content_hash: hash }, "anders")).toBeNull();
    expect(activeServiceSignaturePath({ signature_path: "alt.png", signature_content_hash: null }, hash)).toBe("alt.png");
  });

  it("sichert kein nachträgliches Original für historische Rapporte", () => {
    expect(mayStoreServiceReportOriginal({ report_number: "RR-2026-10-01", report_pdf_path: null, report_issued_at: null }, false)).toBe(false);
    expect(mayStoreServiceReportOriginal({ report_number: null, report_pdf_path: null, report_issued_at: null }, true)).toBe(true);
    expect(mayStoreServiceReportOriginal({ report_number: "RR-2026-10-01", report_pdf_path: "u/j/a.pdf", report_issued_at: "2026-12-01T10:00:00Z" }, false)).toBe(true);
    expect(mayStoreServiceReportOriginal({ report_number: "RR-2026-12-02", report_pdf_path: null, report_issued_at: "2026-12-02T10:00:00Z" }, false)).toBe(true);
  });

  it("erkennt ein unverändertes Original", () => {
    const hash = issuedServiceReportHash(serviceReportPerformanceHash(base), "RR-2026-12-01", "sig.png");
    expect(serviceReportOriginalMatches({ report_pdf_path: "u/j/a.pdf", report_content_hash: hash }, hash)).toBe(true);
    expect(serviceReportOriginalMatches({ report_pdf_path: "u/j/a.pdf", report_content_hash: hash }, "neu")).toBe(false);
  });
});

describe("Standardpauschalen", () => {
  it("schlägt fehlende Fahrzeugpauschale, Kleinmaterial und Entsorgung vor", () => {
    expect(missingConfirmedServiceDefaults([], 45).map((row) => [row.kind, row.price])).toEqual([
      ["Fahrzeugpauschale", 45],
      ["Kleinmaterial", 10],
      ["Entsorgung", 10],
    ]);
  });

  it("lässt angepasste und auf CHF 0 gesetzte Beträge unverändert", () => {
    const rows = [
      { kind: "Fahrzeugpauschale", price: 0 },
      { kind: "Kleinmaterial", price: 25 },
      { kind: "Entsorgung", price: 0 },
    ];
    expect(missingConfirmedServiceDefaults(rows, 45)).toEqual([]);
    expect(withProposedServiceExtras(rows, 45)).toEqual(rows);
  });

  it("bestätigt Standardbeträge nicht für erledigte oder verrechnete Aufträge", () => {
    expect(canConfirmServiceDefaults({ status: "Offen", lifecycle_status: "active" }, [])).toBe(true);
    expect(canConfirmServiceDefaults({ status: "Erledigt", lifecycle_status: "active" }, [])).toBe(false);
    expect(canConfirmServiceDefaults({ status: "Offen", lifecycle_status: "active" }, [{ status: "offen" }])).toBe(false);
  });

  it("schlägt Standardbeträge auf erledigten Aufträgen nicht erneut vor", () => {
    expect(extrasForServiceDocuments([], 45, { status: "Offen", lifecycle_status: "active" }, []).map((row) => row["kind"])).toEqual([
      "Fahrzeugpauschale", "Kleinmaterial", "Entsorgung",
    ]);
    expect(extrasForServiceDocuments([], 45, { status: "Erledigt", lifecycle_status: "active" }, [])).toEqual([]);
  });
});

describe("Rapport-Seitenzahlen", () => {
  it("schreibt auf jeder Seite die Seitenzahl", () => {
    const calls: string[] = [];
    const pdf = {
      pages: 2,
      getNumberOfPages() { return this.pages; },
      setPage() {},
      setFont() {},
      setFontSize() {},
      setTextColor() {},
      text(label: string) { calls.push(label); },
    };
    stampServiceReportPages(pdf);
    expect(calls).toEqual(["Seite 1 von 2", "Seite 2 von 2"]);
  });
});
