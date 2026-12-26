import { describe, expect, it } from "vitest";
import { isQuotedLabour } from "./app";
import { computeQuote, extraLabour, quotedLabour } from "./project-quote";
import { invoiceLinesFromActuals } from "./customer-invoice";
import {
  analysisMayDeleteExisting,
  buildProposals,
  estimateRows,
  mergeMetaPayload,
  offerMayChange,
  planAcceptance,
  planAutoEstimate,
  planEstimateWrite,
  positionKey,
  proposalClosed,
  proposalForAdjustment,
  revisedProposalOrKeep,
  settleAdjustedProposal,
  sourcesFingerprint,
  sourcesUnchanged,
  staleAnalysisIds,
  suggestionOpenFor,
  withoutSavedInserts,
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
    expect(estimateRows(rows, true, true).map((r) => r.source)).toEqual(["estimate"]);
    const labourOnly = [{ source: "estimate" }, { source: "ai" }];
    const offerMaterial = [{ source: "manual", description: "Offert-WC" }];
    expect(estimateRows(offerMaterial, true, true)).toEqual([]);
    expect(estimateRows(labourOnly, true, true).map((r) => r.source)).toEqual(["estimate"]);
    expect(estimateRows([{ source: "manual" }], true, false).map((r) => r.source)).toEqual(["manual"]);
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

  it("übernimmt den ganzen Vorschlag, lässt Abgewähltes weg und behält Materialangaben", () => {
    const proposals = buildProposals({
      labour: [
        { description: "Leitungen anpassen", hours: 2, note: null },
        { description: "WC demontieren", hours: 0.75, note: null },
      ],
      material: [{ description: "Mapress 22 mm", quantity: 6, unit: "m", note: "Steigzone", category: "Installation", brand: "Geberit", dimensions: "22 mm", finish: "blank" }],
      existingLabour: [],
      existingMaterial: [],
    });
    const choices = proposals.map((p) => ({ key: p.key, keep: p.description !== "WC demontieren", hours: p.hours, quantity: p.quantity }));
    const plan = planAcceptance(proposals, choices, "offer");
    expect(plan.labourInserts.map((r) => r.description)).toEqual(["Leitungen anpassen"]);
    expect(plan.dismissedKeys).toContain(positionKey("labour", "WC demontieren"));
    expect(plan.materialInserts[0]).toMatchObject({ brand: "Geberit", dimensions: "22 mm", finish: "blank", category: "Installation", notes: "Steigzone", quantity: 6, unit: "m" });
    expect(JSON.stringify(plan.materialInserts)).not.toMatch(/sales_price|purchase/);
  });

  it("eine Anweisung kann mehrere Positionen ersetzen, eine unklare Anweisung nicht", () => {
    const current = {
      labour: [{ description: "WC demontieren", hours: 0.75, note: null }, { description: "WC montieren", hours: 2, note: null }],
      material: [{ description: "Wand-WC", quantity: 1, unit: "Stk", note: null }],
    };
    const unclear = revisedProposalOrKeep(current, { unklar: true, labour: [], material: [] });
    expect(unclear.changed).toBe(false);
    expect(unclear.draft).toBe(current);
    const revised = revisedProposalOrKeep(current, {
      labour: [{ description: "Leitungen anpassen", hours: 2, note: null }],
      material: [],
    });
    expect(revised.draft.labour).toEqual([{ description: "Leitungen anpassen", hours: 2, note: null }]);
    expect(revised.draft.material).toEqual([]);
  });

  it("wiederholte Übernahme legt bereits gespeicherte Positionen nicht nochmals an", () => {
    const proposals = buildProposals({
      labour: [{ description: "Leitungen anpassen", hours: 2, note: null }],
      material: [],
      existingLabour: [],
      existingMaterial: [],
    });
    const plan = planAcceptance(proposals, [{ key: proposals[0]!.key, keep: true, hours: 2 }], "offer");
    const retry = withoutSavedInserts(plan, [{ description: "Leitungen anpassen" }], []);
    expect(retry.labourInserts).toEqual([]);
  });

  it("verwirft den offenen Vorschlag, ohne gespeicherte Positionen anzufassen", () => {
    expect(suggestionOpenFor({ entscheid_offerte: "verworfen" }, "offerte")).toBe(false);
    expect(suggestionOpenFor({ entscheid_grobkosten: "uebernommen" }, "offerte")).toBe(true);
    expect(analysisMayDeleteExisting()).toBe(false);
  });

  it("hält verworfene Vorschläge nach einer neuen Analyse geschlossen und lässt die Offertanpassung stehen", () => {
    const key = positionKey("labour", "WC demontieren");
    const meta = mergeMetaPayload({ fingerprint: "alt", grobkosten: { [key]: "uebernommen" } }, { fingerprint: "neu", offerte: { [key]: "verworfen" } });
    expect(meta["fingerprint"]).toBe("neu");
    expect(proposalClosed(key, "offerte", { beschreibung: "WC demontieren" }, { [key]: "verworfen" })).toBe(true);
    expect(proposalClosed(key, "grobkosten", { beschreibung: "WC demontieren" }, { [key]: "uebernommen" })).toBe(true);
    expect(staleAnalysisIds([
      { id: "old", payload: { beschreibung: "WC demontieren" } },
      { id: "rev", payload: { beschreibung: "Leitungen anpassen", ziel: "offerte" } },
      { id: "new", payload: { beschreibung: "Leitung prüfen" } },
    ], ["new"])).toEqual(["old"]);
  });

  it("eine manuelle Offerte braucht keinen KI-Vorschlag", () => {
    expect(buildProposals({ labour: [], material: [], existingLabour: [], existingMaterial: [] })).toEqual([]);
    expect(planAcceptance([], [], "offer").labourInserts).toEqual([]);
  });

  it("eine weitere Anpassung behält manuelle Stunden und abgewählte Positionen", () => {
    const draft = {
      labour: [
        { description: "Leitungen anpassen", hours: 2, note: null },
        { description: "WC demontieren", hours: 0.75, note: null },
      ],
      material: [{ description: "Wand-WC", quantity: 1, unit: "Stk", note: null }],
    };
    const prepared = proposalForAdjustment(draft, [
      { key: positionKey("labour", "Leitungen anpassen"), keep: true, hours: 3 },
      { key: positionKey("labour", "WC demontieren"), keep: false, hours: 0.75 },
      { key: positionKey("material", "Wand-WC"), keep: true, quantity: 1 },
    ]);
    expect(prepared.active.labour).toEqual([{ description: "Leitungen anpassen", hours: 3, note: null }]);
    expect(prepared.dismissed.labour.map((row) => row.description)).toEqual(["WC demontieren"]);
    const settled = settleAdjustedProposal({
      active: prepared.active,
      dismissed: prepared.dismissed,
      revised: {
        labour: [
          { description: "Leitungen anpassen", hours: 2, note: null },
          { description: "WC demontieren", hours: 0.75, note: null },
        ],
        material: [{ description: "Wand-WC", quantity: 1, unit: "Stk", note: null }],
      },
      instruction: "Das Lavabo bleibt bestehen.",
    });
    expect(settled.draft.labour.find((row) => row.description === "Leitungen anpassen")?.hours).toBe(3);
    expect(settled.dismissedKeys).toContain(positionKey("labour", "WC demontieren"));
  });

  it("nimmt eine abgewählte Position nur bei ausdrücklicher Anweisung wieder auf", () => {
    const dismissed = { labour: [{ description: "WC demontieren", hours: 0.75, note: null }], material: [] };
    const active = { labour: [{ description: "Leitungen anpassen", hours: 3, note: null }], material: [] };
    const restored = settleAdjustedProposal({
      active,
      dismissed,
      revised: { labour: [...active.labour, ...dismissed.labour], material: [] },
      instruction: "WC demontieren wieder aufnehmen.",
    });
    expect(restored.dismissedKeys).toEqual([]);
    expect(restored.draft.labour.map((row) => row.description)).toEqual(["Leitungen anpassen", "WC demontieren"]);
  });

  it("wiederholt die Übernahme mit dem gespeicherten Stand und legt die Arbeit nicht doppelt an", () => {
    const proposals = buildProposals({
      labour: [{ description: "Leitungen anpassen", hours: 2, note: null }],
      material: [{ description: "Wand-WC", quantity: 1, unit: "Stk", note: null }],
      existingLabour: [],
      existingMaterial: [],
    });
    const plan = planAcceptance(proposals, proposals.map((p) => ({ key: p.key, keep: true, hours: p.hours, quantity: p.quantity })), "offer");
    const staleRetry = withoutSavedInserts(plan, [], []);
    expect(staleRetry.labourInserts).toHaveLength(1);
    const freshRetry = withoutSavedInserts(plan, [{ description: "Leitungen anpassen" }], []);
    expect(freshRetry.labourInserts).toEqual([]);
    expect(freshRetry.materialInserts.map((row) => row.description)).toEqual(["Wand-WC"]);
  });

  it("schreibt nach einem Teilfehler keine zweite Grobkostenschätzung", () => {
    const sections = ["Arbeitsaufwand", "Sanitärapparate"];
    const first = planEstimateWrite(null, sections, { Arbeitsaufwand: 260, Sanitärapparate: 400 });
    expect(first.estimateId).toBeNull();
    expect(first.writes.every((row) => row.existingId == null)).toBe(true);
    const retry = planEstimateWrite(
      { id: "est-1", items: [{ id: "item-1", section: "Arbeitsaufwand", description: "Arbeitsaufwand" }] },
      sections,
      { Arbeitsaufwand: 260, Sanitärapparate: 400 },
    );
    expect(retry.estimateId).toBe("est-1");
    expect(retry.writes).toEqual([
      { section: "Arbeitsaufwand", amount: 260, existingId: "item-1" },
      { section: "Sanitärapparate", amount: 400, existingId: null },
    ]);
  });
});

