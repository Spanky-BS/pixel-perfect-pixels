import { describe, expect, it } from "vitest";
import { distinctAnalysisRows, estimateNotes, keepManualSections, planAutoEstimate, type AiLabourSuggestion, type AiMaterialSuggestion } from "./estimate-offer";
import { breakdownFromGuide, estimateFromGuide, guideFor, matchGuide, uncertainPrice } from "./price-guide";
import { rankSimilar, type PastJob } from "./experience";

const label = (text: string) => matchGuide(text)?.label;
const total = (amounts: Record<string, number>) => Object.values(amounts).reduce((s, v) => s + v, 0);
const work = (description: string, hours: number) => ({ description, hours, hourly_rate: 130 });

describe("Richtpreis-Zuordnung", () => {
  it.each([
    ["WC-Sitz", "WC-Sitz"],
    ["WC Sitz weiss", "WC-Sitz"],
    ["Toilettensitz mit Absenkautomatik", "WC-Sitz"],
    ["Sitz für Wand-WC", "WC-Sitz"],
    ["Wand-WC", "Wand-WC komplett"],
    ["Wand-WC inkl. WC-Sitz", "Wand-WC komplett"],
    ["Waschtischarmatur", "Waschtisch- / Küchenmischer"],
    ["Waschtisch-Armatur", "Waschtisch- / Küchenmischer"],
    ["Armatur für Waschtisch", "Waschtisch- / Küchenmischer"],
    ["Einhebelmischer Lavabo", "Waschtisch- / Küchenmischer"],
    ["Waschtisch 60 cm", "Waschtisch / Lavabo"],
    ["Waschtisch mit Unterbaumöbel", "Waschtisch mit Unterbaumöbel"],
    ["Befestigungsset für Waschtisch", "Dichtungen / Befestigung"],
    ["WC-Befestigungsset", "Dichtungen / Befestigung"],
    ["Waschtisch Befestigung", "Dichtungen / Befestigung"],
    ["Siphon für Waschtisch", "Siphon"],
    ["Waschtischsiphon", "Siphon"],
    ["Komplette Installation inkl. Siphon", "Komplette Anschlussinstallation"],
    ["Duscharmatur", "Duschthermostat / Brause"],
    ["Unterputz-Duscharmatur", "Duschthermostat / Brause"],
    ["Unterputz-Spülkasten", "Vorwandelement (z.B. Geberit Duofix)"],
    ["Badewannenmischer", "Duschthermostat / Brause"],
    ["Brauseschlauch", "Handbrause / Brauseschlauch"],
    ["Kartusche für Waschtischarmatur", "Armaturen-Ersatzteil"],
    ["Füllventil Spülkasten", "Spülkasten-Ersatzteil"],
    ["Ablaufventil", "Ablaufgarnitur"],
    ["Ablaufleitung", "Rohre / Leitungsanpassung"],
    ["WC-Papierhalter", "Badaccessoire"],
    ["Duschwanne bodeneben", "Dusche bodeneben / Duschwanne"],
    ["Gäste-WC: Waschtischarmatur", "Waschtisch- / Küchenmischer"],
    ["Siphon (Dusche OG)", "Siphon"],
    ["Spiegelschrank", "Spiegelschrank"],
  ])("%s → %s", (text, expected) => {
    expect(label(text)).toBe(expected);
  });

  it("ordnet zufällige Wortteile keinem Richtpreis zu", () => {
    expect(matchGuide("Apex Abdeckung")).toBeNull();
    expect(matchGuide("Besitzer")).toBeNull();
  });

  it("lässt die Bezeichnung vor der Kategorie gelten", () => {
    expect(guideFor("Siphon", "Waschtisch")).toMatchObject({ entry: { label: "Siphon" }, uncertain: false });
    expect(guideFor("Geberit iCon", "WC")).toMatchObject({ entry: { label: "Wand-WC komplett" }, uncertain: true });
    expect(guideFor("Wand-WC", "Ersatzteile")).toMatchObject({ entry: { label: "Ersatzteil" }, uncertain: true });
  });

  it("kennzeichnet geschätzte Preise als unsicher", () => {
    const [line] = breakdownFromGuide([{ description: "Spezialteil XY", quantity: 1 }], []);
    expect(line!.uncertain).toBe(true);
    expect(line!.detail).toContain("unsichere Schätzung");
    expect(uncertainPrice({ description: "Spezialteil XY", quantity: 1 })).toBe(true);
    expect(uncertainPrice({ description: "Wand-WC", quantity: 1 })).toBe(false);
  });
});

