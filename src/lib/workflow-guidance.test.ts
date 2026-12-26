import { describe, expect, it } from "vitest";
import { projectGuidance, serviceGuidance } from "./workflow-guidance";

describe("Projektführung", () => {
  it("führt von Ausführung zur Abrechnung ohne eine Rechnung zu erstellen", () => {
    expect(projectGuidance("Ausführung", true, false).next).toBe("Rechnung");
  });
  it("bestätigt eine unbestätigte Offerte nicht durch Navigation", () => {
    expect(projectGuidance("Offerte", false, false)).toMatchObject({ target: "offer-decision" });
    expect(projectGuidance("Offerte", false, false).next).toBeUndefined();
    expect(projectGuidance("Offerte", true, false).next).toBe("Ausführung");
  });
  it("führt vor der Offerte zum ausdrücklichen Kundenentscheid", () => {
    expect(projectGuidance("Grobkosten", false, false).target).toBe("estimate-decision");
    expect(projectGuidance("Grobkosten", false, false).next).toBeUndefined();
  });
  it("führt erst mit einer Rechnung zum Abschluss", () => {
    expect(projectGuidance("Rechnung", true, false).target).toBe("project-invoice");
    expect(projectGuidance("Rechnung", true, true).next).toBe("Abgeschlossen");
  });
});
describe("Regieführung", () => {
  it("führt nach der Erfassung zur Abrechnung", () => {
    expect(serviceGuidance("erfassung", false).next).toBe("abrechnung");
  });
  it("erstellt keine Rechnung durch Weiterklicken", () => {
    expect(serviceGuidance("abrechnung", false).target).toBe("service-invoice");
    expect(serviceGuidance("abrechnung", false).next).toBeUndefined();
    expect(serviceGuidance("abrechnung", true).next).toBe("abschluss");
  });
  it("schliesst den Auftrag nie automatisch ab", () => {
    expect(serviceGuidance("abschluss", true).target).toBe("service-complete");
    expect(serviceGuidance("abschluss", true).next).toBeUndefined();
  });
});