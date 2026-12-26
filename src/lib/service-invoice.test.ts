import { describe, expect, it } from "vitest";
import { serviceExtraLabel, serviceInvoiceLabelsChanged, serviceInvoiceLines } from "./service-billing";

describe("serviceInvoiceLines", () => {
  const lab = [{ description: "Siphon ersetzt", hours: 1.5, hourly_rate: 120 }, { description: "Anfahrt", hours: 0.5, hourly_rate: 120 }];
  const mat = [{ description: "Siphon", quantity: 2, unit: "Stk", sales_price: 25 }];
  const ext = [{ kind: "Fahrzeugpauschale", description: "Fahrzeugpauschale", quantity: 1, price: 50 }];

  it("bills work without travel time", () => {
    const l = serviceInvoiceLines(lab, mat, ext).filter((x) => x.kind === "arbeit");
    expect(l).toHaveLength(1);
    expect(l[0]!.amount).toBe(180);
  });
  it("sums work, material and vehicle fee", () => {
    expect(serviceInvoiceLines(lab, mat, ext).reduce((s, x) => s + x.amount, 0)).toBe(280);
  });

  it("keeps the selected cost category on the invoice", () => {
    const lines = serviceInvoiceLines([], [], [{ kind: "Entsorgung", description: "Boiler", quantity: 1, price: 10 }]);
    expect(lines[0]?.description).toBe("Entsorgung: Boiler");
    expect(lines[0]?.amount).toBe(10);
    expect(serviceExtraLabel({ kind: "Parkgebühren", description: "Innenstadt" })).toBe("Parkgebühren: Innenstadt");
  });

  it("does not repeat unchanged default cost labels", () => {
    for (const kind of ["Fahrzeugpauschale", "Kleinmaterial", "Entsorgung"]) {
      expect(serviceExtraLabel({ kind, description: kind })).toBe(kind);
      expect(serviceExtraLabel({ kind, description: "  " })).toBe(kind);
    }
    expect(serviceExtraLabel({ description: "Boiler" })).toBe("Boiler");
  });

  it("offers recalculation when only a saved invoice description changed", () => {
    const current = serviceInvoiceLines([], [], [{ kind: "Entsorgung", description: "Boiler", quantity: 1, price: 10 }]);
    const saved = current.map((line) => ({ ...line, description: "Boiler" }));
    expect(serviceInvoiceLabelsChanged(saved, current)).toBe(true);
    expect(serviceInvoiceLabelsChanged(current, current)).toBe(false);
  });
});
