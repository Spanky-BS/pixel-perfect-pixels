import { describe, expect, it } from "vitest";
import { matchInvoiceLine } from "./invoice-match";
import { planInvoiceMatches, type SupplierInvoice, type SupplierInvoiceItem } from "./invoices";
import { executionMaterial, librarySalesPrice, serviceMaterial } from "./material-capture";
import { materialPriceError } from "./money";
import { canonicalUnit, findProductMatch, sameUnit, stripPositionTags } from "./product-match";
import { unitSalesPrice, type Product } from "./products";
import { computeQuote } from "./project-quote";
import { quickChecks } from "./job-hints";
import { buildProposals, planAcceptance } from "./estimate-offer";
import type { Material } from "./app";

let n = 0;
function p(name: string, extra: Partial<Product> = {}): Product {
  n += 1;
  return {
    id: `p${n}`, user_id: "u", name, description: null, category_id: null, manufacturer: null, manufacturer_article_no: null,
    supplier_name: null, supplier_article_no: null, unit: "Stk", purchase_price: 10, sales_price: null, markup: null, notes: null,
    active: true, source: "manual", last_purchase_date: null, created_at: "2026-01-01", updated_at: "2026-01-01", ...extra,
  };
}
const match = (description: string, lib: Product[], unit: string | null = "Stk") => findProductMatch({ description, unit }, lib);
const line = (description: string, extra: Partial<Parameters<typeof matchInvoiceLine>[0]> = {}) => ({
  description, manufacturer: null, manufacturer_article_no: null, supplier_article_no: null, supplier_name: null, unit_price: 10, unit: "Stk", ...extra,
});

describe("Produktzuordnung nach Merkmalen", () => {
  it("unterscheidet Dimensionen", () => {
    const a = p("Pressbogen 16 mm"), b = p("Pressbogen 32 mm");
    expect(match("Pressbogen 16mm", [a, b])?.id).toBe(a.id);
    expect(match("Pressbogen 32 mm", [a, b])?.id).toBe(b.id);
    expect(match("Pressbogen 20 mm", [a, b])).toBeNull();
    expect(match("Pressbogen 16", [a, b])?.id).toBe(a.id);
    expect(match("Ventil DN20", [p("Ventil DN15")])).toBeNull();
    expect(match("Ventil DN 15", [p("Ventil DN15")])).not.toBeNull();
  });

  it("unterscheidet Anschlüsse und Winkel", () => {
    const a = p('Eckventil 1/2"'), b = p('Eckventil 3/4"');
    expect(match("Eckventil 1/2 Zoll", [a, b])?.id).toBe(a.id);
    expect(match('Eckventil 3/8"', [a, b])).toBeNull();
    expect(match("Bogen 45° 50 mm", [p("Bogen 90° 50 mm")])).toBeNull();
    expect(match("Übergang AG 1/2", [p("Übergang IG 1/2")])).toBeNull();
  });

  it("unterscheidet Varianten und Modelle", () => {
    expect(match("WC-Sitz schwarz", [p("WC-Sitz weiss")])).toBeNull();
    expect(match("Waschtischarmatur chrom", [p("Waschtischarmatur chrom")])?.name).toBe("Waschtischarmatur chrom");
    expect(match("Geberit Sigma UP320", [p("Geberit Sigma UP720")])).toBeNull();
    expect(match("Waschtisch mit Überlauf", [p("Waschtisch ohne Überlauf")])).toBeNull();
    const richner = p("Waschtisch Xanuia Q", { description: "Waschtisch Xanuia Q\n60 x 10.5 x 48 cm, Keramik" });
    expect(match("Waschtisch Xanuia Q 80 cm", [richner])).toBeNull();
    expect(match("Waschtisch Xanuia Q 60 cm", [richner])?.id).toBe(richner.id);
  });

  it("erzwingt keine mehrdeutige Zuordnung", () => {
    expect(match("Pressbogen", [p("Pressbogen 16 mm"), p("Pressbogen 32 mm")])).toBeNull();
    expect(match("Pressbogen", [p("Pressbogen 16 mm")])).toBeNull();
    expect(match("Siphon", [p("Siphon", { supplier_name: "A", supplier_article_no: "10001" }), p("Siphon", { supplier_name: "B", supplier_article_no: "20002" })])).toBeNull();
    expect(match("WC", [p("WC-Sitz")])).toBeNull();
  });

  it("behandelt wiederholte Momentaufnahmen desselben Artikels als ein Produkt", () => {
    const old = p("Siphon 40 mm", { supplier_name: "Richner", supplier_article_no: "123456", purchase_price: 8 });
    const recent = p("Siphon 40 mm", { supplier_name: "Richner", supplier_article_no: "123456", purchase_price: 9, updated_at: "2026-06-01" });
    expect(match("Siphon 40 mm", [old, recent])?.id).toBe(recent.id);
  });

  it("bevorzugt Artikelnummern", () => {
    const a = p("Geberit Duofix Element", { manufacturer_article_no: "111.300.00.5" });
    const b = p("Element 111.300.00.5 ähnlich");
    expect(match("Vorwandelement 111.300.00.5", [a, b])?.id).toBe(a.id);
  });

  it("trennt Einheiten und Verpackungen", () => {
    expect(sameUnit("Stück", "Stk")).toBe(true);
    expect(sameUnit("Meter", "m")).toBe(true);
    expect(sameUnit("m", "Stk")).toBe(false);
    expect(sameUnit("Pkg", "Stk")).toBe(false);
    expect(sameUnit("", "Stk")).toBe(false);
    expect(canonicalUnit("PK")).toBe("Pkg");
    const perMeter = p("Kupferrohr 15 mm", { unit: "m" });
    expect(match("Kupferrohr 15 mm", [perMeter], "Stk")).toBeNull();
    expect(match("Kupferrohr 15 mm", [perMeter], "Meter")?.id).toBe(perMeter.id);
    expect(match("Dichtung 1/2", [p("Dichtung 1/2", { unit: "Pkg" })])).toBeNull();
    expect(match("Dichtung 1/2", [p("Dichtung 1/2 Pack à 10 Stk")])).toBeNull();
    expect(match("Schraube 10er Pack", [p("Schraube")])).toBeNull();
  });

  it("ignoriert Raumangaben der Analyse", () => {
    expect(stripPositionTags("Waschtisch (Bad OG)")).toBe("Waschtisch");
    expect(stripPositionTags("Waschtisch (2)")).toBe("Waschtisch");
    expect(stripPositionTags("Gäste-WC: Siphon")).toBe("Siphon");
    expect(stripPositionTags("Rohr (16 mm)")).toBe("Rohr (16 mm)");
  });
});

