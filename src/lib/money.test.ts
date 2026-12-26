import { describe, expect, it } from "vitest";
import { PROFESSIONAL_HOURLY_RATE, classifyHourlyRate, discountAmount, documentRateBlockReason, documentTotals, hoursError, lineAmount, priceError, quantityError, round2, settingsHourlyRate, settingsRatesToSave, sumAmounts } from "./money";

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

  it("nimmt für ungeladene Einstellungen keinen Ersatzansatz", () => {
    expect(PROFESSIONAL_HOURLY_RATE).toBe(130);
    expect(settingsHourlyRate(undefined)).toBeNull();
    expect(settingsHourlyRate(null)).toBeNull();
    expect(settingsHourlyRate({})).toBeNull();
    expect(settingsHourlyRate({ default_hourly_rate: 120 })).toBe(120);
    expect(settingsHourlyRate({ default_hourly_rate: 145.5 })).toBe(145.5);
    expect(settingsHourlyRate({ default_hourly_rate: 130, service_hourly_rate: 0 }, "service")).toBe(0);
    expect(settingsHourlyRate({ default_hourly_rate: 130, service_hourly_rate: 140 }, "service")).toBe(140);
    expect(settingsHourlyRate({ default_hourly_rate: 130 }, "service")).toBe(130);
    expect(settingsRatesToSave(130, 140)).toEqual({ default_hourly_rate: 130, service_hourly_rate: 140 });
    expect(settingsRatesToSave(145, 0)).toEqual({ default_hourly_rate: 145, service_hourly_rate: 0 });
    expect(settingsRatesToSave(130, Number.NaN)).toEqual({ default_hourly_rate: 130, service_hourly_rate: 130 });
    expect(settingsRatesToSave(Number.NaN, 140)).toBeNull();
  });

  it("lehnt negative Stunden und Mengen ab", () => {
    expect(hoursError(-1)).toMatch(/Negative Stunden/);
    expect(hoursError(0)).toBeNull();
    expect(hoursError(1.5)).toBeNull();
    expect(quantityError(-0.5)).toMatch(/Negative Mengen/);
    expect(quantityError(0)).toBeNull();
    expect(priceError(-10)).toMatch(/Negative Beträge/);
    expect(priceError(0)).toBeNull();
    expect(documentRateBlockReason(1)).toMatch(/Stundenansätze/);
    expect(documentRateBlockReason(0, 1)).toMatch(/Negative Stunden/);
    expect(documentRateBlockReason(0, 0)).toBeNull();
  });
});
