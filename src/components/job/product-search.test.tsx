/* eslint-disable @typescript-eslint/no-explicit-any */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mapPestalozzi, type CatalogHit, type CatalogSupplier, type SupplierResult } from "@/lib/suppliers/catalog";

const h = vi.hoisted(() => ({
  search: vi.fn(),
  writes: [] as Array<{ table: string; op: string; row: any }>,
  position: {} as any,
}));

vi.mock("@tanstack/react-start", () => ({ useServerFn: () => h.search }));
vi.mock("@/lib/suppliers/catalog.functions", () => ({ searchSupplierCatalog: {}, loadEngelVariants: {} }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: { id: "u" } } }) },
    from: (table: string) => {
      let result: any = { data: [], error: null };
      const chain: any = {
        select: () => chain, like: () => chain, order: () => chain, limit: () => chain, eq: () => chain,
        insert: (row: any) => { h.writes.push({ table, op: "insert", row }); result = { data: { id: "p1", ...row }, error: null }; return chain; },
        update: (row: any) => { h.writes.push({ table, op: "update", row }); Object.assign(h.position, row); result = { data: null, error: null }; return chain; },
        single: async () => result,
        then: (ok: any, fail: any) => Promise.resolve(result).then(ok, fail),
      };
      return chain;
    },
  },
}));

import { SupplierSearch } from "./SupplierSearch";
import { ProductSearch } from "./ProductSearch";

const hit = (supplierId: CatalogSupplier, productId: string, name: string, unit = "Stk"): CatalogHit => ({
  ...mapPestalozzi([{ sArticleID: productId, sArticleName: name, decPriceBrutto: 100 }])[0]!,
  supplierId, priceUnit: unit, detailUrl: null,
});
const res = (supplierId: CatalogSupplier, hits: CatalogHit[], extra: Partial<SupplierResult> = {}): SupplierResult =>
  ({ supplierId, hits, total: hits.length, partial: false, error: null, ...extra });
