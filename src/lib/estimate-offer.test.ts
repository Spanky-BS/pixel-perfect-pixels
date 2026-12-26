import { describe, expect, it } from "vitest";
import { isQuotedLabour } from "./app";
import { computeQuote, extraLabour, quotedLabour } from "./project-quote";
import { invoiceLinesFromActuals } from "./customer-invoice";
import {
  analysisMayDeleteExisting,
  buildProposals,
  estimateRows,
  offerMayChange,
  planAcceptance,
  sourcesFingerprint,
  sourcesUnchanged,
} from "./estimate-offer";
import type { Labour } from "./app";

const captures = [{ id: "n1", analyzedAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T09:00:00Z", text: "WC tauschen" }];

describe("verlustfreie KI-Auswertung", () => {
  it("A: erste Auswertung schlägt neue Arbeiten und Material vor, ohne Ist-Zeiten", () => {
    const proposals = buildProposals({
      labour: [{ description: "Demontage WC", hours: 0.75, note: null }],
      material: [{ description: "Wand-WC", quantity: 1, unit: "Stk", note: null }],
      existingLabour: [],
      existingMaterial: [],
    });
    expect(proposals.map((p) => p.action)).toEqual(["new", "new"]);
    expect(proposals[0]?.hours).toBe(0.75);
    expect(proposals[0]?.rubric).toBe("259.0");
  });

  it("E: manuelle Stunden bleiben, eine abweichende KI-Angabe ist nur ein Änderungsvorschlag", () => {
    const proposals = buildProposals({
      labour: [{ description: "Demontage WC", hours: 2, note: null }],
      material: [],
      existingLabour: [{ id: "l1", description: "Demontage WC", hours: 1.5, source: "estimate" }],
      existingMaterial: [],
    });
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ action: "change", currentHours: 1.5, hours: 2, existingId: "l1" });
    const kept = planAcceptance(proposals, [{ key: proposals[0]!.key, keep: false }], "estimate");
    expect(kept.labourUpdates).toEqual([]);
    expect(kept.labourInserts).toEqual([]);
  });

  it("F/D: neue Aufnahme ergänzt, gleiche Position wird nicht doppelt vorgeschlagen", () => {
    const proposals = buildProposals({
      labour: [
        { description: "Demontage WC", hours: 0.75, note: null },
        { description: "Demontage WC", hours: 0.75, note: null },
        { description: "Leitung anpassen", hours: 1.5, note: null },
      ],
      material: [],
      existingLabour: [{ id: "l1", description: "Demontage WC", hours: 0.75 }],
      existingMaterial: [],
    });
    expect(proposals.map((p) => p.description)).toEqual(["Leitung anpassen"]);
  });

  it("G: leere oder fehlgeschlagene Analyse löscht nichts", () => {
    expect(analysisMayDeleteExisting()).toBe(false);
    expect(buildProposals({ labour: [], material: [], existingLabour: [{ description: "Montage", hours: 2 }], existingMaterial: [] })).toEqual([]);
  });

  it("überspringt die KI nur bei unveränderten, bereits ausgewerteten Quellen", () => {
    const fp = sourcesFingerprint({ title: "Bad", captures });
    expect(sourcesUnchanged(captures, fp, fp)).toBe(true);
    expect(sourcesUnchanged([{ ...captures[0]!, analyzedAt: null }], fp, fp)).toBe(false);
    expect(sourcesUnchanged([{ ...captures[0]!, updatedAt: "2026-12-02T10:00:00Z" }], fp, fp)).toBe(false);
  });
});

describe("Übergang Grobkosten zur Offerte", () => {
  it("B/C: Offerte erhält Stunden als Vorschlag und Material ohne Preis", () => {
    const proposals = buildProposals({
      labour: [{ description: "Montage WC", hours: 2, note: "Kalkulationsvorschlag" }],
      material: [{ description: "Wand-WC", quantity: 1, unit: "Stk", note: null }],
      existingLabour: [],
      existingMaterial: [],
    });
    const plan = planAcceptance(proposals, proposals.map((p) => ({ key: p.key, keep: true })), "offer");
    expect(plan.labourInserts[0]).toMatchObject({ description: "Montage WC", hours: 2 });
    expect(plan.materialInserts[0]).toMatchObject({ description: "Wand-WC", quantity: 1 });
    expect(JSON.stringify(plan)).not.toMatch(/purchase|sales_price|product/);
  });

  it("D: bereits vorhandene Offertposition wird nicht nochmals eingefügt", () => {
    const proposals = buildProposals({
      labour: [{ description: "Montage WC", hours: 2, note: null }],
      material: [],
      existingLabour: [{ id: "o1", description: "Montage WC", hours: 2, source: "ai" }],
      existingMaterial: [],
    });
    expect(proposals).toEqual([]);
  });

  it("H: fehlende Stunden blockieren die Übernahme, der Vorgang bleibt wiederholbar", () => {
    const proposals = buildProposals({
      labour: [{ description: "Anpassung", hours: null, note: null }],
      material: [],
      existingLabour: [],
      existingMaterial: [],
    });
    expect(planAcceptance(proposals, [{ key: proposals[0]!.key, keep: true, hours: null }], "offer").error).toMatch(/Stunden/);
    expect(planAcceptance(proposals, [{ key: proposals[0]!.key, keep: true, hours: 1.25 }], "offer").labourInserts[0]?.hours).toBe(1.25);
  });

  it("I: versendete oder bestätigte Offerte darf nicht automatisch geändert werden", () => {
    expect(offerMayChange({ locked: false, quotationStatuses: ["Versendet"] })).toBe(false);
    expect(offerMayChange({ locked: true, quotationStatuses: [] })).toBe(false);
    expect(offerMayChange({ locked: false, quotationStatuses: [] })).toBe(true);
  });

  it("J/K: Grobkostenzeilen sind keine Offertposition und verändern die Offerte nicht", () => {
    const rows = [
      { source: "estimate", hours: 3, hourly_rate: 130 },
      { source: "manual", hours: 2, hourly_rate: 130 },
    ] as Labour[];
    expect(quotedLabour(rows)).toHaveLength(1);
    expect(extraLabour(rows)).toHaveLength(0);
    expect(isQuotedLabour(rows[0]!)).toBe(false);
    expect(estimateRows(rows, true).map((r) => r.source)).toEqual(["estimate"]);
    const quote = computeQuote(rows, [{ description: "WC", quantity: 1, source: "estimate", unit: "Stk" } as never], 8.1, 0);
    expect(quote.hours).toBe(2);
    expect(quote.materialTotal).toBe(0);
  });

  it("L/M: Rechnung ignoriert Grobkostenzeilen und erfindet keine Ist-Stunden", () => {
    const invoice = invoiceLinesFromActuals({
      labour: [
        { id: "e", description: "Schätzung", hourly_rate: 130, hours: 8, source: "estimate" },
        { id: "a", description: "Montage", hourly_rate: 130, hours: 2, source: "ai" },
      ],
      times: [],
      materials: [{ description: "WC", unit: "Stk", quantity: 1, source: "estimate", products: { sales_price: 400, purchase_price: 200, markup: null } as never }],
      defaultRate: 130,
      markup: 0,
    });
    expect(invoice.lines.map((l) => l.description)).toEqual(["Montage"]);
    expect(invoice.hours).toBe(2);
  });
});
