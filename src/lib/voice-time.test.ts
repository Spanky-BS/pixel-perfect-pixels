import { describe, expect, it } from "vitest";
import { parseVoiceTime } from "./voice-time";

describe("parseVoiceTime", () => {
  it("reads decimal hours and keeps the rapport", () => {
    const r = parseVoiceTime("Heute 6.5 Stunden gearbeitet, Vorwandelemente montiert");
    expect(r.hours).toBe(6.5);
    expect(r.note).toBe("Vorwandelemente montiert");
  });
  it("reads spoken numbers with einhalb", () => {
    expect(parseVoiceTime("sieben einhalb Stunden Leitungen verlegt").hours).toBe(7.5);
  });
  it("reads hours and minutes", () => {
    expect(parseVoiceTime("3 Stunden und 30 Minuten Demontage").hours).toBe(3.5);
  });
  it("returns null hours when none spoken", () => {
    expect(parseVoiceTime("Bad demontiert").hours).toBeNull();
  });
});