describe("Grobkosten-Szenarien", () => {
  it("Austausch eines WC-Sitzes", () => {
    const r = estimateFromGuide([{ description: "WC-Sitz", quantity: 1, category: "WC" }], [work("Demontage 1 x WC-Sitz", 0.25), work("Montage 1 x WC-Sitz", 0.25)]);
    expect(r["Sanitärapparate"]).toBe(130);
    expect(r["Entsorgung"]).toBe(40);
    expect(total(r)).toBeLessThan(400);
  });

  it("Austausch einer Waschtischarmatur", () => {
    const r = estimateFromGuide([{ description: "Waschtischarmatur", quantity: 1, category: "Waschtisch" }], [work("Demontage 1 x Waschtischarmatur", 0.5), work("Montage 1 x Waschtischarmatur", 0.75)]);
    expect(r["Armaturen"]).toBe(265);
    expect(r["Sanitärapparate"]).toBeUndefined();
    expect(r["Entsorgung"]).toBe(40);
  });

  it("Teilweise Badezimmersanierung", () => {
    const r = estimateFromGuide([
      { description: "Wand-WC", quantity: 1 },
      { description: "Waschtisch", quantity: 1 },
      { description: "Waschtischarmatur", quantity: 1 },
      { description: "Siphon für Waschtisch", quantity: 1 },
      { description: "Eckventil", quantity: 2 },
      { description: "Befestigungsset für Waschtisch", quantity: 1 },
      { description: "Mepla-Rohr", quantity: 6, unit: "m" },
    ], [work("Demontage 1 x WC", 0.75), work("Demontage 1 x Waschtisch", 0.75), work("Montage 1 x WC", 2), work("Montage 1 x Waschtisch", 1.5)]);
    expect(r["Sanitärapparate"]).toBe(1350);
    expect(r["Armaturen"]).toBe(265);
    expect(r["Installationsmaterial"]).toBe(63 + 70 + 150);
    expect(r["Entsorgung"]).toBe(350);
    expect(r["Fahrzeugpauschale"]).toBe(50);
  });

  it("Sanierung mehrerer Badezimmer mit gleichartigen Arbeiten", () => {
    const rooms = ["Bad EG", "Bad OG"];
    const material = distinctAnalysisRows("material", rooms.flatMap((raum) => [
      { beschreibung: "Wand-WC", raum }, { beschreibung: "Waschtisch", raum },
    ])).map((m) => ({ description: m.beschreibung, quantity: 1 }));
    const labour = distinctAnalysisRows("labour", rooms.flatMap((raum) => [
      { beschreibung: "Demontage 1 x WC", raum }, { beschreibung: "Demontage 1 x Waschtisch", raum }, { beschreibung: "Montage 1 x WC", raum },
    ])).map((l) => work(l.beschreibung, 2));
    expect(material.map((m) => m.description)).toEqual(["Wand-WC (Bad EG)", "Waschtisch (Bad EG)", "Wand-WC (Bad OG)", "Waschtisch (Bad OG)"]);
    const r = estimateFromGuide(material, labour);
    expect(r["Sanitärapparate"]).toBe(2700);
    expect(r["Arbeitsaufwand"]).toBe(520);
    expect(r["Demontage"]).toBe(1040);
    expect(r["Entsorgung"]).toBe(550);
    expect(r["Fahrzeugpauschale"]).toBe(100);
  });

  it("behält gleich benannte Arbeiten aus einer Auswertung", () => {
    const rows = distinctAnalysisRows("labour", [
      { beschreibung: "Montage WC", notiz: "Bad EG" },
      { beschreibung: "Montage WC", notiz: "Bad OG" },
      { beschreibung: "Montage Lavabo" },
      { beschreibung: "Montage Lavabo" },
    ]);
    expect(rows.map((r) => r.beschreibung)).toEqual(["Montage WC (Bad EG)", "Montage WC (Bad OG)", "Montage Lavabo (1)", "Montage Lavabo (2)"]);
    const lines = breakdownFromGuide([], [work("Montage WC", 2), work("Montage WC", 2)]);
    expect(lines.filter((l) => l.section === "Arbeitsaufwand")).toHaveLength(2);
  });

  it("entfernt identische Doppelpositionen im ausdrücklich gleichen Raum", () => {
    const row = { beschreibung: "Montage WC", raum: "Bad OG", stunden: 2, sicherheit: "hoch" };
    expect(distinctAnalysisRows("labour", [row, { ...row, raum: "bad og", sicherheit: "mittel" }]).map((r) => r.beschreibung)).toEqual(["Montage WC (Bad OG)"]);
    const tagged = { beschreibung: "Montage WC (Bad OG)", stunden: 2 };
    expect(distinctAnalysisRows("labour", [tagged, { ...tagged }])).toHaveLength(1);
    const mat = { beschreibung: "Wand-WC", raum: "Bad EG", menge: 1, einheit: "Stk" };
    expect(distinctAnalysisRows("material", [mat, { ...mat }, { ...mat, raum: "Bad OG" }]).map((r) => r.beschreibung)).toEqual(["Wand-WC (Bad EG)", "Wand-WC (Bad OG)"]);
  });

  it("behält Positionen bei unklarer oder abweichender Zuordnung", () => {
    const row = { beschreibung: "Montage WC", stunden: 2 };
    expect(distinctAnalysisRows("labour", [row, { ...row }])).toHaveLength(2);
    expect(distinctAnalysisRows("labour", [{ ...row, raum: "Bad OG" }, { ...row, raum: "Bad OG", stunden: 3 }])).toHaveLength(2);
    expect(distinctAnalysisRows("labour", [{ ...row, raum: "Bad OG", notiz: "links" }, { ...row, raum: "Bad OG", notiz: "rechts" }])).toHaveLength(2);
    expect(distinctAnalysisRows("labour", [{ ...row, raum: "Bad OG" }, row])).toHaveLength(2);
    const unclear = { beschreibung: "Montage Armatur (Dusche)", stunden: 1 };
    expect(distinctAnalysisRows("labour", [unclear, { ...unclear }])).toHaveLength(2);
  });

  it("rechnet Pauschalen nicht doppelt", () => {
    const base = estimateFromGuide([{ description: "Wand-WC", quantity: 1 }], [work("Montage WC", 2)]);
    const extra = estimateFromGuide([
      { description: "Wand-WC", quantity: 1 },
      { description: "Kleinmaterial", quantity: 1 },
      { description: "Fahrzeugpauschale", quantity: 1 },
      { description: "Reserve", quantity: 1 },
    ], [work("Montage WC", 2), work("Anfahrt", 0.5)]);
    expect(extra).toEqual(base);
    const withSeal = estimateFromGuide([{ description: "Wand-WC", quantity: 1 }, { description: "Dichtung", quantity: 1 }], [work("Montage WC", 2)]);
    expect(withSeal["Kleinmaterial"]).toBe(base["Kleinmaterial"]);
  });

  it("berücksichtigt Menge und Einheit", () => {
    expect(estimateFromGuide([{ description: "Eckventil", quantity: 4 }], [])["Installationsmaterial"]).toBe(140);
    expect(estimateFromGuide([{ description: "Eckventil", quantity: 0 }], [])["Installationsmaterial"]).toBe(0);
    expect(estimateFromGuide([{ description: "Kupferrohr", quantity: 10, unit: "m" }], [])["Installationsmaterial"]).toBe(250);
  });
});

