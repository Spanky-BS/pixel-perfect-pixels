import { describe, expect, it } from "vitest";
import { bindAiLabourHours, captureEvidenceText, confirmVoiceDrafts, draftsFromParse, parseVoiceTime } from "./voice-time";

describe("parseVoiceTime – verständliche Angaben", () => {
  it("liest Dezimalstunden und behält den Rapport", () => {
    const r = parseVoiceTime("Heute 6.5 Stunden gearbeitet, Vorwandelemente montiert");
    expect(r.hours).toBe(6.5);
    expect(r.note).toBe("Vorwandelemente montiert");
    expect(r.status).toBe("ok");
  });

  it("erkennt gesprochene und numerische Pflichtangaben", () => {
    expect(parseVoiceTime("eineinhalb Stunden").hours).toBe(1.5);
    expect(parseVoiceTime("anderthalb Stunden").hours).toBe(1.5);
    expect(parseVoiceTime("eine halbe Stunde").hours).toBe(0.5);
    expect(parseVoiceTime("zwei Stunden und 15 Minuten").hours).toBe(2.25);
    expect(parseVoiceTime("45 Minuten").hours).toBe(0.75);
    expect(parseVoiceTime("1,5 Stunden").hours).toBe(1.5);
    expect(parseVoiceTime("1.5 Stunden").hours).toBe(1.5);
  });

  it("liest gesprochene Zahlen mit einhalb und Stunden plus Minuten", () => {
    expect(parseVoiceTime("sieben einhalb Stunden Leitungen verlegt").hours).toBe(7.5);
    expect(parseVoiceTime("3 Stunden und 30 Minuten Demontage").hours).toBe(3.5);
  });

  it("rundet erkannte Minuten nicht auf Viertelstunden", () => {
    expect(parseVoiceTime("20 Minuten").hours).toBe(20 / 60);
    expect(parseVoiceTime("1 Stunde und 10 Minuten").hours).toBe(1 + 10 / 60);
  });
});

describe("parseVoiceTime – mehrere Segmente", () => {
  it("trennt Tätigkeiten und zugehörige Zeiten", () => {
    const r = parseVoiceTime("Demontage drei Stunden, Warmwasserleitung zweieinhalb Stunden");
    expect(r.segments).toHaveLength(2);
    expect(r.segments[0]).toMatchObject({ hours: 3, activity: "Demontage", status: "ok" });
    expect(r.segments[1]).toMatchObject({ hours: 2.5, activity: "Warmwasserleitung", status: "ok" });
    expect(r.hours).toBeNull();
  });

  it("ordnet Zeit vor der Tätigkeit zu", () => {
    const r = parseVoiceTime("eineinhalb Stunden Siphon ersetzt und 45 Minuten Dichtung gewechselt");
    expect(r.segments.map((s) => [s.hours, s.activity])).toEqual([
      [1.5, "Siphon ersetzt"],
      [0.75, "Dichtung gewechselt"],
    ]);
  });
});

describe("parseVoiceTime – fehlend und mehrdeutig", () => {
  it("erfindet keine Stunden ohne Zeitangabe", () => {
    const r = parseVoiceTime("Bad demontiert");
    expect(r.hours).toBeNull();
    expect(r.status).toBe("missing");
    expect(r.note).toBe("Bad demontiert");
    expect(r.segments[0]?.hours).toBeNull();
  });

  it("wertet Mengen, Artikelnummern und Uhrzeiten nicht als Arbeitsstunden", () => {
    expect(parseVoiceTime("2 Stück Fitting und 3 m Rohr").hours).toBeNull();
    expect(parseVoiceTime("Artikelnummer 450012 montiert").hours).toBeNull();
    expect(parseVoiceTime("von 8 bis 12 Uhr vor Ort").hours).toBeNull();
    expect(parseVoiceTime("um 14.30 Uhr Siphon ersetzt").hours).toBeNull();
    expect(parseVoiceTime("Rohr 22 mm").hours).toBeNull();
  });

  it("markiert Spannen und ungenaue Angaben als mehrdeutig", () => {
    const range = parseVoiceTime("zwei bis drei Stunden Demontage");
    expect(range.hours).toBeNull();
    expect(range.status).toBe("ambiguous");
    expect(range.segments[0]?.hours).toBeNull();

    const vague = parseVoiceTime("ein paar Stunden Leitungen verlegt");
    expect(vague.status).toBe("ambiguous");
    expect(vague.hours).toBeNull();
  });

  it("übernimmt Minuten pro Stück nicht still als Arbeitszeit", () => {
    const r = parseVoiceTime("2 Stück à 15 Minuten");
    expect(r.hours).toBeNull();
    expect(r.status).toBe("ambiguous");
  });
});

