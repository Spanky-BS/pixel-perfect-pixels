import { describe, expect, it } from "vitest";
import { missingServiceExtras, serviceBill, serviceInvoiceLines } from "./service-billing";

describe("Regie-Standardpauschalen", () => {
  it("ergänzt Kleinmaterial mit CHF 10", () => {
    expect(missingServiceExtras([]).find((r) => r.kind === "Kleinmaterial")?.price).toBe(10);
  });
  it("ergänzt Entsorgung mit CHF 10", () => {
    expect(missingServiceExtras([]).find((r) => r.kind === "Entsorgung")?.price).toBe(10);
  });
  it("behält angepasste und deaktivierte Beträge ohne Doppelzählung", () => {
    expect(missingServiceExtras([{ kind: "Kleinmaterial", price: 25 }, { kind: "Entsorgung", price: 0 }])).toEqual([]);
  });
  it("rechnet beide Pauschalen zusätzlich zum Fahrzeug in Rechnung und Total ein", () => {
    const extras = [...missingServiceExtras([]), { kind: "Fahrzeugpauschale", quantity: 1, price: 45 }];
    expect(serviceBill([], [], extras).subtotal).toBe(65);
    expect(serviceInvoiceLines([], [], extras).reduce((sum, line) => sum + line.amount, 0)).toBe(65);
  });
});