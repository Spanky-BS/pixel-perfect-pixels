import { describe, expect, it } from "vitest";
import { fingerprint, quickChecks, sanitizeAiHints, type HintSnapshot } from "./job-hints";

const offer: HintSnapshot = {
  stage: "offerte",
  hasCustomer: true,
  labour: [{ description: "Demontage Badewanne", hours: 2, rate: 120 }],
  material: [{ description: "Wand-WC", quantity: 1, price: 700 }],
  rubricsWithoutText: [],
  otherText: [],
};
const ids = (s: HintSnapshot) => quickChecks(s).map((h) => h.id);

describe("Schnellchecks", () => {
  it("sagt bei leerem Dokument nichts", () => {
    expect(quickChecks({ ...offer, labour: [], material: [], hasCustomer: false })).toEqual([]);
  });

  it("fragt bei Demontage ohne Entsorgung nach und schweigt, sobald Entsorgung vorkommt", () => {
    expect(ids(offer)).toEqual(["check:disposal"]);
    expect(ids({ ...offer, otherText: ["Entsorgung Altmaterial inkl."] })).toEqual([]);
  });

  it("meldet Arbeit ohne Stunden, Material ohne Preis und fehlenden Kunden", () => {
    const s: HintSnapshot = { ...offer, hasCustomer: false, labour: [{ description: "WC montieren", hours: 0, rate: 120 }], material: [{ description: "Wand-WC", quantity: 1, price: null }] };
    expect(ids(s)).toEqual(["check:hours", "check:price", "check:customer"]);
  });

  it("verlangt in den Grobkosten keine Preise, weist aber auf offene Fragen hin", () => {
    const s: HintSnapshot = { stage: "grobkosten", hasCustomer: true, labour: [{ description: "WC montieren", hours: 2, rate: 0 }], material: [{ description: "Wand-WC", quantity: 1, price: null }], openQuestions: 2 };
    expect(ids(s)).toEqual(["check:open"]);
  });

  it("erkennt jede Änderung am geprüften Stand", () => {
    expect(fingerprint(offer)).toBe(fingerprint({ ...offer }));
    expect(fingerprint(offer)).not.toBe(fingerprint({ ...offer, labour: [{ description: "Demontage Badewanne", hours: 3, rate: 120 }] }));
  });
});

describe("KI-Hinweise bleiben belegbar", () => {
  const refs = { A1: "Badsanierung Müller" };

  it("zeigt Erfahrungs-Hinweise nur mit einem wirklich mitgegebenen Auftrag", () => {
    const out = sanitizeAiHints([
      { art: "hinweis", text: "Dort brauchte es 6.5 h statt 4 h [A1].", quelle: "erfahrung", ref: "A1" },
      { art: "hinweis", text: "Beim Auftrag Huber waren es 9 h.", quelle: "erfahrung", ref: "A7" },
      { art: "hinweis", text: "Erfundener Vergleich ohne Verweis.", quelle: "erfahrung", ref: null },
    ], refs);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ source: "erfahrung", jobTitle: "Badsanierung Müller", text: "Dort brauchte es 6.5 h statt 4 h." });
  });

  it("zeigt nie das interne Kürzel des Vergleichsauftrags", () => {
    const out = sanitizeAiHints([{ art: "hinweis", text: "Du setzt 1 h ein; bei A1 waren 4 h offeriert. Prüfe Deinen Ansatz.", quelle: "erfahrung", ref: "A1" }], refs);
    expect(out[0]?.text).toBe("Du setzt 1 h ein; dort waren 4 h offeriert. Prüfe deinen Ansatz.");
  });

  it("verwirft Vergleiche mit früheren Aufträgen, die als Richtwert getarnt sind", () => {
    const out = sanitizeAiHints([
      { art: "hinweis", text: "Beim letzten Auftrag hast du 8 h gebraucht.", quelle: "branche", ref: null },
      { art: "hinweis", text: "Frühere Aufträge zeigen einen höheren Aufwand.", quelle: "branche", ref: null },
      { art: "hinweis", text: "Bei einem ähnlichen Auftrag waren es 6 h.", quelle: "angaben", ref: null },
      { art: "frage", text: "Ist das Entleeren der Leitung eingerechnet?", quelle: "branche", ref: null },
    ], {});
    expect(out.map((h) => [h.kind, h.source])).toEqual([["frage", "branche"]]);
  });

  it("begrenzt auf vier Hinweise und entfernt Doppelte und Leeres", () => {
    const raw = ["a", "a", "", "b", "c", "d", "e"].map((text) => ({ art: "hinweis", text, quelle: "angaben", ref: null }));
    expect(sanitizeAiHints(raw, {}).map((h) => h.text)).toEqual(["a", "b", "c", "d"]);
  });
});
