import { Blob as NodeBlob } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { runAnalysis } from "@/lib/ai/analyze-job.server";

type Part = { type: string; text?: string };
type Body = { model: string; messages: Array<{ content: string | Part[] }>; tool_choice?: { function: { name: string } } };

const JOB = "job-1";
const jpeg = () => new NodeBlob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])], { type: "image/jpeg" }) as unknown as Blob;
const csv = (text: string) => new NodeBlob([text], { type: "text/csv" }) as unknown as Blob;

let calls: Body[];
let answer: (body: Body) => Response | Promise<Response>;

function reply(body: Body, args: unknown) {
  const name = body.tool_choice?.function.name ?? "";
  return new Response(JSON.stringify({
    model: body.model,
    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{ function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }] } }],
  }), { status: 200 });
}

function good(body: Body) {
  if (body.tool_choice?.function.name === "bildbeschriebe") {
    const n = (body.messages[1]!.content as Part[]).filter((p) => p.type === "image_url").length;
    return reply(body, { bilder: Array.from({ length: n }, (_, i) => ({ nummer: i + 1, beschreibung: `Waschtisch ${i + 1}` })) });
  }
  return reply(body, {
    material: [{ beschreibung: "Wand-WC", menge: 1, einheit: "Stk", sicherheit: "hoch" }],
    arbeit: [{ beschreibung: "Montage 1 x WC", stunden: 2, sicherheit: "mittel" }],
    offene_punkte: [],
  });
}

function setup(extra: Record<string, Array<Record<string, unknown>>> = {}, files: Record<string, Blob | null> = {}) {
  return fakeSupabase({
    jobs: [{ id: JOB, title: "Bad", notes: null, problem_description: null, customer_request: null }],
    voice_notes: [], job_photos: [], job_documents: [], material_categories: [{ name: "Apparate" }],
    material_requirements: [], labour_items: [], open_questions: [], ai_suggestions: [],
    ...extra,
  }, files);
}

const note = (id: string, transcript: string | null, kind = "text") => ({ id, job_id: JOB, kind, transcript, created_at: "2026-12-20T08:00:00Z", updated_at: "2026-12-20T08:00:00Z", analyzed_at: null });
const photo = (i: number) => ({ id: `p${i}`, job_id: JOB, storage_path: `u/j/p${i}.jpg`, description: null, category: null, analyzed_at: null, taken_at: `2026-12-20T08:${String(i).padStart(2, "0")}:00Z` });
const doc = (id: string, name: string) => ({ id, job_id: JOB, storage_path: `u/j/${name}`, file_name: name, file_type: "Datei", mime_type: null, description: null, analyzed_at: null, created_at: "2026-12-20T09:00:00Z" });
const promptOf = (body: Body) => (body.messages[1]!.content as Part[]).filter((p) => p.type === "text").map((p) => p.text).join("\n");
const analyses = () => calls.filter((c) => c.tool_choice?.function.name === "erkannte_anforderungen");
const meta = (db: ReturnType<typeof setup>) => db.tables["ai_suggestions"]!.filter((r) => r["kind"] === "meta").at(-1)!["payload"] as Record<string, unknown>;

