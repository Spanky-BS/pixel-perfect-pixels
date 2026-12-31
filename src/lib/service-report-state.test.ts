import { describe, expect, it } from "vitest";
import {
  issuedServiceReportHash,
  mayStoreServiceReportOriginal,
  serviceReportOriginalMatches,
  serviceReportPerformanceHash,
} from "./service-report-state";
import { mayStoreOfferOriginal } from "./offer-pdf";

const job = {
  title: "Boiler",
  problem_description: "tropft",
  customer_request: "reparieren",
  completion_notes: "Dichtung ersetzt",
  customer_id: "c1",
  street: "Weg 1",
  zip: "4051",
  city: "Basel",
};

describe("Originalsicherung von Offerte und Rapport", () => {
  it("lässt historische Stände ohne Ausgabebeginn ohne nachträgliches Original", () => {
    expect(mayStoreOfferOriginal({ version: 1, pdf_path: null, pdf_issued_at: null })).toBe(false);
    expect(mayStoreOfferOriginal({ version: 1, pdf_path: null, pdf_issued_at: "2026-12-31T10:00:00Z" })).toBe(true);
    expect(mayStoreServiceReportOriginal({ report_number: "RR-2026-01-01", report_pdf_path: null, report_issued_at: null }, false)).toBe(false);
    expect(mayStoreServiceReportOriginal({ report_number: "RR-2026-12-01", report_pdf_path: null, report_issued_at: "2026-12-31T10:00:00Z" }, false)).toBe(true);
    expect(mayStoreServiceReportOriginal({ report_number: null, report_pdf_path: null, report_issued_at: null }, true)).toBe(true);
  });

  it("ändert den Rapportfingerabdruck bei Leistungsänderung, nicht bei gleichem Stand", () => {
    const labour = [{ description: "Ventil ersetzt", hours: 2, hourly_rate: 130, technician: "T" }];
    const first = issuedServiceReportHash(serviceReportPerformanceHash({ job, labour, material: [], extras: [] }), "RR-1", "sig");
    const same = issuedServiceReportHash(serviceReportPerformanceHash({ job, labour, material: [], extras: [] }), "RR-1", "sig");
    const changed = issuedServiceReportHash(serviceReportPerformanceHash({ job, labour: [{ ...labour[0], hours: 3 }], material: [], extras: [] }), "RR-1", "sig");
    expect(same).toBe(first);
    expect(changed).not.toBe(first);
    expect(serviceReportOriginalMatches({ report_pdf_path: "u/j/a.pdf", report_content_hash: first }, first)).toBe(true);
    expect(serviceReportOriginalMatches({ report_pdf_path: "u/j/a.pdf", report_content_hash: first }, changed)).toBe(false);
  });
});