describe("Grobkosten mit einem Klick", () => {
  const analysis = {
    labour: [{ description: "Demontage WC", hours: 0.75, note: null }, { description: "Montage WC", hours: 2, note: null }],
    material: [{ description: "Wand-WC", quantity: 1, unit: "Stk", note: null }],
  };

  it("übernimmt die ganze Auswertung ohne Auswahl oder Bestätigung einzelner Positionen", () => {
    const plan = planAutoEstimate({ ...analysis, existingLabour: [], existingMaterial: [], decisions: {} });
    expect(plan.error).toBeNull();
    expect(plan.labourInserts.map((row) => [row.description, row.hours])).toEqual([["Demontage WC", 0.75], ["Montage WC", 2]]);
    expect(plan.materialInserts.map((row) => row.description)).toEqual(["Wand-WC"]);
    expect(plan.labourDeletes).toEqual([]);
  });

  it("legt bei wiederholter Auswertung nichts doppelt an und ersetzt umformulierte Positionen", () => {
    const plan = planAutoEstimate({
      labour: [{ description: "Demontage WC", hours: 0.75, note: null }, { description: "WC montieren und anschliessen", hours: 2.5, note: null }],
      material: analysis.material,
      existingLabour: [
        { id: "l1", description: "Demontage WC", hours: 0.75, source: "estimate" },
        { id: "l2", description: "Montage WC", hours: 2, source: "estimate" },
      ],
      existingMaterial: [{ id: "m1", description: "Wand-WC", quantity: 1, unit: "Stk", source: "estimate" }],
      decisions: {},
    });
    expect(plan.labourInserts.map((row) => row.description)).toEqual(["WC montieren und anschliessen"]);
    expect(plan.materialInserts).toEqual([]);
    expect(plan.labourDeletes).toEqual(["l2"]);
    expect(plan.materialDeletes).toEqual([]);
  });

  it("überschreibt manuelle Korrekturen nicht und holt Verworfenes nicht zurück", () => {
    const plan = planAutoEstimate({
      ...analysis,
      existingLabour: [{ id: "l1", description: "Demontage WC", hours: 3, source: "estimate" }, { id: "l9", description: "Eigene Zusatzarbeit", hours: 1, source: "estimate" }],
      existingMaterial: [],
      decisions: { [positionKey("labour", "Demontage WC")]: "uebernommen", [positionKey("labour", "Eigene Zusatzarbeit")]: "uebernommen", [positionKey("material", "Wand-WC")]: "verworfen" },
    });
    expect(plan.labourUpdates).toEqual([]);
    expect(plan.labourDeletes).toEqual([]);
    expect(plan.materialInserts).toEqual([]);
    expect(plan.labourInserts.map((row) => row.description)).toEqual(["Montage WC"]);
  });

  it("legt keine Offertpositionen an und fasst bestehende nicht an", () => {
    const plan = planAutoEstimate({
      ...analysis,
      existingLabour: [{ id: "o1", description: "Demontage WC", hours: 5, source: "manual" }, { id: "o2", description: "Alte Offertarbeit", hours: 4, source: "ai" }],
      existingMaterial: [{ id: "o3", description: "Altes Offertmaterial", quantity: 2, unit: "Stk", source: "manual" }],
      decisions: {},
    });
    expect(plan.labourUpdates).toEqual([]);
    expect(plan.labourDeletes).toEqual([]);
    expect(plan.materialDeletes).toEqual([]);
    expect(plan.labourInserts.map((row) => row.description)).toEqual(["Demontage WC", "Montage WC"]);
  });

  it("löscht nichts, wenn die Auswertung keine Positionen liefert", () => {
    const plan = planAutoEstimate({
      labour: [], material: [],
      existingLabour: [{ id: "l1", description: "Demontage WC", hours: 0.75, source: "estimate" }],
      existingMaterial: [{ id: "m1", description: "Wand-WC", quantity: 1, unit: "Stk", source: "estimate" }],
      decisions: {},
    });
    expect([plan.labourDeletes, plan.materialDeletes, plan.labourInserts, plan.materialInserts]).toEqual([[], [], [], []]);
  });

  it("erfindet keine Stunden: Arbeit ohne Stundenangabe wird nicht eingerechnet", () => {
    const plan = planAutoEstimate({ labour: [{ description: "Leitung prüfen", hours: null, note: null }], material: [], existingLabour: [], existingMaterial: [], decisions: {} });
    expect(plan.labourInserts).toEqual([]);
    expect(plan.skipped).toEqual(["Leitung prüfen"]);
  });
});
