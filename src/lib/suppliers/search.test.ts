import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mapPestalozzi, normUnit, parseEngelSearch, parseEngelVariants, unitPrice, type CatalogSupplier } from "./catalog";
import { catalogQueries, positionQuery, rankHits } from "./search-query";

const ALL: CatalogSupplier[] = ["richner", "engel", "pestalozzi"];

/** Fake shops: each answers only for the listed terms. */
function shops(found: Record<string, string[]>, down: string[] = []) {
  const calls: Array<{ shop: string; q: string }> = [];
  const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const shop = url.host.includes("richner") ? "richner" : url.host.includes("engel") ? "engel" : "pestalozzi";
    if (down.includes(shop)) return new Response("down", { status: 503 });
    if (shop === "richner") {
      if (url.pathname.endsWith("/prices")) return Response.json({ r1: [{ grossPrice: 50, priceBase: { numberOfUnits: 1, unitOfMeasurement: { unitCode: "STK" } } }] });
      if (url.pathname.endsWith("/stocks")) return Response.json({});
      const q = url.searchParams.get("q")!;
      calls.push({ shop, q });
      const ok = found[shop]?.includes(q);
      return Response.json({ count: ok ? 1 : 0, products: ok ? [{ productIdentification: { suppliersProductIdentification: { suppliersProductId: "r1" } }, productDescriptions: { productDescription: "Waschtisch R" } }] : [] });
    }
    if (shop === "engel") {
      const q = new URLSearchParams(String(init?.body)).get("q")!;
      calls.push({ shop, q });
      const ok = found[shop]?.includes(q);
      return Response.json({ vLeft: `<div data-treffer="${ok ? 5 : 0}">Produkte</div><ul>${ok ? '<li><a href="/?srv=sortiment&pg=det&artid=42"><span>Waschtisch E</span><span>E1</span></a></li>' : ""}</ul>` });
    }
    if (!url.pathname.includes("productall")) return new Response("", { status: 200, headers: { "set-cookie": "s=1" } });
    const q = url.searchParams.get("value")!;
    calls.push({ shop, q });
    return Response.json(found[shop]?.includes(q) ? [{ sArticleID: "p1", sArticleName: "Waschtisch P", decPriceBrutto: 70, sQuantityUnitSales: "SK", lngSalesPriceUnit: 1 }] : []);
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

async function search(q: string, page = 1) {
  const { searchCatalog } = await import("./catalog.server");
  return searchCatalog(q, ALL, page);
}

beforeEach(() => { vi.resetModules(); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Suchbegriffe", () => {
  it("lässt kurze manuelle Begriffe unverändert", () => {
    expect(catalogQueries("Waschtisch")).toEqual(["Waschtisch"]);
    expect(catalogQueries("111.300.00.5")).toEqual(["111.300.00.5"]);
    expect(positionQuery({ description: "Waschtisch" })).toBe("Waschtisch");
  });

  it("vereinfacht lange KI-Beschreibungen und behält die Dimension", () => {
    expect(positionQuery({ description: "Neuer Waschtisch aus Keramik, weiss, ca. 60 cm breit mit Überlauf (Bad OG)" })).toBe("Waschtisch 60");
    expect(positionQuery({ description: "Waschtisch (Bad OG)", brand: "Laufen", dimensions: "60 cm" })).toBe("Laufen Waschtisch 60");
    expect(positionQuery({ description: "Geberit Sigma UP320" })).toBe("Geberit Sigma UP320");
    expect(positionQuery({ description: "Ventil DN15" })).toBe("Ventil DN 15");
    const long = catalogQueries("Lieferung und Montage eines neuen Waschtisches aus Sanitärkeramik in weiss mit Überlauf und Hahnloch für das Badezimmer");
    expect(long[0]!.length).toBeLessThanOrEqual(80);
  });

  it("bietet kürzere Ausweichbegriffe an", () => {
    expect(catalogQueries("Waschtisch 60 cm weiss")).toEqual(["Waschtisch 60 cm weiss", "Waschtisch 60", "Waschtisch"]);
  });

  it("sortiert Treffer mit passenden Eigenschaften nach vorne", () => {
    const hits = mapPestalozzi([
      { sArticleID: "1", sArticleName: "Waschtisch 80 cm schwarz" },
      { sArticleID: "2", sArticleName: "Montageplatte" },
      { sArticleID: "3", sArticleName: "Waschtisch 60 cm weiss" },
    ]);
    const ranked = rankHits(hits, "Waschtisch weiss 60 cm");
    expect(ranked[0]!.productId).toBe("3");
    expect(ranked).toHaveLength(3);
  });

  it("stellt das gesuchte Produkt vor Zubehör", () => {
    const hits = mapPestalozzi([
      { sArticleID: "1", sArticleName: "Elemente für Waschtisch GEBERIT Duofix" },
      { sArticleID: "2", sArticleName: "Waschtisch-Sets GEBERIT GIS" },
      { sArticleID: "3", sArticleName: "Waschtische LAUFEN PRO S" },
    ]);
    expect(rankHits(hits, "Waschtisch 60 cm")[0]!.productId).toBe("3");
    const pipes = mapPestalozzi([
      { sArticleID: "1", sArticleName: "T-Stück d15mm", sArticleDesc: "T-Stück d15mm\nEigenschaften:\n- für Kupferrohr", sQuantityUnitSales: "SK" },
      { sArticleID: "2", sArticleName: "Cuprolife Kupferrohr, weich Ring à 50m", sQuantityUnitSales: "M" },
    ]);
    expect(rankHits(pipes, "Kupferrohr 15 mm", "m")[0]!.productId).toBe("2");
  });
});

describe("Lieferantenabfrage", () => {
  it("fragt alle angebundenen Lieferanten ab", async () => {
    const calls = shops({ richner: ["Waschtisch"], engel: ["Waschtisch"], pestalozzi: ["Waschtisch"] });
    const r = await search("Waschtisch");
    expect(r.map((x) => [x.supplierId, x.hits.length, x.error])).toEqual([["richner", 1, null], ["engel", 1, null], ["pestalozzi", 1, null]]);
    expect(calls.map((c) => c.shop).sort()).toEqual(["engel", "pestalozzi", "richner"]);
    expect(r[1]!.total).toBe(1);
  });

  it("sucht bei Lieferanten ohne Treffer mit kürzerem Begriff weiter", async () => {
    shops({ richner: ["Waschtisch 60 cm weiss"], engel: ["Waschtisch 60"], pestalozzi: ["Waschtisch"] });
    const r = await search("Waschtisch 60 cm weiss");
    expect(r.map((x) => x.hits.length)).toEqual([1, 1, 1]);
    expect(r.map((x) => x.query)).toEqual([undefined, "Waschtisch 60", "Waschtisch"]);
  });

  it("unterscheidet fehlende Treffer von nicht erreichbaren Lieferanten", async () => {
    const calls = shops({ richner: ["Siphon 40"] }, ["engel"]);
    const r = await search("Siphon 40");
    expect(r[0]!.hits).toHaveLength(1);
    expect(r[1]).toMatchObject({ error: "Shop nicht erreichbar", hits: [] });
    expect(r[2]).toMatchObject({ error: null, hits: [], total: 0 });
    expect(calls.some((c) => c.shop === "engel")).toBe(false);
  });

  it("wertet unerwartete Antworten als Fehler", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string) => (String(input).includes("pestalozzi") ? new Response("", { status: 200 }) : Response.json({ error: "x" }))));
    const r = await search("Waschtisch");
    expect(r.every((x) => x.error === "Shop nicht erreichbar")).toBe(true);
    expect(() => parseEngelSearch({})).toThrow();
  });

  it("blättert mit genau dem übergebenen Begriff", async () => {
    const calls = shops({});
    await search("Waschtisch 60", 2);
    expect(new Set(calls.map((c) => c.q))).toEqual(new Set(["Waschtisch 60"]));
  });

  it("liest Einheiten und Preisbasen", () => {
    expect(normUnit("Stück")).toBe("Stk");
    const html = `<div class="gt-row gt-row-body x" data-groesseId="7" data-groesseNr="1"><div class="gt-text">Dichtung</div><div id="groessePreis_7" data-title="CHF exkl. MwSt per 100 Stück: ">50</div></div>`;
    const [v] = parseEngelVariants(html, mapPestalozzi([{ sArticleID: "x" }])[0]!);
    expect(v!.priceUnit).toBe("Stk");
    expect(unitPrice(v!)).toBe(0.5);
  });
});