describe("KI-Materialerfassung", () => {
  it("übernimmt Preis mit bestehendem Zuschlag und lässt fehlende Preise offen", () => {
    const lib = [p("Siphon 40 mm", { purchase_price: 20 }), p("Kartusche X", { purchase_price: null }), p("Dichtung 1/2", { sales_price: 0 })];
    const rows = serviceMaterial([
      { beschreibung: "Siphon 40 mm", menge: 2, einheit: "Stück" },
      { beschreibung: "Kartusche X" },
      { beschreibung: "Dichtung 1/2" },
      { beschreibung: "Unbekanntes Teil" },
    ], lib, 25);
    expect(rows.map((r) => r.salesPrice)).toEqual([25, null, 0, null]);
    expect(rows[0]).toMatchObject({ quantity: 2, unit: "Stk", description: "Siphon 40 mm" });
    expect(librarySalesPrice(lib[0]!, null)).toBeNull();
  });

  it("ordnet Ausführungsmaterial nur Offertpositionen zu", () => {
    const rows = executionMaterial([
      { beschreibung: "Siphon 40 mm", menge: 1, einheit: "Stk" },
      { beschreibung: "Siphon 40 mm", menge: 2, einheit: "Stk" },
      { beschreibung: "Waschtisch", menge: 1 },
      { beschreibung: "Kupferrohr 15 mm", menge: 3, einheit: "Stk" },
    ], [
      { id: "est", description: "Waschtisch", unit: "Stk", source: "estimate" },
      { id: "off", description: "Siphon", unit: "Stk", source: "ai", dimensions: "40 mm" },
      { id: "pipe", description: "Kupferrohr 15 mm", unit: "m", source: "manual" },
    ]);
    expect(rows).toEqual([
      { materialId: "off", description: "Siphon", quantity: 3, unit: "Stk" },
      { materialId: null, description: "Waschtisch", quantity: 1, unit: "Stk" },
      { materialId: null, description: "Kupferrohr 15 mm", quantity: 3, unit: "Stk" },
    ]);
  });

  it("wählt bei zwei gleichen Offertpositionen keine aus", () => {
    const rows = executionMaterial([{ beschreibung: "Siphon (Bad OG)" }], [
      { id: "a", description: "Siphon (Bad OG)", unit: "Stk", source: "ai" },
      { id: "b", description: "Siphon (Gäste-WC)", unit: "Stk", source: "ai" },
    ]);
    expect(rows[0]!.materialId).toBe("a");
    const open = executionMaterial([{ beschreibung: "Siphon" }], [
      { id: "a", description: "Siphon (Bad OG)", unit: "Stk", source: "ai" },
      { id: "b", description: "Siphon (Gäste-WC)", unit: "Stk", source: "ai" },
    ]);
    expect(open[0]!.materialId).toBeNull();
  });
});

