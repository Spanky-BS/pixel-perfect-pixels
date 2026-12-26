import { describe, expect, it } from "vitest";
import { classifyHourlyRate, discountAmount, documentTotals, lineAmount, round2, sumAmounts } from "./money";

describe("gemeinsame Betragsrechnung", () => {
  it("rundet Positionen auf Rappen und addiert die gerundeten Beträge", () => {
    const lines = [lineAmount(0.25, 100.13), lineAmount(0.25, 100.13), lineAmount(0.25, 100.13)];
    expect(lines).toEqual([25.03, 25.03, 25.03]);
    expect(sumAmounts(lines)).toBe(75.09);
  });

  it("rundet halbe Rappen vom Nullpunkt weg", () => {
    expect(round2(10.005)).toBe(10.01);
    expect(round2(-10.005)).toBe(-10.01);
    expect(round2(1.004)).toBe(1);
  });

  it("weist MWST, Zwischentotal, Rundungsdifferenz und 5-Rappen-Total aus", () => {
    const t = documentTotals(75.09, 8.1);
    expect(t).toMatchObject({ net: 75.09, vat: 6.08, gross: 81.17, roundingDiff: -0.02, total: 81.15 });
  });

  it("rundet den Rabatt auf Rappen", () => {
    expect(discountAmount(75.09, 10)).toBe(7.51);
  });

  it("unterscheidet Kulanz, gültigen Ansatz, fehlenden und ungültigen Ansatz", () => {
    expect(classifyHourlyRate(0)).toEqual({ status: "zero", rate: 0 });
    expect(classifyHourlyRate("0")).toEqual({ status: "zero", rate: 0 });
    expect(classifyHourlyRate(120)).toEqual({ status: "positive", rate: 120 });
    expect(classifyHourlyRate(130)).toEqual({ status: "positive", rate: 130 });
    expect(classifyHourlyRate(145.5)).toEqual({ status: "positive", rate: 145.5 });
    expect(classifyHourlyRate(null).status).toBe("missing");
    expect(classifyHourlyRate("").status).toBe("missing");
    expect(classifyHourlyRate(-1).status).toBe("invalid");
    expect(classifyHourlyRate("abc").status).toBe("invalid");
  });
});
