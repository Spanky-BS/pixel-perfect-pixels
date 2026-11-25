import { describe, expect, it } from "vitest";
import { serviceInvoiceLines } from "./service-billing";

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
});