describe("Lieferantenrechnung", () => {
  it("verknüpft gleiche Artikelnummer mit anderer Einheit nicht automatisch", () => {
    const lib = [p("Rohr 16 mm", { manufacturer_article_no: "ABC123", unit: "m" })];
    const m = matchInvoiceLine(line("Rohr 16 mm", { manufacturer_article_no: "ABC123", unit: "Rolle" }), lib);
    expect(m.kind).toBe("probable_match");
    expect(m.reasons.join(" ")).toContain("andere Einheit");
    expect(matchInvoiceLine(line("Rohr 16 mm", { manufacturer_article_no: "ABC123", unit: "Meter" }), lib).kind).toBe("exact_match");
  });

  it("schlägt keine andere Dimension oder Artikelnummer vor", () => {
    const lib = [p("Geberit Mapress Bogen 16 mm", { manufacturer: "Geberit", supplier_name: "Richner" })];
    expect(matchInvoiceLine(line("Geberit Mapress Bogen 32 mm", { manufacturer: "Geberit", supplier_name: "Richner" }), lib).kind).toBe("new_product");
    expect(matchInvoiceLine(line("Geberit Mapress Bogen 16 mm", { manufacturer: "Geberit", supplier_name: "Richner" }), lib).kind).toBe("probable_match");
    const numbered = [p("Geberit Mapress Bogen 16 mm", { manufacturer: "Geberit", manufacturer_article_no: "60102" })];
    expect(matchInvoiceLine(line("Geberit Mapress Bogen 16 mm", { manufacturer: "Geberit", manufacturer_article_no: "60103" }), numbered).kind).toBe("new_product");
  });

  it("lässt mehrdeutige Treffer offen", () => {
    const lib = [p("Geberit Siphon", { manufacturer: "Geberit", supplier_article_no: "1", supplier_name: "A" }), p("Geberit Siphon", { manufacturer: "Geberit", supplier_article_no: "2", supplier_name: "B" })];
    expect(matchInvoiceLine(line("Geberit Siphon", { manufacturer: "Geberit" }), lib).kind).toBe("new_product");
    const shared = [p("Teil A", { supplier_article_no: "555", supplier_name: "Richner" }), p("Teil B", { supplier_article_no: "555", supplier_name: "ENGEL" })];
    expect(matchInvoiceLine(line("Teil", { supplier_article_no: "555" }), shared).product).toBeNull();
  });

  it("behält bestehende Zuordnungen", () => {
    const lib = [p("Siphon", { manufacturer_article_no: "S1000" })];
    const item = { id: "i1", description: "Siphon", manufacturer: null, manufacturer_article_no: "S1000", supplier_article_no: null, quantity: 1, unit: "Stk", unit_price: 10, net_total: 10, product_id: "manual", review_status: "offen", confidence: "hoch" } as unknown as SupplierInvoiceItem;
    const plan = planInvoiceMatches({ supplier_name: "Richner" } as SupplierInvoice, [item], lib);
    expect(plan.matches).toEqual([]);
    expect(plan.remaining).toEqual([]);
  });
});