describe("KI-Ist-Stunden nur mit Beleg im Diktat", () => {
  it("verwirft erfundene Stunden, wenn keine Zeit genannt wurde", () => {
    expect(bindAiLabourHours("Bad demontiert", [{ description: "Bad demontiert", hours: 1 }])).toEqual([
      { description: "Bad demontiert", hours: null },
    ]);
  });

  it("wertet Mengen, Artikelnummern und Uhrzeiten nicht als Beleg", () => {
    expect(bindAiLabourHours("2 Stück Fitting und Artikelnummer 450012", [{ hours: 2 }])[0]?.hours).toBeNull();
    expect(bindAiLabourHours("von 8 bis 12 Uhr vor Ort", [{ hours: 4 }])[0]?.hours).toBeNull();
    expect(bindAiLabourHours("um 14.30 Uhr Siphon ersetzt", [{ hours: 14.5 }])[0]?.hours).toBeNull();
  });

  it("übernimmt nur die im Diktat genannte Dauer, nicht eine abweichende Schätzung", () => {
    expect(bindAiLabourHours("eineinhalb Stunden Siphon ersetzt", [{ hours: 1.5 }])[0]?.hours).toBe(1.5);
    expect(bindAiLabourHours("eineinhalb Stunden Siphon ersetzt", [{ hours: 2 }])[0]?.hours).toBeNull();
  });

  it("ersetzt eine gerundete KI-Schätzung durch die diktierte Minutendauer", () => {
    expect(bindAiLabourHours("20 Minuten Dichtung gewechselt", [{ hours: 0.25 }])[0]?.hours).toBeNull();
    expect(bindAiLabourHours("20 Minuten Dichtung gewechselt", [{ hours: 0.33 }])[0]?.hours).toBe(20 / 60);
  });

  it("ordnet mehrere belegte Segmente zu und lässt eine zusätzliche erfundene Zeile leer", () => {
    const dictation = "Demontage drei Stunden, Warmwasserleitung zweieinhalb Stunden";
    expect(bindAiLabourHours(dictation, [{ hours: 3 }, { hours: 2.5 }, { hours: 1 }]).map((row) => row.hours)).toEqual([3, 2.5, null]);
  });

  it("nimmt Offertstunden nicht als Diktatbeleg", () => {
    const evidence = captureEvidenceText({
      extraText: "Vorwand montiert",
      notes: [{ transcript: "Leitung gespült" }],
    });
    expect(evidence).toBe("Leitung gespült\nVorwand montiert");
    expect(bindAiLabourHours(evidence, [{ hours: 4 }])[0]?.hours).toBeNull();
  });
});

describe("Kontrolle vor dem Speichern", () => {
  it("blockiert das Speichern ohne ergänzte Stunden", () => {
    const drafts = draftsFromParse(parseVoiceTime("Bad demontiert"));
    expect(confirmVoiceDrafts(drafts)).toEqual({
      ok: false,
      error: "Stunden fehlen oder sind ungültig. Bitte vor dem Speichern ergänzen.",
    });
  });

  it("speichert erst nach manueller Ergänzung und behält die Tätigkeit", () => {
    const drafts = draftsFromParse(parseVoiceTime("Bad demontiert"));
    drafts[0]!.hoursText = "1,5";
    expect(confirmVoiceDrafts(drafts)).toEqual({
      ok: true,
      rows: [{ hours: 1.5, activity: "Bad demontiert" }],
    });
  });

  it("übernimmt mehrere geprüfte Segmente unverändert", () => {
    const drafts = draftsFromParse(parseVoiceTime("Demontage 20 Minuten, Montage 45 Minuten"));
    expect(confirmVoiceDrafts(drafts)).toEqual({
      ok: true,
      rows: [
        { hours: 20 / 60, activity: "Demontage" },
        { hours: 0.75, activity: "Montage" },
      ],
    });
  });
});