describe("Erneute Analyse", () => {
  const labour: AiLabourSuggestion[] = distinctAnalysisRows("labour", [{ beschreibung: "Montage WC", raum: "Bad EG" }, { beschreibung: "Montage WC", raum: "Bad OG" }])
    .map((r) => ({ description: r.beschreibung, hours: 2, note: null }));
  const material: AiMaterialSuggestion[] = [{ description: "Wand-WC (Bad EG)", quantity: 1, unit: "Stk", note: null }];

  it("legt ohne Änderungen keine doppelten Positionen an", () => {
    const existingLabour = labour.map((l, i) => ({ id: `l${i}`, description: l.description, hours: 2, source: "estimate" }));
    const plan = planAutoEstimate({ labour, material, existingLabour, existingMaterial: [{ id: "m0", description: "Wand-WC (Bad EG)", quantity: 1, unit: "Stk", source: "estimate" }], decisions: {} });
    expect([plan.labourInserts, plan.materialInserts, plan.labourUpdates, plan.materialUpdates, plan.labourDeletes, plan.materialDeletes]).toEqual([[], [], [], [], [], []]);
  });

  it("entfernt eine ältere doppelte Grobkostenposition", () => {
    const plan = planAutoEstimate({
      labour: labour.slice(0, 1), material: [],
      existingLabour: [{ id: "a", description: labour[0]!.description, hours: 2, source: "estimate" }, { id: "b", description: labour[0]!.description, hours: 2, source: "estimate" }],
      existingMaterial: [], decisions: {},
    });
    expect(plan.labourDeletes).toEqual(["a"]);
  });

  it("behält manuell korrigierte, umbenannte und entfernte Rubriken", () => {
    const sections = ["Sanitärapparate", "Armaturen", "Arbeitsaufwand", "Demontage"];
    const notes = estimateNotes("Berechnet", { Sanitärapparate: 800, Armaturen: 265, Arbeitsaufwand: 260, Demontage: 100 });
    const items = [
      { section: "Sanitärapparate", description: "Sanitärapparate", amount: 1000 },
      { section: "Armaturen", description: "Armaturen", amount: 265 },
      { section: "Arbeitsaufwand", description: "Arbeit nach Absprache", amount: 300 },
    ];
    const next = keepManualSections(sections, { Sanitärapparate: 900, Armaturen: 300, Arbeitsaufwand: 400, Demontage: 120 }, { notes, items });
    expect(next.writes).toEqual([{ section: "Sanitärapparate", amount: 1000 }, { section: "Armaturen", amount: 300 }]);
    expect(next.kept).toEqual(["Sanitärapparate", "Arbeitsaufwand", "Demontage"]);
  });

  it("findet Erfahrungswerte auch zu WC-Arbeiten", () => {
    const past: PastJob[] = [{ id: "p", title: "WC ersetzen", type: "service", plannedHours: 0, actualHours: 3, works: [{ description: "WC ersetzt", hours: 3 }], extras: [] }];
    expect(rankSimilar("WC ersetzen", past).map((j) => j.id)).toEqual(["p"]);
  });
});