describe("Materialpreise", () => {
  it("unterscheidet fehlenden Preis und bewusst CHF 0", () => {
    expect(materialPriceError(null)).toMatch(/Preis fehlt/);
    expect(materialPriceError("")).toMatch(/Preis fehlt/);
    expect(materialPriceError(0)).toBeNull();
    expect(unitSalesPrice({ purchase_price: null, sales_price: null, markup: null }, 20)).toBeNull();
    expect(unitSalesPrice({ purchase_price: 10, sales_price: 0, markup: null }, 20)).toBe(0);
    expect(unitSalesPrice({ purchase_price: 0, sales_price: null, markup: null }, 20)).toBe(0);
  });

  it("zählt nur fehlende Preise als unvollständig", () => {
    const row = (products: Product | null) => ({ id: "m", description: "x", quantity: 1, unit: "Stk", source: "manual", products }) as unknown as Material & { products: Product | null };
    const free = computeQuote([], [row(p("Gratis", { sales_price: 0 }))], 8.1, 20);
    expect(free.unpriced).toBe(0);
    const open = computeQuote([], [row(null), row(p("Offen", { purchase_price: null }))], 8.1, 20);
    expect(open.unpriced).toBe(2);
    const hints = quickChecks({ stage: "offerte", hasCustomer: true, labour: [{ description: "Montage", hours: 1, rate: 130 }], material: [{ description: "Gratis", quantity: 1, price: 0 }] });
    expect(hints.some((h) => h.id === "check:price")).toBe(false);
  });
});

describe("bestehende Offertpositionen", () => {
  it("ändert die Einheit einer zugeordneten Position nicht", () => {
    const proposals = buildProposals({
      labour: [], existingLabour: [],
      material: [{ description: "Rohr", quantity: 5, unit: "Stk", note: null }, { description: "Siphon", quantity: 2, unit: "Stück", note: null }],
      existingMaterial: [
        { id: "r", description: "Rohr", quantity: 5, unit: "m", productId: "prod" },
        { id: "s", description: "Siphon", quantity: 1, unit: "Stk", productId: "prod2" },
      ],
    });
    expect(proposals.map((x) => [x.description, x.unit])).toEqual([["Siphon", "Stk"]]);
    const plan = planAcceptance(proposals, [], "offer");
    expect(plan.materialUpdates).toEqual([]);
    expect(plan.materialInserts).toEqual([]);
  });
});

describe("Review-Befunde Produktzuordnung", () => {
  it("übergeht Verpackungskonflikte auch bei gleicher Artikelnummer nicht", () => {
    const lib = [p("Dichtung Pack à 100", { manufacturer_article_no: "123456" })];
    expect(match("Dichtung 123456 Pack à 10", lib)).toBeNull();
    expect(match("Dichtung 123456 Pack à 100", lib)?.id).toBe(lib[0]!.id);
  });

  it("beachtet die Reihenfolge von Abmessungen", () => {
    expect(match("Waschtisch 60 × 48 cm", [p("Waschtisch 48 × 60 cm")])).toBeNull();
    expect(match("Waschtisch 60x48", [p("Waschtisch 48x60")])).toBeNull();
    expect(match("Waschtisch 60x48", [p("Waschtisch 48 x 60 cm")])).toBeNull();
    const same = p("Waschtisch 600 x 480 mm");
    expect(match("Waschtisch 60 x 48 cm", [same])?.id).toBe(same.id);
  });

  it("trennt gleiche Herstellerartikelnummern verschiedener Hersteller", () => {
    const a = p("Ventil", { manufacturer: "Geberit", manufacturer_article_no: "123456", supplier_name: "Richner", supplier_article_no: "R1" });
    const b = p("Ventil", { manufacturer: "Viega", manufacturer_article_no: "123456", supplier_name: "ENGEL", supplier_article_no: "E1" });
    expect(match("Ventil 123456", [a, b])).toBeNull();
    expect(match("Ventil", [a, b])).toBeNull();
    const twin = p("Ventil", { manufacturer: "Geberit", manufacturer_article_no: "123456", supplier_name: "ENGEL", supplier_article_no: "E2" });
    expect(match("Ventil 123456", [a, twin])).not.toBeNull();
    const inv = matchInvoiceLine(line("Ventil", { supplier_name: "Richner" }), [
      p("Ventil", { manufacturer: "Geberit", manufacturer_article_no: "123456", supplier_name: "Richner", supplier_article_no: "R1" }),
      p("Ventil", { manufacturer: "Viega", manufacturer_article_no: "123456", supplier_name: "Richner", supplier_article_no: "R2" }),
    ]);
    expect(inv.kind).toBe("new_product");
  });

  it("lässt weitere mehrdeutige Produkte offen", () => {
    expect(match("Armatur chrom", [p("Armatur chrom schwarz")])).toBeNull();
    expect(match("Siphon", [p("Siphon", { supplier_article_no: "55555" }), p("Siphon", { supplier_article_no: "55555", manufacturer: "Geberit" })])).toBeNull();
    expect(match("Siphon Geberit", [p("Siphon Geberit 1"), p("Siphon Geberit")])).not.toBeNull();
  });
});