beforeEach(() => {
  calls = [];
  answer = good;
  vi.stubEnv("LOVABLE_API_KEY", "test-key");
  vi.stubEnv("AI_PROVIDER", "lovable");
  vi.stubEnv("AI_MODEL", "");
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Body;
    calls.push(body);
    return answer(body);
  }));
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("KI-Auswertung der Begehung", () => {
  it("wertet mehr als acht Fotos und zusätzliche Unterlagen vollständig aus", async () => {
    const photos = Array.from({ length: 11 }, (_, i) => photo(i));
    const docs = [doc("d1", "liste.csv"), doc("d2", "plan.jpg")];
    const files: Record<string, Blob> = { "u/j/liste.csv": csv("Artikel;Menge\nSiphon;2"), "u/j/plan.jpg": jpeg() };
    for (const p of photos) files[p.storage_path] = jpeg();
    const db = setup({ job_photos: photos, job_documents: docs }, files);

    const r = await runAnalysis(db.client, JOB);
    expect(r.skippedSources).toEqual([]);
    const sent = calls.reduce((n, c) => n + (c.messages[1]!.content as Part[]).filter((p) => p.type === "image_url").length, 0);
    expect(sent).toBe(12);
    const main = promptOf(analyses()[0]!);
    expect(main).toContain("Siphon;2");
    expect(main).toContain("Weitere Bilder dieser Begehung");
    expect(main).toContain("Unterlage «plan.jpg»");
    expect([...db.tables["job_photos"]!, ...db.tables["job_documents"]!].every((row) => row["analyzed_at"])).toBe(true);
    expect(analyses()[0]!.model).toBe("google/gemini-3.8-flash");
    expect(calls[0]!.model).toBe("google/gemini-3.1-flash-lite");
    expect((meta(db)["ki"] as { calls: unknown[] }).calls).toHaveLength(2);
  });

  it("markiert nicht ladbare Dateien nicht als analysiert und holt sie später nach", async () => {
    const db = setup({ voice_notes: [note("n1", "WC ersetzen")], job_photos: [photo(1)], job_documents: [doc("d1", "liste.csv")] });
    const r = await runAnalysis(db.client, JOB);
    expect(r.skippedSources).toHaveLength(2);
    expect(db.tables["job_photos"]![0]!["analyzed_at"]).toBeNull();
    expect(db.tables["job_documents"]![0]!["analyzed_at"]).toBeNull();
    expect(db.tables["voice_notes"]![0]!["analyzed_at"]).toBeTruthy();

    expect((await runAnalysis(db.client, JOB)).unchanged).toBe(true);
    expect(analyses()).toHaveLength(1);

    db.files["u/j/p1.jpg"] = jpeg();
    db.files["u/j/liste.csv"] = csv("Siphon;2");
    const again = await runAnalysis(db.client, JOB);
    expect(again.unchanged).toBe(false);
    expect(again.skippedSources).toEqual([]);
    expect(db.tables["job_photos"]![0]!["analyzed_at"]).toBeTruthy();
  });

  it("ruft keine KI auf, wenn keine Quelle geladen werden kann", async () => {
    const db = setup({ job_photos: [photo(1)] });
    await expect(runAnalysis(db.client, JOB)).rejects.toThrow("Keine auswertbare Quelle");
    expect(calls).toHaveLength(0);
  });

  it("analysiert eine reine Textnotiz ohne Fotos", async () => {
    const db = setup({ voice_notes: [note("n1", "Wand-WC ersetzen")] });
    const r = await runAnalysis(db.client, JOB);
    expect(r.count).toBe(2);
    expect(promptOf(calls[0]!)).toContain("Textnotiz: Wand-WC ersetzen");
    expect((calls[0]!.messages[1]!.content as Part[]).every((p) => p.type === "text")).toBe(true);
  });

  it("speichert gleichartige Arbeiten mehrerer Räume getrennt und bei erneuter Analyse gleich", async () => {
    const db = setup({ voice_notes: [note("n1", "WC in beiden Bädern ersetzen")] });
    answer = (body) => reply(body, {
      material: [{ beschreibung: "Wand-WC", raum: "Bad EG", menge: 1, sicherheit: "hoch" }, { beschreibung: "Wand-WC", raum: "Bad OG", menge: 1, sicherheit: "hoch" }],
      arbeit: [{ beschreibung: "Montage WC", stunden: 2, sicherheit: "mittel" }, { beschreibung: "Montage WC", stunden: 2, sicherheit: "mittel" }],
      offene_punkte: [],
    });
    const names = () => db.tables["ai_suggestions"]!.filter((r) => r["state"] === "pending").map((r) => (r["payload"] as { beschreibung: string }).beschreibung);
    await runAnalysis(db.client, JOB);
    const first = names();
    expect(first).toEqual(["Wand-WC (Bad EG)", "Wand-WC (Bad OG)", "Montage WC (1)", "Montage WC (2)"]);
    await runAnalysis(db.client, JOB, true);
    expect(names()).toEqual(first);
  });

  it("meldet Audio ohne Transkript und lässt es unanalysiert", async () => {
    const only = setup({ voice_notes: [note("v1", "  ", "voice")] });
    const empty = await runAnalysis(only.client, JOB);
    expect(empty.nothingNew).toBe(true);
    expect(empty.skippedSources[0]).toContain("ohne Transkript");
    expect(calls).toHaveLength(0);

    const db = setup({ voice_notes: [note("v1", null, "voice"), note("v2", "Siphon tauschen", "voice")] });
    const r = await runAnalysis(db.client, JOB);
    expect(r.skippedSources[0]).toContain("ohne Transkript");
    expect(promptOf(calls[0]!)).toContain("Sprachnotiz: Siphon tauschen");
    expect(db.tables["voice_notes"]![0]!["analyzed_at"]).toBeNull();
    expect((await runAnalysis(db.client, JOB)).unchanged).toBe(true);

    db.tables["voice_notes"]![0]!["transcript"] = "Zusätzlich Armatur";
    expect((await runAnalysis(db.client, JOB)).unchanged).toBe(false);
    expect(db.tables["voice_notes"]![0]!["analyzed_at"]).toBeTruthy();
  });

  it("wiederholt keine Analyse bei unverändertem Datenstand, erlaubt aber eine bewusste Neuanalyse", async () => {
    const db = setup({ voice_notes: [note("n1", "WC ersetzen")] });
    await runAnalysis(db.client, JOB);
    const again = await runAnalysis(db.client, JOB);
    expect(again.unchanged).toBe(true);
    expect(analyses()).toHaveLength(1);

    const forced = await runAnalysis(db.client, JOB, true);
    expect(forced.unchanged).toBe(false);
    expect(analyses()).toHaveLength(2);
    expect(db.tables["ai_suggestions"]!.filter((r) => r["state"] === "pending")).toHaveLength(2);
  });

  it.each([
    ["kein JSON", "{kaputt"],
    ["falsche Struktur", { foo: 1 }],
    ["falscher Typ", { material: "WC", arbeit: [], offene_punkte: [] }],
    ["negative Stunden", { material: [], arbeit: [{ beschreibung: "Montage", stunden: -2, sicherheit: "hoch" }], offene_punkte: [] }],
    ["leere Auswertung", { material: [], arbeit: [], offene_punkte: [] }],
  ])("verwirft eine ungültige Antwort (%s) und behält bestehende Daten", async (_name, bad) => {
    const db = setup({ voice_notes: [note("n1", "WC ersetzen")] });
    await runAnalysis(db.client, JOB);
    const before = structuredClone(db.tables["ai_suggestions"]);
    db.tables["voice_notes"]!.push(note("n2", "Auch Lavabo"));
    answer = (body) => reply(body, bad);
    await expect(runAnalysis(db.client, JOB)).rejects.toThrow(/unverändert/);
    expect(db.tables["ai_suggestions"]).toEqual(before);
    expect(db.tables["voice_notes"]![1]!["analyzed_at"]).toBeNull();
  });

  it.each([
    [402, "KI-Guthaben aufgebraucht."],
    [429, "Zu viele Anfragen"],
    [503, "nicht verfügbar"],
  ])("fängt KI-Fehler %i ab und behält bestehende Daten", async (status, message) => {
    const db = setup({ voice_notes: [note("n1", "WC ersetzen")] });
    await runAnalysis(db.client, JOB);
    const before = structuredClone(db.tables["ai_suggestions"]);
    answer = () => new Response("{}", { status });
    await expect(runAnalysis(db.client, JOB, true)).rejects.toThrow(message);
    expect(db.tables["ai_suggestions"]).toEqual(before);
  });

  it("meldet die Mengengrenze und wertet den Rest beim nächsten Lauf aus", async () => {
    const photos = Array.from({ length: 42 }, (_, i) => photo(i));
    const files = Object.fromEntries(photos.map((p) => [p.storage_path, jpeg()]));
    const db = setup({ job_photos: photos }, files);
    const first = await runAnalysis(db.client, JOB);
    expect(first.skippedSources).toHaveLength(2);
    expect(db.tables["job_photos"]!.filter((p) => !p["analyzed_at"])).toHaveLength(2);
    const second = await runAnalysis(db.client, JOB);
    expect(second.skippedSources).toEqual([]);
    expect(db.tables["job_photos"]!.every((p) => p["analyzed_at"])).toBe(true);
  });
});
