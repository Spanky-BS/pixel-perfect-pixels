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
  it("ermöglicht die Offerte ohne Grobkosten und ohne Kundenbestätigung", () => {
    expect(projectGuidance("Grobkosten", false, false)).toMatchObject({ next: "Offerte", label: "Weiter zur Offerte" });
    expect(projectGuidance("Grobkosten", false, false).target).toBeUndefined();
  });
  it("führt erst mit einer Rechnung zum gemeinsamen Versand- und Projektabschluss", () => {
    expect(projectGuidance("Rechnung", true, false).target).toBe("project-invoice");
    expect(projectGuidance("Rechnung", true, true)).toMatchObject({ target: "project-complete", label: "Versendet – Projekt abschliessen" });
    expect(projectGuidance("Rechnung", true, true).next).toBeUndefined();
  });
});
describe("Regieführung", () => {
  it("führt vom Auftrag zu Vor Ort", () => {
    expect(serviceGuidance("auftrag", false)).toMatchObject({ label: "Weiter zu Vor Ort", next: "erfassung" });
  });
  it("führt erst nach dem Hinweis auf Rapport und Unterschrift zur Abrechnung", () => {
    expect(serviceGuidance("erfassung", false).next).toBe("abrechnung");
    expect(serviceGuidance("erfassung", false).hint).toContain("Rapport und optionale Unterschrift");
  });
  it("erstellt keine Rechnung durch Weiterklicken", () => {
    expect(serviceGuidance("abrechnung", false).target).toBe("service-invoice");
    expect(serviceGuidance("abrechnung", false).next).toBeUndefined();
    expect(serviceGuidance("abrechnung", true).next).toBeUndefined();
    expect(serviceGuidance("abrechnung", true).target).toBe("service-billing");
  });
  it("führt nach der Rechnung nicht in einen vierten Schritt", () => {
    expect(serviceGuidance("abrechnung", true).label).toBe("Versendet – Auftrag abschliessen");
  });
});