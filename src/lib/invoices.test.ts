import { describe, expect, it } from "vitest";
import { costedJobInvoicesQueryKey, isCostedInvoice, jobInvoicesQueryKey } from "./invoices";

describe("Lieferantenrechnungs-Abfragen", () => {
  it("trennt Übersicht und Nachkalkulation über unterschiedliche Query-Schlüssel", () => {
    expect(jobInvoicesQueryKey("job-1")).toEqual(["supplier-invoices", "job-1"]);
    expect(costedJobInvoicesQueryKey("job-1")).toEqual(["supplier-invoices", "job-1", "costed"]);
    expect(costedJobInvoicesQueryKey("job-1")).not.toEqual(jobInvoicesQueryKey("job-1"));
  });

  it("zählt nur bestätigte und freigegebene Rechnungen als Ist-Kosten", () => {
    expect(isCostedInvoice({ included_in_costs: true, review_status: "bestaetigt" })).toBe(true);
    expect(isCostedInvoice({ included_in_costs: false, review_status: "offen" })).toBe(false);
    expect(isCostedInvoice({ included_in_costs: true, review_status: "offen" })).toBe(false);
    expect(isCostedInvoice({ included_in_costs: false, review_status: "bestaetigt" })).toBe(false);
  });
});