const all = (name: string) => (["richner", "engel", "pestalozzi"] as const).map((s) => res(s, [hit(s, `${s}-${name}`, `${name} ${s}`)]));
const input = () => screen.getByPlaceholderText(/Handbrause/);
const type = (value: string) => fireEvent.change(input(), { target: { value } });
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const searched = () => wait(520);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function mount(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  h.search.mockReset();
  h.writes = [];
  h.position = { description: "Neuer Waschtisch aus Keramik, weiss, 60 cm (Bad OG)", unit: "Stk", quantity: 2, preferred_brand: "Laufen", source: "ai" };
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("Produktsuche", () => {
  it("zeigt bei manueller Suche alle Lieferanten", async () => {
    h.search.mockResolvedValue(all("Waschtisch"));
    mount(<SupplierSearch open onClose={() => {}} onPick={() => {}} />);
    type("Waschtisch");
    await searched();
    expect(h.search).toHaveBeenCalledWith({ data: { q: "Waschtisch", suppliers: ["richner", "engel", "pestalozzi"] } });
    for (const s of ["richner", "engel", "pestalozzi"]) expect(screen.getByText(`Waschtisch ${s}`)).toBeInTheDocument();
  });

  it("sucht für KI-Vorschläge mit kurzem Begriff und behält die Positionsbeschreibung", async () => {
    h.search.mockResolvedValue(all("Waschtisch"));
    const onClose = vi.fn();
    mount(<ProductSearch open materialId="m1" jobId="j" hint={h.position.description} position={h.position} onClose={onClose} />);
    expect(input()).toHaveValue("Laufen Waschtisch 60");
    expect(screen.getByText(/Produkt für «Neuer Waschtisch aus Keramik/)).toBeInTheDocument();
    await searched();
    expect(h.search.mock.calls[0]![0].data).toEqual({ q: "Laufen Waschtisch 60", suppliers: ["richner", "engel", "pestalozzi"] });
    const button = screen.getAllByRole("button", { name: "Übernehmen" })[0]!;
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(h.writes.filter((w) => w.op === "insert")).toHaveLength(1);
    expect(h.position).toMatchObject({ description: "Neuer Waschtisch aus Keramik, weiss, 60 cm (Bad OG)", quantity: 2, product_id: "p1", preferred_brand: "Laufen" });
  });

  it("behält Grobkostenmaterial als Grobkostenmaterial", async () => {
    h.position.source = "estimate";
    h.search.mockResolvedValue(all("Waschtisch"));
    const onClose = vi.fn();
    mount(<ProductSearch open materialId="m1" jobId="j" hint="Waschtisch" position={h.position} onClose={onClose} />);
    await searched();
    fireEvent.click(screen.getAllByRole("button", { name: "Übernehmen" })[0]!);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(h.position.source).toBe("estimate");
  });

  it("übernimmt eine andere Einheit nur nach Rückfrage", async () => {
    h.position.unit = "m";
    h.search.mockResolvedValue([res("richner", [hit("richner", "1", "Rohr")]), res("engel", []), res("pestalozzi", [])]);
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    mount(<ProductSearch open materialId="m1" jobId="j" hint="Rohr" position={h.position} onClose={() => {}} />);
    await searched();
    expect(screen.getByText(/Andere Einheit: Artikel pro Stk, Position in m/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Übernehmen" }));
    await wait(20);
    expect(ask).toHaveBeenCalled();
    expect(h.writes).toHaveLength(0);
  });

  it("unterscheidet nicht erreichbare Lieferanten von fehlenden Treffern", async () => {
    h.search.mockResolvedValue([res("richner", [hit("richner", "1", "Siphon")]), res("engel", [], { error: "Shop nicht erreichbar", total: null }), res("pestalozzi", [])]);
    mount(<SupplierSearch open onClose={() => {}} onPick={() => {}} initialQuery="Siphon" />);
    await searched();
    expect(screen.getByRole("button", { name: "ENGEL · nicht erreichbar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pestalozzi · 0" })).toBeInTheDocument();
    expect(screen.getByText("Pestalozzi: keine Treffer")).toBeInTheDocument();
  });

  it("meldet einen kompletten Ausfall", async () => {
    h.search.mockRejectedValue(new Error("offline"));
    mount(<SupplierSearch open onClose={() => {}} onPick={() => {}} initialQuery="Siphon" />);
    await searched();
    expect(screen.getByText(/Lieferanten nicht erreichbar/)).toBeInTheDocument();
    expect(screen.queryByText(/Keine Treffer/)).toBeNull();
  });

  it("ignoriert verspätete Suchantworten", async () => {
    const slow = deferred<SupplierResult[]>();
    h.search.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(all("Siphon"));
    mount(<SupplierSearch open onClose={() => {}} onPick={() => {}} initialQuery="Waschtisch" />);
    await searched();
    type("Siphon");
    await searched();
    await act(async () => slow.resolve(all("Waschtisch")));
    expect(screen.getByText("Siphon richner")).toBeInTheDocument();
    expect(screen.queryByText("Waschtisch richner")).toBeNull();
  });

  it("ignoriert verspätete weitere Seiten und blättert mit dem Ausweichbegriff", async () => {
    const slow = deferred<SupplierResult[]>();
    h.search
      .mockResolvedValueOnce([res("richner", [hit("richner", "1", "Alt")], { partial: true, query: "Waschtisch" }), res("engel", []), res("pestalozzi", [])])
      .mockReturnValueOnce(slow.promise)
      .mockResolvedValueOnce(all("Siphon"));
    mount(<SupplierSearch open onClose={() => {}} onPick={() => {}} initialQuery="Waschtisch 60" />);
    await searched();
    expect(screen.getByText(/Treffer für «Waschtisch»/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mehr laden" }));
    expect(h.search.mock.calls[1]![0].data).toEqual({ q: "Waschtisch", suppliers: ["richner"], page: 2 });
    type("Siphon");
    await searched();
    await act(async () => slow.resolve([res("richner", [hit("richner", "2", "Verspätet")])]));
    expect(screen.getByText("Siphon richner")).toBeInTheDocument();
    expect(screen.queryByText("Verspätet")).toBeNull();
  });

  it("zählt Seiten je Lieferant und Suchbegriff getrennt", async () => {
    h.search.mockImplementation(async ({ data }: any) => {
      const page = data.page ?? 1;
      return data.suppliers.map((s: CatalogSupplier) => res(s, [hit(s, `${s}${page}`, `${s} Seite ${page}`)], {
        partial: true,
        ...(s === "pestalozzi" && page === 1 ? { query: "Waschtisch" } : {}),
      }));
    });
    const calls = () => h.search.mock.calls.slice(1).map((c) => c[0].data);
    mount(<SupplierSearch open onClose={() => {}} onPick={() => {}} initialQuery="Waschtisch 60" />);
    await searched();
    fireEvent.click(screen.getByRole("button", { name: /^Richner/ }));
    fireEvent.click(screen.getByRole("button", { name: "Mehr laden" }));
    await screen.findByText("richner Seite 2");
    fireEvent.click(screen.getByRole("button", { name: /^Pestalozzi/ }));
    fireEvent.click(screen.getByRole("button", { name: "Mehr laden" }));
    await waitFor(() => expect(calls()).toHaveLength(2));
    expect(calls()[1]).toEqual({ q: "Waschtisch", suppliers: ["pestalozzi"], page: 2 });
    await screen.findByText("pestalozzi Seite 2");
    fireEvent.click(screen.getByRole("button", { name: /^Alle/ }));
    fireEvent.click(screen.getByRole("button", { name: "Mehr laden" }));
    await screen.findByText("engel Seite 2");
    expect(calls().slice(2)).toEqual(expect.arrayContaining([
      { q: "Waschtisch 60", suppliers: ["richner"], page: 3 },
      { q: "Waschtisch 60", suppliers: ["engel"], page: 2 },
      { q: "Waschtisch", suppliers: ["pestalozzi"], page: 3 },
    ]));
  });

  it("beendet das Laden beim Leeren der Suche", async () => {
    h.search.mockReturnValue(new Promise(() => {}));
    mount(<SupplierSearch open onClose={() => {}} onPick={() => {}} initialQuery="Waschtisch" />);
    await searched();
    expect(screen.getByText(/Lieferanten werden abgefragt/)).toBeInTheDocument();
    type("");
    expect(screen.queryByText(/Lieferanten werden abgefragt/)).toBeNull();
  });
});
